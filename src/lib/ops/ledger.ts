import { type SQL, sql } from "drizzle-orm";
import type { Executor } from "@/lib/db/client";
import { JOURNAL_KINDS, JOURNAL_SOURCES, type LedgerAccountCode } from "@/lib/db/schema";
import { kindsMatching } from "@/lib/ops/journal-labels";
import { toIso, toNullableInteger, toNullableIso, toNullableString, toSafeInteger } from "@/lib/db/values";

/**
 * The ops ledger explorer: every journal and its lines, read-only. Amounts are always sums of ledger
 * lines; the mirror payload is shown for context only (CLAUDE.md money rules).
 */

export const JOURNALS_PAGE_SIZE = 50;

export interface JournalFilters {
  /** A business account's ID, or "all". */
  businessAccountId: string | "all";
  kind?: string;
  source?: string;
  /** Matches an external object ID exactly or by prefix (`transaction_` finds every Transaction). */
  externalId?: string;
  idempotencyKeyPrefix?: string;
  faultInjected?: boolean;
  /** effective_at >= from */
  effectiveFrom?: Date;
  /** effective_at <= to */
  effectiveTo?: Date;
  /** The search bar: matched against the journal number, description, customer, kind, source, IDs and amount. */
  q?: string;
  page?: number;
  pageSize?: number;
}

export type JournalBadge = "fault_injected" | "correction" | "adjustment" | "refund link" | "linked";

export interface JournalRow {
  id: number;
  businessAccountId: string;
  businessAccountName: string;
  effectiveAt: string;
  recordedAt: string;
  kind: string;
  source: string;
  description: string | null;
  externalObjectType: string | null;
  externalObjectId: string | null;
  idempotencyKey: string;
  increaseEventId: string | null;
  /** Σ of this journal's cust_posted and cust_holds lines: what it did to the customer's available. */
  customerCents: number;
  /** For a transfer we sent (its hold or its posting): the recipient, e.g. "Ginger Star ••4395". */
  payee: string | null;
  relatedJournalId: number | null;
  correctsJournalId: number | null;
  adjustmentId: string | null;
  faultInjected: boolean;
  badges: JournalBadge[];
}

export interface JournalList {
  rows: JournalRow[];
  total: number;
  page: number;
  pageSize: number;
}

/** LIKE treats % and _ as wildcards; IDs contain underscores, so escape them for a literal prefix. */
function likePrefix(value: string): string {
  return `${value.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

/**
 * The recipient of the transfer a journal belongs to: the journal's object is the transfer's hold
 * (source ach_transfer_instruction) or its Transaction (ach_transfer_intention / _return / _rejection),
 * both of which name the transfer.
 */
const JOURNAL_PAYEE = sql`(select coalesce(x.institution_name, x.holder_name) || coalesce(' ••' || x.mask, '')
    from external_objects m
    join outbound_payments p
      on p.increase_ach_transfer_id = m.payload -> 'source' -> (m.payload -> 'source' ->> 'category') ->> 'transfer_id'
    join external_accounts x on x.id = p.external_account_id
   where m.provider = 'increase' and m.external_id = j.external_object_id
   limit 1)`;

/**
 * Everything a ledger row shows, as one string for the search bar: "#54", the description, the
 * customer, kind and source, the external object, idempotency key and event IDs, and the customer
 * amount written "$96.00" and "96.00" (and "2,400.00" / "2400.00").
 */
const JOURNAL_SEARCH_TEXT = sql`concat_ws(' ',
  '#' || j.id::text, j.description, ${JOURNAL_PAYEE},
  (select b2.name from business_accounts b2 where b2.id = j.business_account_id),
  j.kind, j.source, j.external_object_type, j.external_object_id, j.idempotency_key, j.increase_event_id,
  (select '$' || to_char(abs(coalesce(sum(l.amount_cents), 0)) / 100.0, 'FM999,999,999,990.00') || ' ' ||
          to_char(abs(coalesce(sum(l.amount_cents), 0)) / 100.0, 'FM999999999990.00')
     from ledger_lines l where l.journal_id = j.id and l.ledger_account_code in ('cust_posted', 'cust_holds')))`;

/** `%text%` for ILIKE, with the wildcards in the user's text escaped. */
function likeContains(value: string): string {
  return `%${value.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

function badgesOf(r: {
  kind: string;
  faultInjected: boolean;
  correctsJournalId: number | null;
  adjustmentId: string | null;
  relatedJournalId: number | null;
}): JournalBadge[] {
  const badges: JournalBadge[] = [];
  if (r.faultInjected) badges.push("fault_injected");
  if (r.correctsJournalId !== null) badges.push("correction");
  if (r.adjustmentId !== null || r.kind === "adjustment") badges.push("adjustment");
  if (r.relatedJournalId !== null) badges.push(r.kind === "card_refund" ? "refund link" : "linked");
  return badges;
}

function toJournalRow(r: Record<string, unknown>): JournalRow {
  const base = {
    id: toSafeInteger(r.id),
    businessAccountId: String(r.business_account_id),
    businessAccountName: String(r.business_account_name),
    effectiveAt: toIso(r.effective_at),
    recordedAt: toIso(r.recorded_at),
    kind: String(r.kind),
    source: String(r.source),
    description: toNullableString(r.description),
    externalObjectType: toNullableString(r.external_object_type),
    externalObjectId: toNullableString(r.external_object_id),
    idempotencyKey: String(r.idempotency_key),
    increaseEventId: toNullableString(r.increase_event_id),
    customerCents: toSafeInteger(r.customer_cents),
    payee: toNullableString(r.payee),
    relatedJournalId: toNullableInteger(r.related_journal_id),
    correctsJournalId: toNullableInteger(r.corrects_journal_id),
    adjustmentId: toNullableString(r.adjustment_id),
    faultInjected: r.fault_injected === true || r.fault_injected === "t",
  };
  return { ...base, badges: badgesOf(base) };
}

const JOURNAL_COLUMNS = sql`
  j.id, j.business_account_id, b.name as business_account_name, j.effective_at, j.recorded_at, j.kind, j.source,
  j.description, j.external_object_type, j.external_object_id, j.idempotency_key, j.increase_event_id,
  j.related_journal_id, j.corrects_journal_id, j.adjustment_id, j.fault_injected,
  coalesce((select sum(l.amount_cents) from ledger_lines l
             where l.journal_id = j.id and l.ledger_account_code in ('cust_posted', 'cust_holds')), 0) as customer_cents,
  ${JOURNAL_PAYEE} as payee
`;

export async function listJournals(exec: Executor, filters: JournalFilters): Promise<JournalList> {
  const pageSize = Math.max(1, Math.min(filters.pageSize ?? JOURNALS_PAGE_SIZE, 500));
  const page = Math.max(1, Math.floor(filters.page ?? 1));
  const where: SQL[] = [sql`true`];
  if (filters.businessAccountId !== "all") where.push(sql`j.business_account_id = ${filters.businessAccountId}`);
  if (filters.kind) where.push(sql`j.kind = ${filters.kind}`);
  if (filters.source) where.push(sql`j.source = ${filters.source}`);
  if (filters.externalId) where.push(sql`j.external_object_id like ${likePrefix(filters.externalId)}`);
  if (filters.idempotencyKeyPrefix) where.push(sql`j.idempotency_key like ${likePrefix(filters.idempotencyKeyPrefix)}`);
  if (filters.faultInjected !== undefined) where.push(sql`j.fault_injected = ${filters.faultInjected}`);
  if (filters.effectiveFrom) where.push(sql`j.effective_at >= ${filters.effectiveFrom.toISOString()}::timestamptz`);
  if (filters.effectiveTo) where.push(sql`j.effective_at <= ${filters.effectiveTo.toISOString()}::timestamptz`);
  if (filters.q?.trim()) {
    // The row's text, or a kind whose title matches ("hold placed" finds hold_placed).
    const kinds = kindsMatching(filters.q);
    const byKind = kinds.length ? sql` or j.kind in (${sql.join(kinds.map((k) => sql`${k}`), sql`, `)})` : sql``;
    where.push(sql`(${JOURNAL_SEARCH_TEXT} ilike ${likeContains(filters.q.trim())}${byKind})`);
  }
  const whereSql = sql.join(where, sql` and `);

  const [count] = await exec.execute<{ n: string }>(sql`select count(*) as n from journal_entries j where ${whereSql}`);
  const rows = await exec.execute<Record<string, unknown>>(sql`
    select ${JOURNAL_COLUMNS}
      from journal_entries j
      join business_accounts b on b.id = j.business_account_id
     where ${whereSql}
     order by j.recorded_at desc, j.id desc
     limit ${pageSize} offset ${(page - 1) * pageSize}
  `);
  return { rows: rows.map(toJournalRow), total: toSafeInteger(count?.n), page, pageSize };
}

export interface JournalLine {
  id: number;
  accountCode: LedgerAccountCode;
  accountName: string;
  accountKind: string;
  amountCents: number;
}

export interface JournalLink {
  id: number;
  kind: string;
  description: string | null;
  effectiveAt: string;
  /** How the other journal relates to this one, from that journal's side. */
  relation: "related_journal_id" | "corrects_journal_id";
}

export interface JournalDetail {
  journal: JournalRow & { linkMethod: string | null };
  lines: JournalLine[];
  linesTotalCents: number;
  event: { id: number; increaseEventId: string; category: string; status: string; createdAt: string | null } | null;
  related: JournalLink | null;
  corrects: JournalLink | null;
  adjustment: { id: string; status: string; reason: string | null } | null;
  /** Journals whose related_journal_id or corrects_journal_id is this one. */
  pointedAtBy: JournalLink[];
  externalObject: { objectType: string; externalId: string; status: string | null; lastSyncedAt: string; payload: unknown } | null;
}

async function linkOf(exec: Executor, id: number | null, relation: JournalLink["relation"]): Promise<JournalLink | null> {
  if (id === null) return null;
  const [r] = await exec.execute<Record<string, unknown>>(
    sql`select id, kind, description, effective_at from journal_entries where id = ${id}`,
  );
  return r ? { id: toSafeInteger(r.id), kind: String(r.kind), description: toNullableString(r.description), effectiveAt: toIso(r.effective_at), relation } : null;
}

export async function getJournal(exec: Executor, id: number): Promise<JournalDetail | null> {
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  const [row] = await exec.execute<Record<string, unknown>>(sql`
    select ${JOURNAL_COLUMNS}, j.link_method
      from journal_entries j
      join business_accounts b on b.id = j.business_account_id
     where j.id = ${id}
  `);
  if (!row) return null;
  const journal = { ...toJournalRow(row), linkMethod: toNullableString(row.link_method) };

  const lineRows = await exec.execute<Record<string, unknown>>(sql`
    select l.id, l.ledger_account_code, a.name, a.kind, l.amount_cents
      from ledger_lines l
      join ledger_accounts a on a.code = l.ledger_account_code
     where l.journal_id = ${id}
     order by l.id
  `);
  const lines = lineRows.map((r) => ({
    id: toSafeInteger(r.id),
    accountCode: String(r.ledger_account_code) as LedgerAccountCode,
    accountName: String(r.name),
    accountKind: String(r.kind),
    amountCents: toSafeInteger(r.amount_cents),
  }));

  let event: JournalDetail["event"] = null;
  if (journal.increaseEventId) {
    const [e] = await exec.execute<Record<string, unknown>>(sql`
      select id, increase_event_id, category, status, event_created_at
        from webhook_events where increase_event_id = ${journal.increaseEventId}
    `);
    if (e) {
      event = {
        id: toSafeInteger(e.id),
        increaseEventId: String(e.increase_event_id),
        category: String(e.category),
        status: String(e.status),
        createdAt: toNullableIso(e.event_created_at),
      };
    }
  }

  let adjustment: JournalDetail["adjustment"] = null;
  if (journal.adjustmentId) {
    const [a] = await exec.execute<Record<string, unknown>>(
      sql`select id, status, reason from adjustments where id = ${journal.adjustmentId}`,
    );
    if (a) adjustment = { id: String(a.id), status: String(a.status), reason: toNullableString(a.reason) };
  }

  const pointing = await exec.execute<Record<string, unknown>>(sql`
    select id, kind, description, effective_at,
           case when related_journal_id = ${id} then 'related_journal_id' else 'corrects_journal_id' end as relation
      from journal_entries
     where related_journal_id = ${id} or corrects_journal_id = ${id}
     order by effective_at, id
  `);
  const pointedAtBy = pointing.map((r) => ({
    id: toSafeInteger(r.id),
    kind: String(r.kind),
    description: toNullableString(r.description),
    effectiveAt: toIso(r.effective_at),
    relation: String(r.relation) as JournalLink["relation"],
  }));

  let externalObject: JournalDetail["externalObject"] = null;
  if (journal.externalObjectId) {
    const [o] = await exec.execute<Record<string, unknown>>(sql`
      select object_type, external_id, status, last_synced_at, payload
        from external_objects where provider = 'increase' and external_id = ${journal.externalObjectId}
    `);
    if (o) {
      externalObject = {
        objectType: String(o.object_type),
        externalId: String(o.external_id),
        status: toNullableString(o.status),
        lastSyncedAt: toIso(o.last_synced_at),
        payload: o.payload,
      };
    }
  }

  return {
    journal,
    lines,
    linesTotalCents: lines.reduce((sum, l) => sum + l.amountCents, 0),
    event,
    related: await linkOf(exec, journal.relatedJournalId, "related_journal_id"),
    corrects: await linkOf(exec, journal.correctsJournalId, "corrects_journal_id"),
    adjustment,
    pointedAtBy,
    externalObject,
  };
}

/** Business accounts for the ops pickers: active first, then archived, newest first. */
export async function listBusinessAccounts(
  exec: Executor,
): Promise<{ id: string; name: string; status: string; increaseAccountId: string; openedAt: string }[]> {
  const rows = await exec.execute<Record<string, unknown>>(sql`
    select id, name, status, increase_account_id, opened_at
      from business_accounts
     order by (status = 'active') desc, opened_at desc, id desc
  `);
  return rows.map((r) => ({
    id: String(r.id),
    name: String(r.name),
    status: String(r.status),
    increaseAccountId: String(r.increase_account_id),
    openedAt: toIso(r.opened_at),
  }));
}

/** The transfer recipient of each journal that has one ("Ginger Star ••4395"), by journal ID. */
export async function journalPayees(exec: Executor, journalIds: number[]): Promise<Map<number, string>> {
  if (journalIds.length === 0) return new Map();
  const rows = await exec.execute<Record<string, unknown>>(sql`
    select j.id, ${JOURNAL_PAYEE} as payee
      from journal_entries j
     where j.id in (${sql.join([...new Set(journalIds)].map((id) => sql`${id}`), sql`, `)})
  `);
  const out = new Map<number, string>();
  for (const r of rows) if (typeof r.payee === "string" && r.payee) out.set(toSafeInteger(r.id), r.payee);
  return out;
}

type SearchParams = Record<string, string | string[] | undefined>;

function param(value: string | string[] | undefined): string | undefined {
  const raw = Array.isArray(value) ? value[0] : value;
  return raw && raw.trim() !== "" ? raw.trim() : undefined;
}

function isoParam(value: string | string[] | undefined): Date | undefined {
  const raw = param(value);
  const d = raw ? new Date(raw) : null;
  return d && !Number.isNaN(d.getTime()) ? d : undefined;
}

/** The Ledger page's URL filters. `businessAccountId` comes from the sidebar's customer switcher. */
export function parseJournalFilters(params: SearchParams, businessAccountId: string): JournalFilters {
  const kind = param(params.kind);
  const source = param(params.source);
  const fault = param(params.fault);
  return {
    businessAccountId,
    kind: kind && (JOURNAL_KINDS as readonly string[]).includes(kind) ? kind : undefined,
    source: source && (JOURNAL_SOURCES as readonly string[]).includes(source) ? source : undefined,
    externalId: param(params.externalId),
    idempotencyKeyPrefix: param(params.key),
    faultInjected: fault === "yes" ? true : fault === "no" ? false : undefined,
    effectiveFrom: isoParam(params.from),
    effectiveTo: isoParam(params.to),
    q: param(params.q),
    page: Number(param(params.page) ?? "1") || 1,
  };
}
