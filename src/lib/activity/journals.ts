import { type SQL, sql } from "drizzle-orm";

/**
 * The shared base of the History and Card views: every journal of one business account, with its
 * customer-side amounts summed from its ledger lines, and the IDs that tie it to one money movement.
 *
 * The IDs (which hold, card payment or transfer a journal belongs to) come from our mirrors of the
 * Increase objects. Amounts never do: they are always sums of ledger lines (CLAUDE.md money rules).
 *
 * `movement_key` groups journals into one money movement (one History row):
 *  - `refund:{txn}`   a card refund, always its own row (it lands on a new card payment, SPIKE Q3)
 *  - `card:{cp}`      a card authorization's holds and its settlements, by card payment
 *  - `ach:{transfer}` an outbound ACH transfer's hold, posting and return
 *  - `inbound:{id}`   an inbound ACH credit
 *  - `hold:{pt}`      any other hold
 *  - `journal:{id}`   anything else (unmapped, adjustments)
 * `related_movement_key` is the movement a journal points at through `related_journal_id`, which is
 * how a refund row finds the charge it refunds.
 */
export function keyedJournalsCte(businessAccountId: string): SQL {
  return sql`
    with jl as (
      select j.id, j.kind, j.effective_at, j.recorded_at, j.description,
             j.external_object_type, j.external_object_id, j.increase_event_id,
             j.related_journal_id, j.link_method, j.idempotency_key, j.source,
             coalesce(sum(l.amount_cents) filter (where l.ledger_account_code = 'cust_posted'), 0) as posted_cents,
             coalesce(sum(l.amount_cents) filter (where l.ledger_account_code = 'cust_holds'), 0) as hold_cents
        from journal_entries j
        join ledger_lines l on l.journal_id = j.id
       where j.business_account_id = ${businessAccountId}
       group by j.id
    ),
    enriched as (
      select jl.*,
             o.payload -> 'source' ->> 'category' as source_category,
             case when jl.external_object_type = 'pending_transaction' then jl.external_object_id
                  else o.payload -> 'source' -> 'card_settlement' ->> 'pending_transaction_id'
             end as hold_id,
             coalesce(o.payload -> 'source' -> 'card_authorization' ->> 'card_payment_id',
                      o.payload -> 'source' -> 'card_settlement' ->> 'card_payment_id') as card_payment_id,
             coalesce(o.payload -> 'source' -> 'ach_transfer_instruction' ->> 'transfer_id',
                      o.payload -> 'source' -> 'ach_transfer_intention' ->> 'transfer_id',
                      o.payload -> 'source' -> 'ach_transfer_return' ->> 'transfer_id',
                      o.payload -> 'source' -> 'ach_transfer_rejection' ->> 'transfer_id') as ach_transfer_id,
             o.payload -> 'source' -> 'inbound_ach_transfer' ->> 'transfer_id' as inbound_transfer_id
        from jl
        left join external_objects o
          on o.provider = 'increase' and o.external_id = jl.external_object_id
    ),
    keyed0 as (
      select e.*,
             case
               when e.kind = 'card_refund' then 'refund:' || coalesce(e.external_object_id, e.id::text)
               when e.card_payment_id is not null then 'card:' || e.card_payment_id
               when e.ach_transfer_id is not null then 'ach:' || e.ach_transfer_id
               when e.inbound_transfer_id is not null then 'inbound:' || e.inbound_transfer_id
               when e.hold_id is not null then 'hold:' || e.hold_id
               else 'journal:' || e.id::text
             end as movement_key
        from enriched e
    ),
    keyed as (
      select k.*,
             r.movement_key as related_movement_key,
             case when k.hold_id is null then null
                  else sum(k.hold_cents) over (partition by k.hold_id order by k.effective_at, k.id)
             end as hold_after_cents
        from keyed0 k
        left join keyed0 r on r.id = k.related_journal_id
    )
  `;
}
