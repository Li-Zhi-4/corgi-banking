import { sql } from "drizzle-orm";
import type { Executor } from "@/lib/db/client";
import { toIso, toSafeInteger } from "@/lib/db/values";

export interface RowJournal {
  id: number;
  kind: string;
  effectiveAt: string;
  /** Customer side: Σ cust_posted (the ledger balance's change). */
  postedCents: number;
  /** Customer side: Σ cust_holds (the holds' change). */
  holdCents: number;
}

/**
 * The journals behind one History row, oldest first, with their customer-side amounts summed from
 * ledger lines. Only this business account's journals are returned, whatever IDs are asked for.
 */
export async function getRowJournals(exec: Executor, businessAccountId: string, journalIds: number[]): Promise<RowJournal[]> {
  const ids = journalIds.filter((id) => Number.isSafeInteger(id) && id > 0).slice(0, 100);
  if (ids.length === 0) return [];
  const rows = await exec.execute<Record<string, unknown>>(sql`
    select j.id, j.kind, j.effective_at,
           coalesce(sum(l.amount_cents) filter (where l.ledger_account_code = 'cust_posted'), 0) as posted_cents,
           coalesce(sum(l.amount_cents) filter (where l.ledger_account_code = 'cust_holds'), 0) as hold_cents
      from journal_entries j
      join ledger_lines l on l.journal_id = j.id
     where j.business_account_id = ${businessAccountId}
       and j.id in (${sql.join(
         ids.map((id) => sql`${id}`),
         sql`, `,
       )})
     group by j.id
     order by j.effective_at, j.id`);
  return rows.map((r) => ({
    id: toSafeInteger(r.id),
    kind: String(r.kind),
    effectiveAt: toIso(r.effective_at),
    postedCents: toSafeInteger(r.posted_cents),
    holdCents: toSafeInteger(r.hold_cents),
  }));
}
