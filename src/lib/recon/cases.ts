import { and, eq, inArray, sql } from "drizzle-orm";
import { recordAudit } from "@/lib/audit/record";
import type { Session } from "@/lib/auth/session";
import type { Db, Executor, Tx } from "@/lib/db/client";
import { type LedgerAccountCode, discrepancies } from "@/lib/db/schema";
import { toIso, toNullableInteger, toNullableIso, toNullableString, toSafeInteger } from "@/lib/db/values";
import { unitOfPendingTransaction, unitOfTransaction } from "@/lib/increase/ingest";
import type { PendingTransaction, Transaction } from "@/lib/increase/types";
import {
  DISCREPANCY_STATUSES,
  DISCREPANCY_TYPES,
  type DiscrepancyStatus,
  type DiscrepancyType,
} from "./types";

/**
 * Discrepancy cases (PLAN §D4 "Discrepancy"): ops works each one to a resolution.
 *
 *   open → investigating            assignToSelf
 *   open | investigating → resolved markExplained (note), resolveResynced (after a re-sync rechecks
 *                                   as matched), or an approved adjustment (adjustments.ts)
 *
 * Every transition locks the discrepancy row `FOR UPDATE`, checks the from-state under the lock, and
 * writes its audit row in the same transaction, so two ops users clicking at once can't both win.
 * The read models for the list and detail pages live here too.
 */

export interface CaseDeps {
  db: Db;
  actor: Session;
}

export type CaseErrorCode = "not_found" | "invalid_input" | "invalid_state" | "maker_checker" | "forbidden";

/** A refusal ops can act on. `message` is written for the person who clicked. */
export class CaseError extends Error {
  override name = "CaseError";
  constructor(
    readonly code: CaseErrorCode,
    message: string,
  ) {
    super(message);
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID.test(value);
}

/** Notes and reasons are free text from a form; keep them to something a page can show. */
export const MAX_NOTE_LENGTH = 1000;

/** Trimmed, non-empty and not too long, or a CaseError naming the field. */
export function requireText(value: unknown, label: string): string {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text) throw new CaseError("invalid_input", `${label} is required.`);
  if (text.length > MAX_NOTE_LENGTH) throw new CaseError("invalid_input", `${label} must be at most ${MAX_NOTE_LENGTH} characters.`);
  return text;
}

/** Library-level role check: the server actions check first, but these functions post money. */
export function assertOps(actor: Session): void {
  if (actor?.role !== "ops") throw new CaseError("forbidden", "Only ops users can work discrepancies.");
}

export const OPEN_STATUSES: readonly DiscrepancyStatus[] = ["open", "investigating"];

export type DiscrepancyRow = typeof discrepancies.$inferSelect;

/** Locks one discrepancy for the rest of the transaction. */
export async function lockDiscrepancy(tx: Tx, discrepancyId: string): Promise<DiscrepancyRow> {
  if (!isUuid(discrepancyId)) throw new CaseError("not_found", "That discrepancy doesn't exist.");
  const [row] = await tx.select().from(discrepancies).where(eq(discrepancies.id, discrepancyId)).for("update");
  if (!row) throw new CaseError("not_found", "That discrepancy doesn't exist.");
  return row;
}

export function caseSnapshot(row: DiscrepancyRow) {
  return {
    status: row.status,
    resolution: row.resolution,
    assigneeId: row.assigneeId,
    note: row.note,
    resolvedBy: row.resolvedBy,
    resolvedAt: row.resolvedAt ? row.resolvedAt.toISOString() : null,
  };
}

function refuseUnlessOpen(row: DiscrepancyRow, verb: string): void {
  if (!OPEN_STATUSES.includes(row.status as DiscrepancyStatus)) {
    const how = row.resolution ? ` (${row.resolution})` : "";
    throw new CaseError("invalid_state", `This discrepancy is already ${row.status}${how}, so it can't be ${verb}.`);
  }
}

/** open → investigating, assigned to the caller. Assigning to someone else is out of scope. */
export async function assignToSelf(deps: CaseDeps, input: { discrepancyId: string }): Promise<void> {
  assertOps(deps.actor);
  await deps.db.transaction(async (tx) => {
    const before = await lockDiscrepancy(tx, input.discrepancyId);
    if (before.status !== "open") {
      const detail = before.status === "investigating" ? "already being investigated" : `already ${before.status}`;
      throw new CaseError("invalid_state", `This discrepancy is ${detail}, so it can't be assigned.`);
    }
    const [after] = await tx
      .update(discrepancies)
      .set({ status: "investigating", assigneeId: deps.actor.userId })
      .where(eq(discrepancies.id, before.id))
      .returning();
    await recordAudit(tx, {
      actor: deps.actor,
      action: "ops.discrepancy.assign",
      targetType: "discrepancy",
      targetId: before.id,
      before: caseSnapshot(before),
      after: caseSnapshot(after),
    });
  });
}

/** Resolves a case with a required note: timing differences and expected gaps (PLAN §A "Mark explained"). */
export async function markExplained(deps: CaseDeps, input: { discrepancyId: string; note: string }): Promise<void> {
  assertOps(deps.actor);
  const note = requireText(input.note, "A note");
  await deps.db.transaction(async (tx) => {
    const before = await lockDiscrepancy(tx, input.discrepancyId);
    refuseUnlessOpen(before, "explained");
    const after = await resolve(tx, before, deps.actor, "explained", note);
    await recordAudit(tx, {
      actor: deps.actor,
      action: "ops.discrepancy.explain",
      targetType: "discrepancy",
      targetId: before.id,
      before: caseSnapshot(before),
      after: caseSnapshot(after),
    });
  });
}

/**
 * Resolves a case as re-synced. P6 calls it after a re-sync whose recheck comes back matched.
 * `details` (what the re-sync posted and the recheck found) joins the audit row's after-state, so
 * one Re-sync click writes one `ops.discrepancy.resync` row.
 */
export async function resolveResynced(
  deps: CaseDeps,
  input: { discrepancyId: string; details?: Record<string, unknown> },
): Promise<void> {
  assertOps(deps.actor);
  await deps.db.transaction(async (tx) => {
    const before = await lockDiscrepancy(tx, input.discrepancyId);
    refuseUnlessOpen(before, "resolved as re-synced");
    const after = await resolve(tx, before, deps.actor, "resynced", null);
    await recordAudit(tx, {
      actor: deps.actor,
      action: "ops.discrepancy.resync",
      targetType: "discrepancy",
      targetId: before.id,
      before: caseSnapshot(before),
      after: { ...input.details, ...caseSnapshot(after) },
    });
  });
}

/** The caller holds the row lock and has checked the from-state. */
export async function resolve(
  tx: Tx,
  row: DiscrepancyRow,
  actor: Session,
  resolution: "explained" | "resynced" | "adjusted",
  note: string | null,
): Promise<DiscrepancyRow> {
  const [after] = await tx
    .update(discrepancies)
    .set({
      status: "resolved",
      resolution,
      resolvedAt: sql`now()`,
      resolvedBy: actor.userId,
      ...(note === null ? {} : { note }),
    })
    .where(and(eq(discrepancies.id, row.id), inArray(discrepancies.status, [...OPEN_STATUSES])))
    .returning();
  if (!after) throw new Error(`Discrepancy ${row.id} changed under its lock`);
  return after;
}

// ---- Suggested adjustment ------------------------------------------------------------------------

/** Which customer account an adjustment to this object moves: what reconciliation counts as "ours" (CONTRACTS §5). */
export type AdjustableAccount = Extract<LedgerAccountCode, "cust_posted" | "cust_holds">;

export function adjustmentAccountFor(objectType: string | null): AdjustableAccount | null {
  if (objectType === "transaction") return "cust_posted";
  if (objectType === "pending_transaction") return "cust_holds";
  return null;
}

export interface SuggestedAdjustment {
  ledgerAccountCode: AdjustableAccount;
  /** Signed, customer's point of view: bank − ours. */
  amountCents: number;
}

/**
 * For an amount mismatch, the adjustment that makes ours equal the bank's: bank − ours, on
 * `cust_posted` for a Transaction or `cust_holds` for a Pending Transaction. Taken from the latest
 * reconciliation item; never from event bodies.
 */
export function suggestAdjustment(
  discrepancy: { type: string; objectType: string | null },
  latestItem: { oursCents: number | null; bankCents: number | null } | null,
): SuggestedAdjustment | null {
  if (discrepancy.type !== "amount_mismatch" || !latestItem) return null;
  const account = adjustmentAccountFor(discrepancy.objectType);
  const { oursCents: ours, bankCents: bank } = latestItem;
  if (!account || ours === null || bank === null) return null;
  const amountCents = bank - ours;
  return amountCents === 0 ? null : { ledgerAccountCode: account, amountCents };
}

// ---- List ----------------------------------------------------------------------------------------

export type StatusFilter = DiscrepancyStatus | "active" | "all";
export const STATUS_FILTERS: readonly StatusFilter[] = ["active", "open", "investigating", "resolved", "all"];

export function parseStatusFilter(value: unknown): StatusFilter {
  return STATUS_FILTERS.includes(value as StatusFilter) ? (value as StatusFilter) : "active";
}

export function parseTypeFilter(value: unknown): DiscrepancyType | null {
  return DISCREPANCY_TYPES.includes(value as DiscrepancyType) ? (value as DiscrepancyType) : null;
}

export interface DiscrepancyFilters {
  /** Default "active": open and investigating. */
  status?: StatusFilter;
  type?: DiscrepancyType | null;
  businessAccountId?: string | null;
}

export interface DiscrepancyListRow {
  id: string;
  openedAt: string;
  type: string;
  objectType: string | null;
  externalId: string | null;
  status: DiscrepancyStatus;
  resolution: string | null;
  assigneeEmail: string | null;
  lastSeenRunId: number | null;
  oursCents: number | null;
  bankCents: number | null;
  /** bank − ours, when both are known. */
  differenceCents: number | null;
  hasProposedAdjustment: boolean;
  customerName: string | null;
}

export interface DiscrepancyList {
  rows: DiscrepancyListRow[];
  /** Per status, under the same type and account filters, for the tabs. */
  counts: Record<DiscrepancyStatus, number>;
}

/** A parameterised `a, b, c` for an `in (…)` list. Callers make sure the list isn't empty. */
function sqlList(values: readonly string[]) {
  return sql.join(
    values.map((v) => sql`${v}`),
    sql`, `,
  );
}

function statusesFor(filter: StatusFilter): DiscrepancyStatus[] {
  if (filter === "active") return [...OPEN_STATUSES];
  if (filter === "all") return [...DISCREPANCY_STATUSES];
  return [filter];
}

export async function listDiscrepancies(exec: Executor, filters: DiscrepancyFilters = {}): Promise<DiscrepancyList> {
  const statuses = statusesFor(filters.status ?? "active");
  const type = filters.type ?? null;
  const account = filters.businessAccountId && isUuid(filters.businessAccountId) ? filters.businessAccountId : null;
  const scope = sql`(${type}::text is null or d.type = ${type}) and (${account}::uuid is null or d.business_account_id = ${account}::uuid)`;

  const rows = await exec.execute<Record<string, unknown>>(sql`
    select d.id, d.opened_at, d.type, d.object_type, d.external_id, d.status, d.resolution,
           d.last_seen_run_id, p.email as assignee_email,
           (select b.name from business_accounts b where b.id = d.business_account_id) as customer_name,
           i.ours_amount_cents, i.bank_amount_cents,
           exists (select 1 from adjustments a where a.discrepancy_id = d.id and a.status = 'proposed') as has_proposed
      from discrepancies d
      left join profiles p on p.id = d.assignee_id
      left join lateral (
        select ri.ours_amount_cents, ri.bank_amount_cents
          from reconciliation_items ri
         where ri.discrepancy_id = d.id
         order by ri.run_id desc, ri.id desc
         limit 1
      ) i on true
     where ${scope}
       and d.status in (${sqlList(statuses)})
     order by d.opened_at desc, d.id
     limit 500
  `);

  const countRows = await exec.execute<{ status: string; n: string }>(sql`
    select d.status, count(*) as n from discrepancies d where ${scope} group by d.status
  `);
  const counts: Record<DiscrepancyStatus, number> = { open: 0, investigating: 0, resolved: 0 };
  for (const r of countRows) if (r.status in counts) counts[r.status as DiscrepancyStatus] = toSafeInteger(r.n);

  return {
    counts,
    rows: Array.from(rows).map((r) => {
      const ours = toNullableInteger(r.ours_amount_cents);
      const bank = toNullableInteger(r.bank_amount_cents);
      return {
        id: String(r.id),
        openedAt: toIso(r.opened_at),
        type: String(r.type),
        objectType: toNullableString(r.object_type),
        externalId: toNullableString(r.external_id),
        status: String(r.status) as DiscrepancyStatus,
        resolution: toNullableString(r.resolution),
        assigneeEmail: toNullableString(r.assignee_email),
        lastSeenRunId: toNullableInteger(r.last_seen_run_id),
        oursCents: ours,
        bankCents: bank,
        differenceCents: ours !== null && bank !== null ? bank - ours : null,
        hasProposedAdjustment: r.has_proposed === true || r.has_proposed === "t",
        customerName: toNullableString(r.customer_name),
      };
    }),
  };
}

// ---- Detail --------------------------------------------------------------------------------------

export interface ReconItemView {
  id: number;
  runId: number;
  runCutoffAt: string;
  runStartedAt: string;
  runStatus: string;
  result: string;
  oursCents: number | null;
  bankCents: number | null;
  oursStatus: string | null;
  bankStatus: string | null;
}

export interface JournalView {
  id: number;
  kind: string;
  source: string;
  idempotencyKey: string;
  externalObjectType: string | null;
  increaseEventId: string | null;
  effectiveAt: string;
  recordedAt: string;
  description: string | null;
  faultInjected: boolean;
  correctsJournalId: number | null;
  adjustmentId: string | null;
  isAdjustment: boolean;
  lines: { account: LedgerAccountCode; amountCents: number }[];
}

export interface MirrorView {
  objectType: string;
  externalId: string;
  status: string | null;
  amountCents: number | null;
  heldAmountCents: number | null;
  payload: unknown;
  lastSyncedAt: string;
}

export interface DeliveryView {
  id: number;
  receivedAt: string;
  source: string;
  signatureValid: boolean | null;
  outcome: string | null;
  error: string | null;
}

export interface EventHistoryView {
  increaseEventId: string;
  category: string;
  associatedObjectType: string | null;
  associatedObjectId: string | null;
  eventCreatedAt: string | null;
  status: string;
  lastError: string | null;
  deliveries: DeliveryView[];
}

export interface AdjustmentView {
  id: string;
  ledgerAccountCode: LedgerAccountCode;
  amountCents: number;
  reason: string;
  status: string;
  proposedBy: string;
  proposedByEmail: string | null;
  proposedAt: string;
  decidedBy: string | null;
  decidedByEmail: string | null;
  decidedAt: string | null;
  decisionNote: string | null;
  journalId: number | null;
}

export interface DiscrepancyDetail {
  id: string;
  businessAccountId: string | null;
  accountName: string | null;
  type: string;
  objectType: string | null;
  externalId: string | null;
  status: DiscrepancyStatus;
  resolution: string | null;
  note: string | null;
  assigneeId: string | null;
  assigneeEmail: string | null;
  resolvedBy: string | null;
  resolvedByEmail: string | null;
  openedAt: string;
  resolvedAt: string | null;
  firstRunId: number | null;
  lastSeenRunId: number | null;
  items: ReconItemView[];
  journals: JournalView[];
  /** Σ per customer account over `journals`: what reconciliation calls "ours". */
  oursByAccount: { cust_posted: number; cust_holds: number };
  mirror: MirrorView | null;
  /** The money unit the mirror says this object belongs to, when it isn't the object itself. */
  unit: MirrorView | { objectType: string; externalId: string; status: null; amountCents: null; heldAmountCents: null; payload: null; lastSyncedAt: null } | null;
  /** The IDs whose events make up the delivery history: the object and its unit. */
  historyObjectIds: string[];
  events: EventHistoryView[];
  adjustments: AdjustmentView[];
  suggestion: SuggestedAdjustment | null;
}

/** The unit an object belongs to, from a copy of it (mirror or live). Null if the copy can't say. */
export function unitIdOf(objectType: string | null, payload: unknown): { type: string; id: string } | null {
  if (!payload || typeof payload !== "object" || !("source" in payload) || !("id" in payload)) return null;
  try {
    if (objectType === "transaction") return unitOfTransaction(payload as Transaction);
    if (objectType === "pending_transaction") return unitOfPendingTransaction(payload as PendingTransaction);
  } catch {
    return null;
  }
  return null;
}

async function loadMirror(exec: Executor, externalId: string): Promise<MirrorView | null> {
  const [row] = await exec.execute<Record<string, unknown>>(sql`
    select object_type, external_id, status, amount_cents, held_amount_cents, payload, last_synced_at
      from external_objects
     where provider = 'increase' and external_id = ${externalId}
  `);
  if (!row) return null;
  return {
    objectType: String(row.object_type),
    externalId: String(row.external_id),
    status: toNullableString(row.status),
    amountCents: toNullableInteger(row.amount_cents),
    heldAmountCents: toNullableInteger(row.held_amount_cents),
    payload: row.payload ?? null,
    lastSyncedAt: toIso(row.last_synced_at),
  };
}

/** Every webhook event about any of these objects, oldest first, each with all its deliveries. */
export async function getDeliveryHistory(exec: Executor, objectIds: readonly string[]): Promise<EventHistoryView[]> {
  const ids = [...new Set(objectIds.filter(Boolean))];
  if (ids.length === 0) return [];
  const events = await exec.execute<Record<string, unknown>>(sql`
    select increase_event_id, category, associated_object_type, associated_object_id, event_created_at,
           status, last_error, first_received_at
      from webhook_events
     where associated_object_id in (${sqlList(ids)})
     order by coalesce(event_created_at, first_received_at), id
  `);
  const eventIds = Array.from(events).map((e) => String(e.increase_event_id));
  const deliveries =
    eventIds.length === 0
      ? []
      : await exec.execute<Record<string, unknown>>(sql`
          select id, increase_event_id, received_at, source, signature_valid, outcome, error
            from webhook_deliveries
           where increase_event_id in (${sqlList(eventIds)})
           order by id
        `);
  const byEvent = new Map<string, DeliveryView[]>();
  for (const d of deliveries) {
    const key = String(d.increase_event_id);
    const list = byEvent.get(key) ?? [];
    list.push({
      id: toSafeInteger(d.id),
      receivedAt: toIso(d.received_at),
      source: String(d.source),
      signatureValid: d.signature_valid === null || d.signature_valid === undefined ? null : Boolean(d.signature_valid),
      outcome: toNullableString(d.outcome),
      error: toNullableString(d.error),
    });
    byEvent.set(key, list);
  }
  return Array.from(events).map((e) => ({
    increaseEventId: String(e.increase_event_id),
    category: String(e.category),
    associatedObjectType: toNullableString(e.associated_object_type),
    associatedObjectId: toNullableString(e.associated_object_id),
    eventCreatedAt: toNullableIso(e.event_created_at),
    status: String(e.status),
    lastError: toNullableString(e.last_error),
    deliveries: byEvent.get(String(e.increase_event_id)) ?? [],
  }));
}

/** Every journal referencing this Increase object (adjustments included), oldest first, with lines. */
async function loadJournals(exec: Executor, externalId: string): Promise<JournalView[]> {
  const rows = await exec.execute<Record<string, unknown>>(sql`
    select j.id, j.kind, j.source, j.idempotency_key, j.external_object_type, j.increase_event_id,
           j.effective_at, j.recorded_at, j.description, j.fault_injected, j.corrects_journal_id, j.adjustment_id,
           coalesce(json_agg(json_build_object('account', l.ledger_account_code, 'cents', l.amount_cents::text)
                             order by l.id) filter (where l.id is not null), '[]') as lines
      from journal_entries j
      left join ledger_lines l on l.journal_id = j.id
     where j.external_object_id = ${externalId}
     group by j.id
     order by j.effective_at, j.id
  `);
  return Array.from(rows).map((r) => {
    const lines = (typeof r.lines === "string" ? JSON.parse(r.lines) : r.lines) as { account: LedgerAccountCode; cents: string }[];
    const adjustmentId = toNullableString(r.adjustment_id);
    return {
      id: toSafeInteger(r.id),
      kind: String(r.kind),
      source: String(r.source),
      idempotencyKey: String(r.idempotency_key),
      externalObjectType: toNullableString(r.external_object_type),
      increaseEventId: toNullableString(r.increase_event_id),
      effectiveAt: toIso(r.effective_at),
      recordedAt: toIso(r.recorded_at),
      description: toNullableString(r.description),
      faultInjected: r.fault_injected === true || r.fault_injected === "t",
      correctsJournalId: toNullableInteger(r.corrects_journal_id),
      adjustmentId,
      isAdjustment: r.kind === "adjustment" || adjustmentId !== null,
      lines: lines.map((l) => ({ account: l.account, amountCents: toSafeInteger(l.cents) })),
    };
  });
}

export async function listAdjustmentsFor(exec: Executor, discrepancyId: string): Promise<AdjustmentView[]> {
  const rows = await exec.execute<Record<string, unknown>>(sql`
    select a.*, pp.email as proposed_by_email, dp.email as decided_by_email
      from adjustments a
      left join profiles pp on pp.id = a.proposed_by
      left join profiles dp on dp.id = a.decided_by
     where a.discrepancy_id = ${discrepancyId}::uuid
     order by a.proposed_at desc, a.id
  `);
  return Array.from(rows).map(toAdjustmentView);
}

export function toAdjustmentView(r: Record<string, unknown>): AdjustmentView {
  return {
    id: String(r.id),
    ledgerAccountCode: String(r.ledger_account_code) as LedgerAccountCode,
    amountCents: toSafeInteger(r.amount_cents),
    reason: String(r.reason),
    status: String(r.status),
    proposedBy: String(r.proposed_by),
    proposedByEmail: toNullableString(r.proposed_by_email),
    proposedAt: toIso(r.proposed_at),
    decidedBy: toNullableString(r.decided_by),
    decidedByEmail: toNullableString(r.decided_by_email),
    decidedAt: toNullableIso(r.decided_at),
    decisionNote: toNullableString(r.decision_note),
    journalId: toNullableInteger(r.journal_id),
  };
}

export async function getDiscrepancyDetail(exec: Executor, id: string): Promise<DiscrepancyDetail | null> {
  if (!isUuid(id)) return null;
  const [d] = await exec.execute<Record<string, unknown>>(sql`
    select d.*, a.email as assignee_email, r.email as resolved_by_email, b.name as account_name
      from discrepancies d
      left join profiles a on a.id = d.assignee_id
      left join profiles r on r.id = d.resolved_by
      left join business_accounts b on b.id = d.business_account_id
     where d.id = ${id}::uuid
  `);
  if (!d) return null;

  const items = await exec.execute<Record<string, unknown>>(sql`
    select ri.id, ri.run_id, ri.result, ri.ours_amount_cents, ri.bank_amount_cents, ri.ours_status, ri.bank_status,
           rr.cutoff_at, rr.started_at, rr.status as run_status
      from reconciliation_items ri
      join reconciliation_runs rr on rr.id = ri.run_id
     where ri.discrepancy_id = ${id}::uuid
     order by ri.run_id desc, ri.id desc
  `);
  const itemViews: ReconItemView[] = Array.from(items).map((r) => ({
    id: toSafeInteger(r.id),
    runId: toSafeInteger(r.run_id),
    runCutoffAt: toIso(r.cutoff_at),
    runStartedAt: toIso(r.started_at),
    runStatus: String(r.run_status),
    result: String(r.result),
    oursCents: toNullableInteger(r.ours_amount_cents),
    bankCents: toNullableInteger(r.bank_amount_cents),
    oursStatus: toNullableString(r.ours_status),
    bankStatus: toNullableString(r.bank_status),
  }));

  const objectType = toNullableString(d.object_type);
  const externalId = toNullableString(d.external_id);
  // A balance_difference case has a synthetic external_id and no object: nothing to join.
  const hasObject = objectType !== null && externalId !== null;

  const journals = hasObject ? await loadJournals(exec, externalId) : [];
  const oursByAccount = { cust_posted: 0, cust_holds: 0 };
  for (const j of journals) {
    for (const l of j.lines) if (l.account === "cust_posted" || l.account === "cust_holds") oursByAccount[l.account] += l.amountCents;
  }

  const mirror = hasObject ? await loadMirror(exec, externalId) : null;
  const unitRef = mirror ? unitIdOf(objectType, mirror.payload) : null;
  const unitIsOther = unitRef !== null && unitRef.id !== externalId;
  const unitMirror = unitIsOther ? await loadMirror(exec, unitRef.id) : null;
  const unit = unitIsOther
    ? (unitMirror ?? { objectType: unitRef.type, externalId: unitRef.id, status: null, amountCents: null, heldAmountCents: null, payload: null, lastSyncedAt: null })
    : null;
  const historyObjectIds = hasObject ? [externalId, ...(unitIsOther ? [unitRef.id] : [])] : [];

  return {
    id: String(d.id),
    businessAccountId: toNullableString(d.business_account_id),
    accountName: toNullableString(d.account_name),
    type: String(d.type),
    objectType,
    externalId,
    status: String(d.status) as DiscrepancyStatus,
    resolution: toNullableString(d.resolution),
    note: toNullableString(d.note),
    assigneeId: toNullableString(d.assignee_id),
    assigneeEmail: toNullableString(d.assignee_email),
    resolvedBy: toNullableString(d.resolved_by),
    resolvedByEmail: toNullableString(d.resolved_by_email),
    openedAt: toIso(d.opened_at),
    resolvedAt: toNullableIso(d.resolved_at),
    firstRunId: toNullableInteger(d.first_run_id),
    lastSeenRunId: toNullableInteger(d.last_seen_run_id),
    items: itemViews,
    journals,
    oursByAccount,
    mirror,
    unit,
    historyObjectIds,
    events: await getDeliveryHistory(exec, historyObjectIds),
    adjustments: await listAdjustmentsFor(exec, id),
    suggestion: suggestAdjustment({ type: String(d.type), objectType }, itemViews[0] ?? null),
  };
}
