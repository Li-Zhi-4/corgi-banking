import { sql } from "drizzle-orm";
import type { Executor } from "@/lib/db/client";
import { toNullableIso, toSafeInteger } from "@/lib/db/values";
import { journalTitle } from "@/lib/ops/journal-labels";

/** A reconciliation item in words: what it is, who the other side was, when Increase says it happened. */
export interface ReconItemInfo {
  /** Null when we never received the object (no mirror, no journal): the page names it by type. */
  title: string | null;
  counterparty: string | null;
  /** Increase's time for the object. */
  at: string | null;
  /** Our journals for the object, oldest first. */
  journalIds: number[];
  /** For a hold: how much it first held, e.g. 8000 for an $80.00 authorization. */
  firstHeldCents: number | null;
}

function humanize(text: string): string {
  const t = text.replace(/_/g, " ");
  return t.charAt(0).toUpperCase() + t.slice(1);
}

/**
 * Plain-English details for a run's items, by Increase object ID, from our mirror of each object
 * and the journals we wrote for it. Items without an ID (a journal Increase doesn't know) get none.
 */
export async function describeReconItems(exec: Executor, externalIds: string[]): Promise<Map<string, ReconItemInfo>> {
  const ids = [...new Set(externalIds)];
  if (ids.length === 0) return new Map();
  const rows = await exec.execute<Record<string, unknown>>(sql`
    select x.id as external_id, m.object_type, m.external_created_at,
           m.payload -> 'source' ->> 'category' as source_category,
           coalesce(
             m.payload -> 'source' -> (m.payload -> 'source' ->> 'category') ->> 'merchant_descriptor',
             m.payload ->> 'description'
           ) as described,
           (select coalesce(ea.institution_name, ea.holder_name) || coalesce(' ••' || ea.mask, '')
              from outbound_payments p join external_accounts ea on ea.id = p.external_account_id
             where p.increase_ach_transfer_id = m.payload -> 'source' -> (m.payload -> 'source' ->> 'category') ->> 'transfer_id'
             limit 1) as payee,
           j.journal_ids, j.kinds, j.first_held, j.first_description
      from unnest(array[${sql.join(ids.map((id) => sql`${id}`), sql`, `)}]::text[]) as x(id)
      left join external_objects m on m.provider = 'increase' and m.external_id = x.id
      left join lateral (
        select array_agg(je.id order by je.id) as journal_ids,
               array_agg(je.kind order by je.id) as kinds,
               min(je.description) as first_description,
               (select -sum(l.amount_cents) from ledger_lines l join journal_entries h on h.id = l.journal_id
                 where h.external_object_id = x.id and h.kind = 'hold_placed' and l.ledger_account_code = 'cust_holds') as first_held
          from journal_entries je
         where je.external_object_id = x.id
      ) j on true
  `);
  const out = new Map<string, ReconItemInfo>();
  for (const r of rows) {
    const kinds = Array.isArray(r.kinds) ? (r.kinds as string[]) : [];
    const objectType = typeof r.object_type === "string" ? r.object_type : null;
    const source = typeof r.source_category === "string" ? r.source_category : null;
    // A Transaction is named by the journal it posted (the first non-hold one), else by its source.
    const posted = kinds.find((k) => !k.startsWith("hold_"));
    const title =
      objectType === "pending_transaction"
        ? "Hold"
        : posted
          ? journalTitle(posted)
          : source
            ? humanize(source)
            : objectType
              ? humanize(objectType)
              : null;
    const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
    out.set(String(r.external_id), {
      title,
      counterparty: text(r.payee) ?? text(r.described) ?? text(r.first_description),
      at: toNullableIso(r.external_created_at),
      journalIds: Array.isArray(r.journal_ids) ? (r.journal_ids as unknown[]).map((v) => toSafeInteger(v)) : [],
      firstHeldCents: r.first_held === null || r.first_held === undefined ? null : toSafeInteger(r.first_held),
    });
  }
  return out;
}
