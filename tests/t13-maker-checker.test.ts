import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Session } from "@/lib/auth/session";
import { adjustments, discrepancies, journalEntries, ledgerLines, profiles, reconciliationItems, reconciliationRuns } from "@/lib/db/schema";
import { MAKER_CHECKER_APPROVE, approveAdjustment, proposeAdjustment } from "@/lib/recon/adjustments";
import { CaseError } from "@/lib/recon/cases";
import { type TestEnv, deliver, expectBalances, useTestEnv } from "./helpers/env";

/**
 * T13 (PLAN §G, §D4 "Adjustment", §D5): maker-checker. One ops user proposes; only a different ops
 * user can approve, and the database enforces it. Approval posts exactly one linked adjustment journal.
 */

const OPS_A: Session = { userId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", email: "ops@example.com", displayName: "Ops A", role: "ops" };
const OPS_B: Session = { userId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", email: "ops2@example.com", displayName: "Ops B", role: "ops" };
const OWNER_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

/** $500 funded, an $80 hold settled for $65 through FakeIncrease, then an amount_mismatch case on the settlement. */
async function setup(e: TestEnv) {
  const { db } = e.db;
  await db.insert(profiles).values([
    { id: OPS_A.userId, email: OPS_A.email, displayName: OPS_A.displayName, role: "ops" },
    { id: OPS_B.userId, email: OPS_B.email, displayName: OPS_B.displayName, role: "ops" },
    { id: OWNER_ID, email: "owner@example.com", displayName: "Owner", role: "owner" },
  ]);
  await deliver(e, e.increase.fund(50000).events);
  const auth = e.increase.authorize(8000);
  await deliver(e, auth.events);
  const settle = e.increase.settle(auth.pendingId, 6500);
  await deliver(e, settle.events);
  await expectBalances(e, 43500, 42000, "before any adjustment");

  const [settlement] = await db.select().from(journalEntries).where(eq(journalEntries.idempotencyKey, `txn:${settle.transactionId}`));
  const [run] = await db
    .insert(reconciliationRuns)
    .values({ businessAccountId: e.businessAccountId, cutoffAt: new Date(), status: "finished" })
    .returning({ id: reconciliationRuns.id });
  const [discrepancy] = await db
    .insert(discrepancies)
    .values({
      businessAccountId: e.businessAccountId,
      type: "amount_mismatch",
      objectType: "transaction",
      externalId: settle.transactionId,
      firstRunId: run.id,
      lastSeenRunId: run.id,
    })
    .returning({ id: discrepancies.id });
  await db.insert(reconciliationItems).values({
    runId: run.id,
    objectType: "transaction",
    externalId: settle.transactionId,
    oursAmountCents: -5600,
    bankAmountCents: -6500,
    result: "amount_mismatch",
    discrepancyId: discrepancy.id,
  });
  return { transactionId: settle.transactionId, settlement, discrepancyId: discrepancy.id };
}

const deps = (e: TestEnv, actor: Session) => ({ db: e.db.db, actor });

async function adjustmentJournals(e: TestEnv) {
  return e.db.db.select().from(journalEntries).where(eq(journalEntries.kind, "adjustment"));
}

describe("T13: maker-checker", () => {
  const env = useTestEnv();

  it("A proposes, A approves: refused with a clear message, and no journal", async () => {
    const e = env();
    const { discrepancyId } = await setup(e);
    const { adjustmentId } = await proposeAdjustment(deps(e, OPS_A), {
      discrepancyId,
      ledgerAccountCode: "cust_posted",
      amountCents: -900,
      reason: "Settlement posted $56.00; Increase shows $65.00",
    });

    const refused = approveAdjustment(deps(e, OPS_A), { adjustmentId });
    await expect(refused).rejects.toBeInstanceOf(CaseError);
    await expect(approveAdjustment(deps(e, OPS_A), { adjustmentId })).rejects.toThrow(MAKER_CHECKER_APPROVE);

    expect(await adjustmentJournals(e)).toEqual([]);
    const [row] = await e.db.db.select().from(adjustments).where(eq(adjustments.id, adjustmentId));
    expect(row).toMatchObject({ status: "proposed", decidedBy: null, journalId: null });
    await expectBalances(e, 43500, 42000, "nothing posted");
  });

  it("the database refuses decided_by = proposed_by, whatever the code does", async () => {
    const e = env();
    const { discrepancyId } = await setup(e);
    const { adjustmentId } = await proposeAdjustment(deps(e, OPS_A), {
      discrepancyId,
      ledgerAccountCode: "cust_posted",
      amountCents: -900,
      reason: "mismatch",
    });

    const raw = e.db.sql`update adjustments set status = 'approved', decided_by = proposed_by, decided_at = now() where id = ${adjustmentId}`;
    await expect(raw).rejects.toMatchObject({ code: "23514", constraint_name: "adjustments_maker_checker_check" });
  });

  it("A proposes, B approves: one adjustment journal, linked, dated as the settlement, and the case resolved by B", async () => {
    const e = env();
    const { discrepancyId, settlement, transactionId } = await setup(e);
    const { adjustmentId } = await proposeAdjustment(deps(e, OPS_A), {
      discrepancyId,
      ledgerAccountCode: "cust_posted",
      amountCents: -900,
      reason: "Settlement posted $56.00; Increase shows $65.00",
    });

    const { journalId } = await approveAdjustment(deps(e, OPS_B), { adjustmentId, note: "Checked against the Increase object" });

    const journals = await adjustmentJournals(e);
    expect(journals).toHaveLength(1);
    const [journal] = journals;
    expect(journal).toMatchObject({
      id: journalId,
      idempotencyKey: `adj:${adjustmentId}`,
      kind: "adjustment",
      source: "adjustment",
      adjustmentId,
      externalObjectType: "transaction",
      externalObjectId: transactionId,
      correctsJournalId: settlement.id,
      businessAccountId: e.businessAccountId,
    });
    // D-3: the corrected journal's effective_at; recorded_at is the approval time.
    expect(journal.effectiveAt.toISOString()).toBe(settlement.effectiveAt.toISOString());
    expect(journal.recordedAt.getTime()).toBeGreaterThan(settlement.recordedAt.getTime());

    const lines = await e.db.db.select().from(ledgerLines).where(eq(ledgerLines.journalId, journalId));
    expect(lines.map((l) => [l.ledgerAccountCode, l.amountCents]).sort()).toEqual([
      ["adjustments", 900],
      ["cust_posted", -900],
    ]);
    expect(lines.reduce((sum, l) => sum + l.amountCents, 0)).toBe(0);

    const [adjustment] = await e.db.db.select().from(adjustments).where(eq(adjustments.id, adjustmentId));
    expect(adjustment).toMatchObject({
      status: "approved",
      proposedBy: OPS_A.userId,
      decidedBy: OPS_B.userId,
      journalId,
      decisionNote: "Checked against the Increase object",
    });
    expect(adjustment.decidedAt).toBeInstanceOf(Date);

    const [discrepancy] = await e.db.db.select().from(discrepancies).where(eq(discrepancies.id, discrepancyId));
    expect(discrepancy).toMatchObject({ status: "resolved", resolution: "adjusted", resolvedBy: OPS_B.userId });
    expect(discrepancy.resolvedAt).toBeInstanceOf(Date);

    await expectBalances(e, 42600, 41100, "ledger and available both move by the adjustment");
  });

  it("double approve: B approves twice at once; exactly one journal, the other is told it's already decided", async () => {
    const e = env();
    const { discrepancyId } = await setup(e);
    const { adjustmentId } = await proposeAdjustment(deps(e, OPS_A), {
      discrepancyId,
      ledgerAccountCode: "cust_posted",
      amountCents: -900,
      reason: "mismatch",
    });

    const results = await Promise.allSettled([
      approveAdjustment(deps(e, OPS_B), { adjustmentId }),
      approveAdjustment(deps(e, OPS_B), { adjustmentId }),
    ]);

    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0].reason).toBeInstanceOf(CaseError);
    expect(String(rejected[0].reason.message)).toMatch(/already decided/);

    expect(await adjustmentJournals(e)).toHaveLength(1);
    const linked = await e.db.db
      .select()
      .from(adjustments)
      .where(and(eq(adjustments.id, adjustmentId), eq(adjustments.status, "approved")));
    expect(linked).toHaveLength(1);
    await expectBalances(e, 42600, 41100, "posted once");
  });
});
