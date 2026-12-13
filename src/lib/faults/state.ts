import { inArray, sql } from "drizzle-orm";
import type { Session } from "@/lib/auth/session";
import { recordAudit } from "@/lib/audit/record";
import type { Executor, Tx } from "@/lib/db/client";
import { appState } from "@/lib/db/schema";

/**
 * Simulated faults for the reconciliation demo (PLAN §A "Fault injection", DECISIONS D-1). Ops arms
 * them from the Sandbox drawer; ingestion consumes them. They live in `app_state`:
 *
 *  - `fault_drop_next_unit`: armed. The first event of a **new** inbound ACH transfer claims it
 *    (atomically, by deleting the key), and that transfer's ID goes into `fault_dropped_units`.
 *  - `fault_dropped_units`: money units whose events are all dropped (`dropped_by_demo`, no ledger
 *    effect) until ops re-syncs them. That leaves a *missing* item for reconciliation.
 *  - `fault_settlement_offset_cents`: the next card settlement Transaction posts off by this many
 *    cents, flagged `fault_injected`. That leaves a *mismatched* item.
 *
 * Lock order: ingestion takes the money unit's mirror row first, then these rows; nothing here ever
 * locks a mirror row, so the two can't wait on each other in a cycle.
 */

export const FAULT_KEYS = {
  dropNext: "fault_drop_next_unit",
  droppedUnits: "fault_dropped_units",
  settlementOffset: "fault_settlement_offset_cents",
} as const;

/** The delivery outcome and the event's `last_error` for an event the lost-webhooks fault dropped. */
export const DROPPED_BY_DEMO = "dropped_by_demo";

/** The only unit type the drop fault applies to (D-1: "lose the next inbound ACH credit's webhooks"). */
export const DROP_UNIT_TYPE = "inbound_ach_transfer";

/** The most a settlement can be pushed off by: a demo fault, not a way to move real amounts. */
export const MAX_SETTLEMENT_OFFSET_CENTS = 100_000;

export interface FaultState {
  dropNext: { unitType: string; armedAt: string } | null;
  droppedUnits: string[];
  settlementOffsetCents: number | null;
}

type Json = Record<string, unknown>;

const asObject = (value: unknown): Json | null => (value && typeof value === "object" && !Array.isArray(value) ? (value as Json) : null);

function parseDropNext(value: unknown): FaultState["dropNext"] {
  const v = asObject(value);
  return v && typeof v.unitType === "string" ? { unitType: v.unitType, armedAt: typeof v.armedAt === "string" ? v.armedAt : "" } : null;
}

function parseDroppedUnits(value: unknown): string[] {
  const ids = asObject(value)?.ids;
  return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : [];
}

function parseOffset(value: unknown): number | null {
  const cents = asObject(value)?.cents;
  return typeof cents === "number" && Number.isSafeInteger(cents) && cents !== 0 ? cents : null;
}

export async function getFaultState(exec: Executor): Promise<FaultState> {
  const rows = await exec
    .select({ key: appState.key, value: appState.value })
    .from(appState)
    .where(inArray(appState.key, Object.values(FAULT_KEYS)));
  const byKey = new Map(rows.map((r) => [r.key, r.value]));
  return {
    dropNext: parseDropNext(byKey.get(FAULT_KEYS.dropNext)),
    droppedUnits: parseDroppedUnits(byKey.get(FAULT_KEYS.droppedUnits)),
    settlementOffsetCents: parseOffset(byKey.get(FAULT_KEYS.settlementOffset)),
  };
}

/** The armed flags only, for audit rows. */
function armedSummary(state: FaultState) {
  return { drop_next: state.dropNext, settlement_offset_cents: state.settlementOffsetCents };
}

async function setKey(tx: Tx, key: string, value: Json): Promise<void> {
  await tx
    .insert(appState)
    .values({ key, value })
    .onConflictDoUpdate({ target: appState.key, set: { value, updatedAt: new Date() } });
}

/** Arms "lose the next inbound ACH credit's webhooks". Arming again just restamps it. */
export async function armDropNextInboundAch(exec: Executor, actor: Session): Promise<void> {
  await exec.transaction(async (tx) => {
    const before = await getFaultState(tx);
    await setKey(tx, FAULT_KEYS.dropNext, { unitType: DROP_UNIT_TYPE, armedBy: actor.userId, armedAt: new Date().toISOString() });
    await recordAudit(tx, {
      actor,
      action: "ops.fault.arm_drop",
      targetType: "fault",
      targetId: FAULT_KEYS.dropNext,
      before: armedSummary(before),
      after: armedSummary(await getFaultState(tx)),
    });
  });
}

/** Arms "post the next card settlement off by `cents`" (e.g. 900: ours −56.00 against Increase's −65.00). */
export async function armSettlementOffset(exec: Executor, actor: Session, cents: number): Promise<void> {
  if (!Number.isSafeInteger(cents) || cents <= 0 || cents > MAX_SETTLEMENT_OFFSET_CENTS) {
    throw new RangeError(`A settlement offset must be whole cents from 1 to ${MAX_SETTLEMENT_OFFSET_CENTS}, got ${cents}`);
  }
  await exec.transaction(async (tx) => {
    const before = await getFaultState(tx);
    await setKey(tx, FAULT_KEYS.settlementOffset, { cents, armedBy: actor.userId, armedAt: new Date().toISOString() });
    await recordAudit(tx, {
      actor,
      action: "ops.fault.arm_offset",
      targetType: "fault",
      targetId: FAULT_KEYS.settlementOffset,
      before: armedSummary(before),
      after: armedSummary(await getFaultState(tx)),
    });
  });
}

/** Clears the armed flags only. Dropped units stay dropped until Re-sync clears them. */
export async function disarmFaults(exec: Executor, actor: Session): Promise<void> {
  await exec.transaction(async (tx) => {
    const before = await getFaultState(tx);
    await tx.delete(appState).where(inArray(appState.key, [FAULT_KEYS.dropNext, FAULT_KEYS.settlementOffset]));
    await recordAudit(tx, {
      actor,
      action: "ops.fault.disarm",
      targetType: "fault",
      targetId: null,
      before: armedSummary(before),
      after: armedSummary(await getFaultState(tx)),
    });
  });
}

/**
 * Whether a simulated fault still leaves this account's ledger different from Increase: a dropped
 * unit of this account not yet re-synced, or a fault-injected journal no adjustment has corrected.
 * The drawer's sync uses it to stop waiting for balances that can't match on their own.
 */
export async function hasOutstandingFault(exec: Executor, businessAccountId: string): Promise<boolean> {
  const rows = await exec.execute(sql`
    select 1
     where exists (
             select 1 from app_state s
               join external_objects o
                 on o.provider = 'increase'
                and s.value -> 'ids' @> jsonb_build_array(o.external_id)
              where s.key = ${FAULT_KEYS.droppedUnits} and o.business_account_id = ${businessAccountId})
        or exists (
             select 1 from journal_entries j
              where j.business_account_id = ${businessAccountId} and j.fault_injected
                and not exists (select 1 from journal_entries a where a.kind = 'adjustment' and a.corrects_journal_id = j.id))`);
  return rows.length > 0;
}

// ---- Used by ingestion, inside the event's DB transaction, after the unit's mirror row is locked ----

/** Whether this unit's events are being dropped. */
export async function isUnitDropped(tx: Tx, unitId: string): Promise<boolean> {
  const rows = await tx.execute(sql`
    select 1 from app_state
     where key = ${FAULT_KEYS.droppedUnits} and value -> 'ids' @> jsonb_build_array(${unitId}::text)`);
  return rows.length > 0;
}

/**
 * Claims the armed drop for a unit of this type: deletes the flag and reports whether this caller
 * deleted it. A concurrent claimant waits on the row, then finds it gone, so exactly one wins.
 */
export async function claimDropNext(tx: Tx, unitType: string): Promise<boolean> {
  const rows = await tx.execute(sql`
    delete from app_state
     where key = ${FAULT_KEYS.dropNext} and value ->> 'unitType' = ${unitType}
    returning key`);
  return rows.length > 0;
}

export async function addDroppedUnit(tx: Tx, unitId: string): Promise<void> {
  await tx.execute(sql`
    insert into app_state (key, value)
    values (${FAULT_KEYS.droppedUnits}, jsonb_build_object('ids', jsonb_build_array(${unitId}::text)))
    on conflict (key) do update
       set value = case
             when coalesce(app_state.value -> 'ids', '[]'::jsonb) @> jsonb_build_array(${unitId}::text) then app_state.value
             else jsonb_build_object('ids', coalesce(app_state.value -> 'ids', '[]'::jsonb) || jsonb_build_array(${unitId}::text))
           end,
           updated_at = now()`);
}

/** Removes the unit from the dropped list. Returns whether it was there. */
export async function removeDroppedUnit(tx: Tx, unitId: string): Promise<boolean> {
  const rows = await tx.execute(sql`
    update app_state
       set value = jsonb_build_object('ids', coalesce(
             (select jsonb_agg(id) from jsonb_array_elements(app_state.value -> 'ids') as id
               where id <> to_jsonb(${unitId}::text)),
             '[]'::jsonb)),
           updated_at = now()
     where key = ${FAULT_KEYS.droppedUnits} and value -> 'ids' @> jsonb_build_array(${unitId}::text)
    returning key`);
  return rows.length > 0;
}

/**
 * Consumes the armed settlement offset for a settlement of `amountCents` (negative: a charge) and
 * returns its cents. It applies only to a charge larger than the offset, so the posting stays a
 * charge (never zero, never a credit); a smaller one posts normally and leaves the offset armed.
 */
export async function claimSettlementOffset(tx: Tx, amountCents: number): Promise<number | null> {
  if (!(amountCents < 0)) return null;
  const rows = await tx.execute<{ value: unknown }>(sql`
    delete from app_state
     where key = ${FAULT_KEYS.settlementOffset} and (value ->> 'cents')::bigint < ${-amountCents}
    returning value`);
  return rows.length > 0 ? parseOffset(rows[0].value) : null;
}
