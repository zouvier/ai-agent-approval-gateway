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

Run the full test suite from the repository root. It also runs the demo and compares the output with the transcript above.

```sh
node --test
```

## How approval works

Each [gateway](gateway.mjs) handles one action. The host gives the agent the drafting interface and keeps review, hold, and dispatch separate.

| Step | Effect |
| --- | --- |
| `agent.draft(recipient, body)` | Requires a nonblank recipient string and a string body. Each valid draft opens a new revision and clears prior approval. |
| `owner.review()` | Returns a frozen snapshot of the recipient, body, and revision, or `null` before drafting. |
| `owner.approve(review)` | Requires the current snapshot from this gateway. Copies, stale reviews, and reviews from another gateway return `false`. Approving twice records one decision. |
| `owner.stop()` | Before claim, moves an existing draft to `blocked` and invalidates outstanding reviews. |
| `detector.hold()` | Moves a `draft` or `approved` action to `held` and invalidates outstanding reviews. |
| `dispatcher.send()` | Only an `approved` action can enter `in_flight`. Other calls return the current state without submitting. |

**After a stop or hold**, review the new revision and pass that same object to `owner.approve()` to authorize dispatch. A revision tracks a review round, so it also advances when the text stays the same. Object identity binds the review inside this process. Serializing and reconstructing it loses that identity.

**After claim**, the gateway has already committed to one submission. It enters `in_flight` before awaiting the receiver. A later stop records `stop_after_claim` and cannot recall the submission. Edits, holds, and approvals can no longer change it.

## What if the reply is lost?

A failed call can look the same whether the receiver recorded the message or never saw it. The gateway records `unknown` if submission throws or returns no matching acceptance receipt. Calling `send()` again never resubmits that action.

| Fake receiver mode | What the receiver records | `send()` | `dispatcher.reconcile()` |
| --- | --- | --- | --- |
| `accept` (default) | One message, acknowledgment returned | `accepted` | `accepted` without a lookup |
| `lostAck` | One message, acknowledgment lost | `unknown` | `accepted` after finding the receipt |
| `drop` | Nothing, no acknowledgment | `unknown` | `unknown` because no receipt exists |

`reconcile()` only looks up the original submission ID. Concurrent checks share one lookup. The gateway accepts a receipt from either step only if its `submissionId` matches and its `status` is `accepted`. A missing or mismatched receipt, a pending status, or a lookup error leaves the outcome `unknown`. A later check can still resolve it.

[The tests](gateway.test.mjs) count calls separately from accepted messages so receiver deduplication cannot hide a second submission.

## Scope and limits

- One gateway handles one action in one Node.js process. A restart loses its state, receipts, and audit trail. Separate instances do not coordinate.
- The host and fake receiver are trusted. The role interfaces provide no authentication or process isolation. Receipt checks match fields within this simulation. They do not prove delivery to a person.
- The fake receiver simulates missing replies by throwing. There is no timeout scheduler. A submission promise that never settles stays `in_flight`.
- `inspect()` returns the state and a copy of the audit trail. Each entry contains only time, event, state, and revision. The live review still holds the recipient and body in memory.

This is a defensive demonstration with synthetic data. It sends no real email and connects to no live agent.
