/**
 * P6: PLAN §B "Ops flow" against the real Increase sandbox, scripted. It drives the same library
 * functions the drawer and the ops pages call, with Sessions for owner, ops (A) and ops2 (B)
 * loaded from the local `profiles` rows by email. Nobody signs in: the local sign-in page posts
 * passwords to Supabase Auth, which isn't a local host.
 *
 *   pnpm dev:local --port 3106     in another terminal (Replay and Inject duplicate post to it)
 *   pnpm ops:run                   against the shared local Docker DB (corgi_test, public schema)
 *
 * Steps:
 *   1. Reset demo, then the debrief steps 1–3: authorize $80, settle $65 (final), refund.
 *      Ours equals Increase's ($500 / $500).
 *   2. Replay, and inject a duplicate of, the settlement's transaction.created through the real
 *      webhook endpoint on port 3106. Both post 0 journals.
 *   3. Fund $200 with its webhooks lost. Arm the $9 offset, authorize $80 and settle $65.
 *   4. Reconciliation with cutoff now: missing 1, mismatched 1, timing 0, plus the balance check.
 *   5. Re-sync the missing item: resolved as resynced.
 *   6. Re-sync the mismatch (nothing changes); A proposes −$9.00; A's approval is refused; B approves.
 *   7. Rerun: all matched, both balance checks ✓, ours equals Increase's.
 *   8. The audit rows written during the run, in order.
 *
 * Creates real objects on Increase (a new sandbox account). Sandbox only: the client refuses any
 * other base URL. Prints and saves IDs and amounts only (no account numbers, keys or tokens) to
 * docs/evidence/ops-run.json.
 */
import { config } from "dotenv";
import fs from "node:fs";
import path from "node:path";
import { asc, eq, gte, inArray, sql } from "drizzle-orm";
import { APIError } from "increase";
import { type CurrentAccount, getCurrentAccount } from "../src/lib/accounts/current";
import type { Session } from "../src/lib/auth/session";
import { type Db, createTestDb } from "../src/lib/db/client";
import { auditLog, discrepancies, journalEntries, profiles, reconciliationRuns, webhookEvents } from "../src/lib/db/schema";
import { getEnv } from "../src/lib/env";
import { armOffset } from "../src/lib/faults/actions";
import { getFaultState, hasOutstandingFault } from "../src/lib/faults/state";
import { createIncreaseClient } from "../src/lib/increase/client";
import { type Balances, getBalances } from "../src/lib/ledger/balances";
import { formatCents } from "../src/lib/money";
import { approveAdjustment, proposeAdjustment } from "../src/lib/recon/adjustments";
import { CaseError } from "../src/lib/recon/cases";
import type { ReconSummary } from "../src/lib/recon/engine";
import { resyncDiscrepancy } from "../src/lib/recon/resync";
import { runReconciliationForOps } from "../src/lib/recon/run-for-ops";
import {
  LOST_WEBHOOKS_FUNDING,
  type SandboxResult,
  authorize,
  fundWithLostWebhooks,
  injectDuplicate,
  refundCharge,
  replayEvent,
  resetDemo,
  settleFinal,
  syncFromIncrease,
} from "../src/lib/sandbox/actions";
import { getOpenHolds } from "../src/lib/sandbox/options";
import type { SandboxDeps, SandboxIncrease } from "../src/lib/sandbox/types";

config({ path: ".env.local", quiet: true });

const EVIDENCE_FILE = path.join(process.cwd(), "docs/evidence/ops-run.json");
const PORT = Number(process.env.OPS_RUN_PORT ?? 3106);
const WEBHOOK_URL = `http://localhost:${PORT}/api/webhooks/increase`;
/** Real sandbox events can trail the call that caused them by a few seconds. */
const MIN_SYNC_WAIT_MS = 3000;
const CONVERGE_TIMEOUT_MS = 120_000;

const env = getEnv();
const increase = createIncreaseClient({ apiKey: env.INCREASE_API_KEY, baseURL: env.INCREASE_BASE_URL }) as unknown as SandboxIncrease &
  Parameters<typeof resyncDiscrepancy>[0]["increase"];
const handle = createTestDb(env.TEST_DATABASE_URL, { max: 3 });
const db: Db = handle.db;

// ---------- run record ----------

type Step = { step: string; ok: boolean; detail: Record<string, unknown> };
type Check = { name: string; ok: boolean; detail?: unknown };

const run = {
  startedAt: new Date().toISOString(),
  finishedAt: null as string | null,
  db: "local (corgi_test)",
  webhookUrl: WEBHOOK_URL,
  ids: {} as Record<string, string | number>,
  steps: [] as Step[],
  checks: [] as Check[],
  recon: {} as Record<string, unknown>,
  audit: [] as unknown[],
  error: null as unknown,
};

function describeError(e: unknown) {
  if (e instanceof APIError) return { provider: "increase", status: e.status, body: e.error };
  return { message: e instanceof Error ? e.message : String(e) };
}

function check(name: string, ok: boolean, detail?: unknown) {
  run.checks.push({ name, ok, ...(detail === undefined ? {} : { detail }) });
  console.log(`    ${ok ? "✓" : "✗"} ${name}${ok || detail === undefined ? "" : `: ${JSON.stringify(detail)}`}`);
  if (!ok) throw new Error(`Check failed: ${name}`);
}

function step(name: string, ok: boolean, detail: Record<string, unknown>) {
  run.steps.push({ step: name, ok, detail });
  console.log(`  ${ok ? "✓" : "✗"} ${name}`);
}

const money = (cents: number | null | undefined) => (cents === null || cents === undefined ? "—" : formatCents(cents));
const pair = (a: number, b: number) => `${money(a)} / ${money(b)}`;

// ---------- helpers ----------

async function sessionFor(email: string): Promise<Session> {
  const [p] = await db.select().from(profiles).where(eq(profiles.email, email));
  if (!p) throw new Error(`No local profile for ${email}. Run pnpm seed first.`);
  return { userId: p.id, email: p.email, displayName: p.displayName ?? p.email, role: p.role as Session["role"] };
}

function depsFor(actor: Session): SandboxDeps {
  return {
    db,
    increase,
    actor,
    webhookUrl: WEBHOOK_URL,
    webhookSecret: env.INCREASE_WEBHOOK_SECRET ?? null,
    deliverWebhook: (request) => fetch(request),
    // The drawer's sync polls 6 times; give the real sandbox a little longer between polls.
    sleep: (ms) => new Promise((r) => setTimeout(r, Math.max(ms, MIN_SYNC_WAIT_MS))),
  };
}

function requireOk(result: SandboxResult, what: string): SandboxResult {
  if (!result.ok) throw new Error(`${what} failed: ${result.message}`);
  console.log(`    ${result.message}`);
  return result;
}

async function bank(account: CurrentAccount) {
  const b = await increase.accounts.balance(account.increaseAccountId);
  return { current: b.current_balance, available: b.available_balance };
}

/** Polls until ours equals `expected` and every hold has caught up (or times out). */
async function converge(deps: SandboxDeps, account: CurrentAccount, expected: { ledger: number; available: number }, label: string) {
  const started = Date.now();
  let ours: Balances;
  for (;;) {
    await syncFromIncrease(deps, account, { attempts: 1 });
    ours = await getBalances(db, account.id);
    if (ours.ledgerCents === expected.ledger && ours.availableCents === expected.available) break;
    if (Date.now() - started > CONVERGE_TIMEOUT_MS) break;
    await new Promise((r) => setTimeout(r, 4000));
  }
  const b = await bank(account);
  console.log(`    ${label}: ours ${pair(ours.ledgerCents, ours.availableCents)}, Increase ${pair(b.current, b.available)}`);
  check(`${label}: ours = expected ${pair(expected.ledger, expected.available)}`, ours.ledgerCents === expected.ledger && ours.availableCents === expected.available, {
    ours: { ledger: ours.ledgerCents, available: ours.availableCents },
  });
  return { ours: { ledger: ours.ledgerCents, available: ours.availableCents, holds: ours.holdsCents }, bank: b };
}

function printSummary(label: string, s: ReconSummary) {
  console.log(
    `    ${label}: matched ${s.matched}, missing ${s.missing_in_ledger}, mismatched ${s.amount_mismatch}, timing ${s.timing}, ` +
      `phantom ${s.missing_at_bank}, status ${s.status_mismatch}, unmapped ${s.unmapped}; ` +
      `ledger check ${s.balance.ledgerOk ? "✓" : "✗"}, available check ${s.balance.availableOk ? "✓" : "✗"}`,
  );
}

async function reconcile(opsA: Session, account: CurrentAccount, label: string) {
  const result = await runReconciliationForOps({ db, increase, actor: opsA }, { businessAccountId: account.id, graceSeconds: 0 });
  if (!result.ok) throw new Error(`Reconciliation run ${result.runId} failed: ${result.error}`);
  printSummary(label, result.summary);
  const [r] = await db.select().from(reconciliationRuns).where(eq(reconciliationRuns.id, result.runId));
  const balanceCheck = {
    cutoff: r.cutoffAt.toISOString(),
    oursLedgerAsOfCutoff: r.oursLedgerCents,
    bankCurrentAtCutoff: r.bankCurrentCents,
    oursAvailableNow: r.oursAvailableCents,
    bankAvailableNow: r.bankAvailableCents,
  };
  console.log(
    `    balance check: ledger ours ${money(r.oursLedgerCents)} vs Increase ${money(r.bankCurrentCents)} (as of the cutoff); ` +
      `available ours ${money(r.oursAvailableCents)} vs Increase ${money(r.bankAvailableCents)} (now)`,
  );
  return { runId: result.runId, summary: result.summary, balanceCheck };
}

async function openCaseOf(account: CurrentAccount, type: string) {
  const rows = await db.select().from(discrepancies).where(eq(discrepancies.businessAccountId, account.id));
  const open = rows.filter((r) => r.type === type && r.status !== "resolved");
  check(`exactly one open ${type} case`, open.length === 1, open.map((r) => r.id));
  return open[0];
}

// ---------- steps ----------

async function main() {
  console.log(`Ops flow against the Increase sandbox, local DB, webhook endpoint ${WEBHOOK_URL}`);
  const owner = await sessionFor("owner@example.com");
  const opsA = await sessionFor("ops@example.com");
  const opsB = await sessionFor("ops2@example.com");
  const ownerDeps = depsFor(owner);
  const opsDeps = depsFor(opsA);

  const health = await fetch(`http://localhost:${PORT}/api/health`).catch(() => null);
  check(`dev server answers on port ${PORT}`, health !== null, health ? undefined : "start it with: pnpm dev:local --port 3106");
  // Compile the webhook route before the timed replay posts to it.
  await fetch(WEBHOOK_URL).catch(() => null);

  // 1. Reset demo and the debrief steps 1–3.
  console.log("\n1. Reset demo, authorize $80, settle $65 (final), refund");
  requireOk(await resetDemo(ownerDeps), "Reset demo");
  const account = (await getCurrentAccount(db))!;
  run.ids.businessAccount = account.id;
  run.ids.increaseAccount = account.increaseAccountId;
  await converge(ownerDeps, account, { ledger: 50000, available: 50000 }, "after reset");
  requireOk(await authorize(ownerDeps, { amountCents: 8000, merchant: "Blue Bottle Coffee" }), "Authorize $80");
  const [hold] = await getOpenHolds(db, account.id);
  run.ids.authPending = hold.pendingTransactionId;
  await converge(ownerDeps, account, { ledger: 50000, available: 42000 }, "after authorize");
  const settled = requireOk(await settleFinal(ownerDeps, { pendingTransactionId: hold.pendingTransactionId, amountCents: 6500 }), "Settle $65");
  const settlementId = settled.responseIds!.transaction_id as string;
  run.ids.settlement = settlementId;
  await converge(ownerDeps, account, { ledger: 43500, available: 43500 }, "after settle");
  const refunded = requireOk(await refundCharge(ownerDeps, { transactionId: settlementId }), "Refund");
  run.ids.refund = refunded.responseIds!.transaction_id as string;
  const debrief = await converge(ownerDeps, account, { ledger: 50000, available: 50000 }, "after refund");
  check("ours equals Increase's ($500 / $500)", debrief.ours.ledger === debrief.bank.current && debrief.ours.available === debrief.bank.available, debrief);
  step("1. reset demo + debrief steps 1–3", true, debrief);

  // 2. Replay and a forged duplicate of the settlement's transaction.created, over HTTP.
  console.log(`\n2. Replay and inject a duplicate of the settlement's transaction.created (HTTP, port ${PORT})`);
  const [settlementEvent] = await db
    .select({ id: webhookEvents.increaseEventId })
    .from(webhookEvents)
    .where(sql`${webhookEvents.category} = 'transaction.created' and ${webhookEvents.associatedObjectId} = ${settlementId}`);
  check("the settlement's transaction.created is stored", Boolean(settlementEvent));
  run.ids.settlementEvent = settlementEvent.id;
  const replay = await replayEvent(opsDeps, { eventId: settlementEvent.id });
  const forged = await injectDuplicate(opsDeps, { eventId: settlementEvent.id });
  for (const [name, r] of [["replay", replay], ["forged duplicate", forged]] as const) {
    const d = r.duplicate;
    console.log(`    ${name}: HTTP ${d?.httpStatus}, ${d?.outcome}, journals ${d?.journalsBefore} → ${d?.journalsAfter}`);
    check(`${name} posts 0 journals`, r.ok && d !== undefined && d.journalsAfter === d.journalsBefore, r.message);
  }
  check("replay is duplicate_ignored (same event ID)", replay.duplicate?.outcome === "duplicate_ignored", replay.duplicate);
  run.ids.forgedEvent = forged.duplicate!.eventId;
  step("2. replay + forged duplicate post 0 journals", true, {
    replay: { httpStatus: replay.duplicate?.httpStatus, outcome: replay.duplicate?.outcome, deliveryId: replay.duplicate?.deliveryId },
    forged: { eventId: forged.duplicate?.eventId, httpStatus: forged.duplicate?.httpStatus, outcome: forged.duplicate?.outcome, deliveryId: forged.duplicate?.deliveryId },
    journals: replay.duplicate?.journalsAfter,
  });

  // 3. Both faults.
  console.log("\n3. Fund $200 with its webhooks lost; arm the $9 offset; authorize $80, settle $65");
  const lost = requireOk(await fundWithLostWebhooks(opsDeps, LOST_WEBHOOKS_FUNDING), "Fund with lost webhooks");
  run.ids.lostTransfer = lost.responseIds!.inbound_ach_transfer_id as string;
  run.ids.lostTransaction = lost.responseIds!.transaction_id as string;
  requireOk(await armOffset(opsDeps, { cents: 900 }), "Arm offset");
  requireOk(await authorize(ownerDeps, { amountCents: 8000, merchant: "Blue Bottle Coffee" }), "Authorize $80");
  const [hold2] = await getOpenHolds(db, account.id);
  run.ids.faultedPending = hold2.pendingTransactionId;
  const faulted = requireOk(await settleFinal(ownerDeps, { pendingTransactionId: hold2.pendingTransactionId, amountCents: 6500 }), "Settle $65");
  run.ids.faultedSettlement = faulted.responseIds!.transaction_id as string;
  const afterFaults = await converge(ownerDeps, account, { ledger: 44400, available: 44400 }, "after both faults");
  check("Increase has $635 / $635 (the $200 credit, −$65)", afterFaults.bank.current === 63500 && afterFaults.bank.available === 63500, afterFaults.bank);
  const [faultedJournal] = await db.select().from(journalEntries).where(eq(journalEntries.idempotencyKey, `txn:${run.ids.faultedSettlement}`));
  run.ids.faultedJournal = faultedJournal.id;
  check("the faulted settlement's journal is flagged fault_injected", faultedJournal.faultInjected);
  check("a simulated fault is outstanding on the account", await hasOutstandingFault(db, account.id));
  step("3. both faults injected", true, { ...afterFaults, faultState: await getFaultState(db) });

  // 4. Reconciliation, cutoff now.
  console.log("\n4. Reconciliation (cutoff: now)");
  const first = await reconcile(opsA, account, "run 1");
  run.ids.run1 = first.runId;
  check(
    "missing 1, mismatched 1, timing 0",
    first.summary.missing_in_ledger === 1 && first.summary.amount_mismatch === 1 && first.summary.timing === 0,
    first.summary,
  );
  check("no phantom, status or unmapped items", first.summary.missing_at_bank === 0 && first.summary.status_mismatch === 0 && first.summary.unmapped === 0, first.summary);
  const nowBank = await bank(account);
  check("the run's Increase available equals Increase now", first.balanceCheck.bankAvailableNow === nowBank.available, { run: first.balanceCheck, now: nowBank });
  check("the run's Increase current at the cutoff equals Increase now (nothing after the cutoff)", first.balanceCheck.bankCurrentAtCutoff === nowBank.current, first.balanceCheck);
  check("ours as of the cutoff: $444 against Increase's $635", first.balanceCheck.oursLedgerAsOfCutoff === 44400 && first.balanceCheck.bankCurrentAtCutoff === 63500, first.balanceCheck);
  const missing = await openCaseOf(account, "missing_in_ledger");
  const mismatch = await openCaseOf(account, "amount_mismatch");
  run.ids.missingCase = missing.id;
  run.ids.mismatchCase = mismatch.id;
  check("the missing case is the lost $200 credit", missing.externalId === run.ids.lostTransaction, missing.externalId);
  check("the mismatch case is the faulted settlement", mismatch.externalId === run.ids.faultedSettlement, mismatch.externalId);
  run.recon.run1 = first;
  step("4. run 1: missing 1, mismatched 1, timing 0", true, { runId: first.runId, summary: first.summary, balanceCheck: first.balanceCheck });

  // 5. Re-sync the missing item.
  console.log("\n5. Re-sync the missing item");
  const resynced = await resyncDiscrepancy({ db, increase, actor: opsA }, { discrepancyId: missing.id });
  console.log(`    ${resynced.message}`);
  check("resolved as resynced", resynced.status === "resolved" && resynced.result === "matched", resynced);
  const [resyncJournal] = await db.select().from(journalEntries).where(inArray(journalEntries.id, resynced.journalIds.length ? resynced.journalIds : [-1]));
  check("one journal posted with source resync", resynced.journalIds.length === 1 && resyncJournal?.source === "resync", resynced.journalIds);
  run.ids.resyncJournal = resynced.journalIds[0];
  step("5. re-sync the missing item: resolved resynced", true, { ...resynced });

  // 6. The mismatch: re-sync is a no-op; A proposes; A can't approve; B approves.
  console.log("\n6. The mismatch: re-sync, then A proposes −$9.00 and B approves");
  const noop = await resyncDiscrepancy({ db, increase, actor: opsA }, { discrepancyId: mismatch.id });
  console.log(`    ${noop.message}`);
  check("re-sync changes nothing and the case stays open", noop.journalIds.length === 0 && noop.status !== "resolved", noop);
  check("ours −$56.00 against Increase's −$65.00", noop.oursCents === -5600 && noop.bankCents === -6500, noop);
  const { adjustmentId } = await proposeAdjustment(
    { db, actor: opsA },
    { discrepancyId: mismatch.id, ledgerAccountCode: "cust_posted", amountCents: -900, reason: "Settlement posted $9.00 short of Increase (simulated fault)" },
  );
  run.ids.adjustment = adjustmentId;
  let refusal = "";
  try {
    await approveAdjustment({ db, actor: opsA }, { adjustmentId });
  } catch (error) {
    refusal = error instanceof CaseError ? error.message : `unexpected: ${String(error)}`;
  }
  console.log(`    A approves: refused: ${refusal}`);
  check("ops A's approval is refused (maker-checker)", refusal.includes("different ops user"), refusal);
  const { journalId } = await approveAdjustment({ db, actor: opsB }, { adjustmentId, note: "Matches Increase's settlement amount" });
  run.ids.adjustmentJournal = journalId;
  const [adj] = await db.select().from(journalEntries).where(eq(journalEntries.id, journalId));
  console.log(`    B approves: adjustment journal #${journalId}, corrects #${adj.correctsJournalId}`);
  check("the adjustment corrects the faulted journal", adj.correctsJournalId === faultedJournal.id, adj.correctsJournalId);
  const [mismatchAfter] = await db.select().from(discrepancies).where(eq(discrepancies.id, mismatch.id));
  check("the mismatch is resolved adjusted by ops B", mismatchAfter.resolution === "adjusted" && mismatchAfter.resolvedBy === opsB.userId, mismatchAfter.resolution);
  step("6. mismatch: re-sync no-op, A proposes, A refused, B approves", true, {
    resync: noop,
    adjustmentId,
    refusal,
    adjustmentJournalId: journalId,
    correctsJournalId: adj.correctsJournalId,
  });

  // 7. Rerun.
  console.log("\n7. Rerun reconciliation (cutoff: now)");
  const second = await reconcile(opsA, account, "run 2");
  run.ids.run2 = second.runId;
  const s = second.summary;
  check(
    "all matched",
    s.missing_in_ledger + s.missing_at_bank + s.amount_mismatch + s.status_mismatch + s.timing + s.unmapped === 0 && s.matched === first.summary.matched + 2,
    s,
  );
  check("both balance checks ✓", s.balance.ledgerOk && s.balance.availableOk, s.balance);
  const final = await converge(ownerDeps, account, { ledger: 63500, available: 63500 }, "final");
  check("ours equals Increase's", final.ours.ledger === final.bank.current && final.ours.available === final.bank.available, final);
  check("no simulated fault outstanding", !(await hasOutstandingFault(db, account.id)));
  run.recon.run2 = second;
  step("7. run 2: all matched, balances equal Increase's", true, { runId: second.runId, summary: s, balanceCheck: second.balanceCheck, final });

  // 8. Audit rows, in order.
  console.log("\n8. Audit log for this run");
  const rows = await db
    .select({ id: auditLog.id, at: auditLog.at, action: auditLog.action, actorId: auditLog.actorId, targetType: auditLog.targetType, targetId: auditLog.targetId })
    .from(auditLog)
    .where(gte(auditLog.at, new Date(run.startedAt)))
    .orderBy(asc(auditLog.id));
  const emails = new Map([owner, opsA, opsB].map((p) => [p.userId, p.email]));
  run.audit = rows.map((r) => ({ ...r, at: r.at.toISOString(), actor: r.actorId ? (emails.get(r.actorId) ?? r.actorId) : "system" }));
  for (const r of run.audit as { id: number; action: string; actor: string; targetType: string | null; targetId: string | null }[]) {
    console.log(`    #${r.id} ${r.action.padEnd(28)} ${r.actor.padEnd(20)} ${r.targetType ?? ""} ${r.targetId ?? ""}`);
  }
  const opsActions = rows.map((r) => r.action).filter((a) => a.startsWith("ops."));
  // The drawer's Replay and Inject duplicate write sandbox.* rows; these are the ops.* steps.
  const expected = [
    "ops.fault.arm_drop",
    "ops.fault.arm_offset",
    "ops.recon.run",
    "ops.discrepancy.resync",
    "ops.discrepancy.resync",
    "ops.adjustment.propose",
    "ops.adjustment.approve",
    "ops.recon.run",
  ];
  check("ops audit rows in order", JSON.stringify(opsActions) === JSON.stringify(expected), opsActions);
  step("8. audit rows in order", true, { opsActions });
}

function writeEvidence() {
  run.finishedAt = new Date().toISOString();
  fs.mkdirSync(path.dirname(EVIDENCE_FILE), { recursive: true });
  fs.writeFileSync(EVIDENCE_FILE, JSON.stringify(run, null, 2) + "\n");
  console.log(`\nWrote ${path.relative(process.cwd(), EVIDENCE_FILE)}`);
}

async function runAndReport(): Promise<number> {
  let exitCode = 0;
  try {
    await main();
  } catch (e) {
    run.error = describeError(e);
    console.error("\nStopped:", JSON.stringify(run.error));
    exitCode = 1;
  } finally {
    writeEvidence();
    await handle.sql.end();
  }
  console.log("\nSteps:");
  for (const s of run.steps) console.log(`  ${s.ok ? "✓" : "✗"} ${s.step}`);
  console.log(exitCode === 0 ? "\nOps run passed." : "\nOps run FAILED.");
  return exitCode;
}

void runAndReport().then((code) => process.exit(code));
