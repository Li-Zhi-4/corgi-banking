import { Badge } from "@/components/ui/badge";
import type { JournalBadge } from "@/lib/ops/ledger";

export function JournalBadges({ badges }: { badges: JournalBadge[] }) {
  if (badges.length === 0) return null;
  return (
    <span className="inline-flex flex-wrap gap-1">
      {badges.map((b) => (
        <Badge key={b} variant={b === "fault_injected" ? "destructive" : b === "linked" || b === "refund link" ? "outline" : "secondary"}>
          {b === "fault_injected" ? "fault injected" : b}
        </Badge>
      ))}
    </span>
  );
}
