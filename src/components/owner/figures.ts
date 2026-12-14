import type { Figure } from "@/lib/ledger/breakdown";

/** The four Overview figures: label, one-line explanation, and how the breakdown derives them. */
export const FIGURE_INFO: Record<Figure, { label: string; explanation: string; formula: string }> = {
  ledger: {
    label: "Ledger balance",
    explanation: "Money that has posted to the account: settled card charges, deposits and transfers.",
    formula: "Ledger balance = the sum of posted lines (cust_posted).",
  },
  available: {
    label: "Available",
    explanation: "What the business can spend now: the ledger balance less the money on hold.",
    formula: "Available = ledger balance + holds (holds are negative), so the sum of posted and hold lines.",
  },
  holds: {
    label: "Holds",
    explanation: "Money reserved for card purchases and outgoing transfers that haven't settled yet. It reduces Available but not the ledger.",
    formula: "Holds = the sum of hold lines (cust_holds). Always zero or negative.",
  },
  "pending-incoming": {
    label: "Pending incoming",
    explanation: "Money on its way in that the bank hasn't accepted yet. It isn't available until it arrives.",
    formula:
      "Pending incoming = inbound ACH transfers (and any positive pending transactions) Increase still shows as pending. It isn't in the ledger and is never added to Available, as at the bank.",
  },
};
