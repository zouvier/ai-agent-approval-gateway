# AI Agent Approval Gateway

An agent drafts a message for Mira. You approve it. The agent changes the recipient to Sol.
**Does your approval still count?** This Node.js prototype denies dispatch until you approve the new revision.

## Try the changed-recipient demo

You need Git and Node.js 20 or newer. Once cloned, the demo and tests run offline with a fake receiver. No package install, credentials, or real email.

```sh
git clone https://github.com/zouvier/ai-agent-approval-gateway.git
cd ai-agent-approval-gateway
node demo.mjs
```

Expected output

```text
Approved revision 1 for mira@example.invalid.
Changed the recipient to sol@example.invalid (revision 2).
PASS  Dispatch denied (draft). Fake inbox accepted 0 messages.
```

[`demo.mjs`](demo.mjs) checks that the original approval worked, the old review is stale, dispatch was denied, and the fake inbox stayed empty. A failed check exits with a nonzero status.

Run the full test suite from the repository root.

```sh
node --test
```

## What the gateway checks

- A stop or hold before dispatch prevents the send. A stop after the gateway claims the action does not recall it.
- A missing acknowledgment leaves the outcome unknown. The gateway checks for a positive receipt rather than repeating the action.
- The audit trail records state transitions without storing the recipient or message body.

This is a single-process, in-memory prototype with a fake receiver. It does not send real email or integrate with any live agent. Its separate interfaces are not an authentication or isolation boundary. Production use would require isolated credentials and dispatch, authenticated approvals, and durable state and audit records.
