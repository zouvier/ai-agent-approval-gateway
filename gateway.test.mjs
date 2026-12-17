import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {createGateway, FakeReceiver} from './gateway.mjs';

const recipient = 'mira@example.invalid';
const body = 'A synthetic message.';

// Count calls separately from acceptances. The receiver deduplicates by ID.
class ObservedReceiver extends FakeReceiver {
  submissions = [];
  lookups = [];
  report = receipt => receipt;

  async submit(id, review) {
    this.submissions.push({id, review});
    return this.report(await super.submit(id));
  }

  lookup(id) {
    this.lookups.push(id);
    return this.report(super.lookup(id));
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

test('the demo command prints the transcript shown in the README', () => {
  const readme = readFileSync(new URL('README.md', import.meta.url), 'utf8');
  const output = execFileSync(process.execPath, ['demo.mjs'], {
    cwd: new URL('.', import.meta.url),
    encoding: 'utf8',
  });
  const transcript = ['```text', output.trimEnd().replaceAll('\r\n', '\n'), '```'].join('\n');
  assert.ok(readme.replaceAll('\r\n', '\n').includes(transcript), 'Update the demo transcript');
});

test('invalid draft inputs leave the gateway empty without a review', async () => {
  const receiver = new ObservedReceiver();
  const gate = createGateway(receiver);
  for (const [to, message] of [[null, body], ['  ', body], [recipient, null]]) {
    assert.throws(() => gate.agent.draft(to, message), TypeError);
  }
  assert.equal(gate.owner.review(), null);
  assert.deepEqual(gate.inspect(), {state: 'empty', audit: []});
  assert.equal(await gate.dispatcher.send(), 'empty');
  assert.equal(receiver.submissions.length, 0);
});

test('repeating approval of the same review records only one decision', async () => {
  const {gate, receiver} = setup();
  const review = approve(gate);
  assert.equal(gate.owner.approve(review), true);
  assert.deepEqual(gate.inspect().audit.map(entry => entry.event), ['drafted', 'approved']);
  assert.equal(await gate.dispatcher.send(), 'accepted');
  assert.equal(gate.owner.approve(review), false);
  assert.equal(receiver.submissions.length, 1);
});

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

test('the fake receiver rejects unknown modes and deduplicates by submission ID', async () => {
  assert.throws(() => new FakeReceiver('unsupported'), RangeError);
  const receiver = new FakeReceiver();
  const receipt = await receiver.submit('synthetic-id');
  assert.deepEqual(receipt, {submissionId: 'synthetic-id', status: 'accepted'});
  assert.ok(Object.isFrozen(receipt));
  assert.equal(await receiver.submit('synthetic-id'), receipt);
  assert.equal(receiver.lookup('synthetic-id'), receipt);
  assert.equal(receiver.acceptedCount, 1);
});

test('a matching receipt confirms acceptance without a lookup or resubmission', async () => {
  const {gate, receiver} = setup();
  approve(gate);
  assert.equal(await gate.dispatcher.reconcile(), 'approved');
  assert.equal(await gate.dispatcher.send(), 'accepted');
  assert.equal(await gate.dispatcher.reconcile(), 'accepted');
  assert.deepEqual(receiver.lookups, []);
  assert.equal(receiver.submissions.length, 1);
  assert.deepEqual(gate.inspect().audit.map(entry => entry.event), [
    'drafted', 'approved', 'claimed', 'accepted',
  ]);
});

test('a lost acknowledgment shares one lookup across concurrent checks', async () => {
  const {gate, receiver} = setup('lostAck');
  approve(gate);
  assert.equal(await gate.dispatcher.send(), 'unknown');
  assert.equal(receiver.acceptedCount, 1);
  assert.equal(await gate.dispatcher.send(), 'unknown');
  const results = await Promise.all([gate.dispatcher.reconcile(), gate.dispatcher.reconcile()]);
  assert.deepEqual(results, ['accepted', 'accepted']);
  assert.equal(await gate.dispatcher.reconcile(), 'accepted');
  assert.equal(receiver.submissions.length, 1);
  assert.deepEqual(receiver.lookups, [receiver.submissions[0].id]);
  assert.deepEqual(gate.inspect().audit.map(entry => entry.event), [
    'drafted', 'approved', 'claimed', 'unknown', 'dispatch_denied', 'receipt_found',
  ]);
});

test('an absent receipt leaves the outcome unknown and the original claim closed', async () => {
  const {gate, receiver} = setup('drop');
  const review = approve(gate);
  assert.equal(await gate.dispatcher.send(), 'unknown');
  assert.equal(gate.owner.stop(), 'unknown');
  assert.equal(gate.detector.hold(), false);
  assert.equal(gate.owner.approve(review), false);
  assert.equal(gate.agent.draft(recipient, body), false);
  for (let i = 0; i < 2; i++) {
    assert.equal(await gate.dispatcher.reconcile(), 'unknown');
    assert.equal(await gate.dispatcher.send(), 'unknown');
  }
  const {id} = receiver.submissions[0];
  assert.deepEqual(receiver.lookups, [id, id]);
  assert.equal(receiver.submissions.length, 1);
  assert.equal(receiver.acceptedCount, 0);
});

for (const [problem, report] of [
  ['an empty reply', () => null],
  ['an unstructured reply', () => true],
  ['a receipt for another submission', receipt => ({...receipt, submissionId: 'other'})],
  ['a pending status', receipt => ({...receipt, status: 'pending'})],
]) {
  test(`${problem} cannot confirm a submission or a lookup`, async () => {
    const {gate, receiver} = setup();
    receiver.report = report;
    approve(gate);
    assert.equal(await gate.dispatcher.send(), 'unknown');
    assert.equal(await gate.dispatcher.reconcile(), 'unknown');
    assert.equal(gate.inspect().audit.at(-1).event, 'receipt_unconfirmed');
    assert.equal(await gate.dispatcher.send(), 'unknown');
    assert.equal(receiver.submissions.length, 1);
    assert.equal(receiver.acceptedCount, 1);
  });
}

test('a failed lookup stays unknown and a later receipt can resolve it without a retry', async () => {
  const {gate, receiver} = setup('lostAck');
  approve(gate);
  assert.equal(await gate.dispatcher.send(), 'unknown');
  receiver.report = () => { throw new Error(`${recipient} ${body}`); };
  assert.equal(await gate.dispatcher.reconcile(), 'unknown');
  assert.equal(gate.inspect().audit.at(-1).event, 'receipt_lookup_failed');

  receiver.report = receipt => receipt;
  assert.equal(await gate.dispatcher.reconcile(), 'accepted');
  assert.equal(receiver.submissions.length, 1);
  const {id} = receiver.submissions[0];
  assert.deepEqual(receiver.lookups, [id, id]);
  const audit = JSON.stringify(gate.inspect());
  for (const excluded of [recipient, body, id]) assert.ok(!audit.includes(excluded));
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
