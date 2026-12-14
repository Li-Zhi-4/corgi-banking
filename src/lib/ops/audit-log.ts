import { type SQL, sql } from "drizzle-orm";
import type { Executor } from "@/lib/db/client";
import { type AuditSummary, actionsMatching, summarizeAudit } from "@/lib/ops/audit-labels";
import { toIso, toNullableString, toSafeInteger } from "@/lib/db/values";

/**
 * The audit log read model: who did what, when, and what changed. Every row is shown, including
 * the ones written before `recordAudit()` existed (the drawer's `sandbox.*` and the payments rows).
 */

export const AUDIT_PAGE_SIZE = 50;

export interface AuditFilters {
  /** Exact, case-insensitive match on the actor's email. */
  actor?: string;
  /** Prefix match, e.g. `ops.` or `ops.event.`. */
  action?: string;
  targetType?: string;
  targetId?: string;
  /** Free text: who, what happened, customer, target, or anything in the before/after snapshots. */
  q?: string;
  /** 1-based. */
  page?: number;
}

type SearchParams = Record<string, string | string[] | undefined>;

function first(value: string | string[] | undefined): string | undefined {
  const v = Array.isArray(value) ? value[0] : value;
  const trimmed = v?.trim();
  return trimmed ? trimmed.slice(0, 200) : undefined;
}

export function parseAuditFilters(params: SearchParams): AuditFilters {
  const page = Number(first(params.page));
  return {
    actor: first(params.actor),
    action: first(params.action),
    targetType: first(params.targetType),
    targetId: first(params.targetId),
    q: first(params.q),
    page: Number.isInteger(page) && page > 1 ? page : 1,
  };
}

export function auditFilterQuery(filters: AuditFilters, extra: { page?: number } = {}): string {
  const params = new URLSearchParams();
  if (filters.actor) params.set("actor", filters.actor);
  if (filters.action) params.set("action", filters.action);
  if (filters.targetType) params.set("targetType", filters.targetType);
  if (filters.targetId) params.set("targetId", filters.targetId);
  if (filters.q) params.set("q", filters.q);
  if (extra.page && extra.page > 1) params.set("page", String(extra.page));
  const query = params.toString();
  return query ? `?${query}` : "";
}

export interface AuditRow {
  id: number;
  at: string;
  actorEmail: string | null;
  actorRole: string | null;
  action: string;
  targetType: string | null;
  targetId: string | null;
  before: unknown;
  after: unknown;
  /** The customer the row is about, when it is about one. */
  customerName: string | null;
  summary: AuditSummary;
}

export interface AuditList {
  rows: AuditRow[];
  page: number;
  pageSize: number;
  hasMore: boolean;
}

/**
 * The customer an audit row is about, worked out from its target. Rows about nothing customer-specific
 * (faults, sign-ins) have none, so they only show under "All customers".
 */
const auditCustomer = sql`(case a.target_type
  when 'business_account' then a.target_id
  when 'outbound_payment' then (select x.business_account_id::text from outbound_payments x where x.id::text = a.target_id)
  when 'external_account' then (select x.business_account_id::text from external_accounts x where x.id::text = a.target_id)
  when 'reconciliation_run' then (select x.business_account_id::text from reconciliation_runs x where x.id::text = a.target_id)
  when 'discrepancy' then (select x.business_account_id::text from discrepancies x where x.id::text = a.target_id)
  when 'adjustment' then (select d.business_account_id::text from adjustments x join discrepancies d on d.id = x.discrepancy_id
                           where x.id::text = a.target_id)
  when 'webhook_event' then (select o.business_account_id::text from webhook_events e
                               join external_objects o on o.provider = 'increase' and o.external_id = e.associated_object_id
                              where e.increase_event_id = a.target_id limit 1)
end)`;

const AUDIT_COLUMNS = sql`a.id, a.at, p.email, a.actor_role, a.action, a.target_type, a.target_id, a.before, a.after, c.name as customer_name
      from audit_log a
      left join profiles p on p.id = a.actor_id
      left join business_accounts c on c.id::text = ${auditCustomer}`;

function toAuditRow(r: Record<string, unknown>): AuditRow {
  return {
    id: toSafeInteger(r.id),
    at: toIso(r.at),
    actorEmail: toNullableString(r.email),
    actorRole: toNullableString(r.actor_role),
    action: String(r.action),
    targetType: toNullableString(r.target_type),
    targetId: toNullableString(r.target_id),
    before: r.before ?? null,
    after: r.after ?? null,
    customerName: toNullableString(r.customer_name),
    summary: summarizeAudit(String(r.action), r.before ?? null, r.after ?? null),
  };
}

/** `businessAccountId` comes from the sidebar's customer switcher, not the URL. */
export async function listAuditLog(exec: Executor, filters: AuditFilters & { businessAccountId?: string | null } = {}): Promise<AuditList> {
  const page = filters.page && filters.page > 1 ? filters.page : 1;
  const conditions: SQL[] = [sql`true`];
  if (filters.businessAccountId) conditions.push(sql`${auditCustomer} = ${filters.businessAccountId}`);
  if (filters.actor) conditions.push(sql`lower(p.email) = lower(${filters.actor})`);
  if (filters.action) conditions.push(sql`a.action like ${`${filters.action.replace(/[\\%_]/g, (c) => `\\${c}`)}%`}`);
  if (filters.targetType) conditions.push(sql`a.target_type = ${filters.targetType}`);
  if (filters.targetId) conditions.push(sql`a.target_id = ${filters.targetId}`);
  if (filters.q) {
    const like = `%${filters.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    const actions = actionsMatching(filters.q);
    const byTitle = actions.length ? sql` or a.action in (${sql.join(actions.map((x) => sql`${x}`), sql`, `)})` : sql``;
    conditions.push(sql`(concat_ws(' ', p.email, a.actor_role, a.action, a.target_type, a.target_id, c.name, a.before::text, a.after::text)
      ilike ${like}${byTitle})`);
  }
  const rows = await exec.execute<Record<string, unknown>>(sql`
    select ${AUDIT_COLUMNS}
     where ${sql.join(conditions, sql` and `)}
     order by a.at desc, a.id desc
     limit ${AUDIT_PAGE_SIZE + 1} offset ${(page - 1) * AUDIT_PAGE_SIZE}
  `);
  const mapped = rows.map(toAuditRow);
  return { rows: mapped.slice(0, AUDIT_PAGE_SIZE), page, pageSize: AUDIT_PAGE_SIZE, hasMore: mapped.length > AUDIT_PAGE_SIZE };
}

export interface AuditChange {
  key: string;
  before: unknown;
  after: unknown;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * The top-level keys whose values differ between before and after (a key missing on one side counts
 * as changed), in key order. When either side isn't an object, the whole value is one change.
 */
export function diffAudit(before: unknown, after: unknown): AuditChange[] {
  if (!isPlainObject(before) || !isPlainObject(after)) {
    return sameJson(before, after) ? [] : [{ key: "(value)", before, after }];
  }
  const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
  return keys.filter((k) => !sameJson(before[k], after[k])).map((key) => ({ key, before: before[key], after: after[key] }));
}

/** Where a target lives in the ops UI (CONTRACTS §2), or null when it has no page. */
export function auditTargetHref(targetType: string | null, targetId: string | null): string | null {
  if (!targetType || !targetId) return null;
  const id = encodeURIComponent(targetId);
  switch (targetType) {
    case "webhook_event":
      return `/ops/events/${id}`;
    case "journal":
      return `/ops/ledger/${id}`;
    case "reconciliation_run":
      return `/ops/reconciliation/${id}`;
    case "discrepancy":
      return `/ops/discrepancies/${id}`;
    case "adjustment":
      return "/ops/approvals";
    default:
      return null;
  }
}

/** One audit row, for its details page; null when there is none. */
export async function getAuditRow(exec: Executor, id: number): Promise<AuditRow | null> {
  if (!Number.isSafeInteger(id) || id < 1) return null;
  const rows = await exec.execute<Record<string, unknown>>(sql`select ${AUDIT_COLUMNS} where a.id = ${id}`);
  return rows[0] ? toAuditRow(rows[0]) : null;
}
