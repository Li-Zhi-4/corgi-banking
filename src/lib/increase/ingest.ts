import { and, eq, sql } from "drizzle-orm";
import type { Db, Tx } from "@/lib/db/client";
import {
  type DeliveryOutcome,
  type DeliverySource,
  type ExternalObjectType,
  type JournalSource,
  businessAccounts,
  externalObjects,
  webhookDeliveries,
  webhookEvents,
} from "@/lib/db/schema";
import { toSafeInteger } from "@/lib/ledger/balances";
import { type PendingSnapshot, convergeHold } from "@/lib/ledger/holds";
import { mapTransactionCategory, transactionLines } from "@/lib/ledger/mapping";
import { postJournal } from "@/lib/ledger/post-journal";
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
 * An event means "fetch the current object from Increase and converge to it": the event body is
 * only IDs, and amounts always come from the fetched object (CLAUDE.md money rule 4).
 *
 *  1. (push only) the signature was verified by the caller.
 *  2. Insert a webhook_deliveries row: every delivery is logged, duplicates included.
 *  3. Outside the DB transaction: fetch the Transaction (immutable) and find the hold behind it.
 *  4. BEGIN.
 *  5. Insert the event (layer 1). An event already applied is a `duplicate_ignored` delivery.
 *  6. Upsert and lock the external_objects rows, Pending Transaction rows first.
 *  7. Fetch each Pending Transaction (and other mutable objects) now, under the lock.
 *  8. Converge: each hold's Δ, then the Transaction's journal (layer 2: `txn:{id}`).
 *  9. Mark the event applied.  10. COMMIT.
 *
 * Failures are stored on the event (`failed`, with the error) and the caller still answers 200:
 * sandbox webhooks are never retried, so recovery is ours (the poller, ops Retry and Re-sync).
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
}

type Route =
  | { kind: "transaction" }
  | { kind: "pending_transaction" }
  | { kind: "mirror"; objectType: Exclude<ExternalObjectType, "transaction" | "pending_transaction"> }
  | { kind: "unrouted" };

/**
 * Event routing (PLAN §D5). `transaction.created` and `pending_transaction.*` move money. ACH
 * transfers, inbound ACH transfers, card payments and declined transactions are mirrored with no
 * ledger effect. Everything else (`account.*`, `card.*`, `external_account.*`, ...) is skipped.
 */
export function routeEvent(category: string): Route {
  if (category === "transaction.created") return { kind: "transaction" };
  if (category.startsWith("pending_transaction.")) return { kind: "pending_transaction" };
  if (category.startsWith("ach_transfer.")) return { kind: "mirror", objectType: "ach_transfer" };
  if (category.startsWith("inbound_ach_transfer.")) return { kind: "mirror", objectType: "inbound_ach_transfer" };
  if (category.startsWith("card_payment.")) return { kind: "mirror", objectType: "card_payment" };
  if (category === "declined_transaction.created") return { kind: "mirror", objectType: "declined_transaction" };
  return { kind: "unrouted" };
}

const JOURNAL_SOURCE: Record<DeliverySource, JournalSource> = {
  increase_push: "webhook",
  poller: "poller",
  ops_replay: "replay",
  demo_forged: "webhook",
};

type Prepared =
  | { skip: string }
  | { skip?: undefined; businessAccountId: string; txn?: Transaction; linkedPendingId?: string | null };

interface ApplyContext {
  businessAccountId: string;
  source: JournalSource;
  event: IncreaseEventBody;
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
    .set({ outcome: result.outcome, error: result.error ?? null })
    .where(eq(webhookDeliveries.id, delivery.id));
  return { ...result, deliveryId: delivery.id };
}

async function processEvent(deps: IngestDeps, input: IngestInput): Promise<Omit<IngestResult, "deliveryId">> {
  const { db, increase } = deps;
  const { event } = input;

  // Fast path for a repeat delivery: no Increase calls. The authoritative check is the insert below.
  const [seen] = await db
    .select({ status: webhookEvents.status })
    .from(webhookEvents)
    .where(eq(webhookEvents.increaseEventId, event.id));
  if (seen && (seen.status === "applied" || seen.status === "skipped")) {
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
      source: JOURNAL_SOURCE[input.source],
      event,
    };
    const journalIds = await applyEvent(tx, increase, ctx, route, prepared);

    await tx
      .update(webhookEvents)
      .set({ status: "applied", appliedAt: new Date(), lastError: null, skipReason: null })
      .where(eq(webhookEvents.id, claim.eventRowId));
    return { outcome: "applied" as const, journalIds };
  });
}

/** Step 3: everything that can safely happen before BEGIN. */
async function prepare(deps: IngestDeps, event: IncreaseEventBody, route: Route): Promise<Prepared> {
  const { db, increase } = deps;
  if (route.kind === "unrouted") return { skip: `Not routed: ${event.category}` };

  if (route.kind === "transaction") {
    // Transactions never change, so a copy fetched before the lock is as good as one fetched after.
    const txn = await increase.transactions.retrieve(event.associated_object_id);
    const businessAccountId = await findBusinessAccountId(db, txn.account_id);
    if (!businessAccountId) return { skip: untrackedReason(txn.account_id) };
    const linkedPendingId = await findLinkedPendingTransactionId(increase, txn);
    return { businessAccountId, txn, linkedPendingId };
  }

  // A mutable object. If we've mirrored it before, we know whose it is without asking Increase.
  const known = await findMirrorBusinessAccountId(db, event.associated_object_id);
  if (known) return { businessAccountId: known };
  // First sight: fetch it once to learn its account. This copy is only used for routing; the copy
  // we converge on is fetched again under the row lock.
  const objectType = route.kind === "pending_transaction" ? "pending_transaction" : route.objectType;
  const object = await fetchMutableObject(increase, objectType, event.associated_object_id);
  const businessAccountId = await findBusinessAccountId(db, object.account_id);
  if (!businessAccountId) return { skip: untrackedReason(object.account_id) };
  return { businessAccountId };
}

function untrackedReason(increaseAccountId: string): string {
  return `Increase account ${increaseAccountId} is not one of ours`;
}

/**
 * The hold behind a Transaction, if any. Every Transaction with a hold converges it in the same DB
 * transaction, so available never counts both the hold and the charge: the Transaction event and
 * the Pending Transaction event arrive in the same second, in either order.
 */
export async function findLinkedPendingTransactionId(
  increase: IncreaseReader,
  txn: Transaction,
): Promise<string | null> {
  const source = txn.source;
  switch (source.category) {
    case "card_settlement":
      return source.card_settlement?.pending_transaction_id ?? null;
    case "ach_transfer_intention":
    case "ach_transfer_return":
    case "ach_transfer_rejection": {
      // ACH Transactions name only the transfer; the hold is the transfer's Pending Transaction.
      // The link never changes, so reading it before the lock is safe.
      const transferId =
        source.ach_transfer_intention?.transfer_id ??
        source.ach_transfer_return?.transfer_id ??
        source.ach_transfer_rejection?.transfer_id;
      if (!transferId) return null;
      const transfer = await increase.achTransfers.retrieve(transferId);
      return transfer.pending_transaction_id ?? null;
    }
    default:
      return null;
  }
}

/** Steps 6–8, inside the DB transaction. Returns the journals created. */
async function applyEvent(
  tx: Tx,
  increase: IncreaseReader,
  ctx: ApplyContext,
  route: Exclude<Route, { kind: "unrouted" }>,
  prepared: Exclude<Prepared, { skip: string }>,
): Promise<number[]> {
  const objectId = ctx.event.associated_object_id;
  switch (route.kind) {
    case "transaction": {
      const txn = prepared.txn;
      if (!txn) throw new Error("Transaction was not fetched");
      const journalIds: number[] = [];
      // Lock order: Pending Transaction rows first, then everything else.
      if (prepared.linkedPendingId) {
        journalIds.push(
          ...(await applyPendingTransaction(tx, increase, ctx, prepared.linkedPendingId, {
            alongsideTransactionAt: txn.created_at,
          })),
        );
      }
      const mirror = await lockMirror(tx, "transaction", txn.id, ctx.businessAccountId);
      await updateMirror(tx, mirror.id, "transaction", txn);
      journalIds.push(...(await postTransaction(tx, txn, ctx)));
      return journalIds;
    }
    case "pending_transaction":
      return applyPendingTransaction(tx, increase, ctx, objectId, { alongsideTransactionAt: null });
    case "mirror": {
      const mirror = await lockMirror(tx, route.objectType, objectId, ctx.businessAccountId);
      const object = await fetchMutableObject(increase, route.objectType, objectId);
      await updateMirror(tx, mirror.id, route.objectType, object);
      return [];
    }
  }
}

/**
 * When a hold change took effect. Pending Transactions have `completed_at` but no `updated_at`:
 * use the Transaction's time when converging alongside it, `completed_at` for a completion, and
 * otherwise the event's time.
 */
export function holdEffectiveAt(
  pending: Pick<PendingSnapshot, "status" | "completed_at">,
  options: { alongsideTransactionAt: string | null; eventCreatedAt: string },
): string {
  if (options.alongsideTransactionAt) return options.alongsideTransactionAt;
  if (pending.status === "complete" && pending.completed_at) return pending.completed_at;
  return options.eventCreatedAt;
}

async function applyPendingTransaction(
  tx: Tx,
  increase: IncreaseReader,
  ctx: ApplyContext,
  pendingTransactionId: string,
  options: { alongsideTransactionAt: string | null },
): Promise<number[]> {
  const mirror = await lockMirror(tx, "pending_transaction", pendingTransactionId, ctx.businessAccountId);
  // Fetched now, under the lock. Pending Transactions have no updated_at or version, so a copy
  // fetched before the lock could commit after a newer one and move the hold backwards.
  const pending = await increase.pendingTransactions.retrieve(pendingTransactionId);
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
    mirrorStatus: mirror.status,
    effectiveAt: holdEffectiveAt(pending, {
      alongsideTransactionAt: options.alongsideTransactionAt,
      eventCreatedAt: ctx.event.created_at,
    }),
    source: ctx.source,
    increaseEventId: ctx.event.id,
  });
  // A refused (stale) copy leaves the completed mirror as it was.
  if (result.accepted) await updateMirror(tx, mirror.id, "pending_transaction", pending);
  return result.journalIds;
}

/** Posts the Transaction once, under key `txn:{id}` (idempotency layer 2). */
async function postTransaction(tx: Tx, txn: Transaction, ctx: ApplyContext): Promise<number[]> {
  const mapping = mapTransactionCategory(txn.source.category);
  const link = txn.source.category === "card_refund" ? await linkRefund(tx, txn, ctx.businessAccountId) : null;
  const posted = await postJournal(tx, {
    businessAccountId: ctx.businessAccountId,
    kind: mapping.kind,
    idempotencyKey: `txn:${txn.id}`,
    source: ctx.source,
    // The Transaction's own time. For an inbound ACH credit this is the acceptance time.
    effectiveAt: txn.created_at,
    externalObjectType: "transaction",
    externalObjectId: txn.id,
    increaseEventId: ctx.event.id,
    description: txn.description,
    relatedJournalId: link?.relatedJournalId ?? null,
    linkMethod: link?.linkMethod ?? null,
    lines: transactionLines(mapping, txn.amount),
  });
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
    .select({ id: webhookEvents.id, status: webhookEvents.status })
    .from(webhookEvents)
    .where(eq(webhookEvents.increaseEventId, event.id))
    .for("update");
  if (!existing) throw new Error(`Event ${event.id} conflicted but could not be read back`);
  if (existing.status === "applied" || existing.status === "skipped") return "duplicate";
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
      setWhere: sql`${webhookEvents.status} not in ('applied', 'skipped')`,
    });
}

async function findBusinessAccountId(db: Db, increaseAccountId: string): Promise<string | null> {
  // Archived accounts still count: a late hold expiry on one must still converge its ledger.
  const [row] = await db
    .select({ id: businessAccounts.id })
    .from(businessAccounts)
    .where(eq(businessAccounts.increaseAccountId, increaseAccountId));
  return row?.id ?? null;
}

async function findMirrorBusinessAccountId(db: Db, externalId: string): Promise<string | null> {
  const [row] = await db
    .select({ businessAccountId: externalObjects.businessAccountId })
    .from(externalObjects)
    .where(and(eq(externalObjects.provider, "increase"), eq(externalObjects.externalId, externalId)));
  return row?.businessAccountId ?? null;
}

/** Upserts the mirror row (a placeholder on first sight) and locks it FOR UPDATE. */
async function lockMirror(
  tx: Tx,
  objectType: ExternalObjectType,
  externalId: string,
  businessAccountId: string,
): Promise<{ id: number; status: string | null }> {
  await tx
    .insert(externalObjects)
    .values({ provider: "increase", objectType, externalId, businessAccountId })
    .onConflictDoNothing({ target: [externalObjects.provider, externalObjects.externalId] });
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
  return { id: row.id, status: row.status };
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
