import { sql } from "drizzle-orm";
import type { Executor } from "@/lib/db/client";

/**
 * Balances are derived with SUM over ledger lines, never stored (CLAUDE.md money rule 8, PLAN §D3).
 *
 *   ledger    = Σ cust_posted
 *   holds     = Σ cust_holds            (always <= 0)
 *   available = ledger + holds
 *   pending incoming = mirrored Increase objects with money on the way in that isn't posted yet:
 *     inbound ACH transfers still `pending`, and positive Pending Transactions still `pending`.
 *     Shown to the owner, never added to available (Increase doesn't either).
 *
 * `asOf` filters lines by the journal's `effective_at` (Increase's time). Omit it for "now".
 */

export interface Balances {
  ledgerCents: number;
  holdsCents: number;
  availableCents: number;
  pendingIncomingCents: number;
}

/** Postgres returns SUM and COUNT of bigint as strings. Convert, refusing anything that is not a safe integer. */
export function toSafeInteger(value: unknown): number {
  if (value === null || value === undefined) return 0;
  const n = typeof value === "number" ? value : Number(String(value));
  if (!Number.isSafeInteger(n)) throw new RangeError(`Expected integer cents, got ${String(value)}`);
  return n;
}

export async function getBalances(
  exec: Executor,
  businessAccountId: string,
  options: { asOf?: Date } = {},
): Promise<Balances> {
  const asOfFilter = options.asOf ? sql`and j.effective_at <= ${options.asOf.toISOString()}::timestamptz` : sql``;
  const [ledger] = await exec.execute<{ ledger: string | null; holds: string | null }>(sql`
    select
      sum(l.amount_cents) filter (where l.ledger_account_code = 'cust_posted') as ledger,
      sum(l.amount_cents) filter (where l.ledger_account_code = 'cust_holds') as holds
    from ledger_lines l
    join journal_entries j on j.id = l.journal_id
    where j.business_account_id = ${businessAccountId} ${asOfFilter}
  `);
  const [incoming] = await exec.execute<{ pending_incoming: string | null }>(sql`
    select sum(amount_cents) as pending_incoming
    from external_objects
    where business_account_id = ${businessAccountId}
      and provider = 'increase'
      and status = 'pending'
      and amount_cents > 0
      and object_type in ('inbound_ach_transfer', 'pending_transaction')
  `);
  const ledgerCents = toSafeInteger(ledger?.ledger);
  const holdsCents = toSafeInteger(ledger?.holds);
  return {
    ledgerCents,
    holdsCents,
    availableCents: ledgerCents + holdsCents,
    pendingIncomingCents: toSafeInteger(incoming?.pending_incoming),
  };
}

/** Our current hold for one Pending Transaction, and how many hold journals it has (for the next key). */
export async function getHoldState(
  exec: Executor,
  pendingTransactionId: string,
): Promise<{ holdCents: number; holdJournalCount: number; placedJournalId: number | null }> {
  // The hold total counts every journal referencing the Pending Transaction (including any approved
  // ops adjustment), so convergence always moves the *total* to Increase's held_amount.
  const [row] = await exec.execute<{ hold: string | null; hold_journals: string; placed_id: string | null }>(sql`
    select
      (select sum(l.amount_cents)
         from ledger_lines l
         join journal_entries j on j.id = l.journal_id
        where j.external_object_type = 'pending_transaction'
          and j.external_object_id = ${pendingTransactionId}
          and l.ledger_account_code = 'cust_holds') as hold,
      (select count(*)
         from journal_entries j
        where j.external_object_type = 'pending_transaction'
          and j.external_object_id = ${pendingTransactionId}
          and j.kind in ('hold_placed', 'hold_changed', 'hold_released')) as hold_journals,
      (select min(j.id)
         from journal_entries j
        where j.external_object_type = 'pending_transaction'
          and j.external_object_id = ${pendingTransactionId}
          and j.kind = 'hold_placed') as placed_id
  `);
  return {
    holdCents: toSafeInteger(row?.hold),
    holdJournalCount: toSafeInteger(row?.hold_journals),
    placedJournalId: row?.placed_id == null ? null : toSafeInteger(row.placed_id),
  };
}
