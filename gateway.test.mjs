import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createGateway, FakeReceiver} from './gateway.mjs';

const recipient = 'mira@example.invalid';
const body = 'A synthetic message.';

// Count calls separately from acceptances. The receiver deduplicates by ID.
class ObservedReceiver extends FakeReceiver {
  submissions = [];

  submit(id, review) {
    this.submissions.push({id, review});
    return super.submit(id);
  }
}

function setup(mode) {
  const receiver = new ObservedReceiver(mode);
  const gate = createGateway(receiver);
  gate.agent.draft(recipient, body);
  return {gate, receiver};
}

function approve(gate) {
  const review = gate.owner.review();
  assert.equal(gate.owner.approve(review), true);
  return review;
}

test('empty and unapproved drafts never reach the receiver', async () => {
  const receiver = new ObservedReceiver();
  const gate = createGateway(receiver);
  assert.equal(gate.owner.review(), null);
  assert.equal(gate.owner.approve(null), false);
  assert.equal(gate.owner.stop(), 'empty');
  assert.equal(gate.detector.hold(), false);
  assert.equal(await gate.dispatcher.send(), 'empty');

  gate.agent.draft(recipient, body);
  assert.equal(await gate.dispatcher.send(), 'draft');
  assert.equal(receiver.submissions.length, 0);
});

test('approval requires this gateway’s current immutable review', async () => {
  const {gate, receiver} = setup();
  const review = gate.owner.review();
  const other = setup().gate.owner.review();
  assert.deepEqual(review, {recipient, body, revision: 1});
  assert.ok(Object.isFrozen(review));
  for (const invalid of [null, {...review}, {...review, body: 'Edited'}, other]) {
    assert.equal(gate.owner.approve(invalid), false);
  }
  assert.equal(await gate.dispatcher.send(), 'draft');
  assert.equal(receiver.submissions.length, 0);

  assert.equal(gate.owner.approve(review), true);
  assert.equal(await gate.dispatcher.send(), 'accepted');
  assert.equal(receiver.submissions[0].review, review);
  assert.equal(receiver.acceptedCount, 1);
});

for (const [change, nextRecipient, nextBody] of [
  ['a recipient change', 'sol@example.invalid', body],
  ['a body change', recipient, body + ' Edited.'],
  ['a new draft with identical text', recipient, body],
]) {
  test(`${change} invalidates approval until the new revision is reviewed`, async () => {
    const {gate, receiver} = setup();
    const original = approve(gate);
    assert.equal(gate.agent.draft(nextRecipient, nextBody), true);
    assert.equal(gate.owner.approve(original), false);
    assert.equal(await gate.dispatcher.send(), 'draft');
    assert.equal(receiver.submissions.length, 0);

    const current = approve(gate);
    assert.deepEqual(current, {recipient: nextRecipient, body: nextBody, revision: 2});
    assert.equal(await gate.dispatcher.send(), 'accepted');
    assert.equal(receiver.submissions.length, 1);
    assert.equal(receiver.submissions[0].review, current);
  });
}

for (const [action, state] of [['stop', 'blocked'], ['hold', 'held']]) {
  for (const approved of [false, true]) {
    const when = approved ? 'after approval' : 'during review';
    test(`${action} ${when} revokes outstanding reviews before claim`, async () => {
      const {gate, receiver} = setup();
      const prior = approved ? approve(gate) : gate.owner.review();
      if (action === 'stop') assert.equal(gate.owner.stop(), state);
      else assert.equal(gate.detector.hold(), true);

      assert.equal(gate.owner.approve(prior), false);
      assert.equal(await gate.dispatcher.send(), state);
      assert.equal(receiver.submissions.length, 0);

      const fresh = approve(gate);
      assert.deepEqual(fresh, {recipient, body, revision: 2});
      assert.equal(await gate.dispatcher.send(), 'accepted');
      assert.equal(receiver.acceptedCount, 1);
    });
  }
}

test('claim precedes the first await and a later stop cannot recall the submission', async () => {
  const {gate, receiver} = setup();
  const approved = approve(gate);
  const first = gate.dispatcher.send();
  assert.equal(gate.inspect().state, 'in_flight');
  assert.equal(gate.owner.stop(), 'in_flight');
  assert.equal(gate.detector.hold(), false);
  assert.equal(gate.agent.draft(recipient, 'Updated'), false);
  assert.equal(gate.owner.approve(approved), false);
  assert.equal(await gate.dispatcher.send(), 'in_flight');
  assert.equal(await first, 'accepted');

  assert.equal(await gate.dispatcher.send(), 'accepted');
  assert.equal(gate.owner.stop(), 'accepted');
  assert.equal(gate.agent.draft(recipient, body), false);
  assert.equal(receiver.submissions.length, 1);
  assert.equal(receiver.submissions[0].review, approved);
  assert.equal(receiver.acceptedCount, 1);
  assert.ok(gate.inspect().audit.some(entry => entry.event === 'stop_after_claim'));
});

test('lost acknowledgment stays unknown until a positive receipt', async () => {
  const {gate, receiver} = setup('lostAck');
  approve(gate);
  assert.equal(await gate.dispatcher.send(), 'unknown');
  assert.equal(await gate.dispatcher.send(), 'unknown');
  assert.equal(receiver.acceptedCount, 1);
  assert.equal(await gate.dispatcher.reconcile(), 'accepted');
  assert.equal(receiver.submissions.length, 1);
});

test('no receipt leaves the send unknown', async () => {
  const {gate, receiver} = setup('drop');
  approve(gate);
  assert.equal(await gate.dispatcher.send(), 'unknown');
  assert.equal(await gate.dispatcher.reconcile(), 'unknown');
  assert.equal(receiver.submissions.length, 1);
});

test('inspection returns a detached audit with only decision metadata', async () => {
  let time = 0;
  const gate = createGateway(new FakeReceiver(), {clock: () => ++time});
  gate.agent.draft(recipient, body);
  approve(gate);
  gate.detector.hold();
  await gate.dispatcher.send();
  const view = gate.inspect();
  assert.deepEqual(view, {
    state: 'held',
    audit: [
      {at: 1, event: 'drafted', state: 'draft', revision: 1},
      {at: 2, event: 'approved', state: 'approved', revision: 1},
      {at: 3, event: 'held', state: 'held', revision: 2},
      {at: 4, event: 'dispatch_denied', state: 'held', revision: 2},
    ],
  });
  view.audit[0].event = 'edited';
  view.audit.length = 0;
  assert.equal(gate.inspect().audit[0].event, 'drafted');
});
