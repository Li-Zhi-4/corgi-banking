# What each page does

Corgi Banking has two sides. A business **owner** runs their account. An **ops** reviewer checks that our books match the bank and fixes them when they don't.

**Live** at https://corgi-banking.vercel.app, against two sandboxes:

- **Increase** is the bank: accounts, the card and ACH. It is the source of truth for money.
- **Plaid** links the owner's outside bank account so they can send money to it.

## Owner (`/app`)

| Page | What you can do |
|---|---|
| **Overview** | See the four money figures: ledger balance, available, holds and pending incoming. Click any figure to see how it adds up. |
| **Transactions** | Every card purchase, refund, deposit and transfer. Open one to see each step and what it did to your balance. |
| **Card** | Your debit card and every payment made with it. |
| **Incoming funds** | Deposits on their way that you can't spend yet. |
| **Transfers** | Send an ACH payment. Add a recipient by account number, or link your own bank with Plaid. |

## Ops (`/ops`)

Pick a customer in the sidebar first. Every ops page then shows only that customer.

| Page | What you can do |
|---|---|
| **Events** | Everything Increase told us, in plain English, with what each event did to available money. Duplicates and dropped deliveries are flagged. |
| **Ledger** | Our append-only books: every journal, who it paid and when it was recorded. |
| **Audit log** | Every action a person took, who took it and what it changed. |
| **Balances** | Do our figures match the bank right now? Includes the proof behind each one. |
| **Reconciliation** | Check every transaction and hold against Increase, one by one. Anything that doesn't match opens a case. |
| **Discrepancies** | The cases. Each one says what's wrong, shows the evidence and offers the fix: re-sync from Increase, a correction, or a note. |
| **Approvals** | A correction to a customer's books needs a second ops person. Review it and approve or reject it. |

## Sandbox controls (top right, both sides)

These stand in for the outside world. Everything in them is labelled **Simulated**:

- A merchant charging, settling or refunding the card.
- Someone sending the business money.
- The ACH network moving a transfer.
- Ops-only faults that make our books wrong on purpose, so reconciliation has something to catch.
- **Reset demo** opens a fresh $500 account.
