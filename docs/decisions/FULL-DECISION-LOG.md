# Full decision log

Every decision behind Corgi Banking, oldest first. Each entry gives the context, the decision, the alternatives we considered and the trade-off. For the short version, see [DECISIONS.md](DECISIONS.md).

- **Times** are Toronto time (EST), 12–14 December 2026.
- **Up to 13 Dec 15:55,** entries were logged as we made them. Later entries are dated by the commit that shipped them.
- **Nothing is rewritten.** When a later decision changes an earlier one, the later entry says so.
- **Real sandbox behaviour** is recorded in [SPIKE.md](../SPIKE.md). The build plan itself is a private working document; every decision from it is recorded here.

## Contents

1. [The plan (12 Dec, morning)](#1-the-plan)
2. [Setup and the sandbox spike (12 Dec)](#2-setup-and-the-sandbox-spike)
3. [The ledger core (12 Dec)](#3-the-ledger-core)
4. [Owner app and Sandbox controls (12 Dec)](#4-owner-app-and-sandbox-controls)
5. [Sign-in, Plaid and outgoing ACH (13 Dec, night)](#5-sign-in-plaid-and-outgoing-ach)
6. [The ops platform (13 Dec)](#6-the-ops-platform)
7. [The Corgi design (13 Dec)](#7-the-corgi-design)
8. [Making both apps readable (13 Dec, evening)](#8-making-both-apps-readable)
9. [Final audit and the demo (14 Dec)](#9-final-audit-and-the-demo)
10. [Known limitations](#10-known-limitations)

---

## 1. The plan

These decisions were made in the build plan, at about 11:30 on Saturday 12 December.

### 12 Dec 11:30 — Track: business banking platform
**Context.** The work trial offers several tracks.
**Decision.** Build the business banking platform, with two roles: a business **owner** and an **ops** reviewer.
**Alternatives.** The trial's other tracks.
**Trade-off.** The work centres on getting money right (ledger, holds, idempotency, reconciliation) rather than on a wide range of product features.

### 12 Dec 11:30 — Stack
**Decision.**
- Next.js App Router with TypeScript, hosted on Vercel.
- Tailwind and shadcn/ui.
- Supabase for Postgres and sign-in, with Drizzle ORM over postgres.js.
- Vitest against a local Docker Postgres, so tests exercise the real database triggers and constraints.

**Trade-off.** One deployable app for both roles, with no separate backend. The database does the hard guarantees (triggers, unique keys, locks), so the tests need a real Postgres, not mocks.

### 12 Dec 11:30 — The bank is the system of record
**Context.** Increase holds the money and decides card authorizations. Our app needs balances the owner can trust.
**Decision.**
- Our ledger is an append-only copy of Increase's Transactions (posted money) and Pending Transactions (holds), plus ops corrections that a second ops person has approved.
- A webhook is only a doorbell. For every event we fetch the current object from Increase and bring our books in line with it. We never compute amounts from event content.
- We never apply a balance rule the bank doesn't apply.

**Alternatives.** Treating our ledger as the authority and pushing state to the bank. Trusting webhook payloads.
**Trade-off.** Processing doesn't depend on the order events arrive in, and any event is safe to replay. Each event costs one extra API call.

### 12 Dec 11:30 — Money rules
**Decision.**
- **Integer cents everywhere,** in `bigint` columns. Dollars appear only on screen. Amount inputs are parsed as text straight to cents, never through a float.
- **Append-only ledger.** Database triggers refuse any `UPDATE` or `DELETE` on journals and ledger lines. A mistake is fixed by posting a new journal that points at the one it corrects.
- **One way to write money.** Every journal goes through `postJournal()`, which checks the lines sum to zero, requires an idempotency key, and inserts with `ON CONFLICT DO NOTHING`.
- **One database transaction per event:** the event row, the locked copy of the Increase object and the journals commit together or not at all.
- **Signs are from the customer's point of view:** + means more money for the customer.

**Trade-off.** More discipline in the code. In return, a duplicate can't double-post, a crash can't leave half an event applied, and history can't be edited.

### 12 Dec 11:30 — Double-entry with seven accounts
**Context.** Increase already holds the "other side" of every movement, so a single-entry ledger would be defensible.
**Decision.** Double-entry, with seven accounts: `cust_posted`, `cust_holds`, `hold_contra`, `card_network`, `ach_network`, `adjustments` and `suspense`. Every journal sums to zero.
**Alternatives.** A single-entry customer ledger.
**Trade-off.** About 30 extra lines of code. In return, the zero-sum check catches posting bugs immediately, and the system accounts answer "where did the money go?".

### 12 Dec 11:30 — Balances are calculated, never stored
**Context.** The owner must be able to ask "how was this calculated?".
**Decision.** Every balance is a `SUM` over ledger lines, filtered by `effective_at` for "as of" views. There is no cached balance.
**Alternatives.** A stored running balance with optimistic locking.
**Trade-off.** One `SUM` per view, which is fine at this scale, and the calculation *is* the explanation. At real scale we'd add a cached running balance, rechecked nightly against the sum.

### 12 Dec 11:30 — Available funds follow Increase
**Context.** If our available balance differs from the bank's, the owner can't trust either.
**Decision.** An incoming ACH becomes available when Increase accepts it; until then it shows as "Pending incoming". Holds come only from Increase's negative Pending Transactions, including any hold Increase places on incoming funds. We have no availability policy of our own.
**Alternatives.** Our own hold period on deposits.
**Trade-off.** Our available always equals the bank's. We can't be more cautious than the bank.

### 12 Dec 11:30 — "The merchant reverses the settled charge" is a refund, not a dispute
**Context.** The brief's wording could mean a refund, an authorization reversal or a chargeback.
**Decision.** Treat it as a merchant refund: a new + transaction linked to the original charge, which is never changed. Authorization reversals (before settlement) are also supported. Disputes are out of scope.
**Alternatives.** Modelling disputes and chargebacks.
**Trade-off.** It matches the brief's money flow. Disputes would need an evidence workflow and different money states.

### 12 Dec 11:30 — The second integration is Plaid
**Context.** The trial asks for a second sandbox integration that supports the core workflow.
**Decision.** Plaid Link and Auth. Plaid's `/auth/get` returns the routing and account numbers, which become an Increase External Account: the payee for outgoing ACH. We don't use the Plaid-to-Increase processor token, because Increase's side of it isn't documented.
**Alternatives.**
- Stripe test mode. It can't reach an Increase sandbox card, so it would be decoration.
- Resend for email. Real, but only on the edge of the workflow.

**Trade-off.** Plaid's sandbox account numbers are fictional, so the money "arriving" at the payee is simulated. The spike checked that Increase accepts Plaid's sandbox routing number.

### 12 Dec 11:30 — Webhooks processed as they arrive, with a poller as backup
**Context.** Increase requires a 2xx response within 10 seconds, and sandbox webhooks are not retried.
**Decision.** Process each webhook inline: one object fetch plus one database transaction. Recovery comes from our events poller (`GET /events` from a stored watermark), and from ops Retry and Re-sync. Return 200 once the event is stored, even if applying it failed.
**Alternatives.** A queue or background worker.
**Trade-off.** Simpler, and well inside the deadline. A missed or failed event shows in the event log, and we recover it ourselves rather than relying on Increase.

### 12 Dec 11:30 — No time travel
**Context.** The brief's scenario implies days passing between authorization and settlement.
**Decision.** Store Increase's real timestamps (`effective_at`) and when we recorded the entry (`recorded_at`). Narrate the passage of time; never fake timestamps on money records.
**Alternatives.** Backdating or simulating clock time.
**Trade-off.** The demo's timestamps are minutes apart, not days. Faked dates on financial records would be a red flag.

### 12 Dec 11:30 — Reset opens a new sandbox account
**Context.** Reviewers will drive the demo themselves and need a clean start, but the ledger is append-only.
**Decision.** "Reset demo" archives the current business account and opens a fresh Increase account and card, funded with $500.
**Alternatives.** Deleting ledger rows.
**Trade-off.** History is never deleted. This depends on the sandbox allowing repeated account and card creation, which the spike confirmed.

### 12 Dec 11:30 — Sandbox only, and simulations are labelled
**Decision.**
- The Increase client refuses any base URL other than `https://sandbox.increase.com`.
- Anything that simulates the outside world (a merchant, the ACH network, a sender) lives in one **Sandbox controls** drawer and is labelled as simulated.
- Tests come before UI for the ledger, ingestion and reconciliation code.

**Trade-off.** It's always clear what's real sandbox behaviour and what we triggered, and a misconfigured key can't reach production money.

---

## 2. Setup and the sandbox spike

### 12 Dec 13:05 — Next.js 16 (`proxy.ts`) and Supabase's new keys
**Context.** Next.js 16 renamed `middleware.ts` to `proxy.ts`. Supabase is deprecating its `anon` and `service_role` keys.
**Decision.** Request interception lives in `src/proxy.ts`, which exports `proxy`; there is no `middleware.ts`. We use `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` in the browser and server rendering, and `SUPABASE_SECRET_KEY` on the server only.
**Alternatives.** Pinning Next 15. The legacy Supabase key names.
**Trade-off.** Some examples online still use the old names; ours follow the current ones.

### 12 Dec 13:18 — Cache Components off
**Context.** `create-next-app` 16.5 turns on `cacheComponents` by default. With it on, Next forbids the `runtime` export our webhook route needs, requires a `<Suspense>` boundary around anything that reads data or cookies, and keeps recently visited pages alive in the background.
**Decision.** Turn off `cacheComponents` and `partialPrefetching`. Pages render per request; route handlers declare `runtime = 'nodejs'` and `dynamic = 'force-dynamic'`.
**Alternatives.** Keep Cache Components and drop the `runtime` export.
**Trade-off.** We give up `'use cache'` and partial prerendering, which a live-balance money app doesn't want anyway. In return, a revisited page can't show a stale balance.

### 12 Dec 13:49 — Test against the real sandboxes before building
**Context.** Documentation doesn't always match sandbox behaviour, and the ledger design depends on the details.
**Decision.** A spike script ran the brief's scenario, plus card, ACH and Plaid variants, against the real Increase and Plaid sandboxes. It recorded real objects as test fixtures and answered nine questions:
1. The transaction categories are `inbound_ach_transfer`, `ach_transfer_intention` and `ach_transfer_return`, as expected.
2. A $65 settlement of an $80 authorization leaves the hold **pending at −$15**. It is not completed.
3. A refund is a transaction on a **new** card payment, with no link to the original.
4. An incoming ACH with a `resolve_at` time creates no Pending Transaction, and is accepted about 40 seconds after `resolve_at`.
5. `held_amount` is negative, expires at `card_authorization.expires_at` (about 5 days), and becomes 0 on completion while `amount` keeps its last value.
6. An ACH return requires the transfer to be `submitted`. A return before settlement posts an intention and a return together.
7. Increase accepts Plaid's sandbox routing number `011401533`.
8. The SDK's `events.unwrap` verifies the raw webhook body.
9. Balance lookups at a past time give a correct ledger balance but not a historical available balance.

**Alternatives.** Building from the documentation alone.
**Trade-off.** App code waited on the spike. It changed several parts of the plan (next entry), and SPIKE.md now outranks the plan on sandbox behaviour.

### 12 Dec 14:04 — Plan updated from the spike; "Settle" is a final settlement
**Context.** The brief says $500 available, an $80 hold, the merchant settles for $65, then reverses the settled charge. In the sandbox, a $65 settlement of an $80 authorization is a partial capture, and the $15 remainder stays held until a reversal or expiry (question 2).
**Decision.** Apply the spike's findings to the plan: partial-settlement states, refund linking through our own records, the ACH return-before-settlement postings, reconciliation comparing available balance *now*, incoming ACH with no hold, expiry at `expires_at`, and event routing.

The Sandbox drawer's **Settle** is a **final** settlement: it settles the amount, then reverses the unsettled remainder, as two real sandbox calls. The brief's scenario therefore reads **$500/$500 → $500/$420 → $435/$435 → $500/$500**, and every figure is Increase's own.
**Alternatives.**
- Leave the $15 held, and explain why available is $420 after the charge and $485 after the refund until it expires.
- Add a "merchant releases the unused $15" step, which the brief doesn't describe.
- Settle the full $80, which changes the brief's numbers.

**Trade-off.** The demo matches the usual real-world final capture without inventing a step. Partial captures are still handled correctly and are covered by tests.

### 12 Dec 14:24 — Converge every linked hold, and fetch holds under the lock
**Context.** Checking the fixtures before building the ledger turned up two gaps.
1. Only card settlements updated their hold alongside the transaction. An ACH transaction names only its transfer, and its hold is on the transfer. The transaction's event and the hold's event arrive in the same second, in either order; the spike recorded 20 such pairs.
2. Holds were fetched before the database transaction began. Holds have no version number, so a copy fetched before the lock could commit after a newer one and move a hold backwards. The final settle (settle, then release the rest about a second later) makes this likely: available would stick at $420 instead of $435.

**Decision.**
- Find the hold behind every transaction (card: `pending_transaction_id`; ACH: through the transfer).
- Lock the hold's row first, then fetch it from Increase *after* taking the lock.
- Never reopen a hold we've already marked complete.
- Update the transaction and its hold in one database transaction.
- Transactions are still fetched before the lock, since they never change.

**Alternatives.**
- Compare versions. Not possible: there's no version field.
- Re-sync holds after each drawer action. That only patches the demo, not real webhooks.
- Delay the release in the drawer. That hides the race instead of fixing it.

**Trade-off.** Each hold event makes one Increase call (about 100–300 ms) while holding a row lock. That's acceptable here and well inside the 10-second deadline.

---

## 3. The ledger core

### 12 Dec 14:58 — Ledger core implementation choices
**Context.** This step built the schema, `postJournal()`, category mapping, hold convergence, ingestion, the webhook route and the events poller. Some details weren't fixed by the plan.
**Decision.**
- **Schema details.**
  - Events record a `skip_reason`. Journals record how a refund was linked (`simulation_intent` or `heuristic`).
  - Every webhook delivery is stored, even a rejected one, with its outcome.
  - Reconciliation runs record their business account.
  - Only one open case can exist per type and Increase object (a partial unique index).
  - Statuses are text with CHECK constraints rather than Postgres enums.
- **First sight of an object.** If we don't yet have a copy of a changeable object (a hold, an ACH transfer), ingestion fetches it once before the transaction, only to learn which account it belongs to. The copy we act on is always the one fetched under the lock.
- **A hold already complete when we first see it** gets a placed and a released journal together (they net to zero), so its history stays visible.
- **Refund links.** First choice: our own record of the simulated refund, which names the charge it refunds. Fallback: the same merchant and description, with an amount no more than what's left unrefunded. The journal records which rule linked it.
- **`skipped` is final.** Events for accounts we don't track, or categories we don't handle, are recorded as skipped with no journals. A later delivery of the same event is a duplicate.
- **The webhook returns 200 when applying fails.** The failure is stored with its attempt count, and the poller retries it up to 5 times. The route returns 400 only for a bad signature or malformed body, and 500 only if it can't store the delivery.
- **Poller watermark.** We store the newest event time seen and list from it with a 120-second overlap. Increase's page cursor is tied to one query, so it can't carry over between runs.
- **An incoming ACH credit is dated** by its transaction's `created_at`, which equals its acceptance time.
- **Tests** each get a fresh database schema. A trigger counts attempted journal inserts, which shows *which* idempotency layer stopped a duplicate. The stale-copy race is forced deterministically with a database gate.

**Alternatives.** Postgres enums (changing them later needs migrations). Retrying skipped events (they're expected noise, not errors). Returning 500 on failure (the sandbox never retries, so the poller is the retry path anyway).
**Trade-off.**
- The first event for each changeable object costs one extra Increase call.
- Refund links depend on our own records; the fallback can pick the wrong charge if two match exactly.
- The 120-second overlap re-lists recent events each run. They're cheap and skipped as already known.

---

## 4. Owner app and Sandbox controls

### 12 Dec 19:08 — Owner pages and Sandbox controls
**Context.** This step built the Sandbox controls drawer and the owner pages (Overview, history, card, incoming funds, "How was this calculated?").
**Decision.**
- **Every owner page checks the role itself,** not just its layout, because client navigation can render a page without re-running the layout. The webhook route is excluded: its signature is its authentication.
- **Replay and Inject duplicate go through our real webhook route** over HTTP, signed with our webhook secret. A header labels the delivery `ops_replay` or `demo_forged`, and is read only after the signature verifies.
- **Where Replay posts** is fixed: the configured app URL, or Vercel's production domain, or localhost. Anything else is refused, so a spoofed host can't receive a signed body.
- **Final settle syncs between its two calls:** settle, wait until the charge is in our books, then release the rest of the hold. The breakdown then shows the hold going −$80 → −$15 → $0, rather than one +$80 release.
- **Every drawer action waits** (up to 6 checks, 1 second apart) until what it created is in our books and our ledger and available equal Increase's. While anything is pending incoming, the page checks every 5 seconds.
- **Open account is refused while an account is active;** Reset demo is the way to start again. Reset creates the new Increase account first, then archives the old one and records the new one in one transaction, then funds it with $500 from ACME PAYROLL.
- **History groups journals into movements:** a card purchase, a refund, an outgoing transfer, an incoming transfer.
- A local-only stand-in owner allowed development before sign-in existed. *(Replaced by real sign-in on 13 Dec 03:45.)*

**Alternatives.** Calling ingestion directly for Replay, which would skip the route, signature check and delivery record the demo is meant to show. Settling and releasing back to back, which merges the $15 release into one +$80 step.
**Trade-off.** Every drawer action takes a few seconds while it waits for Increase's events.

### 12 Dec 20:15 — Card reversals always send an explicit amount
**Context.** Testing found that a card reversal with no amount releases only up to the *original* authorization. After authorizing $40 and adding $10, a blank reversal released $40 and left $10 held, while the drawer said the hold was released.
**Decision.** Every reversal sends the hold's current `held_amount`, fetched fresh from Increase. The result message is worded from our books after the sync, not from what we asked for. The test double models the blank-amount behaviour, so a regression would be caught.
**Trade-off.** One extra Increase read per reversal.

### 12 Dec 21:03 — Any event updates the whole purchase or transfer
**Context.** When the hold's update was processed before the settlement's transaction, the hold shrank before the charge posted. For a moment available was overstated by $65 ($485 instead of $420). If the charge's event were lost, that would last until the next sync. The 14:24 rule only covered the other order.
**Decision.** Every money event is a doorbell for its **money unit**: the card payment (a refund is its own card payment), the outgoing ACH transfer, or the incoming ACH transfer. Whichever event arrives, we lock the unit, fetch it and all its holds under the lock, and in one database transaction bring every hold to its current amount and post every transaction the unit lists that we haven't posted yet.
**Alternatives.**
- A special rule per event order and object type.
- Updating the whole account on every event, which slows as history grows.
- Ordering events ourselves. They arrive in the same second, and either can be lost.

**Trade-off.** About 5–6 Increase calls per settlement instead of about 3, each 100–300 ms, far inside the deadline. One lock per unit is simpler than ordering several locks.

### 12 Dec 21:15 — Unit convergence details
**Decision.**
- **Lock order:** the unit's row, then fetch the unit, then lock its holds, then fetch each. Every event of a unit takes the unit's lock first, so this can't deadlock.
- **The event's own object is always included,** even if the unit's copy doesn't list it yet. This covers read lag, and transactions a unit doesn't list (an ACH rejection, an incoming return).
- **An object outside any unit is its own unit.**
- **Every fetched object must be on the unit's account,** or the event fails.
- **A hold change that covers both a settlement and the release of the rest** is dated at the later of the two, so the timeline reads "settled, then released".
- **The breakdown groups lines by the event that caused them,** and shows the running total after each step.

**Trade-off.** A card payment's own event can now place holds and post charges, so the breakdown's "caused by" names whichever event of the unit arrived first.

---

## 5. Sign-in, Plaid and outgoing ACH

### 13 Dec 03:45 — Sign-in, Plaid and outgoing ACH
**Context.** This step added Supabase sign-in with roles, Plaid Link to an Increase External Account, Send payment, and the drawer's ACH network actions.
**Decision.**
- **One sign-in path.** The local stand-in owner is removed. A user is a Supabase user (validated by Supabase, not read from the cookie) with a profile row naming their role. A signed-in user with the wrong role goes to their own home page.
- **`proxy.ts` is only a first gate.** It refreshes the session and redirects signed-out visitors. Every page and every server action checks the role again; a test reads each action's source to make sure it checks first.
- **Payment status comes from Increase,** updated in the same database transaction as the transfer's hold and postings.
- **Idempotency.** Each payment has a key, which Increase echoes on the transfer. A repeated key returns the original payment before any other check. A failed attempt can be retried with the same key, and Increase returns the original transfer if the first call actually succeeded.
- **Send refuses more than the available balance,** on the server.
- **ACH fields:** company name is the business name, individual name is the payee's name, entry description `PAYMENT`, and the memo goes in the addenda.
- **External Accounts are created idempotently** per Plaid account. Only the last four digits are stored; Increase holds the full number. The Plaid access token is stored in plain text (sandbox only) and is never returned, logged or audited.
- **The drawer's Submit, Settle and Return** are offered only when Increase allows them. Five return reasons are offered (R01, R02, R03, R04, R08).
- **Seed users:** an owner and two ops reviewers (A and B), created with confirmed emails. Their passwords are generated once into a git-ignored file.

**Alternatives.** Keeping the stand-in for local development (two auth paths, and signing out would silently sign you back in). Letting Increase decide on insufficient funds (the owner would see a payment that later fails).
**Trade-off.** Local development needs network access to Supabase, and every request through the proxy makes one Supabase call.

### 13 Dec 08:17 — No query pipelining through the Supabase pooler
**Context.** In production, `/app` hung after sign-in with a statement timeout on a simple lookup. Through Supabase's transaction pooler, postgres.js pipelining (several queries in flight on one connection) never returns.
**Decision.** The app's database client uses `prepare: false`, a pool of 3 and `max_pipeline: 1`. A test pins these options.
**Trade-off.** Slightly less throughput per connection. Pages that hung now load in under a second.

---

## 6. The ops platform

### 13 Dec 10:56 — Build ops in parallel packets on a shared foundation
**Context.** The ops side has seven pages and its own money logic (reconciliation, faults, corrections), with little time left.
**Decision.** First build a shared foundation: the ops shell and navigation, the role loader, the audit-log writer and the reconciliation vocabulary. Then build five independent packets in parallel (events and audit log; ledger explorer and balances; the reconciliation engine; faults and re-sync; cases and corrections), and a sixth to integrate them. Every change to money code was reviewed before merging.
**Trade-off.** Much faster, at the cost of an integration pass to fix the seams (13 Dec 13:56).

### 13 Dec 11:15 — Lost-webhook fault, "Right now" cutoff, correction dates
**Context.** Planning ops against the current code showed two demo steps wouldn't work as written, and one detail of corrections wasn't specified.
**Decision.**
- **Lose a whole transfer's webhooks, not one.** Because any event updates the whole unit, dropping one webhook loses nothing. So the fault, which ops arms, catches the next *new* incoming ACH transfer, and every event for it is recorded as `dropped_by_demo` and not applied, however it arrives (push, poller, replay or forged duplicate). Only ops **Re-sync** posts it.
- **"Right now (demo)" cutoff.** Reconciliation keeps "2 minutes ago" as its recommended cutoff and also offers "right now", clearly labelled. The in-flight rule (an event under 10 minutes old that isn't finished counts as too recent) still protects real late webhooks.
- **Correction dates.** An approved correction is dated (`effective_at`) at the journal it corrects, and recorded (`recorded_at`) at approval.

**Alternatives.** Dropping a single webhook. Only the 2-minute cutoff (the live demo would need two 2-minute waits). Dating corrections at approval (a rerun with an earlier cutoff wouldn't see them and would still report the mismatch).
**Trade-off.** The fault check sits inside ingestion but does nothing unless ops arms it. Corrections follow value-date vs booking-date accounting: "as of" views show what was true, and `recorded_at` shows when we booked it.

### 13 Dec 11:35 — Reconciliation, faults and corrections
**Decision.**
- **Reconciliation lists every Increase transaction,** not only those before the cutoff; anything after the cutoff counts as too recent. Otherwise a transaction we'd already recorded after the cutoff would look like one the bank doesn't have.
- **A pending hold holding nothing counts as complete,** since that's what our books show for it.
- **The in-flight rule covers the whole money unit,** since any event updates the whole unit.
- **Cases clear themselves** when a later run finds the item matching, but only from `open`. A case someone is investigating stays with them. A balance-difference case opens only when every item matched.
- **A dropped event stays retryable,** so after a re-sync a replay of it applies and posts nothing new.
- **The $9 settlement fault** applies only to a charge larger than $9, so it never posts zero or a credit. It fires once, then turns itself off.
- **Re-sync dates** a hold it sees for the first time at the hold's creation, and a missed change at now (Increase gives no time for it).
- **A correction's account is fixed by its object:** a transaction is corrected on posted money, a hold on holds. Only cases with an Increase object can be corrected, and a hold correction can't leave a positive hold.
- **Maker-checker.** Approval needs an open case, and the person who proposed a correction can neither approve nor reject it.

**Alternatives.** Auto-rejecting a proposal when its case is resolved another way.
**Trade-off.** A hold released after the cutoff that we haven't recorded yet reads as "Status differs". With the "right now" cutoff this doesn't arise.

### 13 Dec 11:45 — Event log, audit log, ledger explorer, balances
**Decision.**
- The CSV export redirects anyone who isn't ops, as every ops page does, rather than returning 403.
- An event's page lists every journal it posted. Since an event updates its whole unit, a settlement's event usually lists both the charge and the hold change.
- "Retry all failed" handles up to 50 events per click, oldest first, with one audit row each.
- Ops links use Increase's event IDs everywhere.
- The balances "as of" time is converted to an exact time in the browser, which also shows the time zone. The comparison with the bank appears only for "now", since Increase can't give a past available balance.

### 13 Dec 13:56 — Integrating the ops packets
**Decision.**
- **Re-sync and Run now share one code path,** used by the buttons, the tests and a script that runs the whole ops flow against the real sandbox (`pnpm ops:run`).
- **Every Re-sync writes one audit row** with the journals it posted and the recheck result. A re-sync that finds nothing to post (as on the $9 mismatch) leaves the case open and tells ops to propose a correction.
- **The drawer stops waiting** once an armed fault on this account explains the gap.
- **Replay and Retry find an event by its own record,** so an event that failed before its object was ever recorded can still be retried.
- **Unknown transaction categories post to suspense and open one case,** of the same type reconciliation uses, so each is reported once.

---

## 7. The Corgi design

### 13 Dec 15:55 — Owner app restyled to the Corgi design
**Context.** The plan said plain shadcn with no custom design. We chose instead to match Corgi's product: Corgi's colours on a Mercury-style banking layout.
**Decision.**
- **The shell:** a collapsible left sidebar, a 64px top bar, and a 68px right rail that widens into a 400px sheet. The sheet pushes the content over rather than covering it.
- **Overview:** dashed full-width sections with diamond markers; a Send payment action that opens in the sheet; a debit-card visual whose number, expiry and CVC are fetched from Increase on click (never stored or logged; the PIN is never fetched); compact figure cards with an explanation tooltip and a "how was this calculated" link; and a ledger-balance graph (Today, 7D, 30D, 1Y).
- **Every transaction row opens its details in the sheet.**
- **One status colour scheme:** amber in progress, green done, blue refunded, grey nothing moved, red failed.
- **Sheets are driven by the URL,** so they can be linked and survive a reload.

**Alternatives.** Plain shadcn (works, but doesn't look like Corgi). A smooth balance curve, which would show balances that never existed, so the graph is drawn in steps.
**Trade-off.** The graph is hand-written SVG, so no chart library was added.

### 13 Dec 16:10 — Ops gets the same design
**Decision.** Owner and ops share one sidebar and shell. Ops page headers and sections use the same bands, status pills and timelines. The main action on each ops page (Run now, a case's fix, Approve) uses the orange accent button.
**Trade-off.** Both roles feel like one product, and every later restyle applies to both.

---

## 8. Making both apps readable

These decisions came from walking through each page as its user would.

### 13 Dec 18:46 — Owner pages named for what owners do
**Decision.**
- **History is now Transactions, and Payments is now Transfers.**
- Transaction rows name the payee and the account. A held ACH shows its amount. Money in tables uses a monospaced font so figures line up.
- A **card payments** table, and a card hold says what happens next.
- **Transfers has a Recipients tab.** A recipient can be added by account and routing number, which creates an Increase External Account without Plaid. Linking your own bank with Plaid stays the main path.
- Transfer details open in the side sheet; the separate details page is removed.

### 13 Dec 19:51 — Ops events in plain English
**Decision.**
- Each event reads as what happened and who it involved, e.g. "Hold placed · BLUE BOTTLE COFFEE", instead of a raw event type.
- IDs sit in one column with one-click copy.
- Delivery tags appear only for exceptions: dropped, duplicate, failed. A normal delivery shows nothing.
- **One "Sync from Increase" button** in the top bar replaces the others, and writes an audit row when ops uses it.

### 13 Dec 19:51 — A customer switcher for ops
**Context.** Ops reviews many businesses, not one.
**Decision.** A second demo customer (Pembroke Bakery) is seeded, and a customer switcher in the ops sidebar filters every ops page. Other customers are listed separately, so the owner sign-in keeps its own account and Reset demo leaves them alone. Customer columns are hidden when one customer is selected.

### 13 Dec 22:25 — Ops pages in plain English
**Decision.**
- **The sidebar groups ops pages** into *Activity* (Events, Ledger, Audit log) and *Checks* (Balances, Reconciliation, Discrepancies, Approvals).
- **Events** shows each event's effect on available money, a live "N new" bar, and is one shared table, reused on case pages.
- **Ledger** has plain journal titles, the recipient, one IDs column, and highlights entries recorded late.
- **Audit log** has search, filters, plain summaries and a details page.
- **Balances** leads with a verdict ("Matches the bank"), can freeze at a past time, and explains each figure in "how we know" panels.
- **Reconciliation** names items and results in plain English: Missing from our books, Not at the bank, Amount differs, Status differs, Too recent to judge. Run now is one line: "Check up to [2 minutes ago (recommended) / Right now (demo)] [Run now]", with the explanation in a tooltip.

**Trade-off.** More wording to keep accurate, which the final audit then checked against the figures.

### 13 Dec 22:25 — A case page that says what's wrong and what to do
**Context.** The first case page laid out the evidence but never said in words what was wrong or what to do about it.
**Decision.** Every case page has the same three parts:
1. **What's wrong,** one sentence at the top, e.g. "Increase has −$20.00 for this transaction, but our books have −$11.00: we recorded $9.00 less." Under it, a link to the fix at the bottom of the page.
2. **Evidence:** Increase's version and ours side by side, then the events table, then the run history.
3. **Resolve this case,** at the bottom. The left side shows only the fix that fits: **Re-sync from Increase** for something we missed, or a **correction** form pre-filled with the gap for something we recorded wrong. Less likely fixes are collapsed. The right side has the status, **Assign to me**, and **Close without a fix** with a required note. A closed case says how it was resolved and by whom.

**Alternatives.**
- Fix first, evidence below. Rejected: a pre-filled correction above the evidence invites clicking without checking.
- Evidence in the main column with the fix in a sticky side panel. Rejected so every case has the same simple layout.

**Trade-off.** Reviewers scroll past the evidence to reach the fix, which is the point.

### 13 Dec 22:25 — Corrections fix the record, not the cause
**Context.** If our books are wrong, the code that wrote them may be wrong too.
**Decision.** A correction repairs the customer's books now, with two people signing off. It doesn't fix the cause: a code fix stops new mistakes but can't repair entries already written, because the ledger is never rewritten. A real bank does both. In the demo the cause is a simulated fault that fires once, so only the correction is needed.

### 13 Dec 22:25 — Approvals in a sheet, with one decision
**Decision.**
- **The Approvals table** shows what's being corrected, the problem, the amount, who proposed it and when, and a status: "Needs your decision" for others, "Waiting for another reviewer" for the proposer.
- **Review opens a sheet** showing what the correction changes: Increase's amount, ours, the correction, and **ours after**, with a ✓ if that matches Increase or a red ≠ if it doesn't.
- **One decision:** Approve or Reject as two choices, one "Why" box (required to reject) and one button.

**Alternatives.** Separate Approve and Reject forms, each with its own note.
**Trade-off.** The server still checks every decision, including that the reviewer isn't the proposer.

### 13 Dec 22:25 — Reconciliation runs are never changed afterwards
**Context.** Once a run's cases were fixed, the run still looked broken.
**Decision.** A run is a snapshot of what it found at its cutoff, and is never edited. Instead, a run whose cases are all closed shows a grey **"2 found · resolved since"**, and each problem row links to its case with how it was resolved. Running reconciliation again is what proves the fix.
**Alternatives.** Marking the run itself resolved, which would erase the evidence that a problem existed and was caught.

---

## 9. Final audit and the demo

### 14 Dec 00:43 — A final audit by a fresh reviewer
**Context.** Before recording the demo, we wanted an outside check that the workflows make sense and that every number on screen can be explained.
**Decision.** A fresh AI with no history of the build reset the demo and used the live site as both roles, running every scenario: the brief's card scenario, duplicates, card variants, incoming and outgoing ACH (settled and returned), Plaid, both faults, re-sync, corrections approved and rejected, both reconciliation cutoffs, and access checks between roles. It reported findings as must-fix, should-fix and nice-to-have.

**What it found.** Every balance matched Increase at every step, and the duplicate and fault tests behaved correctly. The issues were wording, labels, layout and a few real bugs.

**What we fixed (all six must-fixes and five should-fixes):**
- **Reset demo** always names the account Corgi Coffee Co.
- **ACH Submit and Settle act on Increase's live status.** Increase can submit a transfer by itself, which made Submit fail with a raw error; Settle now submits first when needed.
- **Figure explanations match the figures:** available is the ledger balance less holds, and holds include outgoing transfers as well as card purchases.
- **The "duplicate" tag** marks only a replay or a repeated push from Increase, so the demo's replay stands out. The poller catching an event the webhook already delivered just adds to the delivery count.
- **Tables scroll instead of clipping** at recording width, and repeated Customer columns are hidden.
- **The purchase sheet ends with the linked refund,** and each step states its own amount so the steps add up.
- **The Incoming page** uses plain labels and shows no impossible times.
- **Reviewer safeguards:** a warning when a proposed correction isn't the gap; no default choice when a correction wouldn't make the books match; honest wording for explained cases.
- **Runs explain balance gaps from too-recent items** instead of promising a case that never opens.

**What we deferred, and why:** these weren't on the demo's path, and changing read models just before recording carried more risk than benefit.
- Balances points ops to Sync even when open cases explain the gap.
- A frozen Balances view shows today's pending incoming.
- Event titles use the object's latest status, so a submission event can read "Transfer returned".
- A returned transfer reads differently on two owner pages.
- The owner's "how it adds up" page is an engineering view.

**The recheck.** The same reviewer retested every fix and reran the card scenario, which matched its earlier figures exactly. Verdict: ready to record.

### 14 Dec 01:11 — Explain the wait when sending a transfer
**Context.** The recheck found Send waits about 25 seconds on "Sending…".
**Decision.** Keep the wait: the sheet closes only once Increase has placed the hold, so available is right the moment it closes. Add a line saying what's happening: "Sent to Increase. Waiting for it to place the hold, which can take up to 30 seconds…". The Events table's notes also wrap so it fits at 1440px.
**Alternatives.** Closing immediately, which would briefly show an available balance that's too high.

### 14 Dec — The walkthrough video
**Decision.** An unnarrated recording of the live site, under 5 minutes, shared as a Vimeo link. It follows the demo script: the brief's card scenario, a replayed duplicate, a Plaid-linked transfer, the ops checks, and a $9 fault fixed with a correction proposed by one reviewer and approved by another.

---

## 10. Known limitations

- **Sandbox only.** Plaid's account numbers are fictional, so money arriving at the payee is simulated.
- **The Plaid access token is stored in plain text.** Acceptable for a sandbox; production would encrypt it.
- **Refund linking** relies on our own record of the simulated refund, with a fallback that can pick the wrong charge if two match exactly.
- **No past available balance from Increase,** so the bank comparison on Balances is only shown for "now".
- **Expired holds read "Released",** because Increase's data doesn't distinguish an expiry from a cancel.
- **The Incoming page doesn't refresh by itself.**
- **Webhook processing time.** In the video, one settlement webhook took 6.3 seconds to answer, inside Increase's 10-second limit but without much room. Each event fetches several objects from Increase while holding a lock; a slow cold start on Vercel adds to that. A missed deadline would still be recovered by the poller.
- **The five deferred audit items** listed in section 9.
- **Scale.** Balances are summed on every view and webhooks are processed inline. Both are right for this size; at real scale we'd add a cached running balance and a queue.
