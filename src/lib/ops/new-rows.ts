import type { Executor } from "@/lib/db/client";
import { listEvents, parseEventFilters } from "@/lib/ops/events";
import { listJournals, parseJournalFilters } from "@/lib/ops/ledger";

export type LiveList = "events" | "ledger";

export interface NewRows {
  /** Rows now above the one that was on top; `more` when it has dropped off the first page. */
  count: number;
  more: boolean;
}

/**
 * How many rows the list's first page now shows above `topKey` (the event ID or journal number that
 * was first when the page was drawn), with the same search, filters and customer. Re-running the
 * page's own query keeps "N new" exactly in step with what Show will draw.
 */
export async function countNewRows(
  exec: Executor,
  list: LiveList,
  query: Record<string, string>,
  businessAccountId: string | null,
  topKey: string | null,
): Promise<NewRows> {
  const params = { ...query, page: undefined };
  const keys =
    list === "events"
      ? (await listEvents(exec, { ...parseEventFilters(params), businessAccountId })).rows.map((r) => r.eventId)
      : (await listJournals(exec, parseJournalFilters(params, businessAccountId ?? "all"))).rows.map((r) => String(r.id));
  const at = topKey === null ? -1 : keys.indexOf(topKey);
  if (at >= 0) return { count: at, more: false };
  return { count: keys.length, more: topKey !== null && keys.length > 0 };
}
