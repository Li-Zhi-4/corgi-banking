import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

/**
 * Plain badges for what happened to an event or a delivery. Colour only marks the ones ops acts on:
 * failures in red; everything else is neutral and reads by its label.
 */

const OUTCOME_LABEL: Record<string, string> = {
  applied: "applied",
  duplicate_ignored: "duplicate ignored",
  failed: "failed",
  skipped: "skipped",
  invalid_signature: "invalid signature",
  dropped_by_demo: "dropped (simulated)",
};

export function OutcomeBadge({ outcome }: { outcome: string | null }) {
  if (!outcome) return <Badge variant="outline">processing</Badge>;
  const bad = outcome === "failed" || outcome === "invalid_signature";
  return (
    <Badge
      variant={bad ? "destructive" : outcome === "applied" ? "secondary" : "outline"}
      className={cn(outcome === "dropped_by_demo" && "border-dashed")}
    >
      {OUTCOME_LABEL[outcome] ?? outcome}
    </Badge>
  );
}

export function StatusBadge({ status }: { status: string | null }) {
  if (!status) return <Badge variant="outline">unknown</Badge>;
  return <Badge variant={status === "failed" ? "destructive" : status === "applied" ? "secondary" : "outline"}>{status}</Badge>;
}

/** A delivery we sent ourselves with a new event ID: the "inject duplicate" demo. */
export function ForgedBadge() {
  return (
    <Badge variant="outline" className="border-dashed">
      forged (simulated)
    </Badge>
  );
}
