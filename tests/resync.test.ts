import { describe, expect, it } from "vitest";
import { armDropNextInboundAch, armSettlementOffset, getFaultState } from "@/lib/faults/state";
import { resyncObject } from "@/lib/increase/ingest";
import { getHoldState } from "@/lib/ledger/balances";
import {
  deliveryOutcomes,
  eventStatus,
  fakeBankBalances,
  journalByKey,
  journalCount,
  seedOpsProfile,
} from "./helpers/fake-faults";
import { type TestEnv, balancesOf, deliver, expectBalances, journalsOf, useTestEnv } from "./helpers/env";

async function lostCredit(e: TestEnv, amount = 20000) {
  const actor = await seedOpsProfile(e);
  await deliver(e, e.increase.fund(50000).events);
  await armDropNextInboundAch(e.db.db, actor);
  const lost = e.increase.fund(amount);
  await deliver(e, lost.events);
  return lost;
}

describe("resyncObject", () => {
  const env = useTestEnv();

  it("heals a lost-webhooks drop: posts the credit once, from re-sync, and clears the drop", async () => {
    const e = env();
    const lost = await lostCredit(e);
    await expectBalances(e, 50000, 50000);

    const result = await resyncObject(e.deps, { objectType: "transaction", externalId: lost.transactionId });
    expect(result).toMatchObject({ unitType: "inbound_ach_transfer", unitId: lost.inboundTransferId });
    expect(result.journalIds).toHaveLength(1);
    expect(await journalByKey(e, `txn:${lost.transactionId}`)).toMatchObject({
      id: result.journalIds[0],
      source: "resync",
      increaseEventId: null,
      postedCents: 20000,
      faultInjected: false,
    });
    expect((await getFaultState(e.db.db)).droppedUnits).toEqual([]);
    const bank = fakeBankBalances(e.increase);
    await expectBalances(e, bank.current, bank.available);

    // Idempotent.
    expect((await resyncObject(e.deps, { objectType: "transaction", externalId: lost.transactionId })).journalIds).toEqual([]);
    expect((await resyncObject(e.deps, { objectType: "inbound_ach_transfer", externalId: lost.inboundTransferId })).journalIds).toEqual([]);
    await expectBalances(e, 70000, 70000);
  });

  it("after the heal, a replay of an old dropped event applies and posts nothing new", async () => {
    const e = env();
    const lost = await lostCredit(e);
    await resyncObject(e.deps, { objectType: "inbound_ach_transfer", externalId: lost.inboundTransferId });
    const journals = await journalCount(e);

    const txnEvent = lost.events.find((ev) => ev.category === "transaction.created")!;
    const [replayed] = await deliver(e, txnEvent, "ops_replay");
    expect(replayed).toMatchObject({ outcome: "applied", journalIds: [] });
    expect(replayed.droppedByDemo).toBeUndefined();
    expect(await eventStatus(e, txnEvent.id)).toEqual({ status: "applied", lastError: null });
    expect((await deliveryOutcomes(e, [txnEvent.id])).map((d) => d.outcome)).toEqual(["dropped_by_demo", "applied"]);
    expect(await journalCount(e)).toBe(journals);
    // Once applied, it's an ordinary duplicate.
    const [again] = await deliver(e, txnEvent, "ops_replay");
    expect(again.outcome).toBe("duplicate_ignored");
    await expectBalances(e, 70000, 70000);
  });

  it("can't fix the settlement offset: the money movement is already posted", async () => {
    const e = env();
    const actor = await seedOpsProfile(e);
    await deliver(e, e.increase.fund(50000).events);
    await armSettlementOffset(e.db.db, actor, 900);
    const auth = e.increase.authorize(8000);
    const settle = e.increase.settle(auth.pendingId, 6500);
    await deliver(e, [...auth.events, ...settle.events, ...e.increase.reverse(auth.pendingId).events]);
    const before = await journalCount(e);

    const result = await resyncObject(e.deps, { objectType: "transaction", externalId: settle.transactionId });
    expect(result).toMatchObject({ unitType: "card_payment", journalIds: [] });
    expect(await journalCount(e)).toBe(before);
    expect(await journalByKey(e, `txn:${settle.transactionId}`)).toMatchObject({ postedCents: -5600, faultInjected: true });
    await expectBalances(e, 44400, 44400);
  });

  it("places a hold it never saw, as if its events had arrived, and releases one that has completed", async () => {
    const e = env();
    await deliver(e, e.increase.fund(50000).events);
    const auth = e.increase.authorize(8000); // no events delivered

    const placed = await resyncObject(e.deps, { objectType: "pending_transaction", externalId: auth.pendingId });
    expect(placed).toMatchObject({ unitType: "card_payment", unitId: auth.cardPaymentId });
    expect(placed.journalIds).toHaveLength(1);
    expect((await getHoldState(e.db.db, auth.pendingId)).holdCents).toBe(-8000);
    const hold = (await journalsOf(e)).find((j) => j.kind === "hold_placed")!;
    expect(hold).toMatchObject({ source: "resync", increaseEventId: null, customerCents: -8000 });
    expect(hold.effectiveAt.toISOString()).toBe(new Date(e.increase.get(auth.pendingId).created_at).toISOString());
    await expectBalances(e, 50000, 42000);

    // Settled for less and the rest released, all unseen: a re-sync of the purchase converges it all.
    const settle = e.increase.settle(auth.pendingId, 6500);
    e.increase.reverse(auth.pendingId);
    const caught = await resyncObject(e.deps, { objectType: "card_payment", externalId: auth.cardPaymentId });
    expect(caught.journalIds).toHaveLength(2);
    expect(await journalByKey(e, `txn:${settle.transactionId}`)).toMatchObject({ postedCents: -6500, source: "resync" });
    expect((await getHoldState(e.db.db, auth.pendingId)).holdCents).toBe(0);
    await expectBalances(e, 43500, 43500);

    // A hold that completed before we ever saw it: placed and released as a pair (PLAN E3).
    const quick = e.increase.authorize(3000);
    e.increase.reverse(quick.pendingId);
    const pair = await resyncObject(e.deps, { objectType: "pending_transaction", externalId: quick.pendingId });
    expect(pair.journalIds).toHaveLength(2);
    expect((await getHoldState(e.db.db, quick.pendingId)).holdCents).toBe(0);
    const bank = fakeBankBalances(e.increase);
    await expectBalances(e, bank.current, bank.available);
  });

  it("while the offset is armed, posts a settlement at its true amount and leaves the offset armed", async () => {
    const e = env();
    const actor = await seedOpsProfile(e);
    await deliver(e, e.increase.fund(50000).events);
    await armSettlementOffset(e.db.db, actor, 900);
    const auth = e.increase.authorize(8000);
    const settle = e.increase.settle(auth.pendingId, 8000); // nothing delivered

    await resyncObject(e.deps, { objectType: "transaction", externalId: settle.transactionId });
    expect(await journalByKey(e, `txn:${settle.transactionId}`)).toMatchObject({ postedCents: -8000, faultInjected: false });
    expect((await getFaultState(e.db.db)).settlementOffsetCents).toBe(900);
    await expectBalances(e, 42000, 42000);
    // The events arriving later post nothing.
    const late = await deliver(e, [...auth.events, ...settle.events]);
    expect(late.flatMap((r) => r.journalIds)).toEqual([]);
    expect((await getFaultState(e.db.db)).settlementOffsetCents).toBe(900);
  });

  it("refuses an object on an account that isn't ours", async () => {
    const e = env();
    e.increase.accountId = "sandbox_account_someone_else";
    const other = e.increase.fund(1000);
    await expect(resyncObject(e.deps, { objectType: "transaction", externalId: other.transactionId })).rejects.toThrow(/not one of ours/);
    expect(await journalCount(e)).toBe(0);
    const b = await balancesOf(e);
    expect(b.ledger).toBe(0);
  });
});
