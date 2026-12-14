import { randomUUID } from "node:crypto";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { APIError } from "increase";
import { type CurrentAccount, OTHER_CUSTOMERS_KEY, getAccountById, getCurrentAccount } from "@/lib/accounts/current";
import type { Executor } from "@/lib/db/client";
import {
  auditLog,
  businessAccounts,
  outboundPayments,
  cards,
  externalObjects,
  journalEntries,
  simulationIntents,
  webhookDeliveries,
  webhookEvents,
} from "@/lib/db/schema";
import { toSafeInteger } from "@/lib/db/values";
import { type IngestOutcome } from "@/lib/increase/ingest";
import { pollEvents } from "@/lib/increase/poller";
import { signIncreaseWebhook } from "@/lib/increase/verify";
import { DELIVERY_SOURCE_HEADER } from "@/lib/increase/webhook-handler";
import { armDropNextInboundAch, disarmFaults, getFaultState, hasOutstandingFault } from "@/lib/faults/state";
import type { InboundACHTransfer } from "@/lib/increase/types";
import { type Balances, getBalances, getHoldState } from "@/lib/ledger/balances";
import { formatCents } from "@/lib/money";
import { paymentStateFromTransfer } from "@/lib/payments/status";
import { ACH_RETURN_REASONS } from "./ach-reasons";
import type { AchReturnReason, SandboxDeps } from "./types";

/**
 * The Sandbox drawer ("Simulated outside world", PLAN §A). Each action simulates something outside
 * the bank (a payroll deposit, a merchant), never our own product. Every action:
 *  1. finds the current account on the server (the client only names objects; we check they're ours);
 *  2. writes a `simulation_intents` row *before* calling Increase, then stores the IDs it returned
 *     (for a refund, that row is the only link to the settlement it refunds: SPIKE Q3);
 *  3. syncs from Increase with the same poller the backstop uses, so the result shows without waiting;
 *  4. writes an `audit_log` row with the balances before and after.
 *
 * Money only reaches the ledger through ingestion. Nothing here posts a journal.
 */

export interface SyncResult {
  polls: number;
  outcomes: Record<IngestOutcome, number>;
  ours: Balances | null;
  bank: { currentCents: number; availableCents: number } | null;
  /** Our ledger and available equal Increase's current and available balances. */
  matchesBank: boolean | null;
  /** They don't, and a simulated fault on this account explains it (so the sync stopped waiting). */
  faultExplains?: boolean;
}

export interface DuplicateOutcome {
  mode: "replay" | "forged";
  eventId: string;
  originalEventId: string;
  category: string;
  associatedObjectId: string;
  httpStatus: number;
  /** What our webhook endpoint answered. */
  outcome: string | null;
  deliveryId: number | null;
  deliverySource: string | null;
  deliveryOutcome: string | null;
  journalsBefore: number;
  journalsAfter: number;
  balancesBefore: Balances;
  balancesAfter: Balances;
}

export interface SandboxResult {
  ok: boolean;
  action: string;
  message: string;
  intentId?: number;
  responseIds?: Record<string, unknown>;
  sync?: SyncResult;
  duplicate?: DuplicateOutcome;
}

export class SandboxInputError extends Error {
  override name = "SandboxInputError";
}

const DEFAULT_SYNC = { attempts: 6, waitMs: 1000 };

const sleepFor = (deps: Pick<SandboxDeps, "sleep">) => deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
const nowOf = (deps: SandboxDeps) => (deps.now ? deps.now() : new Date());

/** Increase errors as status and message only. Never the request, which can carry account numbers. */
export function describeError(error: unknown): string {
  if (error instanceof APIError) {
    const body = error.error as { title?: string; detail?: string } | undefined;
    const detail = [body?.title, body?.detail].filter(Boolean).join(": ");
    return `Increase ${error.status ?? "error"}${detail ? `: ${detail}` : ""}`.slice(0, 300);
  }
  return (error instanceof Error ? error.message : String(error)).slice(0, 300);
}

// ---------- shared steps ----------

async function requireAccount(deps: SandboxDeps): Promise<CurrentAccount> {
  const account = deps.account ?? (await getCurrentAccount(deps.db));
  if (!account) throw new SandboxInputError("There is no open account. Open one first.");
  return account;
}

function requireCard(account: CurrentAccount) {
  if (!account.card) throw new SandboxInputError("This account has no card.");
  return account.card;
}

async function recordIntent(deps: SandboxDeps, action: string, params: Record<string, unknown>): Promise<number> {
  const [intent] = await deps.db
    .insert(simulationIntents)
    .values({ action, params, actorId: deps.actor.userId })
    .returning({ id: simulationIntents.id });
  return intent.id;
}

async function recordResponse(deps: SandboxDeps, intentId: number, ids: Record<string, unknown>): Promise<void> {
  await deps.db.update(simulationIntents).set({ increaseResponseIds: ids }).where(eq(simulationIntents.id, intentId));
}

async function audit(
  deps: SandboxDeps,
  action: string,
  targetId: string | null,
  before: Record<string, unknown> | null,
  after: Record<string, unknown>,
): Promise<void> {
  await deps.db.insert(auditLog).values({
    actorId: deps.actor.userId,
    actorRole: deps.actor.role,
    action: `sandbox.${action}`,
    targetType: "business_account",
    targetId,
    before,
    after,
  });
}

async function bankBalance(deps: Pick<SandboxDeps, "increase">, increaseAccountId: string) {
  try {
    const b = await deps.increase.accounts.balance(increaseAccountId);
    return { currentCents: b.current_balance, availableCents: b.available_balance };
  } catch {
    return null;
  }
}

async function journalCount(exec: Executor, businessAccountId: string): Promise<number> {
  const [row] = await exec.execute<{ n: string }>(
    sql`select count(*) as n from journal_entries where business_account_id = ${businessAccountId}`,
  );
  return toSafeInteger(row?.n);
}

async function objectsMirrored(exec: Executor, ids: string[]): Promise<boolean> {
  if (ids.length === 0) return true;
  const rows = await exec
    .select({ id: externalObjects.externalId })
    .from(externalObjects)
    .where(and(eq(externalObjects.provider, "increase"), inArray(externalObjects.externalId, ids)));
  return rows.length === new Set(ids).size;
}

/**
 * Runs the events poller until we've seen what we just did: every object in `waitFor` is mirrored
 * and our balances equal Increase's (or `until` says so), or the attempts run out. Increase lists
 * events a moment after the call that caused them, so the first poll can come up short.
 */
export async function syncFromIncrease(
  deps: Pick<SandboxDeps, "db" | "increase" | "sleep">,
  account: Pick<CurrentAccount, "id" | "increaseAccountId"> | null,
  options: { waitFor?: string[]; until?: () => Promise<boolean>; attempts?: number; waitMs?: number } = {},
): Promise<SyncResult> {
  const attempts = options.attempts ?? DEFAULT_SYNC.attempts;
  const outcomes: Record<IngestOutcome, number> = { applied: 0, skipped: 0, duplicate_ignored: 0, failed: 0 };
  let result: SyncResult = { polls: 0, outcomes, ours: null, bank: null, matchesBank: null };
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const polled = await pollEvents({ db: deps.db, increase: deps.increase });
    for (const [k, v] of Object.entries(polled.outcomes)) outcomes[k as IngestOutcome] += v;
    const ours = account ? await getBalances(deps.db, account.id) : null;
    const bank = account ? await bankBalance(deps, account.increaseAccountId) : null;
    const matchesBank =
      ours && bank ? ours.ledgerCents === bank.currentCents && ours.availableCents === bank.availableCents : null;
    // While a simulated fault is outstanding the balances can't match on their own, so once this
    // action's objects are mirrored there is nothing more to wait for.
    const faultExplains = matchesBank === false && account ? await hasOutstandingFault(deps.db, account.id) : false;
    result = { polls: attempt, outcomes, ours, bank, matchesBank, ...(faultExplains ? { faultExplains } : {}) };

    const seen = await objectsMirrored(deps.db, options.waitFor ?? []);
    const done = options.until ? await options.until() : seen && (matchesBank !== false || faultExplains);
    if (done) break;
    if (attempt < attempts) await sleepFor(deps)(options.waitMs ?? DEFAULT_SYNC.waitMs);
  }
  return result;
}

interface SimulationSpec<T> {
  action: string;
  params: Record<string, unknown>;
  account: CurrentAccount;
  call: () => PromiseLike<T>;
  responseIds: (response: T) => Record<string, unknown>;
  /** Increase objects the sync should wait to see. */
  waitFor: (response: T) => string[];
  /** Optional extra condition for the sync to stop, checked with the objects seen and balances matching. */
  until?: (response: T) => () => Promise<boolean>;
  /** Worded after the sync, so it can describe the state the action left. */
  message: (response: T) => string | Promise<string>;
}

/** Intent row → Increase call → response IDs → sync → audit. Failures are stored on the intent. */
async function simulate<T>(deps: SandboxDeps, spec: SimulationSpec<T>): Promise<SandboxResult> {
  const before = await getBalances(deps.db, spec.account.id);
  const intentId = await recordIntent(deps, spec.action, spec.params);
  let response: T;
  try {
    response = await spec.call();
  } catch (error) {
    const message = describeError(error);
    await recordResponse(deps, intentId, { error: message });
    await audit(deps, spec.action, spec.account.id, { balances: before }, { intent_id: intentId, error: message });
    return { ok: false, action: spec.action, message, intentId };
  }
  const responseIds = spec.responseIds(response);
  await recordResponse(deps, intentId, responseIds);
  const waitFor = spec.waitFor(response).filter(Boolean);
  const extra = spec.until?.(response);
  const sync = await syncFromIncrease(deps, spec.account, {
    waitFor,
    until: extra
      ? async () => (await objectsMirrored(deps.db, waitFor)) && (await extra())
      : undefined,
  });
  await audit(deps, spec.action, spec.account.id, { balances: before }, {
    intent_id: intentId,
    increase_response_ids: responseIds,
    balances: sync.ours,
  });
  return { ok: true, action: spec.action, message: await spec.message(response), intentId, responseIds, sync };
}

/** Runs an action, turning input problems into a failed result rather than an exception. */
async function guarded(action: string, run: () => Promise<SandboxResult>): Promise<SandboxResult> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof SandboxInputError) return { ok: false, action, message: error.message };
    throw error;
  }
}

// ---------- account ----------

async function createIncreaseAccount(deps: SandboxDeps, name: string) {
  const account = await deps.increase.accounts.create({ name });
  const accountNumber = await deps.increase.accountNumbers.create({ account_id: account.id, name: "Primary" });
  const card = await deps.increase.cards.create({ account_id: account.id, description: "Business card" });
  return { account, accountNumber, card };
}

/** Our rows for a new Increase account. Only the last four digits of the account number are kept. */
async function insertAccountRows(
  exec: Executor,
  created: Awaited<ReturnType<typeof createIncreaseAccount>>,
  name: string,
): Promise<string> {
  const [row] = await exec
    .insert(businessAccounts)
    .values({
      name,
      increaseAccountId: created.account.id,
      increaseAccountNumberId: created.accountNumber.id,
      routingNumber: created.accountNumber.routing_number,
      accountNumberLast4: created.accountNumber.account_number.slice(-4),
      openedAt: new Date(created.account.created_at),
    })
    .returning({ id: businessAccounts.id });
  await exec.insert(cards).values({
    businessAccountId: row.id,
    increaseCardId: created.card.id,
    last4: created.card.last4,
    expMonth: created.card.expiration_month,
    expYear: created.card.expiration_year,
    status: created.card.status,
  });
  return row.id;
}

const createdIds = (c: Awaited<ReturnType<typeof createIncreaseAccount>>) => ({
  account_id: c.account.id,
  account_number_id: c.accountNumber.id,
  card_id: c.card.id,
});

export async function openAccount(deps: SandboxDeps, input: { name: string }): Promise<SandboxResult> {
  return guarded("open_account", async () => {
    const name = input.name.trim();
    if (!name) throw new SandboxInputError("Enter a business name.");
    if (await getCurrentAccount(deps.db)) {
      throw new SandboxInputError("An account is already open. Use Reset demo to start again with a new one.");
    }
    const intentId = await recordIntent(deps, "open_account", { name });
    let created;
    try {
      created = await createIncreaseAccount(deps, name);
    } catch (error) {
      const message = describeError(error);
      await recordResponse(deps, intentId, { error: message });
      await audit(deps, "open_account", null, null, { intent_id: intentId, error: message });
      return { ok: false, action: "open_account", message, intentId };
    }
    const businessAccountId = await insertAccountRows(deps.db, created, name);
    const responseIds = createdIds(created);
    await recordResponse(deps, intentId, responseIds);
    await audit(deps, "open_account", businessAccountId, null, { intent_id: intentId, increase_response_ids: responseIds });
    return {
      ok: true,
      action: "open_account",
      message: `Opened ${name}, with an account number and a card ending ${created.card.last4}.`,
      intentId,
      responseIds,
    };
  });
}

/**
 * Opens another customer of the platform: a real Increase account, account number and card, marked
 * in `app_state` so the owner UI never shows it and Reset demo leaves it be. Ops sees it in the
 * customer switcher. Returns the new account, for the seed script to give it some activity.
 */
export async function openOtherCustomer(
  deps: SandboxDeps,
  input: { name: string },
): Promise<{ result: SandboxResult; account: CurrentAccount | null }> {
  const name = input.name.trim();
  if (!name) return { result: { ok: false, action: "open_other_customer", message: "Enter a business name." }, account: null };
  const intentId = await recordIntent(deps, "open_other_customer", { name });
  let created;
  try {
    created = await createIncreaseAccount(deps, name);
  } catch (error) {
    const message = describeError(error);
    await recordResponse(deps, intentId, { error: message });
    return { result: { ok: false, action: "open_other_customer", message, intentId }, account: null };
  }
  const businessAccountId = await deps.db.transaction(async (tx) => {
    const id = await insertAccountRows(tx, created, name);
    await tx.execute(sql`
      insert into app_state (key, value) values (${OTHER_CUSTOMERS_KEY}, jsonb_build_array(${id}::text))
      on conflict (key) do update set value = app_state.value || jsonb_build_array(${id}::text), updated_at = now()`);
    return id;
  });
  const responseIds = createdIds(created);
  await recordResponse(deps, intentId, responseIds);
  await audit(deps, "open_other_customer", businessAccountId, null, { intent_id: intentId, increase_response_ids: responseIds });
  return {
    result: { ok: true, action: "open_other_customer", message: `Opened ${name} as another customer.`, intentId, responseIds },
    account: await getAccountById(deps.db, businessAccountId),
  };
}

export const RESET_FUNDING = { amountCents: 50000, sender: "ACME PAYROLL" };

/** Reset always opens the demo business under this name, so a test account's name never carries into the demo. */
export const DEMO_ACCOUNT_NAME = "Corgi Coffee Co";

/**
 * Archives the current account (the ledger is append-only: nothing is deleted), opens a fresh one
 * named `DEMO_ACCOUNT_NAME` with a card, and funds it $500, accepted at once (PLAN debrief "Before the call").
 */
export async function resetDemo(deps: SandboxDeps): Promise<SandboxResult> {
  return guarded("reset_demo", async () => {
    const current = await getCurrentAccount(deps.db);
    const name = DEMO_ACCOUNT_NAME;
    const before = current ? await getBalances(deps.db, current.id) : null;
    const intentId = await recordIntent(deps, "reset_demo", { archive_business_account_id: current?.id ?? null, name });
    let created;
    try {
      created = await createIncreaseAccount(deps, name);
    } catch (error) {
      const message = describeError(error);
      await recordResponse(deps, intentId, { error: message });
      await audit(deps, "reset_demo", current?.id ?? null, { balances: before }, { intent_id: intentId, error: message });
      return { ok: false, action: "reset_demo", message, intentId };
    }
    const businessAccountId = await deps.db.transaction(async (tx) => {
      if (current) {
        await tx
          .update(businessAccounts)
          .set({ status: "archived", archivedAt: new Date() })
          .where(eq(businessAccounts.id, current.id));
      }
      return insertAccountRows(tx, created, name);
    });
    const responseIds = createdIds(created);
    await recordResponse(deps, intentId, responseIds);
    await audit(
      deps,
      "reset_demo",
      businessAccountId,
      { business_account_id: current?.id ?? null, balances: before },
      { business_account_id: businessAccountId, intent_id: intentId, increase_response_ids: responseIds },
    );

    const funded = await fund(deps, { amountCents: RESET_FUNDING.amountCents, sender: RESET_FUNDING.sender, availableInMinutes: null });
    return {
      ok: funded.ok,
      action: "reset_demo",
      message: funded.ok
        ? `Archived the old account and opened a new one, funded ${formatCents(RESET_FUNDING.amountCents)} from ${RESET_FUNDING.sender}.`
        : `Opened a new account, but funding it failed: ${funded.message}`,
      intentId,
      responseIds: { ...responseIds, fund_intent_id: funded.intentId },
      sync: funded.sync,
    };
  });
}

// ---------- fund ----------

export async function fund(
  deps: SandboxDeps,
  input: { amountCents: number; sender: string; availableInMinutes: number | null },
): Promise<SandboxResult> {
  return fundInbound(deps, input);
}

/** How the lost-webhooks fault changes the fund flow's sync: it waits for the drop, not for the money. */
interface FundSyncOverride {
  waitFor: (r: InboundACHTransfer) => string[];
  until: (r: InboundACHTransfer) => () => Promise<boolean>;
}

async function fundInbound(
  deps: SandboxDeps,
  input: { amountCents: number; sender: string; availableInMinutes: number | null },
  override?: FundSyncOverride,
): Promise<SandboxResult> {
  return guarded("inbound_ach_transfer", async () => {
    const account = await requireAccount(deps);
    if (!account.increaseAccountNumberId) throw new SandboxInputError("This account has no account number.");
    const sender = input.sender.trim().toUpperCase();
    if (!sender) throw new SandboxInputError("Enter the sender's name.");
    const resolveAt =
      input.availableInMinutes && input.availableInMinutes > 0
        ? new Date(nowOf(deps).getTime() + input.availableInMinutes * 60_000).toISOString()
        : undefined;
    const params = {
      account_number_id: account.increaseAccountNumberId,
      amount: input.amountCents,
      company_name: sender,
      company_entry_description: "DEPOSIT",
      ...(resolveAt ? { resolve_at: resolveAt } : {}),
    };
    return simulate(deps, {
      action: "inbound_ach_transfer",
      params,
      account,
      call: () => deps.increase.simulations.inboundACHTransfers.create(params),
      responseIds: (r) => ({ inbound_ach_transfer_id: r.id, transaction_id: r.acceptance?.transaction_id ?? null }),
      waitFor: override?.waitFor ?? ((r) => [r.id, r.acceptance?.transaction_id ?? ""]),
      ...(override ? { until: override.until } : {}),
      message: (r) =>
        r.status === "pending"
          ? `${sender} sent ${formatCents(input.amountCents)} by ACH. It's pending until Increase accepts it.`
          : `${sender} sent ${formatCents(input.amountCents)} by ACH, accepted at once.`,
    });
  });
}

// ---------- fault injection (ops only, simulated) ----------

export const LOST_WEBHOOKS_FUNDING = { amountCents: 20000, sender: "LOST WEBHOOK CO" };

/**
 * "Fund $X with its webhooks lost" (D-1): arms the drop for the next new inbound ACH transfer, sends
 * the credit, and syncs until that transfer is seen and dropped. The balances won't match the bank:
 * that is the point, so the sync doesn't wait for them. If the drop wasn't claimed (the call failed,
 * or the events didn't show up in time), it is disarmed, so it can't catch a later credit by surprise.
 */
export async function fundWithLostWebhooks(deps: SandboxDeps, input: { amountCents: number; sender: string }): Promise<SandboxResult> {
  const action = "fault_lost_webhooks";
  return guarded(action, async () => {
    await requireAccount(deps);
    await armDropNextInboundAch(deps.db, deps.actor);
    const isDropped = (transferId: string) => async () => (await getFaultState(deps.db)).droppedUnits.includes(transferId);
    let funded: SandboxResult;
    try {
      funded = await fundInbound(deps, { ...input, availableInMinutes: null }, { waitFor: (r) => [r.id], until: (r) => isDropped(r.id) });
    } catch (error) {
      await disarmIfUnclaimed(deps);
      throw error;
    }
    const transferId = funded.responseIds?.inbound_ach_transfer_id;
    const sync = funded.sync ? { ...funded.sync, matchesBank: null } : undefined;
    if (funded.ok && typeof transferId === "string" && (await isDropped(transferId)())) {
      return {
        ...funded,
        action,
        sync,
        message: `+${formatCents(input.amountCents)} is at Increase but not in our ledger. Run reconciliation, then Re-sync from the discrepancy.`,
      };
    }
    const disarmed = await disarmIfUnclaimed(deps);
    const why = funded.ok
      ? "Increase took the credit, but we didn't see its webhooks in time to drop them"
      : `The credit failed: ${funded.message}`;
    return { ...funded, ok: false, action, sync, message: `${why}.${disarmed ? " The fault was disarmed." : ""}` };
  });
}

async function disarmIfUnclaimed(deps: SandboxDeps): Promise<boolean> {
  if (!(await getFaultState(deps.db)).dropNext) return false;
  await disarmFaults(deps.db, deps.actor);
  return true;
}

/** The settlement's journal, if posted: whether the offset fault hit it, and by how much. */
async function settlementFault(deps: SandboxDeps, settlement: { id: string; amount: number }) {
  const [row] = await deps.db.execute<{ fault_injected: boolean; posted: string | null }>(sql`
    select j.fault_injected,
           (select sum(l.amount_cents) from ledger_lines l
             where l.journal_id = j.id and l.ledger_account_code = 'cust_posted') as posted
      from journal_entries j
     where j.idempotency_key = ${`txn:${settlement.id}`}`);
  if (!row) return null;
  return { faultInjected: row.fault_injected, offsetCents: toSafeInteger(row.posted) - settlement.amount };
}

// ---------- merchant ----------

export async function authorize(deps: SandboxDeps, input: { amountCents: number; merchant: string }): Promise<SandboxResult> {
  return guarded("card_authorization", async () => {
    const account = await requireAccount(deps);
    const card = requireCard(account);
    const merchant = input.merchant.trim().toUpperCase();
    if (!merchant) throw new SandboxInputError("Enter the merchant's name.");
    const params = { card_id: card.increaseCardId, amount: input.amountCents, merchant_descriptor: merchant };
    return simulate(deps, {
      action: "card_authorization",
      params,
      account,
      call: () => deps.increase.simulations.cardAuthorizations.create(params),
      responseIds: (r) => ({
        pending_transaction_id: r.pending_transaction?.id ?? null,
        declined_transaction_id: r.declined_transaction?.id ?? null,
        card_payment_id: r.pending_transaction?.source.card_authorization?.card_payment_id ?? null,
      }),
      waitFor: (r) => [r.pending_transaction?.id ?? r.declined_transaction?.id ?? ""],
      message: (r) =>
        r.pending_transaction
          ? `${merchant} authorized ${formatCents(input.amountCents)}: a hold until it settles.`
          : `Increase declined ${merchant}'s ${formatCents(input.amountCents)} authorization${
              r.declined_transaction?.source.card_decline?.reason ? ` (${r.declined_transaction.source.card_decline.reason})` : ""
            }.`,
    });
  });
}

interface HoldRef {
  pendingTransactionId: string;
  cardPaymentId: string;
  merchant: string | null;
}

/** The open card hold named by the form, checked against our mirror: it must be this account's. */
async function requireOpenHold(deps: SandboxDeps, account: CurrentAccount, pendingTransactionId: string): Promise<HoldRef> {
  const [row] = await deps.db
    .select({ status: externalObjects.status, payload: externalObjects.payload })
    .from(externalObjects)
    .where(
      and(
        eq(externalObjects.provider, "increase"),
        eq(externalObjects.objectType, "pending_transaction"),
        eq(externalObjects.externalId, pendingTransactionId),
        eq(externalObjects.businessAccountId, account.id),
      ),
    );
  const payload = row?.payload as { description?: string; source?: { category?: string; card_authorization?: { card_payment_id?: string } } } | null;
  const cardPaymentId = payload?.source?.card_authorization?.card_payment_id;
  if (!row || payload?.source?.category !== "card_authorization" || !cardPaymentId) {
    throw new SandboxInputError("Pick an open card hold on this account.");
  }
  if (row.status !== "pending") throw new SandboxInputError("That hold has already been released or settled in full.");
  return { pendingTransactionId, cardPaymentId, merchant: payload?.description ?? null };
}

/** What Increase still holds on a Pending Transaction right now, in positive cents (0 once it's complete). */
async function bankHoldCents(deps: SandboxDeps, pendingTransactionId: string): Promise<number> {
  const pending = await deps.increase.pendingTransactions.retrieve(pendingTransactionId);
  return pending.status === "pending" && pending.held_amount < 0 ? -pending.held_amount : 0;
}

/**
 * The drawer's Settle is a final settlement (DECISIONS 14:04): settle the amount, then reverse
 * whatever the merchant didn't settle, as two real sandbox calls recorded on one intent row. The
 * sync between them lets the ledger see the hold shrink to the remainder before it is released, so
 * the breakdown reads −80 → −15 → 0 rather than one release of the whole $80.
 */
export async function settleFinal(
  deps: SandboxDeps,
  input: { pendingTransactionId: string; amountCents: number },
): Promise<SandboxResult> {
  return guarded("card_settlement", async () => {
    const account = await requireAccount(deps);
    const card = requireCard(account);
    const hold = await requireOpenHold(deps, account, input.pendingTransactionId);
    const before = await getBalances(deps.db, account.id);
    const params = {
      card_id: card.increaseCardId,
      pending_transaction_id: hold.pendingTransactionId,
      amount: input.amountCents,
      final: true,
    };
    const intentId = await recordIntent(deps, "card_settlement", params);

    let settlement;
    try {
      settlement = await deps.increase.simulations.cardSettlements.create({
        card_id: params.card_id,
        pending_transaction_id: params.pending_transaction_id,
        amount: params.amount,
      });
    } catch (error) {
      const message = describeError(error);
      await recordResponse(deps, intentId, { error: message });
      await audit(deps, "card_settlement", account.id, { balances: before }, { intent_id: intentId, error: message });
      return { ok: false, action: "card_settlement", message, intentId };
    }
    const responseIds: Record<string, unknown> = { transaction_id: settlement.id, reversal_card_payment_id: null };
    await recordResponse(deps, intentId, responseIds);

    // Let the ledger record the partial settlement first.
    const settlementKey = `txn:${settlement.id}`;
    await syncFromIncrease(deps, account, {
      until: async () =>
        (await deps.db.select({ id: journalEntries.id }).from(journalEntries).where(eq(journalEntries.idempotencyKey, settlementKey)))
          .length > 0,
    });

    // Then release whatever is still held, if anything: Increase's own state decides.
    let message = `${hold.merchant ?? "The merchant"} settled ${formatCents(input.amountCents)}.`;
    let ok = true;
    const remainderCents = await bankHoldCents(deps, hold.pendingTransactionId);
    let reversedCents = 0;
    if (remainderCents > 0) {
      try {
        // Always an explicit amount: with none, the sandbox releases only up to the original
        // authorization, so after an increment part of the hold would stay.
        const reversal = await deps.increase.simulations.cardReversals.create({ card_payment_id: hold.cardPaymentId, amount: remainderCents });
        responseIds.reversal_card_payment_id = reversal.id;
        reversedCents = remainderCents;
      } catch (error) {
        ok = false;
        responseIds.reversal_error = describeError(error);
        message += ` Releasing the remaining ${formatCents(remainderCents)} failed (${responseIds.reversal_error}); use Reverse to release it.`;
      }
      await recordResponse(deps, intentId, responseIds);
    }

    // With the settlement-offset fault armed (or already applied to this settlement), our balances
    // won't match the bank's, so stop once the settlement is posted and the remainder released.
    const posted = await settlementFault(deps, settlement);
    const faulted = posted ? posted.faultInjected : (await getFaultState(deps.db)).settlementOffsetCents !== null;
    let sync = await syncFromIncrease(
      deps,
      account,
      faulted
        ? {
            waitFor: [settlement.id],
            until: async () =>
              (await settlementFault(deps, settlement)) !== null &&
              (reversedCents === 0 || (await getHoldState(deps.db, hold.pendingTransactionId)).holdCents === 0),
          }
        : { waitFor: [settlement.id] },
    );
    if (reversedCents > 0) {
      const { holdCents } = await getHoldState(deps.db, hold.pendingTransactionId);
      message +=
        holdCents < 0
          ? ` Released ${formatCents(reversedCents)} of the unsettled hold; ${formatCents(-holdCents)} is still held.`
          : ` The unsettled ${formatCents(reversedCents)} hold was released.`;
    }
    if (faulted) {
      const fault = await settlementFault(deps, settlement);
      if (fault?.faultInjected) {
        message += ` Fault injected: our ledger is ${formatCents(Math.abs(fault.offsetCents))} off Increase until an ops adjustment.`;
      }
      // "Still catching up with the bank" would mislead: it won't catch up on its own.
      sync = { ...sync, matchesBank: null };
    }
    await audit(deps, "card_settlement", account.id, { balances: before }, {
      intent_id: intentId,
      increase_response_ids: responseIds,
      balances: sync.ours,
    });
    return { ok, action: "card_settlement", message, intentId, responseIds, sync };
  });
}

export async function reverseAuthorization(
  deps: SandboxDeps,
  input: { pendingTransactionId: string; amountCents: number | null },
): Promise<SandboxResult> {
  return guarded("card_reversal", async () => {
    const account = await requireAccount(deps);
    const hold = await requireOpenHold(deps, account, input.pendingTransactionId);
    // Increase's hold now, fetched fresh. "All" is sent as that explicit amount: with no amount, the
    // sandbox releases only up to the original authorization, so an increment would stay held.
    const heldCents = await bankHoldCents(deps, hold.pendingTransactionId);
    if (heldCents === 0) {
      throw new SandboxInputError("Increase shows nothing still held on that authorization. Sync from Increase to catch up.");
    }
    const amount = input.amountCents ?? heldCents;
    if (amount > heldCents) {
      throw new SandboxInputError(`Only ${formatCents(heldCents)} is still held. Enter that or less, or leave it blank to reverse all of it.`);
    }
    const params = { card_payment_id: hold.cardPaymentId, amount };
    return simulate(deps, {
      action: "card_reversal",
      params: { ...params, pending_transaction_id: hold.pendingTransactionId, reverse_all: input.amountCents === null },
      account,
      call: () => deps.increase.simulations.cardReversals.create(params),
      responseIds: (r) => ({ card_payment_id: r.id }),
      waitFor: () => [],
      message: async () => {
        const { holdCents } = await getHoldState(deps.db, hold.pendingTransactionId);
        const left = holdCents < 0 ? `${formatCents(-holdCents)} is still held.` : "The hold is released.";
        return `${hold.merchant ?? "The merchant"} reversed ${formatCents(amount)} of the authorization. ${left}`;
      },
    });
  });
}

export async function incrementAuthorization(
  deps: SandboxDeps,
  input: { pendingTransactionId: string; amountCents: number },
): Promise<SandboxResult> {
  return guarded("card_increment", async () => {
    const account = await requireAccount(deps);
    const hold = await requireOpenHold(deps, account, input.pendingTransactionId);
    const params = { card_payment_id: hold.cardPaymentId, amount: input.amountCents };
    return simulate(deps, {
      action: "card_increment",
      params: { ...params, pending_transaction_id: hold.pendingTransactionId },
      account,
      call: () => deps.increase.simulations.cardIncrements.create(params),
      responseIds: (r) => ({ card_payment_id: r.id }),
      waitFor: () => [],
      message: () => `${hold.merchant ?? "The merchant"} increased the authorization by ${formatCents(input.amountCents)}.`,
    });
  });
}

export async function expireAuthorization(deps: SandboxDeps, input: { pendingTransactionId: string }): Promise<SandboxResult> {
  return guarded("card_authorization_expiration", async () => {
    const account = await requireAccount(deps);
    const hold = await requireOpenHold(deps, account, input.pendingTransactionId);
    const params = { card_payment_id: hold.cardPaymentId };
    return simulate(deps, {
      action: "card_authorization_expiration",
      params: { ...params, pending_transaction_id: hold.pendingTransactionId },
      account,
      call: () => deps.increase.simulations.cardAuthorizationExpirations.create(params),
      responseIds: (r) => ({ card_payment_id: r.id }),
      waitFor: () => [],
      message: () => `The ${hold.merchant ?? "merchant"} authorization expired. The hold is released.`,
    });
  });
}

/**
 * A merchant refund of a settled charge (the brief's "reverses the settled charge"). The intent row
 * follows B2's refund-link contract exactly: action `card_refund`, `params.transaction_id` is the
 * settlement, and `increase_response_ids.transaction_id` is the refund.
 */
export async function refundCharge(deps: SandboxDeps, input: { transactionId: string }): Promise<SandboxResult> {
  return guarded("card_refund", async () => {
    const account = await requireAccount(deps);
    const [settlement] = await deps.db
      .select({ id: journalEntries.id, description: journalEntries.description })
      .from(journalEntries)
      .where(
        and(
          eq(journalEntries.idempotencyKey, `txn:${input.transactionId}`),
          eq(journalEntries.kind, "card_settlement"),
          eq(journalEntries.businessAccountId, account.id),
        ),
      );
    if (!settlement) throw new SandboxInputError("Pick a settled card charge on this account.");
    const params = { transaction_id: input.transactionId };
    return simulate(deps, {
      action: "card_refund",
      params,
      account,
      call: () => deps.increase.simulations.cardRefunds.create(params),
      responseIds: (r) => ({ transaction_id: r.id }),
      waitFor: (r) => [r.id],
      message: (r) => `${settlement.description ?? "The merchant"} refunded ${formatCents(r.amount)}.`,
    });
  });
}

// ---------- ACH network (outbound payments) ----------

async function requirePayment(deps: SandboxDeps, account: CurrentAccount, paymentId: string) {
  const [payment] = await deps.db
    .select()
    .from(outboundPayments)
    .where(and(eq(outboundPayments.id, paymentId), eq(outboundPayments.businessAccountId, account.id)))
    .limit(1);
  if (!payment?.increaseAchTransferId) throw new SandboxInputError("Pick an outbound payment on this account.");
  return { ...payment, increaseAchTransferId: payment.increaseAchTransferId };
}

/** Stop syncing once our payment row shows the transfer's new state (its events have been ingested). */
function paymentCaughtUp(deps: SandboxDeps, paymentId: string, transfer: Parameters<typeof paymentStateFromTransfer>[0]) {
  const expected = paymentStateFromTransfer(transfer);
  return async () => {
    const [row] = await deps.db
      .select({ status: outboundPayments.status, increaseStatus: outboundPayments.increaseStatus })
      .from(outboundPayments)
      .where(eq(outboundPayments.id, paymentId));
    return row?.status === expected.status && row.increaseStatus === expected.increaseStatus;
  };
}

type AchStep = "submit" | "settle" | "return";

/**
 * The ACH network acting on an outbound payment (simulated): submit it to the network, settle it, or
 * return it with a reason. Increase only returns a transfer once it's submitted (SPIKE Q6), so the
 * drawer offers Return only then. A return before settlement completes the hold and posts −X and +X
 * at the same instant; ingestion converges the transfer as one unit, so they land together.
 */
export async function achNetwork(
  deps: SandboxDeps,
  input: { paymentId: string; step: AchStep; reason?: AchReturnReason },
): Promise<SandboxResult> {
  const action = `ach_transfer_${input.step}`;
  return guarded(action, async () => {
    const account = await requireAccount(deps);
    const payment = await requirePayment(deps, account, input.paymentId);
    const transferId = payment.increaseAchTransferId;
    const reason = input.reason ?? "insufficient_fund";
    const params: Record<string, unknown> = { ach_transfer_id: transferId, payment_id: payment.id };
    if (input.step === "return") params.reason = reason;
    const amount = formatCents(payment.amountCents);
    // Act on the transfer as Increase has it now, not as our row last saw it: Increase submits a
    // transfer to the network by itself about a minute after it's created, so Submit can be stale.
    const live = await deps.increase.achTransfers.retrieve(transferId);
    const unsubmitted = live.status === "pending_submission" || live.status === "pending_approval";
    const alreadySubmitted = input.step === "submit" && !unsubmitted;
    return simulate(deps, {
      action,
      params: alreadySubmitted ? { ...params, already: live.status } : params,
      account,
      call: async () => {
        if (input.step === "submit") return alreadySubmitted ? live : deps.increase.simulations.achTransfers.submit(transferId);
        if (input.step === "settle") {
          if (unsubmitted) await deps.increase.simulations.achTransfers.submit(transferId);
          return deps.increase.simulations.achTransfers.settle(transferId, {});
        }
        return deps.increase.simulations.achTransfers.return(transferId, { reason });
      },
      responseIds: (t) => ({
        ach_transfer_id: t.id,
        status: t.status,
        transaction_id: t.transaction_id ?? null,
        return_transaction_id: t.return?.transaction_id ?? null,
      }),
      waitFor: (t) => [t.transaction_id ?? "", t.return?.transaction_id ?? ""],
      until: (t) => paymentCaughtUp(deps, payment.id, t),
      message: (t) => {
        if (alreadySubmitted) return `Increase had already submitted the ${amount} payment to the network by itself. Balances don't change yet.`;
        if (input.step === "submit") return `The ACH network accepted the ${amount} payment: it's submitted. Balances don't change yet.`;
        if (input.step === "settle") {
          return `${unsubmitted ? "Submitted and settled" : "Settled"} the ${amount} payment: the hold became a posted −${amount}.`;
        }
        const code = t.return?.raw_return_reason_code ?? ACH_RETURN_REASONS.find((r) => r.reason === reason)?.code ?? reason;
        return `The receiving bank returned the ${amount} payment (${code}). The money is back.`;
      },
    });
  });
}

// ---------- idempotency demos ----------

interface StoredEvent {
  eventId: string;
  category: string;
  associatedObjectType: string | null;
  associatedObjectId: string;
  rawBody: unknown;
}

/**
 * The stored event, found by its own row. Not through the mirror of its object: an event that
 * failed the first time it saw an object left no mirror row, and that is the case Retry exists for
 * (as are events of an archived account). Ingestion itself decides which account the event is for.
 */
async function requireStoredEvent(deps: SandboxDeps, eventId: string): Promise<StoredEvent> {
  const [row] = await deps.db
    .select({
      eventId: webhookEvents.increaseEventId,
      category: webhookEvents.category,
      associatedObjectType: webhookEvents.associatedObjectType,
      associatedObjectId: webhookEvents.associatedObjectId,
      rawBody: webhookEvents.rawBody,
    })
    .from(webhookEvents)
    .where(eq(webhookEvents.increaseEventId, eventId));
  if (!row?.associatedObjectId || !row.rawBody) throw new SandboxInputError("Pick a stored event.");
  return { ...row, associatedObjectId: row.associatedObjectId };
}

/**
 * Posts a body to our own webhook endpoint, signed with our secret and a fresh timestamp, so it goes
 * through the same front door as Increase's deliveries (signature check included).
 */
async function postSigned(
  deps: SandboxDeps,
  input: { eventId: string; rawBody: string; source: "ops_replay" | "demo_forged" },
): Promise<{ httpStatus: number; outcome: string | null }> {
  if (!deps.webhookSecret) throw new SandboxInputError("The webhook secret isn't configured, so we can't sign a delivery.");
  const timestamp = Math.floor(nowOf(deps).getTime() / 1000);
  const request = new Request(deps.webhookUrl, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "webhook-id": input.eventId,
      "webhook-timestamp": String(timestamp),
      "webhook-signature": signIncreaseWebhook({ id: input.eventId, timestamp, rawBody: input.rawBody, secret: deps.webhookSecret }),
      [DELIVERY_SOURCE_HEADER]: input.source,
    },
    body: input.rawBody,
    signal: AbortSignal.timeout(15_000),
  });
  const response = await deps.deliverWebhook(request);
  const body = (await response.json().catch(() => null)) as { outcome?: string } | null;
  return { httpStatus: response.status, outcome: body?.outcome ?? null };
}

async function deliveryDemo(
  deps: SandboxDeps,
  mode: "replay" | "forged",
  input: { eventId: string },
): Promise<SandboxResult> {
  const action = mode === "replay" ? "replay_event" : "inject_duplicate";
  return guarded(action, async () => {
    const account = await requireAccount(deps);
    const stored = await requireStoredEvent(deps, input.eventId);
    const source = mode === "replay" ? "ops_replay" : "demo_forged";

    // Replay: the stored body, same event ID. Forged: a new, clearly labelled event ID pointing at
    // the same Increase object.
    const eventId = mode === "replay" ? stored.eventId : `demo_forged_event_${randomUUID().replaceAll("-", "").slice(0, 20)}`;
    const body =
      mode === "replay"
        ? stored.rawBody
        : {
            id: eventId,
            category: stored.category,
            associated_object_type: stored.associatedObjectType,
            associated_object_id: stored.associatedObjectId,
            created_at: nowOf(deps).toISOString(),
            type: "event",
          };

    const journalsBefore = await journalCount(deps.db, account.id);
    const balancesBefore = await getBalances(deps.db, account.id);
    const intentId = await recordIntent(deps, action, { event_id: eventId, original_event_id: stored.eventId });

    let delivered;
    try {
      delivered = await postSigned(deps, { eventId, rawBody: JSON.stringify(body), source });
    } catch (error) {
      if (error instanceof SandboxInputError) throw error;
      const message = describeError(error);
      await recordResponse(deps, intentId, { error: message });
      await audit(deps, action, account.id, { balances: balancesBefore }, { intent_id: intentId, error: message });
      return { ok: false, action, message: `Couldn't reach our webhook endpoint: ${message}`, intentId };
    }

    const [delivery] = await deps.db
      .select({ id: webhookDeliveries.id, source: webhookDeliveries.source, outcome: webhookDeliveries.outcome })
      .from(webhookDeliveries)
      .where(and(eq(webhookDeliveries.increaseEventId, eventId), eq(webhookDeliveries.source, source)))
      .orderBy(desc(webhookDeliveries.id))
      .limit(1);
    const journalsAfter = await journalCount(deps.db, account.id);
    const balancesAfter = await getBalances(deps.db, account.id);
    const duplicate: DuplicateOutcome = {
      mode,
      eventId,
      originalEventId: stored.eventId,
      category: stored.category,
      associatedObjectId: stored.associatedObjectId,
      httpStatus: delivered.httpStatus,
      outcome: delivered.outcome,
      deliveryId: delivery?.id ?? null,
      deliverySource: delivery?.source ?? null,
      deliveryOutcome: delivery?.outcome ?? null,
      journalsBefore,
      journalsAfter,
      balancesBefore,
      balancesAfter,
    };
    const responseIds = { event_id: eventId, http_status: delivered.httpStatus, outcome: delivered.outcome, delivery_id: delivery?.id ?? null };
    await recordResponse(deps, intentId, responseIds);
    await audit(deps, action, account.id, { balances: balancesBefore, journals: journalsBefore }, {
      intent_id: intentId,
      ...responseIds,
      balances: balancesAfter,
      journals: journalsAfter,
    });
    const unchanged = journalsAfter === journalsBefore && sameBalances(balancesBefore, balancesAfter);
    return {
      ok: delivered.httpStatus === 200,
      action,
      message:
        `${mode === "replay" ? "Replayed" : "Injected a forged duplicate of"} ${stored.category}: ` +
        `${delivered.outcome ?? `HTTP ${delivered.httpStatus}`}. ` +
        (unchanged ? "No new journals, balances unchanged." : "The ledger changed: see the breakdown."),
      intentId,
      responseIds,
      duplicate,
    };
  });
}

function sameBalances(a: Balances, b: Balances): boolean {
  return (
    a.ledgerCents === b.ledgerCents &&
    a.availableCents === b.availableCents &&
    a.holdsCents === b.holdsCents &&
    a.pendingIncomingCents === b.pendingIncomingCents
  );
}

export const replayEvent = (deps: SandboxDeps, input: { eventId: string }) => deliveryDemo(deps, "replay", input);
export const injectDuplicate = (deps: SandboxDeps, input: { eventId: string }) => deliveryDemo(deps, "forged", input);

/** The "Sync from Increase" button and the auto-refresh while something is pending: one poll. */
export async function syncNow(deps: SandboxDeps): Promise<SandboxResult> {
  const account = await getCurrentAccount(deps.db);
  const sync = await syncFromIncrease(deps, account, { attempts: 1 });
  const applied = sync.outcomes.applied;
  return {
    ok: sync.outcomes.failed === 0,
    action: "sync",
    message: applied > 0 ? `Synced: ${applied} new event${applied === 1 ? "" : "s"} applied.` : "Synced: nothing new from Increase.",
    sync,
  };
}
