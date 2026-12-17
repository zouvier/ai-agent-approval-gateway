# AI Agent Approval Gateway

A defensive Node.js prototype that separates drafting from dispatch. The user approves the exact recipient and message. If the agent changes either, it needs fresh approval before anything can reach the receiver.

## Run the tests

Requires Node.js 20 or newer. No dependencies, credentials, or network access are needed.

```sh
node --test gateway.test.mjs
```

## 30-second demo

Run from the repository root. The fake inbox receives nothing after the recipient changes.

```sh
node --input-type=module <<'NODE'
import { createGateway, FakeReceiver } from './gateway.mjs';

const inbox = new FakeReceiver();
const gate = createGateway(inbox);

gate.agent.draft('mira@example.invalid', 'Synthetic demo message');
gate.owner.approve(gate.owner.review());

gate.agent.draft('sol@example.invalid', 'Synthetic demo message');
console.log(await gate.dispatcher.send()); // draft: no approval for Sol
console.log(inbox.acceptedCount);          // 0: nothing reached the receiver
NODE
```

## What the gateway checks

- A stop or hold before dispatch prevents the send. A stop after the gateway claims the action does not recall it.
- A missing acknowledgment leaves the outcome unknown. The gateway checks for a positive receipt rather than repeating the action.
- The audit trail records state transitions without storing the recipient or message body.

This is a single-process, in-memory prototype with a fake receiver. It does not send real email or integrate with any live agent. Its separate interfaces are not an authentication or isolation boundary. Production use would require isolated credentials and dispatch, authenticated approvals, and durable state and audit records.
