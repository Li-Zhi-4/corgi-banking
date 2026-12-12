# Sandbox spike results (block B1)

**Run:** Sat 12 Dec 2026, 18:41–18:47 UTC (13:41–13:47 ET), by `pnpm spike` ([scripts/spike.ts](../scripts/spike.ts)).
**SDKs:** `increase` 0.609.0, `plaid` 52.1.0.
**Sandbox account:** `sandbox_account_rcwqe7o9ezrnzt6yt6bn`, card ending 2762.
**Fixtures:** `fixtures/increase/NN-<step>-<object>.json`, `fixtures/increase/events.json` and `fixtures/plaid/`. Account numbers are masked to their last 4 digits, and Plaid tokens and the `created_by.api_key` blocks are stripped.
**Clock skew:** none. Our clock matched Increase's `Date` header to the second, so the timestamps below compare directly.

This document reports what the sandbox actually did. Where it contradicts `docs/PLAN.md`, section 5 proposes changes. **PLAN.md has not been edited.**

## Balances after each step

Increase's own balance endpoint, called about 2 s after each step:

| Step | What happened | Current | Available | PLAN §B expects |
|---|---|---|---|---|
| 0 | Account, account number and card created | 0.00 | 0.00 | 0.00 / 0.00 ✓ |
| a | Inbound ACH $500, before `resolve_at` | 0.00 | 0.00 | — |
| a | Inbound ACH accepted | 500.00 | 500.00 | 500.00 / 500.00 ✓ |
| b | Authorize $80 | 500.00 | 420.00 | 500.00 / 420.00 ✓ |
| c | Settle $65 against the $80 authorization | 435.00 | **420.00** | 435.00 / 435.00 ✗ |
| d | Refund the $65 settlement | 500.00 | **485.00** | 500.00 / 500.00 ✗ |
| d2 | *(added probe)* Reverse the $15 left on the authorization | 500.00 | 500.00 | — |
| e | Authorize $40 then reverse it; authorize $30 then expire it | 500.00 | 500.00 | — |
| f | Authorize $50, settle $60 | 440.00 | 440.00 | — |
| g | Plaid link and External Account (no money moves) | 440.00 | 440.00 | — |
| h | Outbound ACH $120 created | 440.00 | 320.00 | — |
| h | Submitted | 440.00 | 320.00 | — |
| h | Settled | 320.00 | 320.00 | — |
| i | $10 probe transfer, left in `pending_submission` (see Q6) | 320.00 | 310.00 | — |
| i | $50 submitted | 320.00 | 260.00 | — |
| i | $50 returned before settlement | 320.00 | 310.00 | — |
| i | $25 settled | 295.00 | 285.00 | — |
| i | $25 returned after settlement | 320.00 | 310.00 | — |
| j | Repeat the $120 create with the same Idempotency-Key | 320.00 | 310.00 | — |

The final $10 gap between current and available is the probe transfer from step i. Its hold stays because a transfer can't be returned before it's submitted.

---

## 1. The 9 questions from PLAN §0

### Q1. Transaction `source.category` strings
All three match what the plan expected:

| Movement | Category | Sign | Fixture |
|---|---|---|---|
| Inbound ACH credit | `inbound_ach_transfer` | + | `11-a-transactions-after-resolve.json` |
| Outbound ACH posting | `ach_transfer_intention` | − | `59-h-transactions-after-settle.json` |
| Outbound ACH return | `ach_transfer_return` | + | `70-i-transactions-after-5000-return.json`, `76-i-transactions-after-2500-return.json` |

### Q2. Settling $65 against an $80 authorization ✗ contradicts the plan
**The Pending Transaction does not complete.** Increase updates it in place: it stays `status: pending`, with `amount` and `held_amount` both moving from −8000 to **−1500** (`18-c-pending_transaction-after-settle.json`). Available stays at $420 rather than returning to $435 (`21-c-balance.json`).

The −$15 stays held until one of two things happens:
- **The merchant reverses the remainder.** Step d2 called `/simulations/card_reversals` with no amount. The Pending Transaction became `complete` with `held_amount` 0, and the balance returned to $500 / $500 (`31-d2-pending_transaction-after.json`, `32-d2-balance.json`).
- **The authorization expires**, at `expires_at` 2026-12-17T23:59:59Z (see Q5).

Settling the full amount or more does complete the Pending Transaction (step f, `44-f-pending_transaction-after-settle.json`).

### Q3. The refund simulation ✗ partly contradicts the plan
- **It creates a Transaction directly:** a `card_refund` for +6500 (`22-d-card_refund-response.json`). No positive Pending Transaction appeared at any point (`23-d-pending_transactions-after-refund.json`). The plan's "positive pending first" variant did not occur.
- **Its `card_payment_id` points to a new card payment.** `sandbox_card_payment_daqw…` contains a single `card_refund` element (`25-d-card_payment-refund.json`).
- **Increase records no link to the original.** The original card payment's `state.refunded_amount` stays 0 (`26-d-card_payment-original.json`), and `card_refund.transaction_id` is the refund's own Transaction ID. The only reliable link is the one we record ourselves: the `transaction_id` we passed to the simulation (`simulation_intents`).

### Q4. Inbound ACH with `resolve_at`
- **While pending:** the transfer is `status: pending`, with `automatically_resolves_at` set to our `resolve_at` (`05-a-inbound_ach_transfer-created.json`). Increase creates **no Pending Transaction** and **no Transaction** during this time (`06-…`, `07-…`), and the balance is 0 / 0 (`08-a-balance.json`).
- **On resolution:** it was accepted on its own at 18:44:05, **about 41 s after** `resolve_at` (18:43:24). `acceptance.accepted_at` and `acceptance.transaction_id` were set (`09-a-inbound_ach_transfer-resolved.json`), and a +50000 `inbound_ach_transfer` Transaction was created at the same moment (`11-…`).
- **No funds hold:** no `inbound_funds_hold` appeared.

### Q5. The sign of `held_amount`, and the expiry field
- **Sign:** `held_amount` is negative and equals `amount` (−8000) while the authorization is pending (`14-b-pending_transaction.json`).
- **Expiry field:** `source.card_authorization.expires_at` = `2026-12-17T23:59:59Z`. That's about 5 days after the authorization, not the 7 days the plan assumed.
- **⚠ After completion, `amount` keeps its last value but `held_amount` drops to 0.** Fixtures `31-d2-…` (−1500), `35-e-…` (−4000), `40-e-…` (−3000) and `44-f-…` (−5000) all show this. Hold convergence must target `held_amount`; reading `amount` would leave phantom holds. PLAN §D already says `held_amount`, but it's an easy bug to write.

### Q6. Outbound ACH returns
- **`/return` needs `/submit` first.** On a `pending_submission` transfer it fails with 409 `invalid_operation_error`: "You may only perform this simulation on an ACH Transfer with status: submitted" (`62-i-ach_transfer-1000-return-without-submit-error.json`).
- **`/return` does not need `/settle`.**
- **Returned before settlement:**
  - The status becomes `returned`.
  - Increase completes the hold and posts **two Transactions at the same instant**: −5000 `ach_transfer_intention` and +5000 `ach_transfer_return`.
  - Fixtures: `68-…`, `69-…`, `70-…`.
  - The plan guessed "a hold release only"; it's actually a release plus a pair of postings that cancel out.
- **Returned after settlement:** a +2500 `ach_transfer_return` (`75-…`, `76-…`).
- **Reason fields:** `return.return_reason_code` = `insufficient_fund` and `return.raw_return_reason_code` = `R01`.
- **A settled transfer keeps `status: submitted`**, with `settlement.settled_at` set (`57-h-ach_transfer-after-settle.json`). This matches PLAN §D4 ("`submitted` + settlement present").

### Q7. Does Increase accept Plaid's sandbox numbers?
**Yes.**
- Plaid's `ins_109508` "Plaid Checking ••0000" has routing number `011401533` (`fixtures/plaid/49-g-plaid-auth_get.json`).
- Increase accepted it as an External Account, which came back `active` and `unverified` (`50-g-external_account.json`).
- The fallback routing number `101050001` was not needed.

### Q8. The SDK's webhook verification helper
`client.events.unwrap(rawBody, { headers, key })` works on the raw body string. It is backed by `standardwebhooks` and does the following:
- prefixes the key as `whsec_` + base64 of the raw secret;
- compares signatures in constant time;
- accepts timestamps within ±300 s;
- accepts any of several space-separated `v1,` signatures.

We use it in `src/lib/increase/verify.ts`, and 12 tests pass (`tests/increase-verify.test.ts`). Our own `node:crypto` signer produces signatures it accepts, which confirms that the HMAC key is the raw secret bytes.

**Still to confirm:** that Increase's real deliveries for this run passed verification in production. That needs the Vercel logs (see section 6).

### Q9. The balance endpoint ✗ partly contradicts the plan
**Path and response:** `GET /accounts/{id}/balance?at_time=` returns `{ type: "balance_lookup", account_id, current_balance, available_balance, loan }`.

**`at_time` is not a true historical snapshot of available balance.**
- At 18:44:14.748, between the authorization (18:44:12) and the settlement (18:44:16), it returned current **$500.00** (correct) and available **$485.00** (`81-k-balance-at_time-after-b.json`).
- The real available balance at that moment was $420, as fixture `16-b-balance.json`, taken live then, shows.
- Increase correctly treats the hold as pending at that time, but applies the hold's **latest** `amount` (−1500) rather than its amount at that time (−8000).

What this means:
- `current_balance` at a past time is reliable, because Transactions never change.
- `available_balance` at a past time is wrong for any hold whose amount has changed since. PLAN §D6 relies on it, so see section 5, item 6.

---

## 2. Categories observed

| Object | `source.category` | Sign | Steps |
|---|---|---|---|
| Transaction | `inbound_ach_transfer` | + | a |
| Transaction | `card_settlement` | − | c, f |
| Transaction | `card_refund` | + | d |
| Transaction | `ach_transfer_intention` | − | h, i |
| Transaction | `ach_transfer_return` | + | i |
| Pending Transaction | `card_authorization` | − | b, e, f |
| Pending Transaction | `ach_transfer_instruction` | − | h, i |

**Not observed:**
- `inbound_funds_hold`;
- any positive Pending Transaction;
- `card_decline` and Declined Transactions, since no authorization was declined;
- `inbound_ach_transfer_return_intention`.

## 3. Events observed

55 events (`fixtures/increase/events.json`). Each event's body has only `id`, `category`, `associated_object_type`, `associated_object_id`, `created_at` and `type`, as the plan expected.

| Count | Category | Points to |
|---|---|---|
| 1 | `account.created` | `account` |
| 1 | `account_number.created` | `account_number` |
| 1 | `card.created` | `card` |
| 1 | `external_account.created` | `external_account` |
| 1 | `inbound_ach_transfer.created` | `inbound_ach_transfer` |
| 1 | `inbound_ach_transfer.updated` | `inbound_ach_transfer` |
| 5 | `card_payment.created` | `card_payment` |
| 5 | `card_payment.updated` | `card_payment` |
| 8 | `pending_transaction.created` | `pending_transaction` |
| 8 | `pending_transaction.updated` | `pending_transaction` |
| 9 | `transaction.created` | `transaction` |
| 4 | `ach_transfer.created` | `ach_transfer` |
| 10 | `ach_transfer.updated` | `ach_transfer` |

No `group.heartbeat` arrived during the run.

## 4. Other things learned

- **Opening an account needs only a name.** Increase assigned the default program and entity on its own (`01-0-account.json`). That supports "Reset opens a new account" (PLAN open question 2), although one run can't tell us whether there's a limit.
- **ACH transfer creation:**
  - `company_name` and `individual_name` are required.
  - `statement_descriptor` is rejected as an unexpected parameter.
  - `amount` is positive for a credit (money leaving the account).
- **Idempotency:** repeating the $120 create with the same `Idempotency-Key` returned the original transfer, showing its current status (`submitted`). The account still had 4 ACH transfers before and after the repeat (`78-…`, `79-…`).
- **`created_by` on ACH transfers** includes an `api_key` block that describes the API key used. The fixtures strip it.
- **Leftover hold:** the $10 probe transfer stays in `pending_submission` with a −$10 hold on the spike account. It's harmless, and that account isn't used by the app.

---

## 5. Plan changes needed

**Status (12 Dec):** approved and applied to PLAN.md, with item 2 changed. The debrief keeps the brief's steps, and the drawer's "Settle" is a **final** settlement (settle, then reverse the unsettled remainder), so there is no separate "release" step. See DECISIONS.md.

1. **§D4 card settlement table, "Settled < authorized" row.**
   - Replace "Pending completes … release 80, posted −65. The $15 returns to available" with: "The Pending Transaction shrinks to the unsettled remainder (−15) and stays `pending`; Transaction −65 → hold Δ +65 (−80 → −15), posted −65. The remaining −15 is released by a merchant reversal of the remainder, or at `expires_at`."
   - The "Several partial settlements" row already describes this behaviour.
   - In the card authorization table, the `pending → settled` row applies only to settlements of the full amount or more.
2. **§B debrief script, owner flow step 5, and test T1.** Add a step: *Merchant releases the unused $15* (drawer: "Release remaining hold", which calls `/simulations/card_reversals` on the original card payment).
   - New sequence: (500, 500) → (500, 420) → **(435, 420)** → **(435, 435) after release** → (435, 435) after both duplicates → (500, 500) after the refund.
   - Talking point: "Increase keeps the unsettled $15 held until the merchant releases it or the authorization expires, and our available balance follows it."
   - The "How did the app get $435?" breakdown becomes: −80 hold placed, +65 hold reduced at settlement, −65 settlement, +15 hold released.
   - *Alternative:* settle the full $80 and drop the "less than authorized" story. I recommend keeping it, because it shows convergence and a hold that changes over time.
3. **§B "Variant" note and §D4 refund table.** Remove the "positive Pending Transaction first" variant and the `refund_pending` row. Convergence still handles a positive Pending Transaction generically if one ever appears.
4. **§D4 refund linking.**
   - Increase provides **no** link: the refund lands on a new card payment, and the original's `state.refunded_amount` stays 0.
   - Linking order becomes: (1) `simulation_intents`, (2) the heuristic. Drop "network link".
   - Replace "the card payment's `state.refunded_amount` is the cross-check" with "the refund's own card payment's `state.refunded_amount`".
5. **§D4 outbound ACH table.**
   - "Returned" row: if returned before settlement, it's hold +X (release), posted −X (`ach_transfer_intention`) and posted +X (`ach_transfer_return`), all at the same instant, netting to 0.
   - `/return` requires `submitted`.
   - "Completed" means `status: submitted` with `settlement.settled_at` set, which is now confirmed.
   - Return reason: `return.return_reason_code` and `return.raw_return_reason_code`.
6. **§D6 reconciliation balance check, and the §D3 invariant.**
   - Compare `ledger_balance(cutoff)` with Increase's `current_balance` at `at_time=cutoff`. This is reliable.
   - **Don't** compare available balance at a past cutoff. Instead:
     - for each pending transaction, compare its current `held_amount` with our current hold (this is already `amount_mismatch` / `status_mismatch` per item);
     - compare our `available` now with Increase's `available_balance` now (no `at_time`), applying the existing in-flight rule.
   - Change the invariant "`available == bank available_balance` at the cutoff" to "… now".
7. **§D4 inbound ACH and §E1.**
   - "Pending incoming" comes from the inbound ACH transfer object; there is no Pending Transaction.
   - The expected availability time is `automatically_resolves_at`.
   - The journal's `effective_at` is `acceptance.accepted_at`.
   - Note that the sandbox accepts about 40 s after `resolve_at`.
8. **§D2 mapping table.** Remove "(verify name)" from `ach_transfer_intention` and `ach_transfer_return`. `inbound_ach_transfer_return_intention` remains unverified.
9. **§E2 and §D4 expiry.** The sandbox `expires_at` is about 5 days after the authorization, not 7. The UI should show `expires_at` rather than a computed date.
10. **§D5 ingestion routing (small addition).**
    - `card_payment.*` events arrive alongside the Pending Transaction and Transaction events. Mirror the card payment for the Card timeline, with no ledger effect. The Pending Transaction and Transaction events stay the source of money movement.
    - `account.*`, `account_number.*`, `card.*` and `external_account.*` events: mirror or skip, with no ledger effect.

## 6. Still open

- **Production webhook deliveries.** The spike's 55 events should appear in the Vercel logs as `increase_webhook_verified` lines from about 18:41 UTC, with no `increase_webhook_rejected` lines. This needs someone with access to the Vercel logs to check.
- **Behaviour no step exercised:** Declined Transactions, `inbound_funds_hold`, and an inbound ACH return. None appeared in this run.
