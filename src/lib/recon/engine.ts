import { type SQL, and, eq, inArray, or, sql } from "drizzle-orm";
import type { Db, Executor, Tx } from "@/lib/db/client";
import { businessAccounts, discrepancies, reconciliationItems, reconciliationRuns } from "@/lib/db/schema";
import { unitOfPendingTransaction, unitOfTransaction } from "@/lib/increase/ingest";
import type { PendingTransaction, Transaction } from "@/lib/increase/types";
import { getBalances, toSafeInteger } from "@/lib/ledger/balances";
import {
  type BankItem,
  type ClassifiedItem,
  type OrphanJournal,
  type OurItem,
  type ReconObjectType,
  type UnmappedJournal,
  classify,
  classifyObject,
} from "./classify";
import {
  DEFAULT_GRACE_SECONDS,
  type DiscrepancyType,
  IN_FLIGHT_SECONDS,
  type ReconResult,
  balanceDifferenceExternalId,
} from "./types";

/**
 * The reconciliation engine (PLAN §D6, CONTRACTS §5). It compares our ledger with Increase for one
 * business account and records what differs. It never writes to the ledger: only
 * `reconciliation_runs`, `reconciliation_items` and `discrepancies`.
 *
 *   1. Insert the run (`running`) with its cutoff = now − grace.
 *   2. Outside any DB transaction, pull every Transaction and Pending Transaction for the account
 *      and the two balances (current at the cutoff; available now, SPIKE Q9).
 *   3. Read our side: Σ customer-side lines per referenced object, adjustments included.
 *   4. Classify (`classify.ts`, pure) and check the balances.
 *   5. In one DB transaction: items, discrepancy upserts, auto-clear, and the finished run.
 *   On any error the run is marked `failed` with `summary.error`.
 */

export interface ReconIncrease {
  transactions: { list(params: { account_id: string; created_at?: { on_or_before?: string } }): AsyncIterable<Transaction> };
  pendingTransactions: {
    list(params: { account_id: string; status?: { in: ("pending" | "complete")[] } }): AsyncIterable<PendingTransaction>;
  };
  accounts: {
    balance(accountId: string, params?: { at_time?: string }): PromiseLike<{ current_balance: number; available_balance: number }>;
  };
}

export interface ReconDeps {
  db: Db;
  increase: ReconIncrease;
  now?: () => Date;
}

export interface ReconSummary {
  matched: number;
  missing_in_ledger: number;
  missing_at_bank: number;
  amount_mismatch: number;
  status_mismatch: number;
  timing: number;
  unmapped: number;
  balance: { ledgerOk: boolean; availableOk: boolean };
}

/** Thrown when a run fails. The run row is already marked `failed` with the message in `summary.error`. */
export class ReconRunError extends Error {
  override name = "ReconRunError";
  constructor(
    readonly runId: number,
    readonly cutoff: Date,
    cause: unknown,
  ) {
    super(`Reconciliation run ${runId} failed: ${errorMessage(cause)}`, { cause });
  }
}

/** Object-level results that open a case. `matched` and `timing` never do. */
const OBJECT_DISCREPANCY_TYPES: DiscrepancyType[] = ["missing_in_ledger", "missing_at_bank", "amount_mismatch", "status_mismatch"];

const RESULT_DISCREPANCY: Partial<Record<ReconResult, DiscrepancyType>> = {
  missing_in_ledger: "missing_in_ledger",
  missing_at_bank: "missing_at_bank",
  amount_mismatch: "amount_mismatch",
  status_mismatch: "status_mismatch",
};

export async function runReconciliation(
  deps: ReconDeps,
  input: { businessAccountId: string; triggeredBy: string | null; graceSeconds?: number },
): Promise<{ runId: number; summary: ReconSummary }> {
  const { db } = deps;
  const clock = deps.now ?? (() => new Date());
  const graceSeconds = input.graceSeconds ?? DEFAULT_GRACE_SECONDS;
  if (!Number.isSafeInteger(graceSeconds) || graceSeconds < 0) throw new RangeError(`Invalid graceSeconds ${graceSeconds}`);
  const increaseAccountId = await loadIncreaseAccountId(db, input.businessAccountId);

  const startedAt = clock();
  const cutoff = new Date(startedAt.getTime() - graceSeconds * 1000);
  const [run] = await db
    .insert(reconciliationRuns)
    .values({
      businessAccountId: input.businessAccountId,
      cutoffAt: cutoff,
      startedAt,
      triggeredBy: input.triggeredBy,
      status: "running",
    })
    .returning({ id: reconciliationRuns.id });
  const runId = run.id;

  try {
    // Outside any DB transaction: these are network calls.
    const bank = await pullBank(deps.increase, increaseAccountId);
    const bankCurrent = await deps.increase.accounts.balance(increaseAccountId, { at_time: cutoff.toISOString() });
    const bankNow = await deps.increase.accounts.balance(increaseAccountId);

    const ours = await loadOurSide(db, input.businessAccountId);
    const inFlightIds = await loadInFlightIds(db, startedAt, bank);
    const classified = classify({ bank, ...ours, inFlightIds, cutoff });

    // Balance check (PLAN §D3, §D6): ledger as of the cutoff against Increase's current_balance at
    // the cutoff; available now against available now, since a past available_balance applies each
    // hold's latest amount (SPIKE Q9).
    const oursAtCutoff = await getBalances(db, input.businessAccountId, { asOf: cutoff });
    const oursNow = await getBalances(db, input.businessAccountId);
    const bankCurrentCents = toSafeInteger(bankCurrent.current_balance);
    const bankAvailableCents = toSafeInteger(bankNow.available_balance);
    const balance = {
      ledgerOk: oursAtCutoff.ledgerCents === bankCurrentCents,
      availableOk: oursNow.availableCents === bankAvailableCents,
    };
    const allMatched = classified.items.every((i) => i.result === "matched");

    const summary = summarize(classified.items, classified.unmapped.length, balance);

    await db.transaction(async (tx) => {
      const discrepancyFor = new Map<string, string>();
      const open = (type: DiscrepancyType, objectType: ReconObjectType | null, externalId: string) =>
        upsertDiscrepancy(tx, { runId, businessAccountId: input.businessAccountId, type, objectType, externalId });

      for (const item of classified.items) {
        const type = RESULT_DISCREPANCY[item.result];
        if (type) discrepancyFor.set(item.externalId, await open(type, item.objectType, item.externalId));
      }
      // Suspense postings open a case even when the amounts agree. The item links to it unless
      // it already links to a case of its own.
      for (const u of classified.unmapped) {
        const id = await open("unmapped", u.objectType, u.externalId);
        if (!discrepancyFor.has(u.externalId)) discrepancyFor.set(u.externalId, id);
      }
      // A balance difference with every item matched means something isn't mirrored at all.
      // While any item differs, the item explains the difference better, so no case opens.
      if (allMatched) {
        if (!balance.ledgerOk) await open("balance_difference", null, balanceDifferenceExternalId(input.businessAccountId, "current"));
        if (!balance.availableOk) await open("balance_difference", null, balanceDifferenceExternalId(input.businessAccountId, "available"));
      }

      if (classified.items.length > 0) {
        await tx.insert(reconciliationItems).values(
          classified.items.map((i) => ({
            runId,
            objectType: i.objectType,
            externalId: i.externalId,
            oursAmountCents: i.oursCents,
            bankAmountCents: i.bankCents,
            oursStatus: i.oursStatus,
            bankStatus: i.bankStatus,
            result: i.result,
            discrepancyId: discrepancyFor.get(i.externalId) ?? null,
          })),
        );
      }

      await autoClear(tx, {
        businessAccountId: input.businessAccountId,
        matchedIds: classified.items.filter((i) => i.result === "matched").map((i) => i.externalId),
        balance,
        at: clock(),
      });

      await tx
        .update(reconciliationRuns)
        .set({
          status: "completed",
          finishedAt: clock(),
          bankCurrentCents,
          bankAvailableCents,
          oursLedgerCents: oursAtCutoff.ledgerCents,
          oursAvailableCents: oursNow.availableCents,
          summary,
        })
        .where(eq(reconciliationRuns.id, runId));
    });

    return { runId, summary };
  } catch (error) {
    await db
      .update(reconciliationRuns)
      .set({ status: "failed", finishedAt: clock(), summary: { error: errorMessage(error) } })
      .where(eq(reconciliationRuns.id, runId));
    throw new ReconRunError(runId, cutoff, error);
  }
}

/** Re-checks one object now (cutoff = now, no grace). Used after a re-sync. Writes nothing. */
export async function reconcileObject(
  deps: ReconDeps,
  input: { businessAccountId: string; objectType: ReconObjectType; externalId: string },
): Promise<{ result: ReconResult; oursCents: number | null; bankCents: number | null; oursStatus: string | null; bankStatus: string | null }> {
  const now = (deps.now ?? (() => new Date()))();
  const increaseAccountId = await loadIncreaseAccountId(deps.db, input.businessAccountId);
  // The contract's client has lists, not retrieve; "Increase doesn't return it" is judged the same
  // way as in a run.
  const bank = (await pullBank(deps.increase, increaseAccountId, input.objectType)).find((b) => b.externalId === input.externalId);
  const ours = (await loadOurItems(deps.db, input.businessAccountId, input.objectType, input.externalId))[0];
  if (!bank && !ours) throw new Error(`Neither Increase nor our ledger has ${input.objectType} ${input.externalId}`);
  const inFlightIds = await loadInFlightIds(deps.db, now, bank ? [bank] : []);
  const item = classifyObject(bank, ours, { inFlightIds, cutoff: now });
  return { result: item.result, oursCents: item.oursCents, bankCents: item.bankCents, oursStatus: item.oursStatus, bankStatus: item.bankStatus };
}

// ---- Bank side --------------------------------------------------------------------------------

/**
 * Every Transaction and Pending Transaction on the account, with no created_at filter: an object
 * created after the cutoff must still be seen, so it's classed as timing rather than our journal
 * for it looking like a phantom.
 */
async function pullBank(increase: ReconIncrease, increaseAccountId: string, only?: ReconObjectType): Promise<BankItem[]> {
  const items: BankItem[] = [];
  if (only !== "pending_transaction") {
    for await (const txn of increase.transactions.list({ account_id: increaseAccountId })) {
      if (txn.account_id !== increaseAccountId) continue;
      items.push({
        objectType: "transaction",
        externalId: txn.id,
        amountCents: toSafeInteger(txn.amount),
        status: null,
        createdAt: new Date(txn.created_at),
        unitId: unitOfTransaction(txn).id,
      });
    }
  }
  if (only !== "transaction") {
    // Increase lists only `pending` ones by default; completed holds must agree too.
    for await (const pending of increase.pendingTransactions.list({ account_id: increaseAccountId, status: { in: ["pending", "complete"] } })) {
      if (pending.account_id !== increaseAccountId) continue;
      items.push({
        objectType: "pending_transaction",
        externalId: pending.id,
        amountCents: toSafeInteger(pending.held_amount),
        status: pending.status,
        createdAt: new Date(pending.created_at),
        unitId: unitOfPendingTransaction(pending).id,
      });
    }
  }
  return items;
}

// ---- Our side ---------------------------------------------------------------------------------

/** The customer-side ledger account that carries each object type's money. */
const CUSTOMER_ACCOUNT: Record<ReconObjectType, "cust_posted" | "cust_holds"> = {
  transaction: "cust_posted",
  pending_transaction: "cust_holds",
};

/** Σ of the object type's customer-side lines per referenced object, adjustments included, over all effective_at. */
async function loadOurItems(exec: Executor, businessAccountId: string, objectType: ReconObjectType, onlyId?: string): Promise<OurItem[]> {
  const only = onlyId ? sql`and j.external_object_id = ${onlyId}` : sql``;
  const rows = await exec.execute<{ external_id: string; ours: string | null; journals: string }>(sql`
    select j.external_object_id as external_id,
           sum(l.amount_cents) filter (where l.ledger_account_code = ${CUSTOMER_ACCOUNT[objectType]}) as ours,
           count(distinct j.id) as journals
      from journal_entries j
      join ledger_lines l on l.journal_id = j.id
     where j.business_account_id = ${businessAccountId}
       and j.external_object_type = ${objectType}
       and j.external_object_id is not null
       ${only}
     group by j.external_object_id
     order by j.external_object_id
  `);
  return Array.from(rows).map((r) => ({
    objectType,
    externalId: r.external_id,
    oursCents: toSafeInteger(r.ours),
    journalCount: toSafeInteger(r.journals),
  }));
}

async function loadOurSide(
  exec: Executor,
  businessAccountId: string,
): Promise<{ ours: OurItem[]; orphanJournals: OrphanJournal[]; unmappedJournals: UnmappedJournal[] }> {
  const ours = [
    ...(await loadOurItems(exec, businessAccountId, "transaction")),
    ...(await loadOurItems(exec, businessAccountId, "pending_transaction")),
  ];

  // Phantoms with nothing to look up: a non-adjustment journal naming no Transaction or Pending
  // Transaction. Adjustments always name the discrepancy's object (CONTRACTS §6).
  const orphans = await exec.execute<{ id: string; ours: string | null }>(sql`
    select j.id,
           sum(l.amount_cents) filter (where l.ledger_account_code in ('cust_posted', 'cust_holds')) as ours
      from journal_entries j
      join ledger_lines l on l.journal_id = j.id
     where j.business_account_id = ${businessAccountId}
       and j.kind <> 'adjustment'
       and (j.external_object_id is null or j.external_object_type is null
            or j.external_object_type not in ('transaction', 'pending_transaction'))
     group by j.id
     order by j.id
  `);

  const unmapped = await exec.execute<{ id: string; object_type: string | null; external_id: string | null }>(sql`
    select j.id, j.external_object_type as object_type, j.external_object_id as external_id
      from journal_entries j
     where j.business_account_id = ${businessAccountId}
       and j.kind = 'unmapped'
     order by j.id
  `);

  return {
    ours,
    orphanJournals: Array.from(orphans).map((r) => ({ journalId: toSafeInteger(r.id), oursCents: toSafeInteger(r.ours) })),
    unmappedJournals: Array.from(unmapped).map((r) => ({
      journalId: toSafeInteger(r.id),
      objectType: r.object_type === "transaction" || r.object_type === "pending_transaction" ? r.object_type : null,
      externalId: r.external_id,
    })),
  };
}

/**
 * IDs with a `received` or `failed` event created within IN_FLIGHT_SECONDS of `now`: each event's
 * object, plus that object's money unit when Increase listed it, since any event converges its
 * whole unit. `skipped` events (including `dropped_by_demo`) are not in flight.
 */
async function loadInFlightIds(exec: Executor, now: Date, bank: readonly BankItem[]): Promise<Set<string>> {
  const since = new Date(now.getTime() - IN_FLIGHT_SECONDS * 1000);
  const rows = await exec.execute<{ object_id: string }>(sql`
    select distinct associated_object_id as object_id
      from webhook_events
     where status in ('received', 'failed')
       and associated_object_id is not null
       and coalesce(event_created_at, first_received_at) >= ${since.toISOString()}::timestamptz
  `);
  const unitOf = new Map(bank.map((b) => [b.externalId, b.unitId]));
  const ids = new Set<string>();
  for (const { object_id } of rows) {
    ids.add(object_id);
    const unit = unitOf.get(object_id);
    if (unit) ids.add(unit);
  }
  return ids;
}

async function loadIncreaseAccountId(db: Executor, businessAccountId: string): Promise<string> {
  const [account] = await db
    .select({ increaseAccountId: businessAccounts.increaseAccountId })
    .from(businessAccounts)
    .where(eq(businessAccounts.id, businessAccountId));
  if (!account) throw new Error(`No business account ${businessAccountId}`);
  return account.increaseAccountId;
}

// ---- Writes -----------------------------------------------------------------------------------

/**
 * Opens a case, or marks the existing unresolved one as seen again. The partial unique index on
 * (type, external_id) WHERE status <> 'resolved' makes this one statement: a resolved case never
 * conflicts, so the same problem coming back opens a new row.
 */
async function upsertDiscrepancy(
  tx: Tx,
  d: { runId: number; businessAccountId: string; type: DiscrepancyType; objectType: ReconObjectType | null; externalId: string },
): Promise<string> {
  const [row] = await tx.execute<{ id: string }>(sql`
    insert into discrepancies (business_account_id, type, object_type, external_id, status, first_run_id, last_seen_run_id)
    values (${d.businessAccountId}, ${d.type}, ${d.objectType}, ${d.externalId}, 'open', ${d.runId}, ${d.runId})
    on conflict (type, external_id) where status <> 'resolved'
    do update set last_seen_run_id = excluded.last_seen_run_id
    returning id
  `);
  return row.id;
}

/**
 * Open cases whose problem has gone away resolve as `auto_cleared` (PLAN §D4: from `open` only; a
 * case someone is investigating is left for them). `unmapped` never clears this way: the suspense
 * posting stays in the append-only ledger, so a person has to explain it.
 */
async function autoClear(
  tx: Tx,
  input: { businessAccountId: string; matchedIds: string[]; balance: { ledgerOk: boolean; availableOk: boolean }; at: Date },
): Promise<void> {
  const balanceIds = [
    ...(input.balance.ledgerOk ? [balanceDifferenceExternalId(input.businessAccountId, "current")] : []),
    ...(input.balance.availableOk ? [balanceDifferenceExternalId(input.businessAccountId, "available")] : []),
  ];
  const cleared: SQL[] = [];
  if (input.matchedIds.length > 0) {
    cleared.push(and(inArray(discrepancies.type, OBJECT_DISCREPANCY_TYPES), inArray(discrepancies.externalId, input.matchedIds))!);
  }
  if (balanceIds.length > 0) {
    cleared.push(and(eq(discrepancies.type, "balance_difference"), inArray(discrepancies.externalId, balanceIds))!);
  }
  if (cleared.length === 0) return;
  await tx
    .update(discrepancies)
    .set({ status: "resolved", resolution: "auto_cleared", resolvedAt: input.at, resolvedBy: null })
    .where(and(eq(discrepancies.businessAccountId, input.businessAccountId), eq(discrepancies.status, "open"), or(...cleared)));
}

function summarize(items: ClassifiedItem[], unmapped: number, balance: ReconSummary["balance"]): ReconSummary {
  const summary: ReconSummary = {
    matched: 0,
    missing_in_ledger: 0,
    missing_at_bank: 0,
    amount_mismatch: 0,
    status_mismatch: 0,
    timing: 0,
    unmapped,
    balance,
  };
  for (const item of items) summary[item.result] += 1;
  return summary;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
