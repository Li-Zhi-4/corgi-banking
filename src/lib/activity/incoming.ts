import { sql } from "drizzle-orm";
import type { Executor } from "@/lib/db/client";
import { toIso, toNullableInteger, toNullableIso, toNullableString } from "@/lib/db/values";

/**
 * Incoming funds (PLAN §A, owner flow step 3): inbound ACH credits, Pending → Available.
 *
 * Increase creates no Pending Transaction for them (SPIKE Q4): while pending, the money is only on
 * the inbound ACH transfer object, which is what "Pending incoming" sums, and its expected time is
 * `automatically_resolves_at`. Once Increase accepts it, a Transaction posts and the amount shown is
 * the ledger's (Σ cust_posted of that journal).
 */

export type IncomingStatus = "pending" | "available" | "declined" | "returned";

export interface IncomingRow {
  inboundTransferId: string;
  sender: string | null;
  entryDescription: string | null;
  status: IncomingStatus;
  /** Increase's amount on the transfer, shown while it is pending (not in the ledger yet). */
  amountCents: number | null;
  /** The ledger's posted amount once accepted. */
  postedCents: number | null;
  receivedAt: string;
  expectedAt: string | null;
  acceptedAt: string | null;
  journalId: number | null;
  transactionId: string | null;
}

export async function getIncomingFunds(exec: Executor, businessAccountId: string): Promise<IncomingRow[]> {
  const rows = await exec.execute<Record<string, unknown>>(sql`
    select o.external_id, o.status, o.amount_cents, o.external_created_at,
           o.payload ->> 'originator_company_name' as sender,
           o.payload ->> 'originator_company_entry_description' as entry_description,
           o.payload ->> 'automatically_resolves_at' as expected_at,
           o.payload -> 'acceptance' ->> 'accepted_at' as accepted_at,
           c.journal_id, c.transaction_id, c.posted_cents, c.effective_at as posted_at
      from external_objects o
      left join lateral (
        select j.id as journal_id, j.external_object_id as transaction_id, j.effective_at,
               sum(l.amount_cents) filter (where l.ledger_account_code = 'cust_posted') as posted_cents
          from journal_entries j
          join ledger_lines l on l.journal_id = j.id
          join external_objects t on t.provider = 'increase' and t.external_id = j.external_object_id
         where j.business_account_id = ${businessAccountId}
           and j.kind = 'inbound_ach_credit'
           and t.payload -> 'source' -> 'inbound_ach_transfer' ->> 'transfer_id' = o.external_id
         group by j.id
         limit 1
      ) c on true
     where o.business_account_id = ${businessAccountId}
       and o.provider = 'increase'
       and o.object_type = 'inbound_ach_transfer'
     order by o.external_created_at desc nulls last, o.id desc
  `);
  return rows.map((r) => {
    const posted = r.journal_id !== null && r.journal_id !== undefined;
    const raw = String(r.status ?? "pending");
    const status: IncomingStatus =
      raw === "returned" ? "returned" : raw === "declined" ? "declined" : posted || raw === "accepted" ? "available" : "pending";
    return {
      inboundTransferId: String(r.external_id),
      sender: toNullableString(r.sender),
      entryDescription: toNullableString(r.entry_description),
      status,
      amountCents: toNullableInteger(r.amount_cents),
      postedCents: toNullableInteger(r.posted_cents),
      receivedAt: r.external_created_at ? toIso(r.external_created_at) : new Date(0).toISOString(),
      expectedAt: toNullableIso(r.expected_at),
      acceptedAt: toNullableIso(r.accepted_at) ?? toNullableIso(r.posted_at),
      journalId: toNullableInteger(r.journal_id),
      transactionId: toNullableString(r.transaction_id),
    };
  });
}
