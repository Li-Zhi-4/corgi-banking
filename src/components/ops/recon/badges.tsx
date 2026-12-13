import { StatusPill, type StatusTone } from "@/components/ops/pill";
import type { ReconResult } from "@/lib/recon/types";

export const RESULT_LABELS: Record<ReconResult, string> = {
  matched: "Matched",
  missing_in_ledger: "Missing in ledger",
  missing_at_bank: "Phantom (missing at bank)",
  amount_mismatch: "Amount mismatch",
  status_mismatch: "Status mismatch",
  timing: "Timing",
};

// Matched is done; timing is still settling (progress); every real difference is red.
const RESULT_TONES: Record<ReconResult, StatusTone> = {
  matched: "done",
  timing: "progress",
  missing_in_ledger: "failed",
  missing_at_bank: "failed",
  amount_mismatch: "failed",
  status_mismatch: "failed",
};

export function ResultBadge({ result }: { result: ReconResult }) {
  return <StatusPill label={RESULT_LABELS[result]} tone={RESULT_TONES[result]} />;
}

export function RunStatusBadge({ status }: { status: string }) {
  const tone: StatusTone = status === "completed" ? "done" : status === "failed" ? "failed" : "progress";
  return <StatusPill label={status} tone={tone} />;
}

/** ✓ or ✗ for one balance check. */
export function CheckMark({ ok }: { ok: boolean | null }) {
  if (ok === null) return <span className="text-muted-foreground">—</span>;
  return ok ? (
    <span className="font-medium text-[#005f46]" aria-label="matches">
      ✓
    </span>
  ) : (
    <span className="font-medium text-[#b91c1c]" aria-label="differs">
      ✗
    </span>
  );
}
