import { describe, expect, it } from "vitest";
import { simulationIntents } from "@/lib/db/schema";
import { postJournal } from "@/lib/ledger/post-journal";
import { getJournal, listJournals } from "@/lib/ops/ledger";
import { type TestEnv, deliver, useTestEnv } from "./helpers/env";

/** The debrief scenario (fund, authorize, settle and release, refund), returning the refund's Transaction ID. */
async function runDebrief(e: TestEnv) {
  const increase = e.increase;
  const received = increase.receiveInboundAch(50000);
  await deliver(e, received.events);
  const accepted = increase.acceptInboundAch(received.inboundTransferId);
  await deliver(e, accepted.events);
  const auth = increase.authorize(8000);
  await deliver(e, auth.events);
  const settle = increase.settle(auth.pendingId, 6500);
  await deliver(e, settle.events);
  await deliver(e, increase.reverse(auth.pendingId).events);
  const refund = increase.refund(settle.transactionId);
  await e.db.db.insert(simulationIntents).values({
    action: "card_refund",
    params: { transaction_id: settle.transactionId },
    increaseResponseIds: { transaction_id: refund.transactionId },
  });
  await deliver(e, refund.events);
  return { settleTransactionId: settle.transactionId, refundTransactionId: refund.transactionId };
}

describe("ledger explorer", () => {
  const env = useTestEnv();

  it("lists journals newest first with customer-side amounts and filters by kind, external ID prefix, fault flag and date range", async () => {
    const e = env();
    await runDebrief(e);
    const db = e.db.db;

    const all = await listJournals(db, { businessAccountId: e.businessAccountId });
    expect(all.total).toBe(6);
    expect(all.rows.map((r) => r.kind)).toEqual([
      "card_refund",
      "hold_released",
      "card_settlement",
      "hold_changed",
      "hold_placed",
      "inbound_ach_credit",
    ]);
    // Σ cust_posted + cust_holds per journal: the settle's hold shrink (+6500) and charge (-6500) are separate journals.
    expect(all.rows.map((r) => r.customerCents)).toEqual([6500, 1500, -6500, 6500, -8000, 50000]);
    expect(all.rows[0].badges).toEqual(["refund link"]);
    expect(all.rows[0].businessAccountName).toBe("Test Co");

    const holds = await listJournals(db, { businessAccountId: e.businessAccountId, kind: "hold_placed" });
    expect(holds.rows.map((r) => r.kind)).toEqual(["hold_placed"]);

    // "_" is literal in the prefix, not a LIKE wildcard.
    const txns = await listJournals(db, { businessAccountId: "all", externalId: "sandbox_transaction_" });
    expect(txns.rows.map((r) => r.kind).sort()).toEqual(["card_refund", "card_settlement", "inbound_ach_credit"]);
    expect((await listJournals(db, { businessAccountId: "all", externalId: "sandbox_transaction" })).total).toBe(3);
    expect((await listJournals(db, { businessAccountId: "all", externalId: "sandbox%transaction" })).total).toBe(0);
    const exact = all.rows[0].externalObjectId!;
    expect((await listJournals(db, { businessAccountId: "all", externalId: exact })).rows.map((r) => r.id)).toEqual([all.rows[0].id]);

    const keys = await listJournals(db, { businessAccountId: "all", idempotencyKeyPrefix: "hold:" });
    expect(keys.total).toBe(3);

    // A fault-injected journal (as P4's faults write them), balanced like any other.
    const { journalId: faultId } = await postJournal(db, {
      businessAccountId: e.businessAccountId,
      kind: "unmapped",
      idempotencyKey: "fault:test:1",
      source: "webhook",
      effectiveAt: e.increase.now(),
      lines: [
        { account: "cust_posted", amountCents: 100 },
        { account: "suspense", amountCents: -100 },
      ],
      faultInjected: true,
    });
    const faults = await listJournals(db, { businessAccountId: e.businessAccountId, faultInjected: true });
    expect(faults.rows.map((r) => [r.id, r.badges])).toEqual([[faultId, ["fault_injected"]]]);
    expect((await listJournals(db, { businessAccountId: e.businessAccountId, faultInjected: false })).total).toBe(6);

    // Date range on effective_at, inclusive at both ends.
    const placed = holds.rows[0];
    const ranged = await listJournals(db, {
      businessAccountId: e.businessAccountId,
      effectiveFrom: new Date(placed.effectiveAt),
      effectiveTo: new Date(placed.effectiveAt),
    });
    expect(ranged.rows.map((r) => r.id)).toEqual([placed.id]);

    // Pagination: page 2 of size 2, newest first (the fault journal is now the newest).
    const paged = await listJournals(db, { businessAccountId: e.businessAccountId, pageSize: 2, page: 2 });
    expect(paged.rows.map((r) => r.id)).toEqual(all.rows.slice(1, 3).map((r) => r.id));
    expect(paged.total).toBe(7);
  });

  it("links a refund to its settlement both ways, and every journal's lines sum to 0", async () => {
    const e = env();
    const { settleTransactionId, refundTransactionId } = await runDebrief(e);
    const db = e.db.db;

    const [refundRow] = (await listJournals(db, { businessAccountId: e.businessAccountId, externalId: refundTransactionId })).rows;
    const [settleRow] = (await listJournals(db, { businessAccountId: e.businessAccountId, externalId: settleTransactionId })).rows;

    const refund = await getJournal(db, refundRow.id);
    expect(refund?.related).toMatchObject({ id: settleRow.id, kind: "card_settlement", relation: "related_journal_id" });
    expect(refund?.journal.linkMethod).toBe("simulation_intent");
    expect(refund?.event?.increaseEventId).toBe(refundRow.increaseEventId);
    expect(refund?.externalObject?.externalId).toBe(refundTransactionId);
    expect(refund?.lines.map((l) => [l.accountCode, l.amountCents])).toEqual([
      ["cust_posted", 6500],
      ["card_network", -6500],
    ]);

    const settle = await getJournal(db, settleRow.id);
    expect(settle?.pointedAtBy).toEqual([
      expect.objectContaining({ id: refundRow.id, kind: "card_refund", relation: "related_journal_id" }),
    ]);

    for (const row of (await listJournals(db, { businessAccountId: "all" })).rows) {
      const detail = await getJournal(db, row.id);
      expect(detail?.linesTotalCents, `journal ${row.id}`).toBe(0);
      expect(detail?.lines.length).toBeGreaterThanOrEqual(2);
    }

    expect(await getJournal(db, 999999)).toBeNull();
    expect(await getJournal(db, Number.NaN)).toBeNull();
  });
});
