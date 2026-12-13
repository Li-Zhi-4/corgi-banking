import { asc, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Session } from "@/lib/auth/session";
import {
  adjustments,
  auditLog,
  discrepancies,
  journalEntries,
  profiles,
  reconciliationItems,
  reconciliationRuns,
} from "@/lib/db/schema";
import { approveAdjustment, listApprovals, proposeAdjustment, rejectAdjustment } from "@/lib/recon/adjustments";
import {
  CaseError,
  assignToSelf,
  getDiscrepancyDetail,
  listDiscrepancies,
  markExplained,
  resolveResynced,
  suggestAdjustment,
} from "@/lib/recon/cases";
import { type TestEnv, deliver, deliveriesFor, expectBalances, useTestEnv } from "./helpers/env";

/**
 * Discrepancy cases and adjustments (PLAN §D4 "Discrepancy" and "Adjustment", CONTRACTS §6).
 * Discrepancies are inserted directly, on a settlement ingested through FakeIncrease, so a real
 * journal exists to correct. T13 (maker-checker) has its own file.
 */

const OPS_A: Session = { userId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", email: "ops@example.com", displayName: "Ops A", role: "ops" };
const OPS_B: Session = { userId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", email: "ops2@example.com", displayName: "Ops B", role: "ops" };
const OWNER: Session = { userId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", email: "owner@example.com", displayName: "Owner", role: "owner" };

async function setup(e: TestEnv) {
  const { db } = e.db;
  await db.insert(profiles).values(
    [OPS_A, OPS_B, OWNER].map((s) => ({ id: s.userId, email: s.email, displayName: s.displayName, role: s.role })),
  );
  await deliver(e, e.increase.fund(50000).events);
  const auth = e.increase.authorize(8000);
  await deliver(e, auth.events);
  const settle = e.increase.settle(auth.pendingId, 6500);
  await deliver(e, settle.events);
  const [run] = await db
    .insert(reconciliationRuns)
    .values({ businessAccountId: e.businessAccountId, cutoffAt: new Date(), status: "finished" })
    .returning({ id: reconciliationRuns.id });
  return { ...settle, pendingId: auth.pendingId, runId: run.id };
}

async function openCase(
  e: TestEnv,
  input: { runId: number; type?: string; objectType?: string | null; externalId: string; ours?: number | null; bank?: number | null },
) {
  const [d] = await e.db.db
    .insert(discrepancies)
    .values({
      businessAccountId: e.businessAccountId,
      type: input.type ?? "amount_mismatch",
      objectType: input.objectType === undefined ? "transaction" : input.objectType,
      externalId: input.externalId,
      firstRunId: input.runId,
      lastSeenRunId: input.runId,
    })
    .returning({ id: discrepancies.id });
  await e.db.db.insert(reconciliationItems).values({
    runId: input.runId,
    objectType: input.objectType === undefined ? "transaction" : input.objectType,
    externalId: input.externalId,
    oursAmountCents: input.ours === undefined ? -5600 : input.ours,
    bankAmountCents: input.bank === undefined ? -6500 : input.bank,
    result: input.type === "missing_in_ledger" ? "missing_in_ledger" : "amount_mismatch",
    discrepancyId: d.id,
  });
  return d.id;
}

const deps = (e: TestEnv, actor: Session) => ({ db: e.db.db, actor });
const propose = (e: TestEnv, discrepancyId: string, actor = OPS_A) =>
  proposeAdjustment(deps(e, actor), { discrepancyId, ledgerAccountCode: "cust_posted", amountCents: -900, reason: "Increase shows $65.00" });

async function caseRow(e: TestEnv, id: string) {
  const [row] = await e.db.db.select().from(discrepancies).where(eq(discrepancies.id, id));
  return row;
}

async function audits(e: TestEnv) {
  return e.db.db.select().from(auditLog).orderBy(asc(auditLog.id));
}

async function adjustmentJournalCount(e: TestEnv) {
  return (await e.db.db.select().from(journalEntries).where(eq(journalEntries.kind, "adjustment"))).length;
}

describe("adjustments: state rules", () => {
  const env = useTestEnv();

  it("reject needs a note", async () => {
    const e = env();
    const s = await setup(e);
    const id = await openCase(e, { runId: s.runId, externalId: s.transactionId });
    const { adjustmentId } = await propose(e, id);
    await expect(rejectAdjustment(deps(e, OPS_B), { adjustmentId, note: "   " })).rejects.toThrow("A note is required.");
    const [row] = await e.db.db.select().from(adjustments).where(eq(adjustments.id, adjustmentId));
    expect(row.status).toBe("proposed");
  });

  it("reject, then approve the same adjustment: refused, and the case stays open", async () => {
    const e = env();
    const s = await setup(e);
    const id = await openCase(e, { runId: s.runId, externalId: s.transactionId });
    const { adjustmentId } = await propose(e, id);

    await rejectAdjustment(deps(e, OPS_B), { adjustmentId, note: "Wrong direction" });
    const [rejected] = await e.db.db.select().from(adjustments).where(eq(adjustments.id, adjustmentId));
    expect(rejected).toMatchObject({ status: "rejected", decidedBy: OPS_B.userId, decisionNote: "Wrong direction", journalId: null });
    expect((await caseRow(e, id)).status).toBe("open");

    await expect(approveAdjustment(deps(e, OPS_B), { adjustmentId })).rejects.toThrow(/already decided/);
    expect(await adjustmentJournalCount(e)).toBe(0);
  });

  it("approve, then reject: refused", async () => {
    const e = env();
    const s = await setup(e);
    const id = await openCase(e, { runId: s.runId, externalId: s.transactionId });
    const { adjustmentId } = await propose(e, id);
    await approveAdjustment(deps(e, OPS_B), { adjustmentId });
    await expect(rejectAdjustment(deps(e, OPS_B), { adjustmentId, note: "changed my mind" })).rejects.toThrow(/already decided/);
    const [row] = await e.db.db.select().from(adjustments).where(eq(adjustments.id, adjustmentId));
    expect(row.status).toBe("approved");
  });

  it("the proposer can't reject their own proposal either", async () => {
    const e = env();
    const s = await setup(e);
    const id = await openCase(e, { runId: s.runId, externalId: s.transactionId });
    const { adjustmentId } = await propose(e, id);
    await expect(rejectAdjustment(deps(e, OPS_A), { adjustmentId, note: "withdraw" })).rejects.toMatchObject({ code: "maker_checker" });
  });

  it("a second proposal while one is waiting: refused; after a rejection, allowed", async () => {
    const e = env();
    const s = await setup(e);
    const id = await openCase(e, { runId: s.runId, externalId: s.transactionId });
    const { adjustmentId } = await propose(e, id);
    await expect(propose(e, id, OPS_B)).rejects.toThrow("An adjustment for this discrepancy is already waiting for approval.");
    await rejectAdjustment(deps(e, OPS_B), { adjustmentId, note: "Amount wrong" });
    await expect(propose(e, id, OPS_B)).resolves.toMatchObject({ adjustmentId: expect.any(String) });
  });

  it("propose validates its input: amount, reason, account for the object, and an open case", async () => {
    const e = env();
    const s = await setup(e);
    const id = await openCase(e, { runId: s.runId, externalId: s.transactionId });
    const base = { discrepancyId: id, ledgerAccountCode: "cust_posted" as const, amountCents: -900, reason: "r" };
    await expect(proposeAdjustment(deps(e, OPS_A), { ...base, amountCents: 0 })).rejects.toMatchObject({ code: "invalid_input" });
    await expect(proposeAdjustment(deps(e, OPS_A), { ...base, amountCents: 1.5 })).rejects.toMatchObject({ code: "invalid_input" });
    await expect(proposeAdjustment(deps(e, OPS_A), { ...base, reason: "  " })).rejects.toThrow("A reason is required.");
    await expect(proposeAdjustment(deps(e, OPS_A), { ...base, ledgerAccountCode: "cust_holds" })).rejects.toMatchObject({
      code: "invalid_input",
    });
    await expect(proposeAdjustment(deps(e, OPS_A), { ...base, discrepancyId: "not-a-uuid" })).rejects.toMatchObject({ code: "not_found" });
    await expect(proposeAdjustment(deps(e, OWNER), base)).rejects.toMatchObject({ code: "forbidden" });

    await markExplained(deps(e, OPS_A), { discrepancyId: id, note: "expected" });
    await expect(proposeAdjustment(deps(e, OPS_A), base)).rejects.toMatchObject({ code: "invalid_state" });
    expect(await e.db.db.select().from(adjustments)).toEqual([]);
  });

  it("a hold adjustment can't leave a positive hold", async () => {
    const e = env();
    const s = await setup(e);
    // The settle left $15 held on the Pending Transaction.
    const id = await openCase(e, { runId: s.runId, objectType: "pending_transaction", externalId: s.pendingId, ours: -1500, bank: 0 });
    const holds = { discrepancyId: id, ledgerAccountCode: "cust_holds" as const, reason: "released at Increase" };
    await expect(proposeAdjustment(deps(e, OPS_A), { ...holds, amountCents: 1600 })).rejects.toThrow(/positive hold/);
    const { adjustmentId } = await proposeAdjustment(deps(e, OPS_A), { ...holds, amountCents: 1500 });
    await approveAdjustment(deps(e, OPS_B), { adjustmentId });
    await expectBalances(e, 43500, 43500, "the $15 hold released by the adjustment");
  });

  it("approving after the case was resolved another way is refused; the proposal can still be rejected", async () => {
    const e = env();
    const s = await setup(e);
    const id = await openCase(e, { runId: s.runId, externalId: s.transactionId });
    const { adjustmentId } = await propose(e, id);
    await resolveResynced(deps(e, OPS_B), { discrepancyId: id });
    await expect(approveAdjustment(deps(e, OPS_B), { adjustmentId })).rejects.toMatchObject({ code: "invalid_state" });
    expect(await adjustmentJournalCount(e)).toBe(0);
    await rejectAdjustment(deps(e, OPS_B), { adjustmentId, note: "Re-sync fixed it" });
  });
});

describe("cases: state rules", () => {
  const env = useTestEnv();

  it("assignToSelf: open → investigating, assigned to the caller; refused on a resolved case", async () => {
    const e = env();
    const s = await setup(e);
    const id = await openCase(e, { runId: s.runId, externalId: s.transactionId });
    await assignToSelf(deps(e, OPS_A), { discrepancyId: id });
    expect(await caseRow(e, id)).toMatchObject({ status: "investigating", assigneeId: OPS_A.userId });
    await expect(assignToSelf(deps(e, OPS_B), { discrepancyId: id })).rejects.toThrow(/already being investigated/);

    await markExplained(deps(e, OPS_A), { discrepancyId: id, note: "timing" });
    await expect(assignToSelf(deps(e, OPS_A), { discrepancyId: id })).rejects.toMatchObject({ code: "invalid_state" });
  });

  it("markExplained: a blank note is refused; with a note → resolved/explained, resolved_by set", async () => {
    const e = env();
    const s = await setup(e);
    const id = await openCase(e, { runId: s.runId, externalId: s.transactionId });
    await expect(markExplained(deps(e, OPS_A), { discrepancyId: id, note: " \n " })).rejects.toThrow("A note is required.");
    expect((await caseRow(e, id)).status).toBe("open");

    await markExplained(deps(e, OPS_A), { discrepancyId: id, note: "  Settled after the cutoff  " });
    const row = await caseRow(e, id);
    expect(row).toMatchObject({ status: "resolved", resolution: "explained", resolvedBy: OPS_A.userId, note: "Settled after the cutoff" });
    expect(row.resolvedAt).toBeInstanceOf(Date);
    await expect(markExplained(deps(e, OPS_B), { discrepancyId: id, note: "again" })).rejects.toMatchObject({ code: "invalid_state" });
  });

  it("resolveResynced: from open or investigating only", async () => {
    const e = env();
    const s = await setup(e);
    const fromOpen = await openCase(e, { runId: s.runId, externalId: s.transactionId });
    await resolveResynced(deps(e, OPS_A), { discrepancyId: fromOpen });
    expect(await caseRow(e, fromOpen)).toMatchObject({ status: "resolved", resolution: "resynced", resolvedBy: OPS_A.userId });
    await expect(resolveResynced(deps(e, OPS_A), { discrepancyId: fromOpen })).rejects.toMatchObject({ code: "invalid_state" });

    const fromInvestigating = await openCase(e, { runId: s.runId, type: "missing_in_ledger", externalId: "sandbox_transaction_missing" });
    await assignToSelf(deps(e, OPS_B), { discrepancyId: fromInvestigating });
    await resolveResynced(deps(e, OPS_B), { discrepancyId: fromInvestigating });
    expect(await caseRow(e, fromInvestigating)).toMatchObject({ status: "resolved", resolution: "resynced", resolvedBy: OPS_B.userId });
  });

  it("an unknown or malformed ID is not found, and the owner role is refused", async () => {
    const e = env();
    await setup(e);
    await expect(assignToSelf(deps(e, OPS_A), { discrepancyId: "00000000-0000-4000-8000-000000000000" })).rejects.toMatchObject({
      code: "not_found",
    });
    await expect(markExplained(deps(e, OPS_A), { discrepancyId: "x", note: "n" })).rejects.toMatchObject({ code: "not_found" });
    await expect(resolveResynced(deps(e, OWNER), { discrepancyId: "x" })).rejects.toBeInstanceOf(CaseError);
  });
});

describe("audit: every transition writes one row with before and after", () => {
  const env = useTestEnv();

  it("assign, propose, reject, propose, approve, explain, resync", async () => {
    const e = env();
    const s = await setup(e);
    const a = await openCase(e, { runId: s.runId, externalId: s.transactionId });
    const b = await openCase(e, { runId: s.runId, type: "missing_in_ledger", externalId: "sandbox_transaction_b", ours: null, bank: 20000 });
    const c = await openCase(e, { runId: s.runId, type: "missing_in_ledger", externalId: "sandbox_transaction_c", ours: null, bank: 100 });

    const expectNewAudit = async (count: number, action: string, targetId: string, check: (row: typeof auditLog.$inferSelect) => void) => {
      const rows = await audits(e);
      expect(rows).toHaveLength(count);
      const row = rows[count - 1];
      expect(row).toMatchObject({ action, targetId });
      expect(row.before).not.toBeNull();
      expect(row.after).not.toBeNull();
      check(row);
    };

    await assignToSelf(deps(e, OPS_A), { discrepancyId: a });
    await expectNewAudit(1, "ops.discrepancy.assign", a, (r) => {
      expect(r).toMatchObject({ actorId: OPS_A.userId, actorRole: "ops", targetType: "discrepancy" });
      expect(r.before).toMatchObject({ status: "open", assigneeId: null });
      expect(r.after).toMatchObject({ status: "investigating", assigneeId: OPS_A.userId });
    });

    // A refusal writes nothing.
    await expect(assignToSelf(deps(e, OPS_B), { discrepancyId: a })).rejects.toBeInstanceOf(CaseError);
    expect(await audits(e)).toHaveLength(1);

    const first = await propose(e, a);
    await expectNewAudit(2, "ops.adjustment.propose", first.adjustmentId, (r) => {
      expect(r.targetType).toBe("adjustment");
      expect(r.after).toMatchObject({ adjustment: { status: "proposed", amountCents: -900, proposedBy: OPS_A.userId } });
    });

    await rejectAdjustment(deps(e, OPS_B), { adjustmentId: first.adjustmentId, note: "Use the latest run" });
    await expectNewAudit(3, "ops.adjustment.reject", first.adjustmentId, (r) => {
      expect(r.actorId).toBe(OPS_B.userId);
      expect(r.before).toMatchObject({ adjustment: { status: "proposed" } });
      expect(r.after).toMatchObject({ adjustment: { status: "rejected", decidedBy: OPS_B.userId, decisionNote: "Use the latest run" } });
    });

    const second = await propose(e, a);
    await expectNewAudit(4, "ops.adjustment.propose", second.adjustmentId, () => {});
    const { journalId } = await approveAdjustment(deps(e, OPS_B), { adjustmentId: second.adjustmentId });
    await expectNewAudit(5, "ops.adjustment.approve", second.adjustmentId, (r) => {
      expect(r.before).toMatchObject({ adjustment: { status: "proposed", journalId: null }, discrepancy: { status: "investigating" } });
      expect(r.after).toMatchObject({
        adjustment: { status: "approved", decidedBy: OPS_B.userId, journalId },
        discrepancy: { status: "resolved", resolution: "adjusted", resolvedBy: OPS_B.userId },
        journalId,
      });
    });

    await markExplained(deps(e, OPS_A), { discrepancyId: b, note: "Arrived after the cutoff" });
    await expectNewAudit(6, "ops.discrepancy.explain", b, (r) => {
      expect(r.before).toMatchObject({ status: "open", resolution: null });
      expect(r.after).toMatchObject({ status: "resolved", resolution: "explained", note: "Arrived after the cutoff", resolvedBy: OPS_A.userId });
    });

    await resolveResynced(deps(e, OPS_B), { discrepancyId: c });
    await expectNewAudit(7, "ops.discrepancy.resync", c, (r) => {
      expect(r.after).toMatchObject({ status: "resolved", resolution: "resynced", resolvedBy: OPS_B.userId });
    });
  });
});

describe("read models", () => {
  const env = useTestEnv();

  it("getDiscrepancyDetail shows the journals, the adjustments and the deliveries of the object's events", async () => {
    const e = env();
    const s = await setup(e);
    // A replay of the settlement's transaction.created: a second delivery, duplicate_ignored.
    const settlementEvent = s.events.find((ev) => ev.category === "transaction.created")!;
    await deliver(e, settlementEvent, "ops_replay");
    expect((await deliveriesFor(e, settlementEvent.id)).map((d) => d.outcome)).toEqual(["applied", "duplicate_ignored"]);

    const id = await openCase(e, { runId: s.runId, externalId: s.transactionId });
    await assignToSelf(deps(e, OPS_A), { discrepancyId: id });
    const { adjustmentId } = await propose(e, id);
    const { journalId } = await approveAdjustment(deps(e, OPS_B), { adjustmentId });

    const detail = await getDiscrepancyDetail(e.db.db, id);
    expect(detail).not.toBeNull();
    const d = detail!;
    expect(d).toMatchObject({
      id,
      type: "amount_mismatch",
      objectType: "transaction",
      externalId: s.transactionId,
      status: "resolved",
      resolution: "adjusted",
      assigneeEmail: OPS_A.email,
      resolvedByEmail: OPS_B.email,
      accountName: "Test Co",
    });

    // Ours: the settlement, then the adjustment correcting it.
    expect(d.journals.map((j) => [j.kind, j.isAdjustment, j.lines.find((l) => l.account === "cust_posted")?.amountCents])).toEqual([
      ["card_settlement", false, -6500],
      ["adjustment", true, -900],
    ]);
    expect(d.journals[1]).toMatchObject({ id: journalId, correctsJournalId: d.journals[0].id, adjustmentId });
    expect(d.oursByAccount).toEqual({ cust_posted: -7400, cust_holds: 0 });

    // The mirror, and the purchase (card payment) it belongs to.
    expect(d.mirror).toMatchObject({ objectType: "transaction", externalId: s.transactionId });
    expect(d.unit).toMatchObject({ objectType: "card_payment", externalId: s.cardPaymentId });
    expect(d.historyObjectIds).toEqual([s.transactionId, s.cardPaymentId]);

    // Delivery history: the object's events and its unit's, each with its deliveries.
    const byCategory = new Map(d.events.map((ev) => [`${ev.category}:${ev.associatedObjectId}`, ev]));
    expect(byCategory.get(`transaction.created:${s.transactionId}`)?.deliveries.map((x) => [x.source, x.outcome])).toEqual([
      ["increase_push", "applied"],
      ["ops_replay", "duplicate_ignored"],
    ]);
    expect(byCategory.has(`card_payment.created:${s.cardPaymentId}`)).toBe(true);
    expect(byCategory.has(`card_payment.updated:${s.cardPaymentId}`)).toBe(true);
    // Another object's events (the Pending Transaction's) aren't this case's history.
    expect(d.events.every((ev) => d.historyObjectIds.includes(ev.associatedObjectId ?? ""))).toBe(true);

    expect(d.items).toEqual([expect.objectContaining({ runId: s.runId, result: "amount_mismatch", oursCents: -5600, bankCents: -6500 })]);
    expect(d.adjustments).toEqual([
      expect.objectContaining({ id: adjustmentId, status: "approved", amountCents: -900, journalId, proposedByEmail: OPS_A.email, decidedByEmail: OPS_B.email }),
    ]);
  });

  it("getDiscrepancyDetail returns null for an unknown or malformed ID", async () => {
    const e = env();
    expect(await getDiscrepancyDetail(e.db.db, "nope")).toBeNull();
    expect(await getDiscrepancyDetail(e.db.db, "00000000-0000-4000-8000-000000000000")).toBeNull();
  });

  it("suggested amount: ours −5600 and bank −6500 suggests −900 on cust_posted", async () => {
    expect(suggestAdjustment({ type: "amount_mismatch", objectType: "transaction" }, { oursCents: -5600, bankCents: -6500 })).toEqual({
      ledgerAccountCode: "cust_posted",
      amountCents: -900,
    });
    expect(suggestAdjustment({ type: "amount_mismatch", objectType: "pending_transaction" }, { oursCents: -8000, bankCents: -1500 })).toEqual({
      ledgerAccountCode: "cust_holds",
      amountCents: 6500,
    });
    expect(suggestAdjustment({ type: "missing_in_ledger", objectType: "transaction" }, { oursCents: null, bankCents: 20000 })).toBeNull();
    expect(suggestAdjustment({ type: "amount_mismatch", objectType: "transaction" }, null)).toBeNull();

    // And through the detail read model, from the latest recon item.
    const e = env();
    const s = await setup(e);
    const id = await openCase(e, { runId: s.runId, externalId: s.transactionId });
    expect((await getDiscrepancyDetail(e.db.db, id))?.suggestion).toEqual({ ledgerAccountCode: "cust_posted", amountCents: -900 });
  });

  it("listDiscrepancies: active by default, tabs counted, ours/bank/difference from the latest item", async () => {
    const e = env();
    const s = await setup(e);
    const a = await openCase(e, { runId: s.runId, externalId: s.transactionId });
    const b = await openCase(e, { runId: s.runId, type: "missing_in_ledger", externalId: "sandbox_transaction_b", ours: null, bank: 20000 });
    const c = await openCase(e, { runId: s.runId, type: "missing_in_ledger", externalId: "sandbox_transaction_c", ours: null, bank: 100 });
    await assignToSelf(deps(e, OPS_A), { discrepancyId: b });
    await markExplained(deps(e, OPS_A), { discrepancyId: c, note: "expected" });
    await propose(e, a);

    const active = await listDiscrepancies(e.db.db, { businessAccountId: e.businessAccountId });
    expect(active.counts).toEqual({ open: 1, investigating: 1, resolved: 1 });
    expect(active.rows.map((r) => r.id).sort()).toEqual([a, b].sort());
    const rowA = active.rows.find((r) => r.id === a)!;
    expect(rowA).toMatchObject({ oursCents: -5600, bankCents: -6500, differenceCents: -900, hasProposedAdjustment: true, lastSeenRunId: s.runId });
    expect(active.rows.find((r) => r.id === b)).toMatchObject({ status: "investigating", assigneeEmail: OPS_A.email, differenceCents: null });

    expect((await listDiscrepancies(e.db.db, { status: "resolved" })).rows.map((r) => r.id)).toEqual([c]);
    expect((await listDiscrepancies(e.db.db, { status: "all" })).rows).toHaveLength(3);
    const missing = await listDiscrepancies(e.db.db, { status: "all", type: "missing_in_ledger" });
    expect(missing.rows.map((r) => r.id).sort()).toEqual([b, c].sort());
    expect(missing.counts).toEqual({ open: 0, investigating: 1, resolved: 1 });
    expect((await listDiscrepancies(e.db.db, { businessAccountId: "00000000-0000-4000-8000-000000000000" })).rows).toEqual([]);
  });

  it("listApprovals: proposed first, then decided, with the discrepancy and the people", async () => {
    const e = env();
    const s = await setup(e);
    const a = await openCase(e, { runId: s.runId, externalId: s.transactionId });
    const first = await propose(e, a);
    await rejectAdjustment(deps(e, OPS_B), { adjustmentId: first.adjustmentId, note: "no" });
    const second = await propose(e, a);

    const rows = await listApprovals(e.db.db);
    expect(rows.map((r) => [r.id, r.status])).toEqual([
      [second.adjustmentId, "proposed"],
      [first.adjustmentId, "rejected"],
    ]);
    expect(rows[0]).toMatchObject({ discrepancyId: a, externalId: s.transactionId, proposedByEmail: OPS_A.email, accountName: "Test Co" });
    expect(rows[1]).toMatchObject({ decidedByEmail: OPS_B.email, decisionNote: "no" });
  });
});
