import { sql } from "drizzle-orm";
import type { Executor } from "@/lib/db/client";
import type { LedgerAccountCode } from "@/lib/db/schema";
import { toIso, toNullableInteger, toNullableIso, toNullableString, toSafeInteger } from "@/lib/db/values";
import { type Balances, getBalances } from "./balances";

/**
 * "How was this calculated?" (PLAN §A, must for the debrief). For one figure, the ledger lines behind
 * it in `effective_at` order with a running total, each with the Increase object and the event that
 * caused it. The running total is a window SUM in SQL over the same lines `getBalances` sums, so its
 * last value is the figure itself; `matches` checks that.
 *
 *   ledger    = Σ cust_posted
 *   holds     = Σ cust_holds
 *   available = Σ cust_posted + Σ cust_holds
 *   pending incoming is not in the ledger: it lists the mirrored Increase objects getBalances sums.
 */

export const FIGURES = ["ledger", "available", "holds", "pending-incoming"] as const;
export type Figure = (typeof FIGURES)[number];

export function isFigure(value: string): value is Figure {
  return (FIGURES as readonly string[]).includes(value);
}

const FIGURE_ACCOUNTS: Record<Exclude<Figure, "pending-incoming">, LedgerAccountCode[]> = {
  ledger: ["cust_posted"],
  holds: ["cust_holds"],
  available: ["cust_posted", "cust_holds"],
};

export interface BreakdownLine {
  lineId: number;
  journalId: number;
  kind: string;
  description: string | null;
  account: LedgerAccountCode;
  amountCents: number;
  runningCents: number;
  increaseObjectType: string | null;
  increaseObjectId: string | null;
  increaseEventId: string | null;
  eventCategory: string | null;
  effectiveAt: string;
  recordedAt: string;
  source: string;
  idempotencyKey: string;
  relatedJournalId: number | null;
}

export interface PendingIncomingItem {
  increaseObjectType: string;
  increaseObjectId: string;
  status: string | null;
  description: string | null;
  amountCents: number;
  runningCents: number;
  createdAt: string | null;
  expectedAt: string | null;
}

export type Breakdown =
  | { figure: Exclude<Figure, "pending-incoming">; lines: BreakdownLine[]; totalCents: number; figureCents: number; matches: boolean; balances: Balances }
  | { figure: "pending-incoming"; items: PendingIncomingItem[]; totalCents: number; figureCents: number; matches: boolean; balances: Balances };

export function figureCents(figure: Figure, balances: Balances): number {
  switch (figure) {
    case "ledger":
      return balances.ledgerCents;
    case "holds":
      return balances.holdsCents;
    case "available":
      return balances.availableCents;
    case "pending-incoming":
      return balances.pendingIncomingCents;
  }
}

export async function getBreakdown(exec: Executor, businessAccountId: string, figure: Figure): Promise<Breakdown> {
  const balances = await getBalances(exec, businessAccountId);
  const expected = figureCents(figure, balances);

  if (figure === "pending-incoming") {
    // The same predicate as getBalances' pending incoming.
    const rows = await exec.execute<Record<string, unknown>>(sql`
      select object_type, external_id, status, amount_cents, external_created_at,
             coalesce(payload ->> 'originator_company_name', payload ->> 'description') as description,
             payload ->> 'automatically_resolves_at' as expected_at,
             sum(amount_cents) over (order by external_created_at, id) as running_cents
        from external_objects
       where business_account_id = ${businessAccountId}
         and provider = 'increase'
         and status = 'pending'
         and amount_cents > 0
         and object_type in ('inbound_ach_transfer', 'pending_transaction')
       order by external_created_at, id
    `);
    const items = rows.map((r) => ({
      increaseObjectType: String(r.object_type),
      increaseObjectId: String(r.external_id),
      status: toNullableString(r.status),
      description: toNullableString(r.description),
      amountCents: toSafeInteger(r.amount_cents),
      runningCents: toSafeInteger(r.running_cents),
      createdAt: toNullableIso(r.external_created_at),
      expectedAt: toNullableIso(r.expected_at),
    }));
    const totalCents = items.at(-1)?.runningCents ?? 0;
    return { figure, items, totalCents, figureCents: expected, matches: totalCents === expected, balances };
  }

  const accounts = FIGURE_ACCOUNTS[figure];
  const rows = await exec.execute<Record<string, unknown>>(sql`
    select l.id as line_id, j.id as journal_id, j.kind, j.description, l.ledger_account_code, l.amount_cents,
           sum(l.amount_cents) over (order by j.effective_at, j.id, l.id) as running_cents,
           j.external_object_type, j.external_object_id, j.increase_event_id, e.category as event_category,
           j.effective_at, j.recorded_at, j.source, j.idempotency_key, j.related_journal_id
      from ledger_lines l
      join journal_entries j on j.id = l.journal_id
      left join webhook_events e on e.increase_event_id = j.increase_event_id
     where j.business_account_id = ${businessAccountId}
       and l.ledger_account_code in (${sql.join(
         accounts.map((a) => sql`${a}`),
         sql`, `,
       )})
     order by j.effective_at, j.id, l.id
  `);
  const lines = rows.map((r) => ({
    lineId: toSafeInteger(r.line_id),
    journalId: toSafeInteger(r.journal_id),
    kind: String(r.kind),
    description: toNullableString(r.description),
    account: String(r.ledger_account_code) as LedgerAccountCode,
    amountCents: toSafeInteger(r.amount_cents),
    runningCents: toSafeInteger(r.running_cents),
    increaseObjectType: toNullableString(r.external_object_type),
    increaseObjectId: toNullableString(r.external_object_id),
    increaseEventId: toNullableString(r.increase_event_id),
    eventCategory: toNullableString(r.event_category),
    effectiveAt: toIso(r.effective_at),
    recordedAt: toIso(r.recorded_at),
    source: String(r.source),
    idempotencyKey: String(r.idempotency_key),
    relatedJournalId: toNullableInteger(r.related_journal_id),
  }));
  const totalCents = lines.at(-1)?.runningCents ?? 0;
  return { figure, lines, totalCents, figureCents: expected, matches: totalCents === expected, balances };
}
