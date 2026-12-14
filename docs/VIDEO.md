# The walkthrough video

**Video:** https://vimeo.com/1255135362

An unnarrated walkthrough of the live site (https://corgi-banking.vercel.app), under 5 minutes. Sign-ins and waits are cut out. Anything done in the **Sandbox controls** drawer simulates the outside world (a merchant, the ACH network), using real calls to the Increase sandbox. For what every page does, see [GUIDE.md](GUIDE.md).

## 1. Owner: the brief's card scenario

| What you see | What it shows |
|---|---|
| **Overview** at $500 / $500 | A fresh account, funded with $500. |
| A merchant authorizes **$80** at BLUE BOTTLE COFFEE | Ledger stays **$500**, available drops to **$420**, holds show **−$80**. A hold reserves money without posting it. |
| The merchant settles for **$65** | Ledger and available are both **$435**. The $65 posts and the other $15 of the hold is released. |
| The merchant refunds the $65 | Back to **$500 / $500**. The refund is a new transaction; the original charge is never edited. |
| **Transactions** → the purchase's sheet | Every step of the purchase with its amount: hold placed, charge settled, rest of the hold released, refund. |

## 2. The same event sent twice

| What you see | What it shows |
|---|---|
| The settlement's webhook is replayed | The app reports `duplicate_ignored`. |
| **Overview** still at $500 / $500 | Nothing was charged twice. |

## 3. Owner: Plaid and a transfer

| What you see | What it shows |
|---|---|
| **Transfers** → link your own bank | Plaid Link (sandbox) connects an outside account, which becomes a recipient. |
| Send **$50**, then the ACH network settles it | Ledger and available drop to **$450**. |

## 4. Ops: checking the books

| What you see | What it shows |
|---|---|
| The customer switcher → Corgi Coffee Co | Ops reviews one customer at a time. |
| **Events** | Everything Increase told us, and its effect on available money. Only the replayed event is tagged **duplicate**. |
| **Ledger** | The append-only journals behind every figure, each with its Increase IDs. |
| **Balances** | "Matches the bank": our figures equal Increase's. |

## 5. Ops: catching a mistake and fixing it with two people

| What you see | What it shows |
|---|---|
| A simulated fault is armed, then a **$20** purchase settles | Increase records −$20, but our books record −$11: $9 short. |
| **Reconciliation** → Run now | One item flagged **Amount differs**, which opens a case. |
| The case page | It says what's wrong in one sentence, shows Increase's version next to ours, and offers the fix. |
| Reviewer A proposes a **−$9.00** correction | **Approvals** shows it waiting for *another* reviewer. The proposer can't approve their own fix. |
| Reviewer B reviews and approves it | The sheet shows "Our books after −$20.00 ✓" before approving. A correcting journal posts; the wrong one stays in the history. |
| **Reconciliation** → Run now again | **All items match the bank.** |
