# Key decisions

The decisions that shaped Corgi Banking, oldest first. Times are Toronto time (EST), December 2026. For the context, alternatives and trade-offs behind each one, see the [Full Decision Log](FULL-DECISION-LOG.md). Real sandbox behaviour is recorded in [SPIKE.md](../SPIKE.md).

## Money and the ledger

| When | Decision | Why |
|---|---|---|
| 12 Dec 11:30 | **Business banking track**, with two roles: a business owner and an ops reviewer. | It puts the focus on getting money right: holds, idempotency and reconciliation. |
| 12 Dec 11:30 | **Increase is the source of truth.** A webhook is only a doorbell: we fetch the current object from Increase and bring our books in line with it. We never compute amounts from event content. | Processing doesn't depend on event order and is safe to replay. |
| 12 Dec 11:30 | **Double-entry, append-only ledger in integer cents.** Every journal sums to zero, and nothing is ever edited or deleted. A mistake is fixed with a new correcting journal. | The zero-sum rule catches posting bugs at once, and the history can always be audited. |
| 12 Dec 11:30 | **Balances are calculated, never stored.** Each figure is a sum over ledger lines. | The calculation is itself the "how was this calculated?" view. |
| 12 Dec 11:30 | **Available funds follow Increase.** A deposit is available when the bank accepts it, and holds come only from the bank's pending transactions. | Our available balance always equals the bank's. |
| 12 Dec 11:30 | **"The merchant reverses the settled charge" means a refund.** A refund is a new +$65 transaction linked to the original charge, which is never changed. Disputes are out of scope. | It matches the money flow in the brief. |
| 12 Dec 11:30 | **Real timestamps only.** Each entry records when the money moved (`effective_at`) and when we recorded it (`recorded_at`). | Fake dates on money records would be a red flag. |

## Integrations and the sandbox

| When | Decision | Why |
|---|---|---|
| 12 Dec 11:30 | **Plaid is the second sandbox.** The owner links their bank with Plaid Link, and that account becomes the payee for outgoing ACH transfers. | It is part of the core money-out workflow, not decoration. |
| 12 Dec 11:30 | **Webhooks are processed as they arrive, with a poller as backup.** Ops can also Retry an event and Re-sync from Increase. | Increase's sandbox doesn't retry webhooks, so we recover missed events ourselves. |
| 12 Dec 11:30 | **Reset demo opens a fresh sandbox account** and archives the old one, which is never deleted. | Reviewers get a clean $500 start without breaking the append-only ledger. |
| 12 Dec 13:49 | **We tested against the real sandboxes before building.** The results are in SPIKE.md and outrank the plan. | Several behaviours differ from the docs, e.g. a $65 settlement of an $80 hold leaves $15 held. |
| 12 Dec 14:04 | **"Settle" in Sandbox controls is a final settlement:** it settles the amount, then releases the rest of the hold. | The brief's scenario then reads $500/$500 → $500/$420 → $435/$435 → $500/$500, and every figure comes from Increase. |
| 12 Dec 21:03 | **Any event updates the whole purchase or transfer** under one lock. | Events arrive in the same second in either order. This stops available being briefly overstated. |
| 13 Dec 03:45 | **Roles are checked on the server** for every page and action. Payments use idempotency keys and refuse more than the available balance. | The client is never trusted, and a double-click can't send twice. |

## Ops and checks

| When | Decision | Why |
|---|---|---|
| 13 Dec 11:15 | **Simulated faults:** "lose an incoming ACH's webhooks" and "post the next settlement $9 off". Both are clearly labelled in Sandbox controls. | Reconciliation can be shown catching real mistakes. |
| 13 Dec 11:35 | **Reconciliation compares every item and both balances with Increase.** Anything too recent to judge is set aside, not flagged. Each mismatch opens a case. | A late webhook isn't reported as an error. |
| 13 Dec 11:35 | **Corrections need two people.** One ops reviewer proposes; a different one must approve before the journal posts. | Hand-changing a customer's books is exactly what needs a second pair of eyes. |
| 13 Dec 15:55 | **Corgi's colours on a Mercury-style layout** for both roles: collapsible sidebar, 64px top bar, and a 400px side sheet that pushes the content over. | It looks like part of Corgi's product suite. |
| 13 Dec 22:25 | **Ops pages in plain English.** Each case page says what's wrong and the right fix. Reconciliation runs are never changed afterwards; they show "resolved since". | Ops can act without decoding raw IDs, and each run remains an honest audit record. |
| 14 Dec 00:43 | **A fresh AI audited the live site before the demo.** We fixed its six must-fix findings and five of its should-fix findings, then rechecked them. | It was a final outside check that every number on screen can be explained. |
