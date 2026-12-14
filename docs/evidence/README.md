# Sandbox evidence

Proof that Corgi Banking runs against the real **Increase** and **Plaid** sandboxes. Both integrations are live (sandbox mode); what we simulate is the outside world (a merchant, the ACH network, someone sending money), and those simulations are themselves real calls to the Increase sandbox.

Account numbers are masked to the last 4 digits, and no keys or tokens appear in any file.

## Event log from the walkthrough video

**[demo-events.csv](demo-events.csv):** every Increase event our app received for the demo account while the [walkthrough video](https://vimeo.com/1255135362) was recorded (14 Dec 2026, 10:50–10:58 UTC), exported from Ops → Events. One row per delivery.

| Column | Meaning |
|---|---|
| `source` | `increase_push` is Increase's webhook; `poller` is our backup poller; `ops_replay` is a replay from Sandbox controls. |
| `signature_valid` | Whether the webhook's signature verified. |
| `outcome` | `applied` (it changed our books), `duplicate_ignored` (we'd already processed it) or `skipped` (it moves no money). |
| `journal_ids` | The ledger journals it posted. |

What to notice:
- Most events arrive twice, by webhook and then by our poller. The second copy is always `duplicate_ignored`.
- The settlement the video replays (`sandbox_event_001m9t2xf30f34sj0pweapyh71w`, `ops_replay`) is also `duplicate_ignored`: nothing was charged twice.
- Creating the account, card and external account is `skipped`, because it moves no money.

## Scripted runs against the real sandboxes

- **[b2-sandbox-run.json](b2-sandbox-run.json)** (12 Dec): the brief's card scenario against the Increase sandbox and our Supabase database. For each step it records the expected figures, ours and the bank's: $500 deposit pending then accepted, $80 hold, $65 settlement, the rest of the hold released, duplicates, refund. All 8 steps and 14 checks pass, including replayed and forged duplicates posting nothing.
- **[ops-run.json](ops-run.json)** (13 Dec): the ops flow against the Increase sandbox. It resets the demo, replays and forges duplicates, injects both faults, runs reconciliation (1 item missing, 1 mismatched), re-syncs the missing one, has reviewer A propose a correction that A can't approve and B does, then reruns reconciliation: all matched. All 8 steps and 36 checks pass, with the audit trail.

## Screenshots

From the Increase sandbox dashboard:

- **[The webhook endpoint](screenshots/increase-webhook-endpoint.png):** Increase sends every event category (except real-time decisions) to `https://corgi-banking.vercel.app/api/webhooks/increase`, active since 12 Dec.
- **[Events](screenshots/increase-events.png):** the events Increase sent during the video. Its event IDs are the same ones in [demo-events.csv](demo-events.csv), so each can be matched to how our app handled it. Times are Toronto time (5:52 AM EST is 10:52 UTC).
- **One event, the settlement the video replays:**
  - **[Its delivery](screenshots/increase-event-delivery.png):** Increase POSTed it, signed, to our webhook, and our app answered `200` with `{"ok": true, "outcome": "applied"}` in 6.3 seconds, inside Increase's 10-second limit. The signatures shown belong to this one delivery and don't reveal the signing secret.
  - **[Its body](screenshots/increase-event-body.png):** the whole webhook is IDs and a category, with no amount. Our app fetches the transaction from Increase to learn the amount (see the API logs).
- **[API logs](screenshots/increase-api-logs.png):** our app's calls to Increase, all `200 OK`: fetching the transaction an event points to, listing transactions and holds for reconciliation, and reading the account's balance to compare with our books.
- **[Transactions](screenshots/increase-transactions.png):** the bank's own record. The completed rows from 5:50 to 5:57 AM on 14 Dec are the video's run: ACME PAYROLL +$500, BLUE BOTTLE COFFEE −$65 and its +$65 refund, the −$50 ACH transfer, and TEST ROASTERY −$20. (In the video our books first recorded that last charge as −$11, a simulated fault, until a correction brought them to Increase's −$20.) Older rows are earlier rehearsals, the second demo customer (Pembroke Bakery) and the pre-build spike (Spike Co).
- **[Transfers](screenshots/increase-transfers.png):** outgoing ACH transfers, including the video's $50 at 5:54 AM. Increase leaves a settled transfer's status at "Submitted"; the settlement itself is the completed −$50 transaction above. "Returned" rows are tests of ACH returns.
- **[External accounts](screenshots/increase-external-accounts.png):** where the two integrations meet. Each "Plaid Checking 0000" is an account the owner linked with Plaid, created in Increase as the payee for their transfers. Maple Roasters and Ginger Star were added by account number instead.

From the Plaid sandbox dashboard (Observe → Logs, times in EST):

- **[API logs](screenshots/plaid-logs.png):** the owner linking their bank in the video, all successful: `/link/token/create` at 5:53:57 AM, Link `onSuccess` at 5:54:31, then `/item/public_token/exchange` and `/auth/get` at 5:54:35. Older rows are earlier rehearsals.
- **[The `/auth/get` call](screenshots/plaid-auth-get.png):** `200 OK` in 191 ms from our server. This is the call that returns the account and routing numbers.

Following the two integrations together: one second after `/auth/get`, Increase created the External Account for it (`external_account.created` at 10:54:36 UTC in [demo-events.csv](demo-events.csv)), and 20 seconds later the owner's $50 ACH transfer to that account was created (`ach_transfer.created` at 10:54:56 UTC).
