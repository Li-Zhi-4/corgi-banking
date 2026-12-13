import { asc, eq, inArray } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { getCurrentAccount } from "@/lib/accounts/current";
import type { Session } from "@/lib/auth/session";
import { auditLog, discrepancies, journalEntries, profiles } from "@/lib/db/schema";
import { armOffset } from "@/lib/faults/actions";
import { armDropNextInboundAch, armSettlementOffset, getFaultState, hasOutstandingFault } from "@/lib/faults/state";
import { pollEvents } from "@/lib/increase/poller";
import { getBalances } from "@/lib/ledger/balances";
import { MAKER_CHECKER_APPROVE, approveAdjustment, proposeAdjustment } from "@/lib/recon/adjustments";
import type { ReconDeps, ReconSummary } from "@/lib/recon/engine";
import { RESYNC_NOTHING_TO_CHANGE, resyncDiscrepancy } from "@/lib/recon/resync";
import { runReconciliationForOps } from "@/lib/recon/run-for-ops";
import {
  LOST_WEBHOOKS_FUNDING,
  authorize,
  fund,
  fundWithLostWebhooks,
  injectDuplicate,
  openAccount,
  refundCharge,
  replayEvent,
  settleFinal,
} from "@/lib/sandbox/actions";
import { getOpenHolds } from "@/lib/sandbox/options";
import { fakeBankBalances } from "./helpers/fake-faults";
import { type TestEnv, deliver, expectBalances, useTestEnv } from "./helpers/env";
import { type SandboxEnv, useSandboxEnv } from "./helpers/fake-sandbox";

/**
 * PLAN §B "Ops flow" end to end, through the library functions the ops pages call: faults, a
 * reconciliation run, Re-sync, a maker-checker adjustment, the rerun, and the audit trail. T10 and
 * T11 (PLAN §G) each on their own, then the whole flow in one account with the drawer's actions.
 */

const OPS_A: Session = { userId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", email: "ops@example.com", displayName: "Ops A", role: "ops" };
const OPS_B: Session = { userId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", email: "ops2@example.com", displayName: "Ops B", role: "ops" };

async function seedOps(db: TestEnv["db"]["db"]) {
  await db.insert(profiles).values([
    { id: OPS_A.userId, email: OPS_A.email, displayName: OPS_A.displayName, role: "ops" },
    { id: OPS_B.userId, email: OPS_B.email, displayName: OPS_B.displayName, role: "ops" },
  ]);
}

const ALL_MATCHED_COUNTS = { missing_in_ledger: 0, missing_at_bank: 0, amount_mismatch: 0, status_mismatch: 0, timing: 0, unmapped: 0 };

/** The engine's deps with "now" `seconds` after the fake's clock, so cutoffs line up with object times. */
function clockAt(e: TestEnv, seconds: number): ReconDeps & { increase: TestEnv["increase"] } {
  const now = new Date(Date.parse(e.increase.now()) + seconds * 1000);
  return { db: e.db.db, increase: e.increase, now: () => now };
}

async function run(deps: ReconDeps, actor: Session, businessAccountId: string, graceSeconds?: number): Promise<ReconSummary & { runId: number }> {
  const result = await runReconciliationForOps({ ...deps, actor }, { businessAccountId, graceSeconds });
  if (!result.ok) throw new Error(`run ${result.runId} failed: ${result.error}`);
  return { ...result.summary, runId: result.runId };
}

async function openCase(db: TestEnv["db"]["db"], type: string) {
  const rows = await db.select().from(discrepancies).where(eq(discrepancies.type, type));
  const open = rows.filter((r) => r.status !== "resolved");
  expect(open, `one open ${type} case`).toHaveLength(1);
  return open[0];
}

async function caseById(db: TestEnv["db"]["db"], id: string) {
  const [row] = await db.select().from(discrepancies).where(eq(discrepancies.id, id));
  return row;
}

async function opsAudit(db: TestEnv["db"]["db"]) {
  const rows = await db.select({ action: auditLog.action, actorId: auditLog.actorId }).from(auditLog).orderBy(asc(auditLog.id));
  return rows.filter((r) => r.action.startsWith("ops."));
}

describe("T10: missing in our ledger, fixed by Re-sync", () => {
  const env = useTestEnv();

  it("lost webhooks → missing 1 → Re-sync resolves it as resynced → rerun all matched", async () => {
    const e = env();
    await seedOps(e.db.db);
    await deliver(e, e.increase.fund(50000).events);

    // 1. Arm the drop, fund $200, and ingest every event by push and by the poller.
    await armDropNextInboundAch(e.db.db, OPS_A);
    const lost = e.increase.fund(20000);
    await deliver(e, lost.events);
    await pollEvents({ db: e.db.db, increase: e.increase });
    await expectBalances(e, 50000, 50000, "the $200 never reached our ledger");
    expect(fakeBankBalances(e.increase)).toEqual({ current: 70000, available: 70000 });

    // 2. Run with grace 0: one missing item and its open case.
    const first = await run(clockAt(e, 1), OPS_A, e.businessAccountId, 0);
    expect(first).toMatchObject({ matched: 1, missing_in_ledger: 1, amount_mismatch: 0, timing: 0 });
    const missing = await openCase(e.db.db, "missing_in_ledger");
    expect(missing).toMatchObject({ objectType: "transaction", externalId: lost.transactionId, status: "open" });

    // 3. Re-sync: posted from Increase, rechecked, resolved as resynced.
    const resynced = await resyncDiscrepancy({ ...clockAt(e, 2), actor: OPS_A }, { discrepancyId: missing.id });
    expect(resynced).toMatchObject({ status: "resolved", result: "matched", oursCents: 20000, bankCents: 20000 });
    expect(resynced.journalIds).toHaveLength(1);
    const [journal] = await e.db.db.select().from(journalEntries).where(eq(journalEntries.id, resynced.journalIds[0]));
    expect(journal).toMatchObject({ source: "resync", increaseEventId: null, idempotencyKey: `txn:${lost.transactionId}` });
    expect(await caseById(e.db.db, missing.id)).toMatchObject({ status: "resolved", resolution: "resynced", resolvedBy: OPS_A.userId });
    const bank = fakeBankBalances(e.increase);
    await expectBalances(e, bank.current, bank.available, "ledger = the fake bank");
    expect((await getFaultState(e.db.db)).droppedUnits).toEqual([]);

    // A second click finds the case resolved and changes nothing.
    await expect(resyncDiscrepancy({ ...clockAt(e, 3), actor: OPS_A }, { discrepancyId: missing.id })).rejects.toThrow(/already resolved/);

    // 4. Rerun: all matched.
    const second = await run(clockAt(e, 4), OPS_A, e.businessAccountId, 0);
    expect(second).toMatchObject({ matched: 2, ...ALL_MATCHED_COUNTS, balance: { ledgerOk: true, availableOk: true } });
  });
});

describe("T11: amount mismatch, fixed by a maker-checker adjustment", () => {
  const env = useTestEnv();

  it("offset settlement → mismatch 1 → Re-sync is a no-op → A proposes, A refused, B approves → rerun (default grace) all matched", async () => {
    const e = env();
    await seedOps(e.db.db);
    await deliver(e, e.increase.fund(50000).events);

    // 1. Arm the $9 offset; authorize $80, settle $65, release the remainder; ingest.
    await armSettlementOffset(e.db.db, OPS_A, 900);
    const auth = e.increase.authorize(8000);
    await deliver(e, auth.events);
    const settle = e.increase.settle(auth.pendingId, 6500);
    await deliver(e, settle.events);
    await deliver(e, e.increase.reverse(auth.pendingId).events);
    await expectBalances(e, 44400, 44400, "settlement posted −56, not −65");

    // 2. Run: one amount mismatch, ours −56 against the bank's −65.
    const first = await run(clockAt(e, 1), OPS_A, e.businessAccountId, 0);
    expect(first).toMatchObject({ matched: 2, amount_mismatch: 1, missing_in_ledger: 0, timing: 0 });
    const mismatch = await openCase(e.db.db, "amount_mismatch");
    expect(mismatch).toMatchObject({ objectType: "transaction", externalId: settle.transactionId });

    // 3. Re-sync posts nothing and leaves the case open: the key `txn:{id}` is already used.
    const resynced = await resyncDiscrepancy({ ...clockAt(e, 2), actor: OPS_A }, { discrepancyId: mismatch.id });
    expect(resynced).toEqual({
      status: "open",
      result: "amount_mismatch",
      journalIds: [],
      oursCents: -5600,
      bankCents: -6500,
      message: RESYNC_NOTHING_TO_CHANGE,
    });
    expect(await caseById(e.db.db, mismatch.id)).toMatchObject({ status: "open", resolution: null });

    // 4. A proposes −$9.00; A can't approve it; B approves.
    const { adjustmentId } = await proposeAdjustment(
      { db: e.db.db, actor: OPS_A },
      { discrepancyId: mismatch.id, ledgerAccountCode: "cust_posted", amountCents: -900, reason: "Settlement posted $9 short (simulated fault)" },
    );
    await expect(approveAdjustment({ db: e.db.db, actor: OPS_A }, { adjustmentId })).rejects.toThrow(MAKER_CHECKER_APPROVE);
    const { journalId } = await approveAdjustment({ db: e.db.db, actor: OPS_B }, { adjustmentId });
    const [adjustment] = await e.db.db.select().from(journalEntries).where(eq(journalEntries.id, journalId));
    const [settlement] = await e.db.db.select().from(journalEntries).where(eq(journalEntries.idempotencyKey, `txn:${settle.transactionId}`));
    expect(adjustment).toMatchObject({ kind: "adjustment", correctsJournalId: settlement.id, externalObjectId: settle.transactionId });
    expect(adjustment.effectiveAt.getTime()).toBe(settlement.effectiveAt.getTime()); // D-3
    expect(await caseById(e.db.db, mismatch.id)).toMatchObject({ status: "resolved", resolution: "adjusted", resolvedBy: OPS_B.userId });
    await expectBalances(e, 43500, 43500, "corrected to the bank's figures");
    expect(await hasOutstandingFault(e.db.db, e.businessAccountId)).toBe(false);

    // 5. Rerun with the default 120 s grace, the clock moved past it: the adjustment, dated as the
    //    settlement, counts before the cutoff, so everything matches.
    const second = await run(clockAt(e, 300), OPS_A, e.businessAccountId);
    expect(second).toMatchObject({ matched: 3, ...ALL_MATCHED_COUNTS, balance: { ledgerOk: true, availableOk: true } });
  });
});

describe("the ops flow in one account (PLAN §B), through the drawer's actions", () => {
  const sandboxEnv = useSandboxEnv();

  async function journalCount(e: SandboxEnv, businessAccountId: string) {
    return (await e.db.db.select({ id: journalEntries.id }).from(journalEntries).where(eq(journalEntries.businessAccountId, businessAccountId))).length;
  }

  it("debrief steps, duplicates, both faults → missing 1, mismatched 1, timing 0 → both fixes → all matched, audited in order", async () => {
    const e = sandboxEnv();
    await seedOps(e.db.db);
    const owner = e.deps;
    const opsA = { ...e.deps, actor: OPS_A };

    // Debrief steps 0–3: fund $500, authorize $80, settle $65 (final), refund.
    expect(await openAccount(owner, { name: "Corgi Coffee Co" })).toMatchObject({ ok: true });
    expect(await fund(owner, { amountCents: 50000, sender: "Acme Payroll", availableInMinutes: null })).toMatchObject({ ok: true });
    const account = (await getCurrentAccount(e.db.db))!;
    await authorize(owner, { amountCents: 8000, merchant: "Blue Bottle Coffee" });
    const [hold] = await getOpenHolds(e.db.db, account.id);
    const settled = await settleFinal(owner, { pendingTransactionId: hold.pendingTransactionId, amountCents: 6500 });
    const settlementId = settled.responseIds!.transaction_id as string;
    const refunded = await refundCharge(owner, { transactionId: settlementId });
    expect(refunded.sync).toMatchObject({ matchesBank: true, ours: { ledgerCents: 50000, availableCents: 50000 } });

    // Steps 2a/2b: a replay and a forged duplicate of the settlement's transaction.created post nothing.
    const settlementEvent = e.increase.emitted.find((ev) => ev.category === "transaction.created" && ev.associated_object_id === settlementId)!;
    const journalsBefore = await journalCount(e, account.id);
    const replay = await replayEvent(opsA, { eventId: settlementEvent.id });
    expect(replay.duplicate).toMatchObject({ outcome: "duplicate_ignored", journalsBefore, journalsAfter: journalsBefore });
    const forged = await injectDuplicate(opsA, { eventId: settlementEvent.id });
    expect(forged.duplicate).toMatchObject({ outcome: "applied", journalsBefore, journalsAfter: journalsBefore });

    // Both faults: $200 with its webhooks lost; then the $9 offset on an $80 → $65 settlement.
    const lost = await fundWithLostWebhooks(opsA, LOST_WEBHOOKS_FUNDING);
    expect(lost.ok).toBe(true);
    const lostTransactionId = lost.responseIds!.transaction_id as string;
    expect(await armOffset(opsA, { cents: 900 })).toMatchObject({ ok: true });
    await authorize(owner, { amountCents: 8000, merchant: "Blue Bottle Coffee" });
    const [hold2] = await getOpenHolds(e.db.db, account.id);
    const faulted = await settleFinal(owner, { pendingTransactionId: hold2.pendingTransactionId, amountCents: 6500 });
    const faultedId = faulted.responseIds!.transaction_id as string;
    expect(faulted.message).toMatch(/Fault injected/);
    const oursFaulted = await getBalances(e.db.db, account.id);
    expect({ ledger: oursFaulted.ledgerCents, available: oursFaulted.availableCents }).toEqual({ ledger: 44400, available: 44400 });
    expect(e.increase.balanceOf(account.increaseAccountId)).toEqual({ current_balance: 63500, available_balance: 63500 });

    // One run, cutoff now: exactly missing 1, mismatched 1, timing 0.
    const recon = { db: e.db.db, increase: e.increase };
    const first = await run(recon, OPS_A, account.id, 0);
    expect(first).toMatchObject({ missing_in_ledger: 1, amount_mismatch: 1, timing: 0, missing_at_bank: 0, status_mismatch: 0, unmapped: 0 });
    expect(first.balance).toEqual({ ledgerOk: false, availableOk: false });
    const missing = await openCase(e.db.db, "missing_in_ledger");
    const mismatch = await openCase(e.db.db, "amount_mismatch");
    expect([missing.externalId, mismatch.externalId]).toEqual([lostTransactionId, faultedId]);

    // Fix the missing item with Re-sync; Re-sync can't fix the mismatch.
    expect(await resyncDiscrepancy({ ...recon, actor: OPS_A }, { discrepancyId: missing.id })).toMatchObject({ status: "resolved", result: "matched" });
    expect(await resyncDiscrepancy({ ...recon, actor: OPS_A }, { discrepancyId: mismatch.id })).toMatchObject({
      status: "open",
      journalIds: [],
      message: RESYNC_NOTHING_TO_CHANGE,
    });

    // Fix the mismatch: A proposes, A is refused, B approves.
    const { adjustmentId } = await proposeAdjustment(
      { db: e.db.db, actor: OPS_A },
      { discrepancyId: mismatch.id, ledgerAccountCode: "cust_posted", amountCents: -900, reason: "Settlement posted $9 short (simulated fault)" },
    );
    await expect(approveAdjustment({ db: e.db.db, actor: OPS_A }, { adjustmentId })).rejects.toThrow(MAKER_CHECKER_APPROVE);
    await approveAdjustment({ db: e.db.db, actor: OPS_B }, { adjustmentId });

    // The rerun matches everything, and our balances equal the bank's.
    const second = await run(recon, OPS_A, account.id, 0);
    expect(second).toMatchObject({ ...ALL_MATCHED_COUNTS, balance: { ledgerOk: true, availableOk: true } });
    expect(second.matched).toBe(first.matched + 2);
    const ours = await getBalances(e.db.db, account.id);
    expect({ ledger: ours.ledgerCents, available: ours.availableCents }).toEqual({ ledger: 63500, available: 63500 });
    expect(await hasOutstandingFault(e.db.db, account.id)).toBe(false);

    // The duplicate demo still holds after all of it.
    const journalsAfter = await journalCount(e, account.id);
    expect((await replayEvent(opsA, { eventId: settlementEvent.id })).duplicate).toMatchObject({ journalsBefore: journalsAfter, journalsAfter });
    expect((await injectDuplicate(opsA, { eventId: settlementEvent.id })).duplicate).toMatchObject({ journalsBefore: journalsAfter, journalsAfter });

    // The audit log has every ops step, in order, with its actor.
    const audit = await opsAudit(e.db.db);
    expect(audit.map((r) => r.action)).toEqual([
      "ops.fault.arm_drop",
      "ops.fault.arm_offset",
      "ops.recon.run",
      "ops.discrepancy.resync",
      "ops.discrepancy.resync",
      "ops.adjustment.propose",
      "ops.adjustment.approve",
      "ops.recon.run",
    ]);
    expect(audit.find((r) => r.action === "ops.adjustment.approve")!.actorId).toBe(OPS_B.userId);
    const [resyncAudit] = await e.db.db
      .select({ after: auditLog.after })
      .from(auditLog)
      .where(inArray(auditLog.action, ["ops.discrepancy.resync"]))
      .orderBy(asc(auditLog.id));
    expect(resyncAudit.after).toMatchObject({ status: "resolved", resolution: "resynced", result: "matched", journalIds: [expect.any(Number)] });
  });
});
