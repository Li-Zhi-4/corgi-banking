import { SimulatedPill, StatusPill, type StatusTone } from "@/components/ops/pill";
import type { JournalBadge } from "@/lib/ops/ledger";

// Corrections and adjustments change money already booked (reversed, blue); links are context (neutral);
// an injected fault is a simulation, so it gets the dashed "simulated" pill.
const TONE: Record<Exclude<JournalBadge, "fault_injected">, StatusTone> = {
  correction: "reversed",
  adjustment: "reversed",
  "refund link": "neutral",
  linked: "neutral",
};

export function JournalBadges({ badges }: { badges: JournalBadge[] }) {
  if (badges.length === 0) return null;
  return (
    <span className="inline-flex flex-wrap gap-1">
      {badges.map((b) => (b === "fault_injected" ? <SimulatedPill key={b} label="fault injected" /> : <StatusPill key={b} label={b} tone={TONE[b]} />))}
    </span>
  );
}
