import { and, asc, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { discrepancies, reconciliationItems, reconciliationRuns, webhookEvents } from "@/lib/db/schema";
import { postJournal } from "@/lib/ledger/post-journal";
import { type ReconDeps, runReconciliation } from "@/lib/recon/engine";
import { type TestEnv, deliver, useTestEnv } from "./helpers/env";

/**
 * PLAN §G T10–T12 (the engine half) and the debrief scenario reconciling clean. Real ingestion,
 * the fake Increase, and the engine's clock set to the fake's, so cutoffs line up with object times.
 */

/** The engine's deps, with "now" `seconds` after the fake's clock. */
function recon(e: TestEnv, seconds = 1): ReconDeps {
  const now = new Date(Date.parse(e.increase.now()) + seconds * 1000);
  return { db: e.db.db, increase: e.increase, now: () => now };
}

async function itemsOf(e: TestEnv, runId: number) {
  return e.db.db
    .select()
    .from(reconciliationItems)
    .where(eq(reconciliationItems.runId, runId))
    .orderBy(asc(reconciliationItems.id));
}

async function casesOf(e: TestEnv) {
  return e.db.db.select().from(discrepancies).orderBy(asc(discrepancies.openedAt), asc(discrepancies.id));
}

/** The debrief scenario (T1), fully ingested: fund $500, authorize $80, settle $65, release $15, refund. */
async function debrief(e: TestEnv) {
  const fund = e.increase.fund(50000);
  await deliver(e, fund.events);
  const auth = e.increase.authorize(8000);
  await deliver(e, auth.events);
  const settle = e.increase.settle(auth.pendingId, 6500);
  await deliver(e, settle.events);
  await deliver(e, e.increase.reverse(auth.pendingId).events);
  const refund = e.increase.refund(settle.transactionId);
  await deliver(e, refund.events);
  return { fund, auth, settle, refund };
}

describe("reconciliation: all matched", () => {
  const env = useTestEnv();

  it("matches every object and both balances after the debrief scenario, with no cases", async () => {
    const e = env();
    await debrief(e);

    // The default 2-minute grace, run 5 minutes after the last step.
    const { runId, summary } = await runReconciliation(recon(e, 300), { businessAccountId: e.businessAccountId, triggeredBy: null });

    const items = await itemsOf(e, runId);
    expect(items).toHaveLength(4); // fund, settlement, refund Transactions + the card hold
    expect(items.every((i) => i.result === "matched")).toBe(true);
    expect(items.find((i) => i.objectType === "pending_transaction")).toMatchObject({
      oursAmountCents: 0,
      bankAmountCents: 0,
      oursStatus: "complete",
      bankStatus: "complete",
    });
    expect(summary).toEqual({
      matched: 4,
      missing_in_ledger: 0,
      missing_at_bank: 0,
      amount_mismatch: 0,
      status_mismatch: 0,
      timing: 0,
      unmapped: 0,
      balance: { ledgerOk: true, availableOk: true },
    });
    const [run] = await e.db.db.select().from(reconciliationRuns).where(eq(reconciliationRuns.id, runId));
    expect(run).toMatchObject({
      status: "completed",
      businessAccountId: e.businessAccountId,
      bankCurrentCents: 50000,
      oursLedgerCents: 50000,
      bankAvailableCents: 50000,
      oursAvailableCents: 50000,
    });
    expect(run.finishedAt).not.toBeNull();
    expect(run.cutoffAt.getTime()).toBe(run.startedAt.getTime() - 120_000);
    expect(await casesOf(e)).toEqual([]);
  });

  it("checks the ledger as of the cutoff, not now: a hold open at the cutoff still balances", async () => {
    const e = env();
    await deliver(e, e.increase.fund(50000).events);
    await deliver(e, e.increase.authorize(8000).events);

    const { summary } = await runReconciliation(recon(e), { businessAccountId: e.businessAccountId, triggeredBy: null, graceSeconds: 0 });
    expect(summary).toMatchObject({ matched: 2, balance: { ledgerOk: true, availableOk: true } });
  });
});

describe("T10: missing in our ledger", () => {
  const env = useTestEnv();

  it("flags a Transaction we never posted, opens one case, and auto-clears it once ingested", async () => {
    const e = env();
    const fund = e.increase.fund(50000); // the events are never delivered

    const first = await runReconciliation(recon(e), { businessAccountId: e.businessAccountId, triggeredBy: null, graceSeconds: 0 });
    expect(first.summary).toMatchObject({ missing_in_ledger: 1, matched: 0 });
    // Not every item matched, so the balance difference is explained by the item: no balance case.
    expect(first.summary.balance).toEqual({ ledgerOk: false, availableOk: false });
    const [item] = await itemsOf(e, first.runId);
    expect(item).toMatchObject({
      objectType: "transaction",
      externalId: fund.transactionId,
      result: "missing_in_ledger",
      oursAmountCents: null,
      bankAmountCents: 50000,
    });
    const opened = await casesOf(e);
    expect(opened).toHaveLength(1);
    expect(opened[0]).toMatchObject({
      id: item.discrepancyId,
      type: "missing_in_ledger",
      objectType: "transaction",
      externalId: fund.transactionId,
      status: "open",
      businessAccountId: e.businessAccountId,
      firstRunId: first.runId,
      lastSeenRunId: first.runId,
    });

    await deliver(e, fund.events);
    const second = await runReconciliation(recon(e, 2), { businessAccountId: e.businessAccountId, triggeredBy: null, graceSeconds: 0 });
    expect(second.summary).toMatchObject({ matched: 1, missing_in_ledger: 0, balance: { ledgerOk: true, availableOk: true } });
    const [cleared] = await casesOf(e);
    expect(cleared).toMatchObject({ status: "resolved", resolution: "auto_cleared", resolvedBy: null, lastSeenRunId: first.runId });
    expect(cleared.resolvedAt).not.toBeNull();
  });
});

describe("T12: timing", () => {
  const env = useTestEnv();

  it("doesn't flag a Transaction created after the cutoff", async () => {
    const e = env();
    await deliver(e, e.increase.fund(50000).events);
    const late = e.increase.fund(2500); // not ingested yet, and only 10 s old at the run

    const { runId, summary } = await runReconciliation(recon(e, 10), { businessAccountId: e.businessAccountId, triggeredBy: null });
    expect(summary).toMatchObject({ matched: 1, timing: 1, missing_in_ledger: 0 });
    expect((await itemsOf(e, runId)).find((i) => i.externalId === late.transactionId)).toMatchObject({
      result: "timing",
      discrepancyId: null,
    });
    expect(await casesOf(e)).toEqual([]);
  });

  it("doesn't flag an object whose event was received under 10 minutes ago; flags it after", async () => {
    const e = env();
    const fund = e.increase.fund(50000);
    const event = fund.events.find((ev) => ev.category === "transaction.created")!;
    // The event row exists but hasn't been applied yet (ingestion is mid-way, or crashed).
    await e.db.db.insert(webhookEvents).values({
      increaseEventId: event.id,
      category: event.category,
      associatedObjectType: event.associated_object_type,
      associatedObjectId: event.associated_object_id,
      eventCreatedAt: new Date(event.created_at),
      rawBody: event,
      status: "received",
    });

    const fresh = await runReconciliation(recon(e, 9 * 60), { businessAccountId: e.businessAccountId, triggeredBy: null, graceSeconds: 0 });
    expect(fresh.summary).toMatchObject({ timing: 1, missing_in_ledger: 0 });
    expect(await casesOf(e)).toEqual([]);

    const stale = await runReconciliation(recon(e, 11 * 60), { businessAccountId: e.businessAccountId, triggeredBy: null, graceSeconds: 0 });
    expect(stale.summary).toMatchObject({ timing: 0, missing_in_ledger: 1 });
  });

  it("treats a failed event for any object of the same money unit as in flight", async () => {
    const e = env();
    await deliver(e, e.increase.fund(50000).events);
    const auth = e.increase.authorize(8000);
    await deliver(e, auth.events);
    const settle = e.increase.settle(auth.pendingId, 8000);
    // The settlement's events fail: Increase is unavailable when the card payment is fetched.
    e.increase.failOnce(settle.cardPaymentId);
    const [result] = await deliver(e, settle.events[0]);
    expect(result.outcome).toBe("failed");
    const [failed] = await e.db.db.select().from(webhookEvents).where(and(eq(webhookEvents.increaseEventId, settle.events[0].id)));
    expect(failed.status).toBe("failed");

    // The card payment's event is in flight, so its new Transaction and its hold are timing.
    const { summary } = await runReconciliation(recon(e), { businessAccountId: e.businessAccountId, triggeredBy: null, graceSeconds: 0 });
    expect(summary).toMatchObject({ matched: 1, timing: 2, missing_in_ledger: 0, status_mismatch: 0 });
  });
});

describe("T11: amount mismatch (engine half)", () => {
  const env = useTestEnv();

  it("flags ours ≠ bank on a Transaction, then matches and auto-clears after a correcting journal", async () => {
    const e = env();
    const { settle } = await debrief(e);
    const settlement = e.increase.get(settle.transactionId);

    // A wrong posting against the settlement: ours becomes −56.00 against Increase's −65.00.
    const extra = await postJournal(e.db.db, {
      businessAccountId: e.businessAccountId,
      kind: "card_settlement",
      idempotencyKey: `test:extra:${settle.transactionId}`,
      source: "webhook",
      effectiveAt: settlement.created_at,
      externalObjectType: "transaction",
      externalObjectId: settle.transactionId,
      lines: [
        { account: "cust_posted", amountCents: 900 },
        { account: "card_network", amountCents: -900 },
      ],
    });

    const first = await runReconciliation(recon(e), { businessAccountId: e.businessAccountId, triggeredBy: null, graceSeconds: 0 });
    expect(first.summary).toMatchObject({ amount_mismatch: 1, matched: 3, balance: { ledgerOk: false, availableOk: false } });
    const mismatch = (await itemsOf(e, first.runId)).find((i) => i.result === "amount_mismatch")!;
    expect(mismatch).toMatchObject({ externalId: settle.transactionId, oursAmountCents: -5600, bankAmountCents: -6500 });
    const [opened] = await casesOf(e);
    expect(opened).toMatchObject({ type: "amount_mismatch", externalId: settle.transactionId, status: "open" });
    expect(await casesOf(e)).toHaveLength(1); // no balance case while an item differs

    await postJournal(e.db.db, {
      businessAccountId: e.businessAccountId,
      kind: "card_settlement",
      idempotencyKey: `test:correct:${settle.transactionId}`,
      source: "webhook",
      effectiveAt: settlement.created_at,
      externalObjectType: "transaction",
      externalObjectId: settle.transactionId,
      correctsJournalId: extra.journalId,
      lines: [
        { account: "cust_posted", amountCents: -900 },
        { account: "card_network", amountCents: 900 },
      ],
    });

    const second = await runReconciliation(recon(e, 2), { businessAccountId: e.businessAccountId, triggeredBy: null, graceSeconds: 0 });
    expect(second.summary).toMatchObject({ matched: 4, amount_mismatch: 0, balance: { ledgerOk: true, availableOk: true } });
    const [cleared] = await casesOf(e);
    expect(cleared).toMatchObject({ id: opened.id, status: "resolved", resolution: "auto_cleared" });
  });
});
