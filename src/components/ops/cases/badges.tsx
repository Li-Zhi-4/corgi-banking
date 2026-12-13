import { StatusPill, type StatusTone } from "@/components/ops/pill";

/** Plain labels for the discrepancy and adjustment vocabulary (src/lib/recon/types.ts). */

const TYPE_LABELS: Record<string, string> = {
  missing_in_ledger: "Missing in ledger",
  missing_at_bank: "Missing at bank",
  amount_mismatch: "Amount mismatch",
  status_mismatch: "Status mismatch",
  unmapped: "Unmapped",
  balance_difference: "Balance difference",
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
  return <StatusPill label={status} tone={status === "resolved" ? "done" : "progress"} />;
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
