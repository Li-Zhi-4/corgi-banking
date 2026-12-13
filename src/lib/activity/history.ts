import { sql } from "drizzle-orm";
import type { Executor } from "@/lib/db/client";
import {
  toIntegerArray,
  toIso,
  toNullableInteger,
  toNullableIso,
  toNullableString,
  toSafeInteger,
  toStringArray,
} from "@/lib/db/values";
import { keyedJournalsCte } from "./journals";

/**
 * Transaction history (PLAN §A, owner flow steps 4–6): one row per money movement, newest first.
 *
 * - A card authorization and its settlements are one row: "Hold −$80" while it's held, then
 *   "Posted −$65 (hold of $80 released)" once it settles. A refund is its own row, linked both ways.
 * - Each row says, in plain words, where the money came from or went to: an outbound payment is
 *   "Transfer to Tartan Bank ••0000" from our own payment record (Increase's description for it is
 *   the bank-statement text we sent, "CORGI COFFEE CO CORGI COFFEE CO"), with the account it
 *   left and the memo on a second line; a card row names the debit card.
 * - Every figure is a sum of ledger lines, done in SQL. Rows that aren't in the ledger at all
 *   (a declined authorization, an inbound ACH that hasn't been accepted) carry Increase's amount in
 *   `notInLedgerCents` and are shown as having no balance effect.
 */

export type HistoryChip = "Hold" | "Posted" | "Released" | "Refunded" | "Returned" | "Declined" | "Incoming";
export type HistoryKind = "card" | "refund" | "inbound_ach" | "ach_out" | "declined" | "other";

export interface HistoryRow {
  key: string;
  kind: HistoryKind;
  description: string;
  /** A second line under the description: which account or card, and a payment's memo. */
  secondary: string | null;
  startedAt: string;
  lastActivityAt: string;
  /** Status shown first. */
  status: HistoryChip;
  chips: HistoryChip[];
  /** Declined authorizations: no balance effect. */
  greyed: boolean;
  /** Effect on the ledger balance: Σ cust_posted. */
  postedCents: number;
  /** Still held now: Σ cust_holds (≤ 0). */
  heldCents: number;
  /** Every hold ever placed for it, summed (≤ 0): −8000 for an $80 authorization. */
  holdPlacedCents: number;
  /** Refunds linked to this row (≥ 0). */
  refundedCents: number;
  /** Increase's amount for a row with no ledger effect (declined, or incoming not yet accepted). */
  notInLedgerCents: number | null;
  refundOf: { key: string; description: string | null } | null;
  refundedBy: string[];
  /** Set while a card hold is open: when Increase will expire it. */
  holdExpiresAt: string | null;
  /** Set for a pending inbound ACH: when Increase expects to accept it. */
  expectedAt: string | null;
  unmapped: boolean;
  journalIds: number[];
  increaseObjectIds: string[];
}

interface MovementRow {
  movement_key: string;
  started_at: unknown;
  last_at: unknown;
  description: string | null;
  posted_cents: unknown;
  hold_now_cents: unknown;
  hold_placed_cents: unknown;
  settlement_count: unknown;
  return_count: unknown;
  unmapped_count: unknown;
  related_movement_key: string | null;
  related_description: string | null;
  refunded_cents: unknown;
  refund_keys: unknown;
  journal_ids: unknown;
  object_ids: unknown;
  hold_expires_at: unknown;
}

export async function getHistory(exec: Executor, businessAccountId: string): Promise<HistoryRow[]> {
  const movements = await exec.execute<Record<string, unknown>>(sql`
    ${keyedJournalsCte(businessAccountId)},
    movements as (
      select movement_key,
             min(effective_at) as started_at,
             max(effective_at) as last_at,
             (array_agg(description order by effective_at, id) filter (where description is not null))[1] as description,
             sum(posted_cents) as posted_cents,
             sum(hold_cents) as hold_now_cents,
             coalesce(sum(hold_cents) filter (where hold_cents < 0), 0) as hold_placed_cents,
             count(*) filter (where kind = 'card_settlement') as settlement_count,
             count(*) filter (where kind = 'ach_out_returned') as return_count,
             count(*) filter (where kind = 'unmapped') as unmapped_count,
             max(related_movement_key) filter (where kind = 'card_refund') as related_movement_key,
             max(hold_id) as hold_id,
             array_agg(id order by effective_at, id) as journal_ids,
             array_agg(distinct external_object_id) filter (where external_object_id is not null) as object_ids
        from keyed
       group by movement_key
    ),
    refunds as (
      select related_movement_key as movement_key,
             sum(posted_cents) as refunded_cents,
             array_agg(distinct movement_key) as refund_keys
        from keyed
       where kind = 'card_refund' and related_movement_key is not null
       group by related_movement_key
    )
    select m.*,
           rel.description as related_description,
           coalesce(r.refunded_cents, 0) as refunded_cents,
           r.refund_keys,
           case when m.hold_now_cents < 0
                then o.payload -> 'source' -> 'card_authorization' ->> 'expires_at' end as hold_expires_at
      from movements m
      left join refunds r on r.movement_key = m.movement_key
      left join movements rel on rel.movement_key = m.related_movement_key
      left join external_objects o on o.provider = 'increase' and o.external_id = m.hold_id
  `);

  const rows: HistoryRow[] = movements.map((raw) => buildRow(raw as unknown as MovementRow));
  const keys = new Set(rows.map((r) => r.key));

  // Who and where, for the description column: our own payment records (payee and memo), the
  // account's number and the card's last 4.
  const [where] = await exec.execute<Record<string, unknown>>(sql`
    select b.account_number_last4,
           (select c.last4 from cards c where c.business_account_id = b.id and c.last4 is not null
             limit 1) as card_last4
      from business_accounts b
     where b.id = ${businessAccountId}`);
  const checking = where?.account_number_last4 ? `checking ••${String(where.account_number_last4)}` : "checking";
  const card = where?.card_last4 ? `debit card ••${String(where.card_last4)}` : "debit card";
  const payments = await exec.execute<Record<string, unknown>>(sql`
    select p.increase_ach_transfer_id as transfer_id, p.memo,
           coalesce(x.institution_name, x.holder_name) as payee, x.mask
      from outbound_payments p
      join external_accounts x on x.id = p.external_account_id
     where p.business_account_id = ${businessAccountId}
       and p.increase_ach_transfer_id is not null`);
  const paymentByTransfer = new Map(payments.map((r) => [String(r.transfer_id), r]));
  for (const row of rows) {
    if (row.kind === "ach_out") {
      const payment = paymentByTransfer.get(row.key.slice("ach:".length));
      if (payment) {
        const payee = `${toNullableString(payment.payee) ?? "linked bank"}${payment.mask ? ` ••${String(payment.mask)}` : ""}`;
        const memo = toNullableString(payment.memo);
        row.description = `Transfer to ${payee}`;
        row.secondary = `From ${checking}${memo ? ` · “${memo}”` : ""}`;
      } else {
        row.secondary = `From ${checking}`;
      }
    } else if (row.kind === "card") {
      row.secondary = capitalize(card);
    } else if (row.kind === "refund") {
      row.secondary = capitalize(card);
    } else if (row.kind === "inbound_ach") {
      row.secondary = `Into ${checking}`;
    }
  }

  // Money that isn't in the ledger: inbound ACH not yet accepted, and declined authorizations.
  const mirrors = await exec.execute<Record<string, unknown>>(sql`
    select object_type, external_id, status, amount_cents, external_created_at,
           coalesce(payload ->> 'originator_company_name', payload ->> 'description') as description,
           payload ->> 'automatically_resolves_at' as expected_at
      from external_objects
     where business_account_id = ${businessAccountId}
       and provider = 'increase'
       and ((object_type = 'inbound_ach_transfer' and status = 'pending')
            or object_type = 'declined_transaction')
  `);
  for (const m of mirrors) {
    const declined = m.object_type === "declined_transaction";
    const key = `${declined ? "declined" : "inbound"}:${String(m.external_id)}`;
    if (keys.has(key)) continue;
    const at = toNullableIso(m.external_created_at) ?? new Date(0).toISOString();
    rows.push({
      key,
      kind: declined ? "declined" : "inbound_ach",
      description: toNullableString(m.description) ?? (declined ? "Declined authorization" : "Inbound ACH"),
      secondary: declined ? capitalize(card) : `Into ${checking}`,
      startedAt: at,
      lastActivityAt: at,
      status: declined ? "Declined" : "Incoming",
      chips: [declined ? "Declined" : "Incoming"],
      greyed: declined,
      postedCents: 0,
      heldCents: 0,
      holdPlacedCents: 0,
      refundedCents: 0,
      notInLedgerCents: toNullableInteger(m.amount_cents),
      refundOf: null,
      refundedBy: [],
      holdExpiresAt: null,
      expectedAt: declined ? null : toNullableIso(m.expected_at),
      unmapped: false,
      journalIds: [],
      increaseObjectIds: [String(m.external_id)],
    });
  }

  return rows.sort((a, b) => (a.startedAt === b.startedAt ? b.key.localeCompare(a.key) : b.startedAt.localeCompare(a.startedAt)));
}

const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

function kindOf(key: string): HistoryKind {
  if (key.startsWith("card:")) return "card";
  if (key.startsWith("refund:")) return "refund";
  if (key.startsWith("inbound:")) return "inbound_ach";
  if (key.startsWith("ach:")) return "ach_out";
  return "other";
}

function buildRow(m: MovementRow): HistoryRow {
  const kind = kindOf(m.movement_key);
  const postedCents = toSafeInteger(m.posted_cents);
  const heldCents = toSafeInteger(m.hold_now_cents);
  const holdPlacedCents = toSafeInteger(m.hold_placed_cents);
  const refundedCents = toSafeInteger(m.refunded_cents);
  const settlements = toSafeInteger(m.settlement_count);
  const returns = toSafeInteger(m.return_count);

  const chips: HistoryChip[] = [];
  let status: HistoryChip;
  if (kind === "card") {
    if (settlements > 0) status = "Posted";
    else if (heldCents < 0) status = "Hold";
    else status = "Released";
    chips.push(status);
    if (status === "Posted" && heldCents < 0) chips.push("Hold");
  } else if (kind === "ach_out") {
    status = returns > 0 ? "Returned" : heldCents < 0 ? "Hold" : "Posted";
    chips.push(status);
  } else {
    status = heldCents < 0 && postedCents === 0 ? "Hold" : "Posted";
    chips.push(status);
  }
  if (refundedCents > 0) chips.push("Refunded");

  return {
    key: m.movement_key,
    kind,
    description: m.description ?? "Ledger entry",
    secondary: null,
    startedAt: toIso(m.started_at),
    lastActivityAt: toIso(m.last_at),
    status,
    chips,
    greyed: false,
    postedCents,
    heldCents,
    holdPlacedCents,
    refundedCents,
    notInLedgerCents: null,
    refundOf: m.related_movement_key ? { key: m.related_movement_key, description: m.related_description } : null,
    refundedBy: toStringArray(m.refund_keys),
    holdExpiresAt: toNullableIso(m.hold_expires_at),
    expectedAt: null,
    unmapped: toSafeInteger(m.unmapped_count) > 0,
    journalIds: toIntegerArray(m.journal_ids),
    increaseObjectIds: toStringArray(m.object_ids),
  };
}
