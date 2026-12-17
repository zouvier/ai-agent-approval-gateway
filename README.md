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

## How approval works

Each [gateway](gateway.mjs) handles one action. The host gives the agent the drafting interface and keeps review, hold, and dispatch separate.

| Step | Effect |
| --- | --- |
| `agent.draft(recipient, body)` | Opens a new `draft` revision. Even identical text clears prior approval. |
| `owner.review()` | Returns a frozen snapshot of the recipient, body, and revision, or `null` before drafting. |
| `owner.approve(review)` | Requires the current snapshot from this gateway. A stale review, a copy, or a review from another gateway returns `false`. |
| `owner.stop()` | Before claim, moves an existing draft to `blocked` and invalidates outstanding reviews. |
| `detector.hold()` | Moves a `draft` or `approved` action to `held` and invalidates outstanding reviews. |
| `dispatcher.send()` | Only an `approved` action can enter `in_flight`. Other calls return the current state without submitting. |

**After a stop or hold**, review the new revision and pass that same object to `owner.approve()` to authorize dispatch. A revision tracks a review round, so it also advances when the text stays the same. Object identity binds the review inside this process. Serializing and reconstructing it loses that identity.

**After claim**, the gateway has already committed to one submission. It enters `in_flight` before awaiting the receiver. A later stop records `stop_after_claim` and cannot recall the submission. Edits, holds, and approvals can no longer change it.

A missing acknowledgment leaves the outcome `unknown`. The gateway checks for a positive receipt without repeating the action. [The tests](gateway.test.mjs) count submissions separately from accepted messages, so receiver deduplication cannot hide a second call.

## Scope and limits

`inspect()` returns the state and a copy of the audit trail. Each entry contains only time, event, state, and revision. The live review still contains the recipient and body in memory.

This is a single-process, in-memory prototype with a fake receiver. Its interfaces provide no authentication or process isolation. A restart loses the review, claim, receipts, and audit trail. It does not send real email or connect to a live agent.
