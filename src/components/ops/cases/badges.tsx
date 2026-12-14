import { StatusPill, type StatusTone } from "@/components/ops/pill";

/** Plain labels for the discrepancy and adjustment vocabulary (src/lib/recon/types.ts). */

const TYPE_LABELS: Record<string, string> = {
  missing_in_ledger: "Missing from our books",
  missing_at_bank: "Not at the bank",
  amount_mismatch: "Amount differs",
  status_mismatch: "Status differs",
  unmapped: "Unmapped",
  balance_difference: "Balance differs",
};

export function typeLabel(type: string): string {
  return TYPE_LABELS[type] ?? type;
}

// A difference between the books and the bank is red; an unmapped object is neutral (nothing to fix in money).
export function TypeBadge({ type }: { type: string }) {
  return <StatusPill label={typeLabel(type)} tone={type === "unmapped" ? "neutral" : "failed"} />;
}

// Open and investigating are still moving (progress); resolved is done.
export function CaseStatusBadge({ status }: { status: string }) {
  return <StatusPill label={status.charAt(0).toUpperCase() + status.slice(1)} tone={status === "resolved" ? "done" : "progress"} />;
}

/** One line on what a case's difference means, from the customer's side ("bank" vs "ours"). */
export function explainDifference(type: string, oursCents: number | null, bankCents: number | null, format: (c: number) => string): string {
  switch (type) {
    case "missing_in_ledger":
      return "The bank has it; we never recorded it";
    case "missing_at_bank":
      return "We recorded it; the bank has no such item";
    case "status_mismatch":
      return "Same item, but we and the bank disagree on its status";
    case "unmapped":
      return "An Increase item we don't know how to book yet";
    case "balance_difference":
      return "The items match, but the balances don't";
    case "amount_mismatch": {
      if (oursCents === null || bankCents === null) return "We and the bank disagree on the amount";
      const diff = Math.abs(bankCents - oursCents);
      return `We recorded ${format(diff)} ${Math.abs(oursCents) < Math.abs(bankCents) ? "less" : "more"} than the bank`;
    }
    default:
      return "";
  }
}

/** How a case was resolved: a detail beside the green "resolved" pill, so neutral. */
export function ResolutionBadge({ resolution }: { resolution: string | null }) {
  if (!resolution) return null;
  return <StatusPill label={resolution.replace("_", " ")} tone="neutral" />;
}

const ADJUSTMENT_TONE: Record<string, StatusTone> = { proposed: "progress", approved: "done", rejected: "failed" };

export function AdjustmentStatusBadge({ status }: { status: string }) {
  return <StatusPill label={status} tone={ADJUSTMENT_TONE[status] ?? "neutral"} />;
}

export const ACCOUNT_LABELS: Record<string, string> = {
  cust_posted: "Customer posted (ledger)",
  cust_holds: "Customer holds",
};
