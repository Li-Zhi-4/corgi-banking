# Corgi Banking

A business banking platform, built for Corgi's 48-hour work trial (track: **business banking platform**).

A **business owner** runs their company's account: they spend with a debit card, receive deposits, and send ACH transfers to their own bank account, which they link with Plaid. An **ops reviewer** makes sure every dollar in our books matches the bank, and fixes it, with a second reviewer's approval, when it doesn't.

It runs on two sandboxes:

- **Increase** is the bank: the account, the debit card and ACH. It is the source of truth for money.
- **Plaid** links the owner's outside bank account, which becomes the payee for their transfers.

**The ideas behind it:**

- **Our books copy the bank, never the other way round.** A webhook is only a doorbell: we fetch the current object from Increase and bring our books in line with it.
- **Every figure is calculated** from an append-only, double-entry ledger, in integer cents. Nothing is edited or deleted; a mistake is fixed with a new correcting entry.
- **Duplicates can't double-charge.** The same event can arrive twice, or out of order, and the balance doesn't change.
- **Reconciliation checks every item against the bank,** and a correction to a customer's books needs two different people.

## 1. Live links

- **App:** https://corgi-banking.vercel.app
- **Walkthrough video:** https://vimeo.com/1255135362. [docs/VIDEO.md](docs/VIDEO.md) explains what each part of it shows.
- **Decisions:** the [summary](docs/decisions/DECISIONS.md) and the [full decision log](docs/decisions/FULL-DECISION-LOG.md).
- **Sandbox behaviour we tested before building:** [docs/SPIKE.md](docs/SPIKE.md).

## 2. The pages

### Owner (`/app`)

#### Overview
*The at-a-glance answer to "how much do I have, and how much can I spend?"*
- See the four figures: **Ledger balance** (money that has posted), **Available** (what you can spend: the ledger balance less holds), **Holds** (money reserved for card purchases and transfers that haven't settled) and **Pending incoming** (deposits on their way).
- Click any figure to see exactly how it adds up, entry by entry.
- Follow your ledger balance over time (today, 7 days, 30 days, a year) and your recent activity.
- **Send payment** opens the transfer form in a side panel.

#### Transactions
*Where your money went.*
- See every card purchase, refund, deposit and transfer, newest first, with its status.
- Open any row to see each step (for a card purchase: hold placed, charge settled, rest of the hold released, refunded) and what each step did to your balance.

#### Card
*Your business debit card.*
- Reveal the card number, expiry and CVC, fetched live from Increase and never stored, and copy them.
- See every card payment, including what's still on hold and what happens next.

#### Incoming funds
*Money you've been sent but can't spend yet.*
- See each incoming ACH deposit, who sent it and when it becomes available. It moves into Available as soon as the bank accepts it.

#### Transfers
*Sending money out.*
- **Send** an ACH payment to a recipient. You can't send more than your available balance, and the money goes on hold until the transfer settles.
- On the **Recipients** tab, link your own bank account with **Plaid**, or add someone else's by account and routing number.
- Open any transfer to follow it from pending to submitted to settled, or returned.

### Ops (`/ops`)

Pick a customer in the sidebar first. Every ops page then shows only that customer.

#### Events
*Everything the bank told us, in plain English. The first place to look when something seems off.*
- See every Increase event, what it was about and its effect on available money.
- Spot problems at a glance: only exceptions are tagged (**duplicate**, **dropped**, **failed**).
- Open an event to see every delivery of it and the journals it posted.
- **Retry** failed events, **export** to CSV, and search or filter.

#### Ledger
*Our books themselves: append-only and double-entry.*
- Browse every journal with a plain title, who it paid, the amount, and when it happened vs when we recorded it. Late recordings are highlighted.
- Open a journal to see its lines (they always sum to zero), its idempotency key, the event that caused it, and any correction that points at it.

#### Audit log
*Who did what.*
- See every action a person took (payments, syncs, re-syncs, proposed and approved corrections, resets), who took it and what it changed.
- Search by person, action, customer or ID, and open an entry for its details.

#### Balances
*The one-glance check that our books match the bank.*
- See the verdict ("Matches the bank" or not), with each of our figures next to Increase's.
- **Freeze** the page at a past moment to see the balances as they were then.
- Open **How we know** to see the check and every ledger line behind each figure.

#### Reconciliation
*Balances checks the totals; reconciliation checks every transaction and hold, one by one.*
- **Run now**, checking everything up to 2 minutes ago (recommended, so late webhooks can arrive) or right now (for the demo).
- Each run pairs every item at Increase with our journals and gives a result: **Match**, **Missing from our books**, **Not at the bank**, **Amount differs**, **Status differs** or **Too recent to judge**. Each problem opens a case.
- Past runs are never changed, but show when their problems have since been resolved.

#### Discrepancies
*The to-do list of problems reconciliation found.*
- Filter cases by status (Open, Investigating, Resolved) and by problem.
- Open a case to read what's wrong in one sentence, with Increase's version beside ours and the events behind it.
- Resolve it at the bottom of the page: **Re-sync from Increase** when we missed something, **propose a correction** when we recorded it wrong, or **close without a fix** with a note. **Assign to me** so two people don't work the same case.

#### Approvals
*A correction to a customer's books needs a second person.*
- See the corrections waiting for a decision.
- **Review** one to see what it changes, and whether our books will match Increase afterwards.
- **Approve** or **Reject** it, with a note (required to reject). You can't decide on a correction you proposed.

### Sandbox controls (top right, on both sides)

These stand in for the outside world, using real calls to the Increase sandbox. Everything in them is labelled as simulated:

- **A merchant:** authorize a card purchase, settle it, refund it or reverse the hold.
- **Someone sending money:** an incoming ACH deposit, available now or later.
- **The ACH network:** submit, settle or return an outgoing transfer.
- **Idempotency demos:** replay an event, or inject a duplicate, to show nothing is charged twice.
- **Faults (ops only):** lose an incoming deposit's webhooks, or post the next card settlement $9 off, so reconciliation has something to catch.
- **Reset demo:** archive the account and open a fresh one with $500.

## 3. Demo credentials

_To be added._

## 4. Run the scenario yourself

_To be added._

## 5. Architecture

_To be added._

## 6. How money is modelled

_To be added._

## 7. Integrations: live vs simulated

_To be added._

## 8. Assumptions and simplifications

_To be added: a decisions document will accompany the final submission._

## 9. What I left out and why

_To be added._

## 10. How to run locally

_More to be added._

- Sign-in is Supabase Auth (email and password); the role (`owner` or `ops`) is in `profiles`.
- `pnpm seed --db=supabase` (or `--db=local` for `pnpm dev:local`) creates one owner and two ops users with the Supabase admin API. Their generated passwords go to `.env.seed.local`, which is git-ignored.

## 11. Known limitations

_More to be added._

- **Plaid access tokens are stored in plain text** in `external_accounts.plaid_access_token`. This is acceptable only because everything here is Plaid **sandbox**. A real deployment would encrypt them at rest (or keep them in a secrets store) and restrict who can read the column. They are never sent to the browser, logged or written to the audit log.
