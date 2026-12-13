import { asc, eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { discrepancies, reconciliationItems, reconciliationRuns } from "@/lib/db/schema";
import { postJournal } from "@/lib/ledger/post-journal";
import { type ReconDeps, ReconRunError, reconcileObject, runReconciliation } from "@/lib/recon/engine";
import { balanceDifferenceExternalId } from "@/lib/recon/types";
import { type TestEnv, deliver, useTestEnv } from "./helpers/env";

/** The engine's cases beyond T10–T12: phantoms, holds, suspense, balances, case lifecycle, failure. */

function recon(e: TestEnv, seconds = 1): ReconDeps {
  const now = new Date(Date.parse(e.increase.now()) + seconds * 1000);
  return { db: e.db.db, increase: e.increase, now: () => now };
}

const run = (e: TestEnv, seconds = 1) =>
  runReconciliation(recon(e, seconds), { businessAccountId: e.businessAccountId, triggeredBy: null, graceSeconds: 0 });

async function itemsOf(e: TestEnv, runId: number) {
  return e.db.db.select().from(reconciliationItems).where(eq(reconciliationItems.runId, runId)).orderBy(asc(reconciliationItems.id));
}

async function casesOf(e: TestEnv) {
  return e.db.db.select().from(discrepancies).orderBy(asc(discrepancies.openedAt), asc(discrepancies.id));
}

async function rowCounts(e: TestEnv) {
  const [row] = await e.db.db.execute<{ runs: number; items: number; cases: number; journals: number }>(sql`
    select (select count(*)::int from reconciliation_runs) as runs,
           (select count(*)::int from reconciliation_items) as items,
           (select count(*)::int from discrepancies) as cases,
           (select count(*)::int from journal_entries) as journals`);
  return row;
}

/** A balanced journal of `cents` on the customer's posted balance, against the card network. */
function strayJournal(e: TestEnv, key: string, cents: number, externalObjectId: string | null) {
  return postJournal(e.db.db, {
    businessAccountId: e.businessAccountId,
    kind: "card_settlement",
    idempotencyKey: `test:${key}`,
    source: "webhook",
    effectiveAt: e.increase.now(),
    externalObjectType: externalObjectId ? "transaction" : null,
    externalObjectId,
    lines: [
      { account: "cust_posted", amountCents: cents },
      { account: "card_network", amountCents: -cents },
    ],
  });
}

describe("reconciliation engine", () => {
  const env = useTestEnv();

  it("phantom: a journal for an ID Increase doesn't return, and one with no external ID", async () => {
    const e = env();
    await deliver(e, e.increase.fund(50000).events);
    await strayJournal(e, "phantom", -100, "transaction_doesnotexist");
    const orphan = await strayJournal(e, "orphan", -250, null);

    const { runId, summary } = await run(e);
    expect(summary).toMatchObject({ matched: 1, missing_at_bank: 2 });
    const phantoms = (await itemsOf(e, runId)).filter((i) => i.result === "missing_at_bank");
    expect(phantoms.map((i) => [i.objectType, i.externalId, i.oursAmountCents, i.bankAmountCents])).toEqual([
      ["transaction", "transaction_doesnotexist", -100, null],
      [null, `journal:${orphan.journalId}`, -250, null],
    ]);
    const cases = await casesOf(e);
    expect(cases.map((c) => [c.type, c.objectType, c.externalId])).toEqual(
      expect.arrayContaining([
        ["missing_at_bank", "transaction", "transaction_doesnotexist"],
        ["missing_at_bank", null, `journal:${orphan.journalId}`],
      ]),
    );
    expect(cases).toHaveLength(2);
  });

  it("status mismatch: a hold reversed at Increase that we haven't ingested", async () => {
    const e = env();
    await deliver(e, e.increase.fund(50000).events);
    const auth = e.increase.authorize(8000);
    await deliver(e, auth.events);
    e.increase.reverse(auth.pendingId); // events never delivered

    const { runId, summary } = await run(e);
    expect(summary).toMatchObject({ status_mismatch: 1, amount_mismatch: 0, matched: 1 });
    const item = (await itemsOf(e, runId)).find((i) => i.externalId === auth.pendingId);
    expect(item).toMatchObject({
      objectType: "pending_transaction",
      result: "status_mismatch",
      oursAmountCents: -8000,
      bankAmountCents: 0,
      oursStatus: "active",
      bankStatus: "complete",
    });
    expect((await casesOf(e)).map((c) => [c.type, c.objectType, c.externalId])).toEqual([["status_mismatch", "pending_transaction", auth.pendingId]]);
  });

  it("unmapped: a suspense posting opens an unmapped case although the amounts match", async () => {
    const e = env();
    await deliver(e, e.increase.fund(50000).events);
    const other = e.increase.postTransaction("some_new_category", -1234);
    await deliver(e, other.events);

    const { runId, summary } = await run(e);
    expect(summary).toMatchObject({ matched: 2, unmapped: 1, balance: { ledgerOk: true, availableOk: true } });
    const item = (await itemsOf(e, runId)).find((i) => i.externalId === other.transactionId)!;
    expect(item.result).toBe("matched");
    const unmapped = (await casesOf(e)).filter((c) => c.type === "unmapped");
    expect(unmapped).toHaveLength(1);
    expect(unmapped[0]).toMatchObject({ id: item.discrepancyId, objectType: "transaction", externalId: other.transactionId, status: "open" });

    // It doesn't auto-clear on a matching rerun: the suspense posting is still there.
    await run(e, 2);
    const [again] = (await casesOf(e)).filter((c) => c.type === "unmapped");
    expect(again).toMatchObject({ id: unmapped[0].id, status: "open" });
  });

  it("balance difference: opens a case only when every item matched, and clears when the balances agree", async () => {
    const e = env();
    await deliver(e, e.increase.fund(50000).events);
    e.increase.balanceSkew = { current: 700, available: 0 };

    const first = await run(e);
    expect(first.summary).toMatchObject({ matched: 1, balance: { ledgerOk: false, availableOk: true } });
    const cases = await casesOf(e);
    expect(cases.map((c) => [c.type, c.objectType, c.externalId])).toEqual([
      ["balance_difference", null, balanceDifferenceExternalId(e.businessAccountId, "current")],
    ]);
    const [runRow] = await e.db.db.select().from(reconciliationRuns).where(eq(reconciliationRuns.id, first.runId));
    expect(runRow).toMatchObject({ bankCurrentCents: 50700, oursLedgerCents: 50000 });

    // With an item that differs, the same skew opens no balance case (and leaves the open one alone).
    e.increase.balanceSkew = { current: 700, available: 300 };
    const small = e.increase.fund(100); // missing in our ledger
    const second = await run(e, 2);
    expect(second.summary).toMatchObject({ missing_in_ledger: 1, balance: { ledgerOk: false, availableOk: false } });
    expect((await casesOf(e)).filter((c) => c.type === "balance_difference")).toHaveLength(1);

    // Balances agree again: the open balance case clears.
    await deliver(e, small.events);
    e.increase.balanceSkew = { current: 0, available: 0 };
    await run(e, 3);
    const [balanceCase] = (await casesOf(e)).filter((c) => c.type === "balance_difference");
    expect(balanceCase).toMatchObject({ status: "resolved", resolution: "auto_cleared" });
  });

  it("idempotent upsert: two runs with the same problem share one case, last seen by the second", async () => {
    const e = env();
    e.increase.fund(50000);

    const first = await run(e);
    const second = await run(e, 2);
    const cases = await casesOf(e);
    expect(cases).toHaveLength(1);
    expect(cases[0]).toMatchObject({ status: "open", firstRunId: first.runId, lastSeenRunId: second.runId });
    const [item] = await itemsOf(e, second.runId);
    expect(item.discrepancyId).toBe(cases[0].id);
  });

  it("leaves a case someone is investigating open when the object matches again", async () => {
    const e = env();
    const fund = e.increase.fund(50000);
    await run(e);
    await e.db.db.update(discrepancies).set({ status: "investigating" });

    await deliver(e, fund.events);
    await run(e, 2);
    expect((await casesOf(e))[0]).toMatchObject({ status: "investigating", resolution: null });
  });

  it("never reopens a resolved case: the same problem again opens a new row", async () => {
    const e = env();
    const fund = e.increase.fund(50000);
    await run(e);
    const [first] = await casesOf(e);
    // Resolved by hand (as P5's "mark explained" would).
    await e.db.db
      .update(discrepancies)
      .set({ status: "resolved", resolution: "explained", note: "checked", resolvedAt: new Date() })
      .where(eq(discrepancies.id, first.id));

    const again = await run(e, 2);
    const cases = await casesOf(e);
    expect(cases).toHaveLength(2);
    expect(cases.find((c) => c.id === first.id)).toMatchObject({ status: "resolved", resolution: "explained", lastSeenRunId: first.lastSeenRunId });
    expect(cases.find((c) => c.id !== first.id)).toMatchObject({
      type: "missing_in_ledger",
      externalId: fund.transactionId,
      status: "open",
      firstRunId: again.runId,
    });
  });

  it("failure: a list error marks the run failed with the message, and writes no items", async () => {
    const e = env();
    await deliver(e, e.increase.fund(50000).events);
    e.increase.failNextList(new Error("503: Increase is unavailable"));

    const error = await run(e).catch((err: unknown) => err);
    expect(error).toBeInstanceOf(ReconRunError);
    const { runId } = error as ReconRunError;
    expect((error as Error).message).toContain("503: Increase is unavailable");
    const [failed] = await e.db.db.select().from(reconciliationRuns).where(eq(reconciliationRuns.id, runId));
    expect(failed).toMatchObject({ status: "failed", summary: { error: "503: Increase is unavailable" } });
    expect(failed.finishedAt).not.toBeNull();
    expect(await itemsOf(e, runId)).toEqual([]);
    expect(await casesOf(e)).toEqual([]);
  });

  it("reconcileObject: classifies one object now and writes nothing", async () => {
    const e = env();
    await deliver(e, e.increase.fund(50000).events);
    const auth = e.increase.authorize(8000);
    await deliver(e, auth.events);
    const late = e.increase.fund(2500); // not ingested
    await run(e); // some existing rows, so "unchanged" means something
    const before = await rowCounts(e);
    const deps = recon(e, 5);
    const input = { businessAccountId: e.businessAccountId };

    expect(await reconcileObject(deps, { ...input, objectType: "transaction", externalId: late.transactionId })).toEqual({
      result: "missing_in_ledger",
      oursCents: null,
      bankCents: 2500,
      oursStatus: null,
      bankStatus: null,
    });
    expect(await reconcileObject(deps, { ...input, objectType: "pending_transaction", externalId: auth.pendingId })).toEqual({
      result: "matched",
      oursCents: -8000,
      bankCents: -8000,
      oursStatus: "active",
      bankStatus: "pending",
    });
    await strayJournal(e, "phantom", -100, "transaction_doesnotexist");
    const afterPhantom = await rowCounts(e);
    expect(await reconcileObject(deps, { ...input, objectType: "transaction", externalId: "transaction_doesnotexist" })).toMatchObject({
      result: "missing_at_bank",
      oursCents: -100,
      bankCents: null,
    });
    await expect(reconcileObject(deps, { ...input, objectType: "transaction", externalId: "transaction_nobodyknows" })).rejects.toThrow();

    expect(before.journals + 1).toBe(afterPhantom.journals);
    expect(await rowCounts(e)).toEqual(afterPhantom);
    expect({ ...afterPhantom, journals: before.journals }).toEqual(before);
  });
});
