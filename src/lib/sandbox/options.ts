import { sql } from "drizzle-orm";
import type { Executor } from "@/lib/db/client";
import { toIso, toNullableIso, toNullableString, toSafeInteger } from "@/lib/db/values";

/**
 * What the Sandbox drawer offers for the current account, so it only offers valid actions (PLAN
 * risk 5): open card holds to settle, reverse, increment or expire; settled charges with something
 * left to refund; outbound ACH payments the network can still submit, settle or return; and stored
 * events to replay or duplicate. Amounts are ledger sums.
 */

export interface OpenHold {
  pendingTransactionId: string;
  cardPaymentId: string;
  merchant: string | null;
  /** Our current hold for it (< 0). */
  heldCents: number;
  authorizedAt: string;
  expiresAt: string | null;
}

export interface SettledCharge {
  transactionId: string;
  merchant: string | null;
  /** The settlement, customer side (< 0). */
  postedCents: number;
  /** Refunds already linked to it (≥ 0). */
  refundedCents: number;
  settledAt: string;
}

export interface ReplayableEvent {
  eventId: string;
  category: string;
  associatedObjectType: string | null;
  associatedObjectId: string;
  eventCreatedAt: string | null;
  description: string | null;
  /** Kind of money movement on the object, for the label (e.g. card_settlement). */
  sourceCategory: string | null;
}

/** An outbound ACH payment the ACH network can still act on (not returned, rejected or canceled). */
export interface OutboundPaymentOption {
  paymentId: string;
  amountCents: number;
  payee: string;
  /** Increase's status: `pending_submission`, `submitted`, … */
  increaseStatus: string | null;
  settled: boolean;
  createdAt: string;
}

export interface DrawerOptions {
  openHolds: OpenHold[];
  settledCharges: SettledCharge[];
  outboundPayments: OutboundPaymentOption[];
  events: ReplayableEvent[];
}

export async function getOutboundPaymentOptions(exec: Executor, businessAccountId: string): Promise<OutboundPaymentOption[]> {
  const rows = await exec.execute<Record<string, unknown>>(sql`
    select p.id, p.amount_cents, p.increase_status, p.settled_at, p.created_at, x.institution_name, x.mask
      from outbound_payments p
      join external_accounts x on x.id = p.external_account_id
     where p.business_account_id = ${businessAccountId}
       and p.increase_ach_transfer_id is not null
       and p.status in ('pending', 'completed')
     order by p.created_at desc
     limit 25
  `);
  return rows.map((r) => ({
    paymentId: String(r.id),
    amountCents: toSafeInteger(r.amount_cents),
    payee: `${toNullableString(r.institution_name) ?? "Linked bank"} ••${toNullableString(r.mask) ?? "????"}`,
    increaseStatus: toNullableString(r.increase_status),
    settled: r.settled_at !== null,
    createdAt: toIso(r.created_at),
  }));
}

export async function getOpenHolds(exec: Executor, businessAccountId: string): Promise<OpenHold[]> {
  const rows = await exec.execute<Record<string, unknown>>(sql`
    select o.external_id,
           o.payload -> 'source' -> 'card_authorization' ->> 'card_payment_id' as card_payment_id,
           o.payload ->> 'description' as merchant,
           o.external_created_at,
           o.payload -> 'source' -> 'card_authorization' ->> 'expires_at' as expires_at,
           h.held_cents
      from external_objects o
      join lateral (
        select sum(l.amount_cents) as held_cents
          from journal_entries j
          join ledger_lines l on l.journal_id = j.id and l.ledger_account_code = 'cust_holds'
         where j.external_object_type = 'pending_transaction' and j.external_object_id = o.external_id
      ) h on true
     where o.business_account_id = ${businessAccountId}
       and o.provider = 'increase'
       and o.object_type = 'pending_transaction'
       and o.status = 'pending'
       and o.payload -> 'source' ->> 'category' = 'card_authorization'
       and h.held_cents < 0
     order by o.external_created_at desc, o.id desc
  `);
  return rows.map((r) => ({
    pendingTransactionId: String(r.external_id),
    cardPaymentId: String(r.card_payment_id),
    merchant: toNullableString(r.merchant),
    heldCents: toSafeInteger(r.held_cents),
    authorizedAt: toIso(r.external_created_at),
    expiresAt: toNullableIso(r.expires_at),
  }));
}

export async function getSettledCharges(exec: Executor, businessAccountId: string): Promise<SettledCharge[]> {
  const rows = await exec.execute<Record<string, unknown>>(sql`
    select j.external_object_id, j.description, j.effective_at,
           (select sum(l.amount_cents) from ledger_lines l
             where l.journal_id = j.id and l.ledger_account_code = 'cust_posted') as posted_cents,
           coalesce((select sum(l.amount_cents)
                       from journal_entries r
                       join ledger_lines l on l.journal_id = r.id and l.ledger_account_code = 'cust_posted'
                      where r.kind = 'card_refund' and r.related_journal_id = j.id), 0) as refunded_cents
      from journal_entries j
     where j.business_account_id = ${businessAccountId}
       and j.kind = 'card_settlement'
     order by j.effective_at desc, j.id desc
  `);
  return rows
    .map((r) => ({
      transactionId: String(r.external_object_id),
      merchant: toNullableString(r.description),
      postedCents: toSafeInteger(r.posted_cents),
      refundedCents: toSafeInteger(r.refunded_cents),
      settledAt: toIso(r.effective_at),
    }))
    .filter((c) => c.postedCents < 0 && c.refundedCents < -c.postedCents);
}

/**
 * Events Increase sent about this account's objects that moved money, newest first. Our own forged
 * events are left out: replaying a forgery demonstrates nothing new.
 */
export async function getReplayableEvents(exec: Executor, businessAccountId: string, limit = 25): Promise<ReplayableEvent[]> {
  const rows = await exec.execute<Record<string, unknown>>(sql`
    select e.increase_event_id, e.category, e.associated_object_type, e.associated_object_id, e.event_created_at,
           coalesce(o.payload ->> 'description', o.payload ->> 'originator_company_name') as description,
           o.payload -> 'source' ->> 'category' as source_category
      from webhook_events e
      join external_objects o on o.provider = 'increase' and o.external_id = e.associated_object_id
     where o.business_account_id = ${businessAccountId}
       and e.status = 'applied'
       and (e.category = 'transaction.created' or e.category like 'pending_transaction.%')
       and not exists (select 1 from webhook_deliveries d
                        where d.increase_event_id = e.increase_event_id and d.source = 'demo_forged')
     order by e.event_created_at desc nulls last, e.id desc
     limit ${limit}
  `);
  return rows.map((r) => ({
    eventId: String(r.increase_event_id),
    category: String(r.category),
    associatedObjectType: toNullableString(r.associated_object_type),
    associatedObjectId: String(r.associated_object_id),
    eventCreatedAt: toNullableIso(r.event_created_at),
    description: toNullableString(r.description),
    sourceCategory: toNullableString(r.source_category),
  }));
}

export async function getDrawerOptions(exec: Executor, businessAccountId: string): Promise<DrawerOptions> {
  const [openHolds, settledCharges, outboundPayments, events] = await Promise.all([
    getOpenHolds(exec, businessAccountId),
    getSettledCharges(exec, businessAccountId),
    getOutboundPaymentOptions(exec, businessAccountId),
    getReplayableEvents(exec, businessAccountId),
  ]);
  return { openHolds, settledCharges, outboundPayments, events };
}
