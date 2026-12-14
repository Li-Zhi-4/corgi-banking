import { SimulatedPill, SimulatedTag, StatusPill, type StatusTone } from "@/components/ops/pill";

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

/**
 * Beside an event's title: only what an ops person should notice about its deliveries. A delivery that was
 * simply applied or skipped, or the poller and the webhook both bringing it, says nothing the Status and
 * Deliveries columns don't already say, so it gets no pill.
 */
export function DeliveryExceptions({ outcomes, forged, redelivered }: { outcomes: readonly string[]; forged: boolean; redelivered: boolean }) {
  const pills = [];
  if (outcomes.includes("failed")) pills.push(<StatusPill key="failed" label="failed" tone="failed" />);
  // Only a real re-delivery is worth a pill. The poller catching an event the webhook already brought
  // is how we make sure nothing is missed, so it shows only in the Deliveries count.
  if (redelivered && outcomes.includes("duplicate_ignored")) pills.push(<StatusPill key="dup" label="duplicate" tone="progress" />);
  if (outcomes.includes("dropped_by_demo")) pills.push(<SimulatedTag key="dropped" label="dropped" />);
  if (forged) pills.push(<SimulatedTag key="forged" label="forged" />);
  return pills.length ? <span className="flex flex-wrap gap-1">{pills}</span> : null;
}
