import assert from 'node:assert/strict';
import {createGateway, FakeReceiver} from './gateway.mjs';

const inbox = new FakeReceiver();
const gate = createGateway(inbox);

gate.agent.draft('mira@example.invalid', 'Synthetic demo message');
const reviewed = gate.owner.review();
assert.equal(gate.owner.approve(reviewed), true);
assert.equal(gate.inspect().state, 'approved');
console.log(`Approved revision ${reviewed.revision} for ${reviewed.recipient}.`);

gate.agent.draft('sol@example.invalid', reviewed.body);
const edited = gate.owner.review();
assert.notEqual(edited.recipient, reviewed.recipient);
assert.equal(edited.body, reviewed.body);
assert.equal(gate.owner.approve(reviewed), false, 'The earlier review must be stale');
console.log(`Changed the recipient to ${edited.recipient} (revision ${edited.revision}).`);

const state = await gate.dispatcher.send();
assert.equal(state, 'draft');
assert.equal(gate.inspect().audit.at(-1).event, 'dispatch_denied');
assert.equal(inbox.acceptedCount, 0);
console.log(`PASS  Dispatch denied (${state}). Fake inbox accepted ${inbox.acceptedCount} messages.`);
