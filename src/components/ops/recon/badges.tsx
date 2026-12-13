import { Badge } from "@/components/ui/badge";
import type { ReconResult } from "@/lib/recon/types";

export const RESULT_LABELS: Record<ReconResult, string> = {
  matched: "Matched",
  missing_in_ledger: "Missing in ledger",
  missing_at_bank: "Phantom (missing at bank)",
  amount_mismatch: "Amount mismatch",
  status_mismatch: "Status mismatch",
  timing: "Timing",
};

const RESULT_VARIANTS: Record<ReconResult, "default" | "secondary" | "outline" | "destructive"> = {
  matched: "outline",
  timing: "secondary",
  missing_in_ledger: "destructive",
  missing_at_bank: "destructive",
  amount_mismatch: "destructive",
  status_mismatch: "destructive",
};

export function ResultBadge({ result }: { result: ReconResult }) {
  return <Badge variant={RESULT_VARIANTS[result]}>{RESULT_LABELS[result]}</Badge>;
}

export function RunStatusBadge({ status }: { status: string }) {
  const variant = status === "completed" ? "outline" : status === "failed" ? "destructive" : "secondary";
  return <Badge variant={variant}>{status}</Badge>;
}

/** ✓ or ✗ for one balance check. */
export function CheckMark({ ok }: { ok: boolean | null }) {
  if (ok === null) return <span className="text-muted-foreground">—</span>;
  return ok ? (
    <span className="text-green-700 dark:text-green-400" aria-label="matches">
      ✓
    </span>
  ) : (
    <span className="text-destructive" aria-label="differs">
      ✗
    </span>
  );
}
