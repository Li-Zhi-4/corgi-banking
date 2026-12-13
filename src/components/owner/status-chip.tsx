import { Badge } from "@/components/ui/badge";
import type { HistoryChip } from "@/lib/activity/history";

const VARIANTS: Record<HistoryChip, "default" | "secondary" | "outline" | "destructive"> = {
  Posted: "default",
  Hold: "secondary",
  Incoming: "secondary",
  Released: "outline",
  Refunded: "outline",
  Returned: "destructive",
  Declined: "outline",
};

/** History status chips: Hold, Posted, Released, Refunded, Returned, plus Declined and Incoming. */
export function StatusChip({ chip }: { chip: HistoryChip }) {
  return <Badge variant={VARIANTS[chip]}>{chip}</Badge>;
}
