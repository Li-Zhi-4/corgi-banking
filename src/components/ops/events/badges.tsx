import { SimulatedPill, StatusPill, type StatusTone } from "@/components/ops/pill";

/**
 * Pills for what happened to an event or a delivery, in the owner's five tones: applied is done,
 * failures are red, a duplicate or a skip moved no money (neutral), and anything the demo
 * simulated gets the dashed "simulated" pill.
 */

const OUTCOME_LABEL: Record<string, string> = {
  applied: "applied",
  duplicate_ignored: "duplicate ignored",
  failed: "failed",
  skipped: "skipped",
  invalid_signature: "invalid signature",
  dropped_by_demo: "dropped (simulated)",
};

const OUTCOME_TONE: Record<string, StatusTone> = {
  applied: "done",
  duplicate_ignored: "neutral",
  skipped: "neutral",
  failed: "failed",
  invalid_signature: "failed",
};

export function OutcomeBadge({ outcome }: { outcome: string | null }) {
  if (!outcome) return <StatusPill label="processing" tone="progress" />;
  if (outcome === "dropped_by_demo") return <SimulatedPill label={OUTCOME_LABEL[outcome]} />;
  return <StatusPill label={OUTCOME_LABEL[outcome] ?? outcome} tone={OUTCOME_TONE[outcome] ?? "neutral"} />;
}

const STATUS_TONE: Record<string, StatusTone> = {
  received: "progress",
  applied: "done",
  failed: "failed",
  skipped: "neutral",
};

export function StatusBadge({ status }: { status: string | null }) {
  if (!status) return <StatusPill label="unknown" tone="neutral" />;
  return <StatusPill label={status} tone={STATUS_TONE[status] ?? "neutral"} />;
}

/** A delivery we sent ourselves with a new event ID: the "inject duplicate" demo. */
export function ForgedBadge() {
  return <SimulatedPill label="forged (simulated)" />;
}
