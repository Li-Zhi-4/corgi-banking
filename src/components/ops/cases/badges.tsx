import { Badge } from "@/components/ui/badge";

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

export function TypeBadge({ type }: { type: string }) {
  return <Badge variant="outline">{typeLabel(type)}</Badge>;
}

export function CaseStatusBadge({ status }: { status: string }) {
  const variant = status === "open" ? "destructive" : status === "investigating" ? "default" : "secondary";
  return <Badge variant={variant}>{status}</Badge>;
}

export function ResolutionBadge({ resolution }: { resolution: string | null }) {
  if (!resolution) return null;
  return <Badge variant="outline">{resolution.replace("_", " ")}</Badge>;
}

export function AdjustmentStatusBadge({ status }: { status: string }) {
  const variant = status === "proposed" ? "default" : status === "approved" ? "secondary" : "outline";
  return <Badge variant={variant}>{status}</Badge>;
}

export const ACCOUNT_LABELS: Record<string, string> = {
  cust_posted: "Customer posted (ledger)",
  cust_holds: "Customer holds",
};
