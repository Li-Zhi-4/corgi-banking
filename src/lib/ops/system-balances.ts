import { sql } from "drizzle-orm";
import type { Executor } from "@/lib/db/client";
import { LEDGER_ACCOUNT_CODES, type LedgerAccountCode } from "@/lib/db/schema";
import { toSafeInteger } from "@/lib/db/values";

export interface SystemAccountBalance {
  code: LedgerAccountCode;
  name: string;
  kind: string;
  cents: number;
}

/**
 * "Where did the money go?": the SUM of one business account's lines in every ledger account,
 * customer and system alike, all seven rows with zeros included. Every journal sums to zero, so these
 * seven always add up to 0 too: after the $65 settlement card_network is +6500 (the card network is
 * owed what the customer paid), and after the refund it is back to 0.
 *
 * `asOf` filters by the journal's `effective_at`, as getBalances does.
 */
export async function getSystemAccountBalances(
  exec: Executor,
  businessAccountId: string,
  options: { asOf?: Date } = {},
): Promise<SystemAccountBalance[]> {
  const asOfFilter = options.asOf ? sql`and j.effective_at <= ${options.asOf.toISOString()}::timestamptz` : sql``;
  const rows = await exec.execute<Record<string, unknown>>(sql`
    select a.code, a.name, a.kind, coalesce(s.cents, 0) as cents
      from ledger_accounts a
      left join (
        select l.ledger_account_code, sum(l.amount_cents) as cents
          from ledger_lines l
          join journal_entries j on j.id = l.journal_id
         where j.business_account_id = ${businessAccountId} ${asOfFilter}
         group by l.ledger_account_code
      ) s on s.ledger_account_code = a.code
  `);
  // The chart of accounts' own order (PLAN §D2): the table has no ordinal column, the schema's list does.
  const order = (code: string) => (LEDGER_ACCOUNT_CODES as readonly string[]).indexOf(code);
  return rows
    .map((r) => ({
      code: String(r.code) as LedgerAccountCode,
      name: String(r.name),
      kind: String(r.kind),
      cents: toSafeInteger(r.cents),
    }))
    .sort((a, b) => order(a.code) - order(b.code));
}
