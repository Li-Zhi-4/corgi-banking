import { sql } from "drizzle-orm";
import type { Executor } from "@/lib/db/client";
import { toSafeInteger } from "@/lib/db/values";

export interface InvariantsResult {
  /** Σ of every ledger line, all accounts and businesses. Must be 0. */
  totalCents: number;
  /** Journals whose lines don't sum to 0, or that have fewer than two lines. Must be none. */
  unbalancedJournalIds: number[];
  /** Business accounts whose cust_holds total is positive (available above ledger). Must be none. */
  positiveHoldAccounts: string[];
  ok: boolean;
}

/**
 * The books balance (PLAN §D3, the T16 invariants the tests check after every test), read-only, for
 * the ops Balances page.
 */
export async function checkInvariants(exec: Executor): Promise<InvariantsResult> {
  const [total] = await exec.execute<{ total: string | null }>(sql`select sum(amount_cents) as total from ledger_lines`);
  const unbalanced = await exec.execute<{ id: string }>(sql`
    select j.id
      from journal_entries j
      left join ledger_lines l on l.journal_id = j.id
     group by j.id
    having count(l.id) < 2 or coalesce(sum(l.amount_cents), 0) <> 0
     order by j.id
  `);
  const positive = await exec.execute<{ business_account_id: string }>(sql`
    select j.business_account_id
      from ledger_lines l
      join journal_entries j on j.id = l.journal_id
     where l.ledger_account_code = 'cust_holds'
     group by j.business_account_id
    having sum(l.amount_cents) > 0
     order by j.business_account_id
  `);
  const totalCents = toSafeInteger(total?.total);
  const unbalancedJournalIds = unbalanced.map((r) => toSafeInteger(r.id));
  const positiveHoldAccounts = positive.map((r) => String(r.business_account_id));
  return {
    totalCents,
    unbalancedJournalIds,
    positiveHoldAccounts,
    ok: totalCents === 0 && unbalancedJournalIds.length === 0 && positiveHoldAccounts.length === 0,
  };
}
