import { sql } from "drizzle-orm";
import type { Executor } from "@/lib/db/client";
import { toIso, toSafeInteger } from "@/lib/db/values";

export interface BalancePoint {
  /** The journal's `effective_at` (Increase's time for it). */
  at: string;
  /** The ledger balance right after this point: the running Σ of cust_posted lines. */
  balanceCents: number;
}

/**
 * The ledger balance over time, for the Overview graph: one point per moment the ledger balance
 * changed, oldest first. Derived from `ledger_lines` like every balance (CLAUDE.md rule 8); journals
 * that only touch holds are left out because they don't change the ledger balance. Journals at the
 * same instant collapse into one point, so the line never shows a balance that only existed between
 * two halves of one event.
 */
export async function getLedgerBalanceSeries(exec: Executor, businessAccountId: string): Promise<BalancePoint[]> {
  const rows = await exec.execute<Record<string, unknown>>(sql`
    with changes as (
      select j.effective_at as at, sum(l.amount_cents) as delta
        from journal_entries j
        join ledger_lines l on l.journal_id = j.id
       where j.business_account_id = ${businessAccountId}
         and l.ledger_account_code = 'cust_posted'
       group by j.effective_at
      having sum(l.amount_cents) <> 0
    )
    select at, sum(delta) over (order by at rows between unbounded preceding and current row) as balance
      from changes
     order by at`);
  return rows.map((r) => ({ at: toIso(r.at), balanceCents: toSafeInteger(r.balance) }));
}
