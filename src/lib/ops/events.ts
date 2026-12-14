import { formatCents } from "@/lib/money";
import { type EventSummary, summarizeEvent, withJournals } from "@/lib/ops/event-summary";
import { type SQL, sql } from "drizzle-orm";
import { recordAudit } from "@/lib/audit/record";
import type { Executor } from "@/lib/db/client";
import {
  DELIVERY_OUTCOMES,
  DELIVERY_SOURCES,
  type DeliveryOutcome,
  type DeliverySource,
  WEBHOOK_EVENT_STATUSES,
  type WebhookEventStatus,
} from "@/lib/db/schema";
import { unitOfPendingTransaction, unitOfTransaction } from "@/lib/increase/ingest";
import type { PendingTransaction, Transaction } from "@/lib/increase/types";
import { type SandboxResult, describeError, replayEvent, syncNow } from "@/lib/sandbox/actions";
import type { SandboxDeps } from "@/lib/sandbox/types";
import {
  toIntegerArray,
  toIso,
  toNullableInteger,
  toNullableIso,
  toNullableString,
  toSafeInteger,
  toStringArray,
} from "@/lib/db/values";

/**
 * The ops event log: what Increase told us (one webhook_events row per event ID) and every delivery
 * of it (webhook_deliveries, duplicates included), with the journals each event produced. This is
 * where the duplicate demo is shown: one event, two deliveries (`applied`, `duplicate_ignored`), one
 * journal. Read-only, apart from the Replay / Retry / Sync wrappers at the bottom, which reuse the
 * drawer's actions and add an ops audit row.
 */

export const EVENTS_PAGE_SIZE = 50;

export interface EventFilters {
  status?: WebhookEventStatus;
  outcome?: DeliveryOutcome;
  source?: DeliverySource;
  /** Prefix match, e.g. `card_payment.` or `transaction.created`. */
  category?: string;
  /** Exact match on the associated object ID. */
  objectId?: string;
  /** Any of these associated object IDs (a case page's object and the purchase or transfer it belongs to). Not from the URL. */
  objectIds?: readonly string[];
  /** More than one delivery, or any `duplicate_ignored` delivery (CONTRACTS §8). */
  duplicates?: boolean;
  /** 1-based. */
  page?: number;
  /** One customer's events, from the sidebar's switcher (never the URL). */
  businessAccountId?: string | null;
  /** The search bar: matched against what happened, who, the customer, the IDs and the amount. */
  q?: string;
}

type SearchParams = Record<string, string | string[] | undefined>;

function first(value: string | string[] | undefined): string | undefined {
  const v = Array.isArray(value) ? value[0] : value;
  const trimmed = v?.trim();
  return trimmed ? trimmed.slice(0, 200) : undefined;
}

function oneOf<T extends string>(values: readonly T[], value: string | undefined): T | undefined {
  return value && (values as readonly string[]).includes(value) ? (value as T) : undefined;
}

/** The page's GET form and the CSV link share these. Unknown values are dropped, not errors. */
export function parseEventFilters(params: SearchParams): EventFilters {
  const page = Number(first(params.page));
  return {
    status: oneOf(WEBHOOK_EVENT_STATUSES, first(params.status)),
    outcome: oneOf(DELIVERY_OUTCOMES, first(params.outcome)),
    source: oneOf(DELIVERY_SOURCES, first(params.source)),
    category: first(params.category),
    objectId: first(params.objectId),
    q: first(params.q),
    duplicates: first(params.duplicates) === "1" || first(params.duplicates) === "true",
    page: Number.isInteger(page) && page > 1 ? page : 1,
  };
}

/** Back to a query string (without `page` unless asked), for links that keep the filters. */
export function eventFilterQuery(filters: EventFilters, extra: { page?: number } = {}): string {
  const params = new URLSearchParams();
  if (filters.status) params.set("status", filters.status);
  if (filters.outcome) params.set("outcome", filters.outcome);
  if (filters.source) params.set("source", filters.source);
  if (filters.category) params.set("category", filters.category);
  if (filters.objectId) params.set("objectId", filters.objectId);
  if (filters.duplicates) params.set("duplicates", "1");
  if (filters.q) params.set("q", filters.q);
  if (extra.page && extra.page > 1) params.set("page", String(extra.page));
  const query = params.toString();
  return query ? `?${query}` : "";
}

/** LIKE pattern for a prefix, with the wildcards in the user's text escaped. */
function prefixPattern(value: string): string {
  return `${value.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

/**
 * The customer an event is about, from the object it names: a mirrored Increase object, a recipient
 * (external account), or the account, account number or card itself. Null for anything else.
 */
const eventCustomerId = sql`coalesce(
  (select o.business_account_id from external_objects o where o.provider = 'increase' and o.external_id = e.associated_object_id limit 1),
  (select x.business_account_id from external_accounts x where x.increase_external_account_id = e.associated_object_id limit 1),
  (select c.business_account_id from cards c where c.increase_card_id = e.associated_object_id limit 1),
  (select b.id from business_accounts b
    where b.increase_account_id = e.associated_object_id or b.increase_account_number_id = e.associated_object_id limit 1))`;

/** WHERE conditions on `e` (webhook_events), shared by the list and the CSV export. */
function eventConditions(filters: EventFilters): SQL {
  const conditions: SQL[] = [sql`true`];
  if (filters.businessAccountId) conditions.push(sql`${eventCustomerId} = ${filters.businessAccountId}`);
  if (filters.status) conditions.push(sql`e.status = ${filters.status}`);
  if (filters.category) conditions.push(sql`e.category like ${prefixPattern(filters.category)}`);
  if (filters.objectId) conditions.push(sql`e.associated_object_id = ${filters.objectId}`);
  if (filters.objectIds) {
    const ids = filters.objectIds.filter(Boolean);
    conditions.push(
      ids.length === 0
        ? sql`false`
        : sql`e.associated_object_id in (${sql.join(
            ids.map((id) => sql`${id}`),
            sql`, `,
          )})`,
    );
  }
  if (filters.outcome) {
    conditions.push(
      sql`exists (select 1 from webhook_deliveries d where d.increase_event_id = e.increase_event_id and d.outcome = ${filters.outcome})`,
    );
  }
  if (filters.source) {
    conditions.push(
      sql`exists (select 1 from webhook_deliveries d where d.increase_event_id = e.increase_event_id and d.source = ${filters.source})`,
    );
  }
  if (filters.duplicates) {
    conditions.push(sql`(
      (select count(*) from webhook_deliveries d where d.increase_event_id = e.increase_event_id) > 1
      or exists (select 1 from webhook_deliveries d where d.increase_event_id = e.increase_event_id and d.outcome = 'duplicate_ignored')
    )`);
  }
  return sql.join(conditions, sql` and `);
}

export interface EventListRow {
  eventId: string;
  category: string;
  associatedObjectType: string | null;
  associatedObjectId: string | null;
  eventCreatedAt: string | null;
  firstReceivedAt: string;
  status: WebhookEventStatus;
  deliveryCount: number;
  /** Distinct delivery outcomes seen, sorted. */
  outcomes: DeliveryOutcome[];
  journalCount: number;
  businessAccountName: string | null;
  forged: boolean;
  /** Sent to us again on purpose or by Increase (a replay, or two pushes), not just poller/webhook overlap. */
  redelivered: boolean;
  lastError: string | null;
  /** What happened, in words, from our mirror of the object. */
  summary: EventSummary;
}

export interface EventList {
  rows: EventListRow[];
  page: number;
  pageSize: number;
  hasMore: boolean;
}

/** How far back a search looks: the newest events that pass the other filters. */
export const SEARCH_SCAN_LIMIT = 2000;

/**
 * True when the search text appears in anything the row shows: what happened, who it involved, the
 * customer, the event and object IDs, the category, the status, or the amount ("96", "$96.00").
 * Case-insensitive; `search` is already lower case.
 */
export function eventMatchesSearch(row: EventListRow, search: string): boolean {
  const amount = row.summary.amountCents === null ? null : formatCents(Math.abs(row.summary.amountCents));
  const haystack = [
    row.summary.title,
    row.summary.counterparty,
    row.summary.note,
    row.businessAccountName,
    row.eventId,
    row.associatedObjectId,
    row.category,
    row.status,
    amount,
    amount?.replace(/[$,]/g, ""),
  ];
  return haystack.some((text) => text?.toLowerCase().includes(search));
}

/** Newest first (by the event's own time, then by when we first saw it). */
export async function listEvents(exec: Executor, filters: EventFilters = {}): Promise<EventList> {
  const page = filters.page && filters.page > 1 ? filters.page : 1;
  const offset = (page - 1) * EVENTS_PAGE_SIZE;
  const search = filters.q?.trim().toLowerCase() ?? "";
  const rows = await exec.execute<Record<string, unknown>>(sql`
    select e.increase_event_id, e.category, e.associated_object_type, e.associated_object_id,
           e.event_created_at, e.first_received_at, e.status, e.last_error,
           d.delivery_count, d.outcomes, d.forged, d.redelivered,
           (select count(*) from journal_entries j where j.increase_event_id = e.increase_event_id) as journal_count,
           (select b.name from business_accounts b where b.id = ${eventCustomerId}) as account_name,
           m.object_type as mirror_type, m.status as mirror_status, m.amount_cents as mirror_amount, m.payload as mirror_payload,
           pay.payee,
           jj.journal_kinds, jj.posted_cents, jj.hold_cents, jj.journal_description,
           exists (select 1 from journal_entries j
                    where j.external_object_id = e.associated_object_id
                      and j.increase_event_id is distinct from e.increase_event_id) as recorded_elsewhere
      from webhook_events e
      left join lateral (
        select array_agg(distinct j.kind) as journal_kinds,
               min(j.description) as journal_description,
               (select coalesce(sum(l.amount_cents), 0) from ledger_lines l join journal_entries j2 on j2.id = l.journal_id
                 where j2.increase_event_id = e.increase_event_id and l.ledger_account_code = 'cust_posted') as posted_cents,
               (select coalesce(sum(l.amount_cents), 0) from ledger_lines l join journal_entries j2 on j2.id = l.journal_id
                 where j2.increase_event_id = e.increase_event_id and l.ledger_account_code = 'cust_holds') as hold_cents
          from journal_entries j
         where j.increase_event_id = e.increase_event_id
      ) jj on true
      left join lateral (
        select o.object_type, o.status, o.amount_cents, o.payload
          from external_objects o
         where o.provider = 'increase' and o.external_id = e.associated_object_id
         limit 1
      ) m on true
      left join lateral (
        select coalesce(x.institution_name, x.holder_name) || coalesce(' ••' || x.mask, '') as payee
          from outbound_payments p
          join external_accounts x on x.id = p.external_account_id
         where p.increase_ach_transfer_id in (e.associated_object_id,
                 m.payload -> 'source' -> 'ach_transfer_instruction' ->> 'transfer_id',
                 m.payload ->> 'ach_transfer_id')
         union all
        select coalesce(x.institution_name, x.holder_name) || coalesce(' ••' || x.mask, '')
          from external_accounts x
         where x.increase_external_account_id = e.associated_object_id
         limit 1
      ) pay on true
      left join lateral (
        select count(*) as delivery_count,
               array_remove(array_agg(distinct d.outcome), null) as outcomes,
               bool_or(d.source = 'demo_forged') as forged,
               -- A real re-delivery: an ops replay, or Increase pushing the same event twice. The poller
               -- picking up an event the webhook already brought (or the reverse) is normal overlap.
               (bool_or(d.source = 'ops_replay') or count(*) filter (where d.source = 'increase_push') > 1) as redelivered
          from webhook_deliveries d
         where d.increase_event_id = e.increase_event_id
      ) d on true
     where ${eventConditions(filters)}
     order by e.event_created_at desc nulls last, e.id desc
     limit ${search ? SEARCH_SCAN_LIMIT : EVENTS_PAGE_SIZE + 1} offset ${search ? 0 : offset}
  `);
  const mapped = rows.map(
    (r): EventListRow => ({
      eventId: String(r.increase_event_id),
      category: String(r.category),
      associatedObjectType: toNullableString(r.associated_object_type),
      associatedObjectId: toNullableString(r.associated_object_id),
      eventCreatedAt: toNullableIso(r.event_created_at),
      firstReceivedAt: toIso(r.first_received_at),
      status: String(r.status) as WebhookEventStatus,
      deliveryCount: toSafeInteger(r.delivery_count ?? 0),
      outcomes: (toStringArray(r.outcomes) as DeliveryOutcome[]).sort(),
      journalCount: toSafeInteger(r.journal_count ?? 0),
      businessAccountName: toNullableString(r.account_name),
      forged: r.forged === true,
      redelivered: r.redelivered === true,
      lastError: toNullableString(r.last_error),
      summary: withJournals(
        String(r.category),
        toStringArray(r.journal_kinds),
        toSafeInteger(r.posted_cents ?? 0),
        toSafeInteger(r.hold_cents ?? 0),
        toNullableString(r.journal_description),
        r.recorded_elsewhere === true,
        summarizeEvent(
        String(r.category),
        r.mirror_type || r.payee
          ? {
              objectType: toNullableString(r.mirror_type),
              status: toNullableString(r.mirror_status),
              amountCents: r.mirror_amount === null || r.mirror_amount === undefined ? null : toSafeInteger(r.mirror_amount),
              payload: typeof r.mirror_payload === "string" ? JSON.parse(r.mirror_payload) : r.mirror_payload,
              payee: toNullableString(r.payee),
            }
          : null,
        ),
      ),
    }),
  );
  // The search runs on the rows as shown (the summary is worked out here, not in SQL), over the
  // newest SEARCH_SCAN_LIMIT events that pass the other filters, then pages.
  const shown = search ? mapped.filter((row) => eventMatchesSearch(row, search)).slice(offset, offset + EVENTS_PAGE_SIZE + 1) : mapped;
  return { rows: shown.slice(0, EVENTS_PAGE_SIZE), page, pageSize: EVENTS_PAGE_SIZE, hasMore: shown.length > EVENTS_PAGE_SIZE };
}

export interface DeliveryRow {
  id: number;
  increaseEventId: string | null;
  receivedAt: string;
  source: DeliverySource;
  signatureValid: boolean | null;
  outcome: DeliveryOutcome | null;
  httpStatus: number | null;
  error: string | null;
}

function toDelivery(r: Record<string, unknown>): DeliveryRow {
  return {
    id: toSafeInteger(r.id),
    increaseEventId: toNullableString(r.increase_event_id),
    receivedAt: toIso(r.received_at),
    source: String(r.source) as DeliverySource,
    signatureValid: r.signature_valid === null || r.signature_valid === undefined ? null : r.signature_valid === true,
    outcome: toNullableString(r.outcome) as DeliveryOutcome | null,
    httpStatus: toNullableInteger(r.http_status),
    error: toNullableString(r.error),
  };
}

/**
 * Deliveries we rejected at the door have no event row (we never trusted their body), so they are
 * listed on their own, newest first.
 */
export async function listInvalidSignatureDeliveries(exec: Executor, limit = EVENTS_PAGE_SIZE): Promise<DeliveryRow[]> {
  const rows = await exec.execute<Record<string, unknown>>(sql`
    select id, increase_event_id, received_at, source, signature_valid, outcome, http_status, error
      from webhook_deliveries
     where outcome = 'invalid_signature'
     order by received_at desc, id desc
     limit ${limit}
  `);
  return rows.map(toDelivery);
}

export interface MirrorRow {
  objectType: string;
  externalId: string;
  status: string | null;
  amountCents: number | null;
  heldAmountCents: number | null;
  lastSyncedAt: string;
  payload: unknown;
}

export interface JournalLine {
  ledgerAccountCode: string;
  amountCents: number;
}

export interface ProducedJournal {
  id: number;
  kind: string;
  idempotencyKey: string;
  source: string;
  effectiveAt: string;
  recordedAt: string;
  description: string | null;
  lines: JournalLine[];
}

export interface RelatedEvent {
  eventId: string;
  category: string;
  status: WebhookEventStatus;
  eventCreatedAt: string | null;
}

export interface EventDetail {
  eventId: string;
  category: string;
  associatedObjectType: string | null;
  associatedObjectId: string | null;
  eventCreatedAt: string | null;
  firstReceivedAt: string;
  appliedAt: string | null;
  status: WebhookEventStatus;
  attempts: number;
  lastError: string | null;
  skipReason: string | null;
  rawBody: unknown;
  businessAccountName: string | null;
  /** Oldest first: the evidence of what arrived and what we did with it. */
  deliveries: DeliveryRow[];
  /** The associated object's mirror row, then its money unit's when that is a different object. */
  fetched: MirrorRow[];
  journals: ProducedJournal[];
  /** Other events about the same associated object. */
  related: RelatedEvent[];
}

async function mirrorRow(exec: Executor, externalId: string): Promise<(MirrorRow & { accountName: string | null }) | null> {
  const [r] = await exec.execute<Record<string, unknown>>(sql`
    select o.object_type, o.external_id, o.status, o.amount_cents, o.held_amount_cents, o.last_synced_at, o.payload,
           b.name as account_name
      from external_objects o
      join business_accounts b on b.id = o.business_account_id
     where o.provider = 'increase' and o.external_id = ${externalId}
  `);
  if (!r) return null;
  return {
    objectType: String(r.object_type),
    externalId: String(r.external_id),
    status: toNullableString(r.status),
    amountCents: toNullableInteger(r.amount_cents),
    heldAmountCents: toNullableInteger(r.held_amount_cents),
    lastSyncedAt: toIso(r.last_synced_at),
    payload: r.payload ?? null,
    accountName: toNullableString(r.account_name),
  };
}

function withoutAccount(row: MirrorRow & { accountName: string | null }): MirrorRow {
  return {
    objectType: row.objectType,
    externalId: row.externalId,
    status: row.status,
    amountCents: row.amountCents,
    heldAmountCents: row.heldAmountCents,
    lastSyncedAt: row.lastSyncedAt,
    payload: row.payload,
  };
}

/** The money unit an object belongs to, read from the mirrored copy the same way ingestion does. */
function unitIdOf(mirror: MirrorRow): string | null {
  const payload = mirror.payload as { id?: unknown; source?: unknown } | null;
  if (!payload || typeof payload !== "object" || !payload.source) return null;
  try {
    if (mirror.objectType === "transaction") return unitOfTransaction(payload as Transaction).id;
    if (mirror.objectType === "pending_transaction") return unitOfPendingTransaction(payload as PendingTransaction).id;
  } catch {
    return null;
  }
  return null;
}

export async function getEventDetail(exec: Executor, eventId: string): Promise<EventDetail | null> {
  const [e] = await exec.execute<Record<string, unknown>>(sql`
    select increase_event_id, category, associated_object_type, associated_object_id, event_created_at,
           first_received_at, applied_at, status, attempts, last_error, skip_reason, raw_body
      from webhook_events where increase_event_id = ${eventId}
  `);
  if (!e) return null;

  const deliveries = (
    await exec.execute<Record<string, unknown>>(sql`
      select id, increase_event_id, received_at, source, signature_valid, outcome, http_status, error
        from webhook_deliveries where increase_event_id = ${eventId}
       order by received_at asc, id asc
    `)
  ).map(toDelivery);

  const objectId = toNullableString(e.associated_object_id);
  const fetched: MirrorRow[] = [];
  let businessAccountName: string | null = null;
  if (objectId) {
    const own = await mirrorRow(exec, objectId);
    if (own) {
      businessAccountName = own.accountName;
      const row = withoutAccount(own);
      fetched.push(row);
      const unitId = unitIdOf(row);
      if (unitId && unitId !== objectId) {
        const unit = await mirrorRow(exec, unitId);
        if (unit) fetched.push(withoutAccount(unit));
      }
    }
  }

  const journalRows = await exec.execute<Record<string, unknown>>(sql`
    select j.id, j.kind, j.idempotency_key, j.source, j.effective_at, j.recorded_at, j.description,
           coalesce(json_agg(json_build_object('code', l.ledger_account_code, 'cents', l.amount_cents) order by l.id)
                    filter (where l.id is not null), '[]') as lines
      from journal_entries j
      left join ledger_lines l on l.journal_id = j.id
     where j.increase_event_id = ${eventId}
     group by j.id
     order by j.id
  `);
  const journals = journalRows.map(
    (r): ProducedJournal => ({
      id: toSafeInteger(r.id),
      kind: String(r.kind),
      idempotencyKey: String(r.idempotency_key),
      source: String(r.source),
      effectiveAt: toIso(r.effective_at),
      recordedAt: toIso(r.recorded_at),
      description: toNullableString(r.description),
      lines: (r.lines as { code: string; cents: unknown }[]).map((l) => ({
        ledgerAccountCode: l.code,
        amountCents: toSafeInteger(l.cents),
      })),
    }),
  );

  const related = objectId
    ? (
        await exec.execute<Record<string, unknown>>(sql`
          select increase_event_id, category, status, event_created_at
            from webhook_events
           where associated_object_id = ${objectId} and increase_event_id <> ${eventId}
           order by event_created_at asc nulls last, id asc
        `)
      ).map(
        (r): RelatedEvent => ({
          eventId: String(r.increase_event_id),
          category: String(r.category),
          status: String(r.status) as WebhookEventStatus,
          eventCreatedAt: toNullableIso(r.event_created_at),
        }),
      )
    : [];

  return {
    eventId: String(e.increase_event_id),
    category: String(e.category),
    associatedObjectType: toNullableString(e.associated_object_type),
    associatedObjectId: objectId,
    eventCreatedAt: toNullableIso(e.event_created_at),
    firstReceivedAt: toIso(e.first_received_at),
    appliedAt: toNullableIso(e.applied_at),
    status: String(e.status) as WebhookEventStatus,
    attempts: toSafeInteger(e.attempts),
    lastError: toNullableString(e.last_error),
    skipReason: toNullableString(e.skip_reason),
    rawBody: e.raw_body ?? null,
    businessAccountName,
    deliveries,
    fetched,
    journals,
    related,
  };
}

// ---- CSV export ------------------------------------------------------------------------------

export interface ExportDeliveryRow {
  increaseEventId: string;
  category: string;
  associatedObjectId: string | null;
  eventCreatedAt: string | null;
  receivedAt: string;
  source: string;
  signatureValid: boolean | null;
  outcome: string | null;
  httpStatus: number | null;
  /** Journals the event produced (an event's journals aren't tied to one delivery). */
  journalIds: number[];
}

/** The most rows one export returns: enough for the sandbox, and a bound on the response. */
export const EXPORT_LIMIT = 10_000;

/** One row per delivery of every event that matches the page's filters, newest event first. */
export async function listDeliveriesForExport(exec: Executor, filters: EventFilters = {}): Promise<ExportDeliveryRow[]> {
  // A search is matched on the rows as the page shows them, so find those events first.
  let searched: SQL = sql`true`;
  if (filters.q?.trim()) {
    const ids: string[] = [];
    for (let page = 1; ; page += 1) {
      const list = await listEvents(exec, { ...filters, page });
      ids.push(...list.rows.map((r) => r.eventId));
      if (!list.hasMore) break;
    }
    if (ids.length === 0) return [];
    searched = sql`e.increase_event_id in (${sql.join(ids.map((id) => sql`${id}`), sql`, `)})`;
  }
  const rows = await exec.execute<Record<string, unknown>>(sql`
    select e.increase_event_id, e.category, e.associated_object_id, e.event_created_at,
           d.received_at, d.source, d.signature_valid, d.outcome, d.http_status,
           (select array_agg(j.id order by j.id) from journal_entries j where j.increase_event_id = e.increase_event_id) as journal_ids
      from webhook_events e
      join webhook_deliveries d on d.increase_event_id = e.increase_event_id
     where ${eventConditions(filters)} and ${searched}
     order by e.event_created_at desc nulls last, e.id desc, d.received_at asc, d.id asc
     limit ${EXPORT_LIMIT}
  `);
  return rows.map((r) => ({
    increaseEventId: String(r.increase_event_id),
    category: String(r.category),
    associatedObjectId: toNullableString(r.associated_object_id),
    eventCreatedAt: toNullableIso(r.event_created_at),
    receivedAt: toIso(r.received_at),
    source: String(r.source),
    signatureValid: r.signature_valid === null || r.signature_valid === undefined ? null : r.signature_valid === true,
    outcome: toNullableString(r.outcome),
    httpStatus: toNullableInteger(r.http_status),
    journalIds: toIntegerArray(r.journal_ids),
  }));
}

export const CSV_COLUMNS = [
  "increase_event_id",
  "category",
  "associated_object_id",
  "event_created_at",
  "received_at",
  "source",
  "signature_valid",
  "outcome",
  "http_status",
  "journal_ids",
] as const;

/** RFC 4180: quote a field that holds a comma, quote, CR or LF, and double any quotes inside it. */
export function csvField(value: string | number | boolean | null | undefined): string {
  if (value === null || value === undefined) return "";
  const text = String(value);
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/** The whole file: a header, then one line per delivery. No raw bodies, by design. */
export function buildEventsCsv(rows: ExportDeliveryRow[]): string {
  const lines = [CSV_COLUMNS.join(",")];
  for (const r of rows) {
    lines.push(
      [
        r.increaseEventId,
        r.category,
        r.associatedObjectId,
        r.eventCreatedAt,
        r.receivedAt,
        r.source,
        r.signatureValid,
        r.outcome,
        r.httpStatus,
        r.journalIds.join(" "),
      ]
        .map(csvField)
        .join(","),
    );
  }
  return `${lines.join("\r\n")}\r\n`;
}

// ---- Ops actions -----------------------------------------------------------------------------

/** What an ops event action records before and after: the event's status and its journal count. */
export interface EventSnapshot {
  status: WebhookEventStatus | null;
  journals: number;
}

export async function eventSnapshot(exec: Executor, eventId: string): Promise<EventSnapshot> {
  const [r] = await exec.execute<Record<string, unknown>>(sql`
    select (select status from webhook_events where increase_event_id = ${eventId}) as status,
           (select count(*) from journal_entries where increase_event_id = ${eventId}) as journals
  `);
  return { status: (toNullableString(r?.status) as WebhookEventStatus | null) ?? null, journals: toSafeInteger(r?.journals ?? 0) };
}

export interface OpsEventResult extends SandboxResult {
  before?: EventSnapshot;
  after?: EventSnapshot;
}

/**
 * Replay (any event) and Retry (a failed one) are the same call: the stored body, re-delivered under
 * its own event ID through our webhook endpoint (CONTRACTS §8). Ingestion reprocesses anything not
 * `applied`, and answers `duplicate_ignored` for anything that is.
 */
export async function replayForOps(
  deps: SandboxDeps,
  input: { eventId: string; mode: "replay" | "retry" },
): Promise<OpsEventResult> {
  const before = await eventSnapshot(deps.db, input.eventId);
  if (input.mode === "retry" && before.status !== "failed") {
    return { ok: false, action: "retry_event", message: `Only a failed event can be retried; this one is ${before.status ?? "unknown"}.`, before };
  }
  let result: SandboxResult;
  try {
    result = await replayEvent(deps, { eventId: input.eventId });
  } catch (error) {
    result = { ok: false, action: "replay_event", message: `Something went wrong: ${describeError(error)}` };
  }
  const after = await eventSnapshot(deps.db, input.eventId);
  await recordAudit(deps.db, {
    actor: deps.actor,
    action: input.mode === "retry" ? "ops.event.retry" : "ops.event.replay",
    targetType: "webhook_event",
    targetId: input.eventId,
    before,
    after: { ...after, ok: result.ok, delivery_outcome: result.duplicate?.deliveryOutcome ?? null, message: result.message },
  });
  return { ...result, before, after };
}

export interface RetryAllResult {
  ok: boolean;
  message: string;
  results: { eventId: string; ok: boolean; status: WebhookEventStatus | null; message: string }[];
}

export async function countFailedEvents(exec: Executor): Promise<number> {
  const [r] = await exec.execute<Record<string, unknown>>(sql`select count(*) as n from webhook_events where status = 'failed'`);
  return toSafeInteger(r?.n ?? 0);
}

/** The most failed events one click retries, so a page request stays bounded. */
export const RETRY_ALL_LIMIT = 50;

/** Retries every failed event, oldest first, one at a time. Each writes its own `ops.event.retry` row. */
export async function retryAllFailed(deps: SandboxDeps): Promise<RetryAllResult> {
  const failed = await deps.db.execute<{ increase_event_id: string }>(sql`
    select increase_event_id from webhook_events where status = 'failed'
     order by event_created_at asc nulls first, id asc limit ${RETRY_ALL_LIMIT}
  `);
  const results: RetryAllResult["results"] = [];
  for (const row of failed) {
    const result = await replayForOps(deps, { eventId: String(row.increase_event_id), mode: "retry" });
    results.push({ eventId: String(row.increase_event_id), ok: result.ok, status: result.after?.status ?? null, message: result.message });
  }
  const applied = results.filter((r) => r.status === "applied").length;
  return {
    ok: results.every((r) => r.ok),
    message:
      results.length === 0
        ? "No failed events to retry."
        : `Retried ${results.length} failed event${results.length === 1 ? "" : "s"}: ${applied} now applied, ${results.length - applied} not.`,
    results,
  };
}

/** One poll of Increase's events list, recorded as `ops.event.sync` with the outcome counts. */
export async function syncForOps(deps: SandboxDeps): Promise<SandboxResult> {
  const [before] = await deps.db.execute<Record<string, unknown>>(sql`select count(*) as n from webhook_events`);
  let result: SandboxResult;
  try {
    result = await syncNow(deps);
  } catch (error) {
    result = { ok: false, action: "sync", message: `Something went wrong: ${describeError(error)}` };
  }
  const [after] = await deps.db.execute<Record<string, unknown>>(sql`select count(*) as n from webhook_events`);
  await recordAudit(deps.db, {
    actor: deps.actor,
    action: "ops.event.sync",
    targetType: "webhook_event",
    targetId: null,
    before: { events: toSafeInteger(before?.n ?? 0) },
    after: { events: toSafeInteger(after?.n ?? 0), outcomes: result.sync?.outcomes ?? null, ok: result.ok },
  });
  return result;
}
