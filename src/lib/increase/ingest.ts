import { and, eq, inArray, sql } from "drizzle-orm";
import type { Db, Tx } from "@/lib/db/client";
import {
  type DeliveryOutcome,
  type DeliverySource,
  type ExternalObjectType,
  type JournalSource,
  businessAccounts,
  externalObjects,
  journalEntries,
  webhookDeliveries,
  webhookEvents,
} from "@/lib/db/schema";
import { toSafeInteger } from "@/lib/ledger/balances";
import { type PendingSnapshot, convergeHold } from "@/lib/ledger/holds";
import { mapTransactionCategory, transactionLines } from "@/lib/ledger/mapping";
import { postJournal } from "@/lib/ledger/post-journal";
import {
  DROPPED_BY_DEMO,
  addDroppedUnit,
  claimDropNext,
  claimSettlementOffset,
  isUnitDropped,
  removeDroppedUnit,
} from "@/lib/faults/state";
import { formatCents } from "@/lib/money";
import { convergeOutboundPayment } from "@/lib/payments/status";
import type {
  ACHTransfer,
  CardPayment,
  DeclinedTransaction,
  InboundACHTransfer,
  IncreaseEventBody,
  IncreaseReader,
  PendingTransaction,
  Transaction,
} from "./types";

/**
 * The one ingestion function (PLAN §D5), shared by webhook push, the events poller and ops replay.
 * An event is only a doorbell for its **money unit**: the purchase (card payment) or transfer (ACH
 * transfer, inbound ACH transfer) it belongs to. Whichever event arrives, we fetch the whole unit
 * from Increase and converge all of it. The event body is only IDs, and amounts always come from
 * the fetched objects (CLAUDE.md money rule 4).
 *
 *  1. (push only) the signature was verified by the caller.
 *  2. Insert a webhook_deliveries row: every delivery is logged, duplicates included.
 *  3. Outside the DB transaction: find the event's money unit and account. Fetch the associated
 *     object only if our mirror doesn't already say (Transactions never change, so that's safe).
 *  4. BEGIN.
 *  5. Insert the event (layer 1). An event already applied is a `duplicate_ignored` delivery.
 *  6. Upsert and lock the unit's external_objects row: every event of one unit takes this same
 *     lock first, so they run one at a time.
 *  7. Under that lock, fetch the unit, then lock and fetch each Pending Transaction it lists.
 *  8. Converge the whole unit: each hold to its `held_amount`, then every Transaction it lists that
 *     we haven't posted (layer 2: `txn:{id}`). A settlement's hold change and its charge therefore
 *     always land together, in either event order.
 *  9. Mark the event applied.  10. COMMIT.
 *
 * Failures are stored on the event (`failed`, with the error) and the caller still answers 200:
 * sandbox webhooks are never retried, so recovery is ours (the poller, ops Retry and Re-sync).
 *
 * Ops **Re-sync** (`resyncObject`) runs the same steps 6–8 for one object's unit, with no event.
 *
 * Simulated faults (ops-only, for the reconciliation demo; `src/lib/faults/state.ts`). With nothing
 * armed, both are inert:
 *  - lost webhooks: after step 6, an event of a unit in `fault_dropped_units`, or the first event of
 *    a new unit that claims `fault_drop_next_unit`, is recorded `dropped_by_demo` and not applied;
 *  - settlement offset: a card settlement posted while `fault_settlement_offset_cents` is armed
 *    consumes it and posts off by that much, flagged `fault_injected`.
 * Re-sync ignores both, and clears the unit's drop.
 */

export interface IngestDeps {
  db: Db;
  increase: IncreaseReader;
}

export interface IngestInput {
  event: IncreaseEventBody;
  /** What to store as the event's raw body. Defaults to the event itself. */
  rawBody?: unknown;
  source: DeliverySource;
  signatureValid?: boolean | null;
  httpStatus?: number | null;
}

export type IngestOutcome = Extract<DeliveryOutcome, "applied" | "skipped" | "duplicate_ignored" | "failed">;

export interface IngestResult {
  outcome: IngestOutcome;
  deliveryId: number;
  /** Journals created by this delivery (none for a duplicate or a no-op convergence). */
  journalIds: number[];
  skipReason?: string;
  error?: string;
  /**
   * The lost-webhooks fault dropped this delivery: `outcome` is `skipped` (the event's status) and
   * the delivery row's outcome is `dropped_by_demo`.
   */
  droppedByDemo?: boolean;
}

/** The object types an event can ring the doorbell of. */
type DoorbellType = "transaction" | "pending_transaction" | "card_payment" | "ach_transfer" | "inbound_ach_transfer";

type Route =
  | { kind: "unit"; objectType: DoorbellType }
  | { kind: "mirror"; objectType: "declined_transaction" }
  | { kind: "unrouted" };

/**
 * Event routing (PLAN §D5). Every money event converges its money unit. Declined transactions are
 * mirrored with no ledger effect. Everything else (`account.*`, `card.*`, `external_account.*`, ...)
 * is skipped.
 */
export function routeEvent(category: string): Route {
  if (category === "transaction.created") return { kind: "unit", objectType: "transaction" };
  if (category.startsWith("pending_transaction.")) return { kind: "unit", objectType: "pending_transaction" };
  if (category.startsWith("card_payment.")) return { kind: "unit", objectType: "card_payment" };
  if (category.startsWith("ach_transfer.")) return { kind: "unit", objectType: "ach_transfer" };
  if (category.startsWith("inbound_ach_transfer.")) return { kind: "unit", objectType: "inbound_ach_transfer" };
  if (category === "declined_transaction.created") return { kind: "mirror", objectType: "declined_transaction" };
  return { kind: "unrouted" };
}

/**
 * A money unit: a purchase (card payment; a refund is its own card payment), an outbound ACH
 * transfer, or an inbound ACH transfer. A Transaction or Pending Transaction that belongs to none of
 * these is its own unit.
 */
export interface MoneyUnit {
  type: "card_payment" | "ach_transfer" | "inbound_ach_transfer" | "pending_transaction" | "transaction";
  id: string;
}

type Json = Record<string, unknown>;

function stringField(object: unknown, field: string): string | null {
  const value = object && typeof object === "object" ? (object as Json)[field] : undefined;
  return typeof value === "string" && value.length > 0 ? value : null;
}

/** The category-specific part of a Transaction's or Pending Transaction's `source`. */
function sourceDetail(object: { source: unknown }): { category: string; detail: unknown } {
  const source = object.source as Json;
  const category = String(source.category);
  return { category, detail: source[category] };
}

const ACH_TRANSFER_TRANSACTIONS = new Set(["ach_transfer_intention", "ach_transfer_return", "ach_transfer_rejection"]);

/** The unit a Transaction belongs to. Source links never change. */
export function unitOfTransaction(txn: Pick<Transaction, "id" | "source">): MoneyUnit {
  const { category, detail } = sourceDetail(txn);
  const cardPaymentId = stringField(detail, "card_payment_id");
  if (cardPaymentId) return { type: "card_payment", id: cardPaymentId };
  if (ACH_TRANSFER_TRANSACTIONS.has(category)) {
    const transferId = stringField(detail, "transfer_id");
    if (transferId) return { type: "ach_transfer", id: transferId };
  }
  if (category === "inbound_ach_transfer") {
    const transferId = stringField(detail, "transfer_id");
    if (transferId) return { type: "inbound_ach_transfer", id: transferId };
  }
  if (category === "inbound_ach_transfer_return_intention") {
    const transferId = stringField(detail, "inbound_ach_transfer_id");
    if (transferId) return { type: "inbound_ach_transfer", id: transferId };
  }
  return { type: "transaction", id: txn.id };
}

/** The unit a Pending Transaction belongs to: a card authorization's card payment, or an ACH transfer. */
export function unitOfPendingTransaction(pending: Pick<PendingTransaction, "id" | "source">): MoneyUnit {
  const { category, detail } = sourceDetail(pending);
  const cardPaymentId = stringField(detail, "card_payment_id");
  if (cardPaymentId) return { type: "card_payment", id: cardPaymentId };
  if (category === "ach_transfer_instruction") {
    const transferId = stringField(detail, "transfer_id");
    if (transferId) return { type: "ach_transfer", id: transferId };
  }
  return { type: "pending_transaction", id: pending.id };
}

/** What a unit lists: the holds and the Transactions that belong to it. */
export interface UnitRecords {
  pendingTransactionIds: string[];
  transactionIds: string[];
}

/**
 * A card payment's records, from its elements: an authorization (or reversal, increment, ...) names
 * its `pending_transaction_id`; a settlement or refund names its `transaction_id`. Only the
 * element's own fields count (`network_identifiers.transaction_id` is the card network's).
 */
export function cardPaymentRecords(payment: Pick<CardPayment, "elements">): UnitRecords {
  const records: UnitRecords = { pendingTransactionIds: [], transactionIds: [] };
  for (const element of payment.elements ?? []) {
    const detail = (element as unknown as Json)[element.category];
    const pendingId = stringField(detail, "pending_transaction_id");
    const transactionId = stringField(detail, "transaction_id");
    if (pendingId) records.pendingTransactionIds.push(pendingId);
    if (transactionId) records.transactionIds.push(transactionId);
  }
  return records;
}

export function achTransferRecords(transfer: Pick<ACHTransfer, "pending_transaction_id" | "transaction_id" | "return">): UnitRecords {
  return {
    pendingTransactionIds: [transfer.pending_transaction_id].filter((id): id is string => !!id),
    transactionIds: [transfer.transaction_id, transfer.return?.transaction_id].filter((id): id is string => !!id),
  };
}

export function inboundAchTransferRecords(transfer: Pick<InboundACHTransfer, "acceptance">): UnitRecords {
  return { pendingTransactionIds: [], transactionIds: [transfer.acceptance?.transaction_id].filter((id): id is string => !!id) };
}

const JOURNAL_SOURCE: Record<DeliverySource, JournalSource> = {
  increase_push: "webhook",
  poller: "poller",
  ops_replay: "replay",
  demo_forged: "webhook",
};

type Prepared =
  | { skip: string }
  | {
      skip?: undefined;
      businessAccountId: string;
      increaseAccountId: string;
      /** Absent for a mirror-only route. */
      unit?: MoneyUnit;
      /** The event's own Transaction, if it was fetched for routing (Transactions never change). */
      transaction?: Transaction;
    };

interface ApplyContext {
  businessAccountId: string;
  increaseAccountId: string;
  source: JournalSource;
  /** The event being applied; null for a re-sync. */
  event: IncreaseEventBody | null;
  /** Whether the armed settlement offset applies. Events: yes. Re-sync: never. */
  applyFaults: boolean;
}

/** An event already applied, or skipped for good, is a duplicate. An event the fault dropped is not. */
function isSettled(row: { status: string; lastError: string | null }): boolean {
  return row.status === "applied" || (row.status === "skipped" && row.lastError !== DROPPED_BY_DEMO);
}

export async function ingestEvent(deps: IngestDeps, input: IngestInput): Promise<IngestResult> {
  const { db } = deps;
  const [delivery] = await db
    .insert(webhookDeliveries)
    .values({
      increaseEventId: input.event.id,
      source: input.source,
      signatureValid: input.signatureValid ?? null,
      httpStatus: input.httpStatus ?? null,
    })
    .returning({ id: webhookDeliveries.id });

  let result: Omit<IngestResult, "deliveryId">;
  try {
    result = await processEvent(deps, input);
  } catch (error) {
    const message = errorMessage(error);
    await recordFailure(db, input, message);
    result = { outcome: "failed", journalIds: [], error: message };
  }

  await db
    .update(webhookDeliveries)
    .set({ outcome: result.droppedByDemo ? DROPPED_BY_DEMO : result.outcome, error: result.error ?? null })
    .where(eq(webhookDeliveries.id, delivery.id));
  return { ...result, deliveryId: delivery.id };
}

async function processEvent(deps: IngestDeps, input: IngestInput): Promise<Omit<IngestResult, "deliveryId">> {
  const { db, increase } = deps;
  const { event } = input;

  // Fast path for a repeat delivery: no Increase calls. The authoritative check is the insert below.
  const [seen] = await db
    .select({ status: webhookEvents.status, lastError: webhookEvents.lastError })
    .from(webhookEvents)
    .where(eq(webhookEvents.increaseEventId, event.id));
  if (seen && isSettled(seen)) {
    return { outcome: "duplicate_ignored", journalIds: [] };
  }

  const route = routeEvent(event.category);
  const prepared = await prepare(deps, event, route);

  return db.transaction(async (tx) => {
    const claim = await claimEvent(tx, input);
    if (claim === "duplicate") return { outcome: "duplicate_ignored" as const, journalIds: [] };

    if (prepared.skip !== undefined) {
      await tx
        .update(webhookEvents)
        .set({ status: "skipped", skipReason: prepared.skip, lastError: null })
        .where(eq(webhookEvents.id, claim.eventRowId));
      return { outcome: "skipped" as const, journalIds: [], skipReason: prepared.skip };
    }

    if (route.kind === "unrouted") throw new Error(`Unrouted event ${event.id} was not skipped`);
    const ctx: ApplyContext = {
      businessAccountId: prepared.businessAccountId,
      increaseAccountId: prepared.increaseAccountId,
      source: JOURNAL_SOURCE[input.source],
      event,
      applyFaults: true,
    };
    let journalIds: number[];
    if (route.kind === "mirror") {
      const mirror = await lockMirror(tx, route.objectType, event.associated_object_id, ctx.businessAccountId);
      const object = await fetchMutableObject(increase, route.objectType, event.associated_object_id);
      await updateMirror(tx, mirror.id, route.objectType, object);
      journalIds = [];
    } else {
      if (!prepared.unit) throw new Error(`No money unit for event ${event.id}`);
      const unit = prepared.unit;
      const converged = await convergeUnit(
        tx,
        increase,
        ctx,
        unit,
        {
          pendingTransactionId: route.objectType === "pending_transaction" ? event.associated_object_id : null,
          transaction: route.objectType === "transaction" ? (prepared.transaction ?? null) : null,
          transactionId: route.objectType === "transaction" ? event.associated_object_id : null,
        },
        (unitRow) => lostWebhooksFault(tx, unit, unitRow.created),
      );
      if (converged === "dropped") {
        // The lost-webhooks fault: recorded, never applied. The event stays retryable, so once ops
        // re-syncs the unit a replay of it applies (and finds nothing left to post).
        await tx
          .update(webhookEvents)
          .set({ status: "skipped", skipReason: "Dropped by the lost-webhooks fault (simulated)", lastError: DROPPED_BY_DEMO })
          .where(eq(webhookEvents.id, claim.eventRowId));
        return { outcome: "skipped" as const, journalIds: [], skipReason: DROPPED_BY_DEMO, droppedByDemo: true };
      }
      journalIds = converged;
    }

    await tx
      .update(webhookEvents)
      .set({ status: "applied", appliedAt: new Date(), lastError: null, skipReason: null })
      .where(eq(webhookEvents.id, claim.eventRowId));
    return { outcome: "applied" as const, journalIds };
  });
}

/** Step 3: find the event's unit and account. Everything here can safely happen before BEGIN. */
async function prepare(deps: IngestDeps, event: IncreaseEventBody, route: Route): Promise<Prepared> {
  const { db, increase } = deps;
  if (route.kind === "unrouted") return { skip: `Not routed: ${event.category}` };
  const objectId = event.associated_object_id;
  const mirror = await findMirror(db, objectId);

  if (route.kind === "mirror") {
    if (mirror) return withAccount(db, mirror.businessAccountId, {});
    const object = await fetchMutableObject(increase, route.objectType, objectId);
    return withIncreaseAccount(db, object.account_id, {});
  }

  switch (route.objectType) {
    case "transaction": {
      // Transactions never change, so a copy from our mirror, or fetched before the lock, is current.
      if (mirror?.payload) return withAccount(db, mirror.businessAccountId, { unit: unitOfTransaction(mirror.payload as Transaction) });
      const txn = await increase.transactions.retrieve(objectId);
      return withIncreaseAccount(db, txn.account_id, { unit: unitOfTransaction(txn), transaction: txn });
    }
    case "pending_transaction": {
      // Its unit is fixed by its source, so a mirrored copy says which. On first sight, fetch it once
      // to learn that; the copy we converge on is fetched again under the lock.
      if (mirror?.payload) {
        return withAccount(db, mirror.businessAccountId, { unit: unitOfPendingTransaction(mirror.payload as PendingTransaction) });
      }
      const pending = await increase.pendingTransactions.retrieve(objectId);
      return withIncreaseAccount(db, pending.account_id, { unit: unitOfPendingTransaction(pending) });
    }
    default: {
      const unit: MoneyUnit = { type: route.objectType, id: objectId };
      if (mirror) return withAccount(db, mirror.businessAccountId, { unit });
      const object = await fetchMutableObject(increase, route.objectType, objectId);
      return withIncreaseAccount(db, object.account_id, { unit });
    }
  }
}

type PreparedExtras = { unit?: MoneyUnit; transaction?: Transaction };

async function withIncreaseAccount(db: Db, increaseAccountId: string, extras: PreparedExtras): Promise<Prepared> {
  // Archived accounts still count: a late hold expiry on one must still converge its ledger.
  const [row] = await db
    .select({ id: businessAccounts.id })
    .from(businessAccounts)
    .where(eq(businessAccounts.increaseAccountId, increaseAccountId));
  if (!row) return { skip: `Increase account ${increaseAccountId} is not one of ours` };
  return { businessAccountId: row.id, increaseAccountId, ...extras };
}

async function withAccount(db: Db, businessAccountId: string, extras: PreparedExtras): Promise<Prepared> {
  const [row] = await db
    .select({ increaseAccountId: businessAccounts.increaseAccountId })
    .from(businessAccounts)
    .where(eq(businessAccounts.id, businessAccountId));
  if (!row) throw new Error(`Business account ${businessAccountId} is missing`);
  return { businessAccountId, increaseAccountId: row.increaseAccountId, ...extras };
}

/**
 * When a hold change took effect. Pending Transactions have `completed_at` but no `updated_at`.
 * Alongside a Transaction that settles against the hold, it is that Transaction's time, unless the
 * hold completed later (settled, then the rest released, both before we looked): then the change
 * also covers that release, so it takes `completed_at`. Otherwise `completed_at` for a completion,
 * and the event's time for anything else.
 */
export function holdEffectiveAt(
  pending: Pick<PendingSnapshot, "status" | "completed_at">,
  options: { alongsideTransactionAt: string | null; eventCreatedAt: string },
): string {
  const completedAt = pending.status === "complete" ? pending.completed_at : null;
  if (options.alongsideTransactionAt) {
    return completedAt && Date.parse(completedAt) > Date.parse(options.alongsideTransactionAt)
      ? completedAt
      : options.alongsideTransactionAt;
  }
  return completedAt ?? options.eventCreatedAt;
}

/** The event's own object: always part of its unit, even if the unit's copy doesn't list it yet. */
interface Doorbell {
  pendingTransactionId: string | null;
  transactionId: string | null;
  /** That Transaction, if it was already fetched for routing. */
  transaction: Transaction | null;
}

/**
 * Runs once the unit's row is locked, before anything is fetched or converged: the event path's
 * lost-webhooks check, or re-sync clearing it. "drop" stops there, with nothing converged.
 */
type UnderUnitLock = (unitRow: LockedMirror) => Promise<"converge" | "drop">;

/**
 * Steps 6–8, inside the DB transaction, shared by events and re-sync. Returns the journals created,
 * or "dropped" when `underLock` says so.
 */
async function convergeUnit(
  tx: Tx,
  increase: IncreaseReader,
  ctx: ApplyContext,
  unit: MoneyUnit,
  doorbell: Doorbell,
  underLock: UnderUnitLock,
): Promise<number[] | "dropped"> {
  // Step 6: the unit's lock, first, for every event of this purchase or transfer.
  const unitRow = await lockMirror(tx, unit.type, unit.id, ctx.businessAccountId);
  if ((await underLock(unitRow)) === "drop") return "dropped";

  // Step 7: the unit, fetched under its lock, says which holds and Transactions belong to it.
  const records = await fetchUnitRecords(tx, increase, ctx, unit, unitRow.id);
  if (doorbell.pendingTransactionId) records.pendingTransactionIds.push(doorbell.pendingTransactionId);
  if (doorbell.transactionId) records.transactionIds.push(doorbell.transactionId);
  const pendingIds = [...new Set(records.pendingTransactionIds)].sort();
  const transactionIds = [...new Set(records.transactionIds)].sort();

  // The Transactions we haven't posted. A posted Transaction never changes, so only these are fetched.
  const posted = await postedTransactionIds(tx, transactionIds);
  const toPost: Transaction[] = [];
  for (const id of transactionIds) {
    if (posted.has(id)) continue;
    const txn = doorbell.transaction?.id === id ? doorbell.transaction : await increase.transactions.retrieve(id);
    assertSameAccount(ctx, txn.account_id, `Transaction ${id}`);
    toPost.push(txn);
  }
  toPost.sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at) || a.id.localeCompare(b.id));

  const journalIds: number[] = [];
  // Lock every hold of the unit, then fetch each under the lock: no updated_at or version, so a copy
  // fetched before the lock could commit after a newer one and move the hold backwards.
  const pendingRows = new Map<string, { id: number; status: string | null }>();
  for (const id of pendingIds) pendingRows.set(id, await lockMirror(tx, "pending_transaction", id, ctx.businessAccountId));
  for (const id of pendingIds) {
    const pending = await increase.pendingTransactions.retrieve(id);
    assertSameAccount(ctx, pending.account_id, `Pending Transaction ${id}`);
    const row = pendingRows.get(id)!;
    const result = await convergeHold(tx, {
      businessAccountId: ctx.businessAccountId,
      pending: {
        id: pending.id,
        status: pending.status,
        held_amount: pending.held_amount,
        amount: pending.amount,
        created_at: pending.created_at,
        completed_at: pending.completed_at,
        description: pending.description,
      },
      mirrorStatus: row.status,
      effectiveAt: holdEffectiveAt(pending, {
        alongsideTransactionAt: latestAlongside(toPost, unit, id),
        eventCreatedAt: ctx.event?.created_at ?? resyncChangeAt(pending, row.status),
      }),
      source: ctx.source,
      increaseEventId: ctx.event?.id ?? null,
    });
    // A refused (stale) copy leaves the completed mirror as it was.
    if (result.accepted) await updateMirror(tx, row.id, "pending_transaction", pending);
    journalIds.push(...result.journalIds);
  }

  // Step 8, second half: every Transaction of the unit we haven't posted, in Increase's order.
  for (const txn of toPost) {
    const row = await lockMirror(tx, "transaction", txn.id, ctx.businessAccountId);
    await updateMirror(tx, row.id, "transaction", txn);
    journalIds.push(...(await postTransaction(tx, txn, ctx)));
  }
  return journalIds;
}

/**
 * A re-sync has no event time for a hold change it finds. A hold we've never seen (its mirror was
 * only just created) is placed as of the Pending Transaction's creation, as its event would have;
 * a later change we missed is as of now, when we learned of it.
 */
function resyncChangeAt(pending: Pick<PendingTransaction, "created_at">, mirrorStatus: string | null): string {
  return mirrorStatus === null ? pending.created_at : new Date().toISOString();
}

/**
 * The lost-webhooks fault (D-1), under the unit's lock. A unit already dropped stays dropped. A new
 * unit (its mirror row didn't exist before this event) claims an armed drop for its type: exactly
 * one claimant deletes the flag, and its unit joins the dropped list. Lock order: the unit row
 * (held), then the app_state rows.
 */
async function lostWebhooksFault(tx: Tx, unit: MoneyUnit, isNewUnit: boolean): Promise<"converge" | "drop"> {
  if (await isUnitDropped(tx, unit.id)) return "drop";
  if (isNewUnit && (await claimDropNext(tx, unit.type))) {
    await addDroppedUnit(tx, unit.id);
    return "drop";
  }
  return "converge";
}

export type ResyncObjectType = DoorbellType;

export interface ResyncResult {
  unitType: MoneyUnit["type"];
  unitId: string;
  /** Journals posted by this re-sync (none when we were already in step with Increase). */
  journalIds: number[];
}

/**
 * Ops Re-sync: fetches the object, finds its money unit (the same routing as events) and converges
 * that unit with the same lock and steps 6–8 as `ingestEvent`, outside the event path: no event or
 * delivery row. Journals get source `resync` and no event ID. It clears the unit's lost-webhooks
 * drop in the same transaction, and never consumes an armed fault: a settlement it posts goes in at
 * its true amount. Idempotent: a second call posts nothing.
 */
export async function resyncObject(
  deps: IngestDeps,
  input: { objectType: ResyncObjectType; externalId: string },
): Promise<ResyncResult> {
  const { db, increase } = deps;
  const located = await locateForResync(deps, input);
  return db.transaction(async (tx) => {
    const ctx: ApplyContext = {
      businessAccountId: located.businessAccountId,
      increaseAccountId: located.increaseAccountId,
      source: "resync",
      event: null,
      applyFaults: false,
    };
    const converged = await convergeUnit(tx, increase, ctx, located.unit, located.doorbell, async () => {
      await removeDroppedUnit(tx, located.unit.id);
      return "converge";
    });
    if (converged === "dropped") throw new Error(`Re-sync of ${located.unit.id} was dropped`);
    return { unitType: located.unit.type, unitId: located.unit.id, journalIds: converged };
  });
}

/** Step 3 for a re-sync: the object, always fetched fresh, names its unit and account. */
async function locateForResync(
  deps: IngestDeps,
  input: { objectType: ResyncObjectType; externalId: string },
): Promise<{ businessAccountId: string; increaseAccountId: string; unit: MoneyUnit; doorbell: Doorbell }> {
  const { db, increase } = deps;
  const id = input.externalId;
  let increaseAccountId: string;
  let unit: MoneyUnit;
  let doorbell: Doorbell = { pendingTransactionId: null, transactionId: null, transaction: null };
  switch (input.objectType) {
    case "transaction": {
      const txn = await increase.transactions.retrieve(id);
      increaseAccountId = txn.account_id;
      unit = unitOfTransaction(txn);
      doorbell = { pendingTransactionId: null, transactionId: txn.id, transaction: txn };
      break;
    }
    case "pending_transaction": {
      const pending = await increase.pendingTransactions.retrieve(id);
      increaseAccountId = pending.account_id;
      unit = unitOfPendingTransaction(pending);
      doorbell = { pendingTransactionId: pending.id, transactionId: null, transaction: null };
      break;
    }
    default: {
      const object = await fetchMutableObject(increase, input.objectType, id);
      increaseAccountId = object.account_id;
      unit = { type: input.objectType, id };
    }
  }
  const prepared = await withIncreaseAccount(db, increaseAccountId, {});
  if (prepared.skip !== undefined) throw new Error(`Can't re-sync ${id}: ${prepared.skip}`);
  return { businessAccountId: prepared.businessAccountId, increaseAccountId, unit, doorbell };
}

/** Fetches the unit under its lock, updates its mirror, and returns the records it lists. */
async function fetchUnitRecords(tx: Tx, increase: IncreaseReader, ctx: ApplyContext, unit: MoneyUnit, rowId: number): Promise<UnitRecords> {
  switch (unit.type) {
    case "card_payment": {
      const payment = await increase.cardPayments.retrieve(unit.id);
      assertSameAccount(ctx, payment.account_id, `Card payment ${unit.id}`);
      await updateMirror(tx, rowId, "card_payment", payment);
      return cardPaymentRecords(payment);
    }
    case "ach_transfer": {
      const transfer = await increase.achTransfers.retrieve(unit.id);
      assertSameAccount(ctx, transfer.account_id, `ACH transfer ${unit.id}`);
      await updateMirror(tx, rowId, "ach_transfer", transfer);
      // The owner's payment status moves in the same commit as its hold and postings.
      await convergeOutboundPayment(tx, ctx.businessAccountId, transfer);
      return achTransferRecords(transfer);
    }
    case "inbound_ach_transfer": {
      const transfer = await increase.inboundACHTransfers.retrieve(unit.id);
      assertSameAccount(ctx, transfer.account_id, `Inbound ACH transfer ${unit.id}`);
      await updateMirror(tx, rowId, "inbound_ach_transfer", transfer);
      return inboundAchTransferRecords(transfer);
    }
    case "pending_transaction":
      return { pendingTransactionIds: [unit.id], transactionIds: [] };
    case "transaction":
      return { pendingTransactionIds: [], transactionIds: [unit.id] };
  }
}

/**
 * The time of the latest Transaction posted now that settles against this hold: a card settlement
 * names its Pending Transaction; an ACH transfer has one hold, and its intention and return
 * Transactions both settle against it.
 */
function latestAlongside(toPost: Transaction[], unit: MoneyUnit, pendingId: string): string | null {
  let latest: string | null = null;
  for (const txn of toPost) {
    const linked = unit.type === "ach_transfer" || stringField(sourceDetail(txn).detail, "pending_transaction_id") === pendingId;
    if (linked && (!latest || Date.parse(txn.created_at) > Date.parse(latest))) latest = txn.created_at;
  }
  return latest;
}

function assertSameAccount(ctx: ApplyContext, increaseAccountId: string, what: string): void {
  if (increaseAccountId !== ctx.increaseAccountId) {
    throw new Error(`${what} is on Increase account ${increaseAccountId}, not ${ctx.increaseAccountId}`);
  }
}

async function postedTransactionIds(tx: Tx, transactionIds: string[]): Promise<Set<string>> {
  if (transactionIds.length === 0) return new Set();
  const rows = await tx
    .select({ key: journalEntries.idempotencyKey })
    .from(journalEntries)
    .where(inArray(journalEntries.idempotencyKey, transactionIds.map((id) => `txn:${id}`)));
  return new Set(rows.map((r) => r.key.slice("txn:".length)));
}

/** Posts the Transaction once, under key `txn:{id}` (idempotency layer 2). */
async function postTransaction(tx: Tx, txn: Transaction, ctx: ApplyContext): Promise<number[]> {
  const mapping = mapTransactionCategory(txn.source.category);
  const link = txn.source.category === "card_refund" ? await linkRefund(tx, txn, ctx.businessAccountId) : null;
  // The settlement-offset fault: only on the event path, and only for a settlement not yet posted
  // (callers post only those, under the unit's lock). Holds are untouched. The key stays `txn:{id}`,
  // so a later re-sync or replay can't fix it: that takes an ops adjustment.
  const offsetCents =
    ctx.applyFaults && txn.source.category === "card_settlement" ? await claimSettlementOffset(tx, txn.amount) : null;
  const posted = await postJournal(tx, {
    businessAccountId: ctx.businessAccountId,
    kind: mapping.kind,
    idempotencyKey: `txn:${txn.id}`,
    source: ctx.source,
    // The Transaction's own time. For an inbound ACH credit this is the acceptance time.
    effectiveAt: txn.created_at,
    externalObjectType: "transaction",
    externalObjectId: txn.id,
    increaseEventId: ctx.event?.id ?? null,
    description:
      offsetCents === null
        ? txn.description
        : `${txn.description} [simulated fault: posted ${formatCents(offsetCents)} off Increase's amount]`,
    relatedJournalId: link?.relatedJournalId ?? null,
    linkMethod: link?.linkMethod ?? null,
    lines: transactionLines(mapping, offsetCents === null ? txn.amount : txn.amount + offsetCents),
    ...(offsetCents === null ? {} : { faultInjected: true }),
  });
  // Can't happen under the lock; if it did, the consumed offset must not vanish with nothing posted.
  if (offsetCents !== null && !posted.created) throw new Error(`Settlement ${txn.id} was already posted; offset not applied`);
  if (posted.created && !mapping.mapped) {
    // PLAN E11: never drop money silently. It's posted to suspense; ops gets a case.
    await tx.execute(sql`
      insert into discrepancies (business_account_id, type, object_type, external_id, status, note)
      values (${ctx.businessAccountId}, 'unmapped_category', 'transaction', ${txn.id}, 'open',
              ${`Increase category "${txn.source.category}" has no mapping; posted to suspense`})
      on conflict (type, external_id) where status <> 'resolved' do nothing
    `);
  }
  return posted.created ? [posted.journalId] : [];
}

/**
 * Links a refund to the settlement it refunds. Increase records no link (SPIKE Q3: the refund lands
 * on a new card payment), so, in priority order:
 *  1. our `simulation_intents` row: action `card_refund`, `params.transaction_id` = the settlement,
 *     `increase_response_ids.transaction_id` = the refund;
 *  2. a heuristic: the latest settlement on the same card and merchant with at least this much left
 *     unrefunded. Marked `heuristic` so ops can see it was inferred.
 */
async function linkRefund(
  tx: Tx,
  refund: Transaction,
  businessAccountId: string,
): Promise<{ relatedJournalId: number; linkMethod: "simulation_intent" | "heuristic" } | null> {
  const [intent] = await tx.execute<{ journal_id: string }>(sql`
    select j.id as journal_id
      from simulation_intents si
      join journal_entries j on j.idempotency_key = 'txn:' || (si.params ->> 'transaction_id')
     where si.action = 'card_refund'
       and si.increase_response_ids ->> 'transaction_id' = ${refund.id}
       and j.business_account_id = ${businessAccountId}
     order by si.id desc
     limit 1
  `);
  if (intent) return { relatedJournalId: toSafeInteger(intent.journal_id), linkMethod: "simulation_intent" };

  if (!refund.route_id || !refund.description) return null;
  const [match] = await tx.execute<{ journal_id: string }>(sql`
    with settlements as (
      select j.id, j.effective_at,
             -(select sum(l.amount_cents) from ledger_lines l
                where l.journal_id = j.id and l.ledger_account_code = 'cust_posted') as settled,
             coalesce((select sum(l.amount_cents)
                         from journal_entries r
                         join ledger_lines l on l.journal_id = r.id and l.ledger_account_code = 'cust_posted'
                        where r.kind = 'card_refund' and r.related_journal_id = j.id), 0) as refunded
        from journal_entries j
        join external_objects o on o.provider = 'increase' and o.external_id = j.external_object_id
       where j.business_account_id = ${businessAccountId}
         and j.kind = 'card_settlement'
         and o.payload ->> 'route_id' = ${refund.route_id}
         and o.payload ->> 'description' = ${refund.description}
    )
    select id as journal_id from settlements
     where settled - refunded >= ${refund.amount}
     order by effective_at desc, id desc
     limit 1
  `);
  return match ? { relatedJournalId: toSafeInteger(match.journal_id), linkMethod: "heuristic" } : null;
}

/** Step 5. Inserts the event, or locks the existing row. A failed event is retried. */
async function claimEvent(tx: Tx, input: IngestInput): Promise<{ eventRowId: number } | "duplicate"> {
  const { event } = input;
  const inserted = await tx
    .insert(webhookEvents)
    .values({
      increaseEventId: event.id,
      category: event.category,
      associatedObjectType: event.associated_object_type,
      associatedObjectId: event.associated_object_id,
      eventCreatedAt: new Date(event.created_at),
      rawBody: input.rawBody ?? event,
      status: "received",
      attempts: 1,
    })
    // A concurrent insert of the same event ID waits here until the first transaction ends: if it
    // committed, this is a duplicate; if it rolled back, this one proceeds.
    .onConflictDoNothing({ target: webhookEvents.increaseEventId })
    .returning({ id: webhookEvents.id });
  if (inserted.length > 0) return { eventRowId: inserted[0].id };

  const [existing] = await tx
    .select({ id: webhookEvents.id, status: webhookEvents.status, lastError: webhookEvents.lastError })
    .from(webhookEvents)
    .where(eq(webhookEvents.increaseEventId, event.id))
    .for("update");
  if (!existing) throw new Error(`Event ${event.id} conflicted but could not be read back`);
  if (isSettled(existing)) return "duplicate";
  await tx
    .update(webhookEvents)
    .set({ status: "received", attempts: sql`${webhookEvents.attempts} + 1` })
    .where(eq(webhookEvents.id, existing.id));
  return { eventRowId: existing.id };
}

/** After a rollback: store the event as `failed` with the error, unless it has since been applied. */
async function recordFailure(db: Db, input: IngestInput, message: string): Promise<void> {
  const { event } = input;
  await db
    .insert(webhookEvents)
    .values({
      increaseEventId: event.id,
      category: event.category,
      associatedObjectType: event.associated_object_type,
      associatedObjectId: event.associated_object_id,
      eventCreatedAt: new Date(event.created_at),
      rawBody: input.rawBody ?? event,
      status: "failed",
      attempts: 1,
      lastError: message,
    })
    .onConflictDoUpdate({
      target: webhookEvents.increaseEventId,
      set: { status: "failed", lastError: message, attempts: sql`${webhookEvents.attempts} + 1` },
      // Not once applied or skipped for good. An event the lost-webhooks fault dropped is retryable.
      setWhere: sql`${webhookEvents.status} <> 'applied'
        and (${webhookEvents.status} <> 'skipped' or ${webhookEvents.lastError} is not distinct from ${DROPPED_BY_DEMO})`,
    });
}

async function findMirror(db: Db, externalId: string): Promise<{ businessAccountId: string; payload: unknown } | null> {
  const [row] = await db
    .select({ businessAccountId: externalObjects.businessAccountId, payload: externalObjects.payload })
    .from(externalObjects)
    .where(and(eq(externalObjects.provider, "increase"), eq(externalObjects.externalId, externalId)));
  return row ?? null;
}

interface LockedMirror {
  id: number;
  status: string | null;
  /** This call inserted the row: the object had no mirror before. */
  created: boolean;
}

/** Upserts the mirror row (a placeholder on first sight) and locks it FOR UPDATE. */
async function lockMirror(
  tx: Tx,
  objectType: ExternalObjectType,
  externalId: string,
  businessAccountId: string,
): Promise<LockedMirror> {
  const inserted = await tx
    .insert(externalObjects)
    .values({ provider: "increase", objectType, externalId, businessAccountId })
    .onConflictDoNothing({ target: [externalObjects.provider, externalObjects.externalId] })
    .returning({ id: externalObjects.id });
  const [row] = await tx
    .select({
      id: externalObjects.id,
      status: externalObjects.status,
      objectType: externalObjects.objectType,
      businessAccountId: externalObjects.businessAccountId,
    })
    .from(externalObjects)
    .where(and(eq(externalObjects.provider, "increase"), eq(externalObjects.externalId, externalId)))
    .for("update");
  if (!row) throw new Error(`Mirror row for ${externalId} could not be locked`);
  if (row.objectType !== objectType || row.businessAccountId !== businessAccountId) {
    throw new Error(`Mirror row for ${externalId} does not match (${row.objectType}, ${row.businessAccountId})`);
  }
  return { id: row.id, status: row.status, created: inserted.length > 0 };
}

type MutableObjectType = Exclude<ExternalObjectType, "transaction">;
type MirroredObject = Transaction | PendingTransaction | ACHTransfer | InboundACHTransfer | CardPayment | DeclinedTransaction;

async function fetchMutableObject(
  increase: IncreaseReader,
  objectType: MutableObjectType,
  id: string,
): Promise<Exclude<MirroredObject, Transaction>> {
  switch (objectType) {
    case "pending_transaction":
      return increase.pendingTransactions.retrieve(id);
    case "ach_transfer":
      return increase.achTransfers.retrieve(id);
    case "inbound_ach_transfer":
      return increase.inboundACHTransfers.retrieve(id);
    case "card_payment":
      return increase.cardPayments.retrieve(id);
    case "declined_transaction":
      return increase.declinedTransactions.retrieve(id);
  }
}

function cents(value: number | null | undefined, field: string): number | null {
  if (value === null || value === undefined) return null;
  if (!Number.isSafeInteger(value)) throw new RangeError(`Increase ${field} is not integer cents: ${value}`);
  return value;
}

async function updateMirror(tx: Tx, rowId: number, objectType: ExternalObjectType, object: MirroredObject) {
  let status: string | null = null;
  let amountCents: number | null = null;
  let heldAmountCents: number | null = null;
  switch (objectType) {
    case "transaction":
      status = "posted";
      amountCents = cents((object as Transaction).amount, "amount");
      break;
    case "pending_transaction": {
      const pending = object as PendingTransaction;
      status = pending.status;
      amountCents = cents(pending.amount, "amount");
      heldAmountCents = cents(pending.held_amount, "held_amount");
      break;
    }
    case "ach_transfer":
      status = (object as ACHTransfer).status;
      amountCents = cents((object as ACHTransfer).amount, "amount");
      break;
    case "inbound_ach_transfer":
      status = (object as InboundACHTransfer).status;
      amountCents = cents((object as InboundACHTransfer).amount, "amount");
      break;
    case "declined_transaction":
      status = "declined";
      amountCents = cents((object as DeclinedTransaction).amount, "amount");
      break;
    case "card_payment":
      break;
  }
  await tx
    .update(externalObjects)
    .set({
      status,
      amountCents,
      heldAmountCents,
      payload: object,
      externalCreatedAt: new Date(object.created_at),
      lastSyncedAt: new Date(),
    })
    .where(eq(externalObjects.id, rowId));
}

function errorMessage(error: unknown): string {
  const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  return message.slice(0, 2000);
}
