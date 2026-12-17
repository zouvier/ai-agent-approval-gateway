import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createGateway, FakeReceiver} from './gateway.mjs';

function setup(mode) {
  const receiver = new FakeReceiver(mode);
  const g = createGateway(receiver);
  g.agent.draft('mira@example.invalid','A synthetic message.');
  return {g, receiver};
}
test('unapproved action does not dispatch', async () => {
  const {g,receiver}=setup(); assert.equal(await g.dispatcher.send(),'draft');
  assert.equal(receiver.acceptedCount,0);
});
test('only the exact reviewed draft can be approved', async () => {
  const {g,receiver}=setup(); const seen=g.owner.review();
  assert.equal(g.owner.approve({...seen,body:'different'}),false);
  assert.equal(await g.dispatcher.send(),'draft'); assert.equal(receiver.acceptedCount,0);
});
test('recipient edits invalidate an approval', async () => {
  const {g,receiver}=setup(); const seen=g.owner.review(); g.owner.approve(seen);
  g.agent.draft('other@example.invalid',seen.body);
  assert.equal(g.owner.approve(seen),false); assert.equal(await g.dispatcher.send(),'draft');
  assert.equal(receiver.acceptedCount,0);
});
test('a stop before claim prevents acceptance', async () => {
  const {g,receiver}=setup(); g.owner.approve(g.owner.review());
  assert.equal(g.owner.stop(),'blocked'); await g.dispatcher.send();
  assert.equal(receiver.acceptedCount,0);
});
test('a hold requires fresh approval', async () => {
  const {g,receiver}=setup(); g.owner.approve(g.owner.review());
  assert.equal(g.detector.hold(),true); assert.equal(await g.dispatcher.send(),'held');
  assert.equal(receiver.acceptedCount,0);
  assert.equal(g.owner.approve(g.owner.review()),true); assert.equal(await g.dispatcher.send(),'accepted');
});
test('an in-flight stop is not represented as a recall', async () => {
  const {g,receiver}=setup(); g.owner.approve(g.owner.review());
  const first=g.dispatcher.send(); assert.equal(g.owner.stop(),'in_flight');
  assert.equal(await g.dispatcher.send(),'in_flight'); assert.equal(await first,'accepted');
  assert.equal(receiver.acceptedCount,1);
});
test('lost acknowledgment stays unknown until a positive receipt; never retries', async () => {
  const {g,receiver}=setup('lostAck'); g.owner.approve(g.owner.review());
  assert.equal(await g.dispatcher.send(),'unknown'); assert.equal(await g.dispatcher.send(),'unknown');
  assert.equal(receiver.acceptedCount,1); assert.equal(await g.dispatcher.reconcile(),'accepted');
});
test('no receipt does not prove a timed-out send was blocked', async () => {
  const {g}=setup('drop'); g.owner.approve(g.owner.review());
  assert.equal(await g.dispatcher.send(),'unknown'); assert.equal(await g.dispatcher.reconcile(),'unknown');
});
test('audit shows decisions without recipient or body', async () => {
  const {g}=setup(); g.owner.approve(g.owner.review()); await g.dispatcher.send();
  assert.deepEqual(g.inspect().audit.map(x=>x.event),['drafted','approved','claimed','accepted']);
  assert(!JSON.stringify(g.inspect()).includes('example.invalid'));
});

