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
  /** The running total after this line's event: every line one event wrote shows the same total. */
  runningCents: number;
  /** Which event step this line belongs to (1, 2, …): the lines one event wrote are one step. */
  step: number;
  /** The last line of its step, where the step's running total is shown. */
  lastInStep: boolean;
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

/**
 * `asOf` (ops balances) keeps only lines whose journal's `effective_at <= asOf`, so the running total
 * stops there and ends at `getBalances(…, { asOf })`. Pending incoming ignores it: the mirror has no
 * history, so it is always "now". Without `options` the result is exactly what the owner page shows.
 */
export async function getBreakdown(
  exec: Executor,
  businessAccountId: string,
  figure: Figure,
  options: { asOf?: Date } = {},
): Promise<Breakdown> {
  const balances = await getBalances(exec, businessAccountId, options.asOf ? { asOf: options.asOf } : undefined);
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
  const asOfFilter = options.asOf ? sql`and j.effective_at <= ${options.asOf.toISOString()}::timestamptz` : sql``;
  // The running total is taken after each event, not after each line (PLAN §A): an event that
  // shrinks a hold and posts its charge together reads $420 → $420, never a step through $485.
  // A journal with no event (an adjustment) is a step of its own. Steps run in time order.
  const rows = await exec.execute<Record<string, unknown>>(sql`
    with lines as (
      select l.id as line_id, j.id as journal_id, j.kind, j.description, l.ledger_account_code, l.amount_cents,
             j.external_object_type, j.external_object_id, j.increase_event_id,
             j.effective_at, j.recorded_at, j.source, j.idempotency_key, j.related_journal_id,
             coalesce('event:' || j.increase_event_id, 'journal:' || j.id) as step_key
        from ledger_lines l
        join journal_entries j on j.id = l.journal_id
       where j.business_account_id = ${businessAccountId}
         and l.ledger_account_code in (${sql.join(
           accounts.map((a) => sql`${a}`),
           sql`, `,
         )})
         ${asOfFilter}
    ),
    steps as (
      select step_key, min(effective_at) as step_at, min(journal_id) as step_journal
        from lines
       group by step_key
    )
    select lines.*, e.category as event_category,
           sum(lines.amount_cents) over (order by s.step_at, s.step_journal) as running_cents,
           dense_rank() over (order by s.step_at, s.step_journal) as step
      from lines
      join steps s using (step_key)
      left join webhook_events e on e.increase_event_id = lines.increase_event_id
     order by s.step_at, s.step_journal, lines.effective_at, lines.journal_id, lines.line_id
  `);
  const lines = rows.map((r, i) => ({
    lineId: toSafeInteger(r.line_id),
    journalId: toSafeInteger(r.journal_id),
    kind: String(r.kind),
    description: toNullableString(r.description),
    account: String(r.ledger_account_code) as LedgerAccountCode,
    amountCents: toSafeInteger(r.amount_cents),
    runningCents: toSafeInteger(r.running_cents),
    step: toSafeInteger(r.step),
    lastInStep: i === rows.length - 1 || toSafeInteger(rows[i + 1].step) !== toSafeInteger(r.step),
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
