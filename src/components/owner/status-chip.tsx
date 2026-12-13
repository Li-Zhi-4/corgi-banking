import type { HistoryChip } from "@/lib/activity/history";
import { StatusPill } from "./status-pill";

/** History status chips: Hold, Posted, Released, Refunded, Returned, plus Declined and Incoming. */
export function StatusChip({ chip }: { chip: HistoryChip }) {
  return <StatusPill label={chip} />;
}
