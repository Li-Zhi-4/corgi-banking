import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { externalObjects, ledgerLines, simulationIntents } from "@/lib/db/schema";
import { balancesOf, deliver, expectBalances, journalsOf, useTestEnv } from "./helpers/env";

/**
 * T1, the debrief scenario (PLAN §B, §G). The brief: $500 available, an $80 hold, the merchant
 * settles for $65, then later reverses the settled charge.
 *
 * "Settle" is a final settlement: settle $65, then reverse the unsettled $15 (DECISIONS 14:04). The
 * spike ran the refund before the release, so this order is synthesized by the fake from the
 * fixtures (real object shapes; times move forward step by step).
 */
describe("T1: debrief scenario", () => {
  const env = useTestEnv();

  it("(500, 500) → (500, 420) → (435, 420) → (435, 435) → (435, 435) after both duplicates → (500, 500)", async () => {
    const e = env();
    const increase = e.increase;

    // Step 0: fund $500. Pending incoming while the inbound ACH is pending, then available.
    const received = increase.receiveInboundAch(50000);
    await deliver(e, received.events);
    expect(await balancesOf(e)).toEqual({ ledger: 0, available: 0, holds: 0, pendingIncoming: 50000 });
    const accepted = increase.acceptInboundAch(received.inboundTransferId);
    await deliver(e, accepted.events);
    expect(await balancesOf(e)).toEqual({ ledger: 50000, available: 50000, holds: 0, pendingIncoming: 0 });

    // Step 1: authorize $80.
    const auth = increase.authorize(8000);
    await deliver(e, auth.events);
    await expectBalances(e, 50000, 42000, "after the $80 authorization");

    // Step 2: settle $65. Increase posts −65 and shrinks the hold to −15 (SPIKE Q2)...
    const settle = increase.settle(auth.pendingId, 6500);
    expect(increase.get(auth.pendingId)).toMatchObject({ status: "pending", held_amount: -1500 });
    await deliver(e, settle.events);
    await expectBalances(e, 43500, 42000, "after the $65 settlement, $15 still held");

    // ...then the final settle's reversal of the unsettled remainder completes the hold.
    const release = increase.reverse(auth.pendingId);
    expect(increase.get(auth.pendingId)).toMatchObject({ status: "complete", held_amount: 0, amount: -1500 });
    await deliver(e, release.events);
    await expectBalances(e, 43500, 43500, "after the remainder is released");

    // Step 2a: ops replays the settlement's transaction.created (same event ID): layer 1.
    const settlementEvent = settle.events.find((ev) => ev.category === "transaction.created")!;
    const [replay] = await deliver(e, settlementEvent, "ops_replay");
    expect(replay).toMatchObject({ outcome: "duplicate_ignored", journalIds: [] });

    // Step 2b: a forged duplicate with a new event ID: layer 2.
    const [forged] = await deliver(e, increase.forge(settlementEvent), "demo_forged");
    expect(forged).toMatchObject({ outcome: "applied", journalIds: [] });
    await expectBalances(e, 43500, 43500, "after both duplicates");

    // Step 3: the merchant refunds the settled charge. Increase records no link to the original
    // (SPIKE Q3), so the drawer records one in simulation_intents.
    const refund = increase.refund(settle.transactionId);
    await e.db.db.insert(simulationIntents).values({
      action: "card_refund",
      params: { transaction_id: settle.transactionId },
      increaseResponseIds: { transaction_id: refund.transactionId },
    });
    const journalsBeforeRefund = await journalsOf(e);
    const j4 = journalsBeforeRefund[3];
    const j4LinesBefore = await e.db.db.select().from(ledgerLines).where(eq(ledgerLines.journalId, j4.id));

    await deliver(e, refund.events);
    await expectBalances(e, 50000, 50000, "after the refund");

    // The journals, in order (PLAN §B debrief table).
    const journals = await journalsOf(e);
    expect(journals.map((j) => [j.kind, j.customerCents])).toEqual([
      ["inbound_ach_credit", 50000], // J1
      ["hold_placed", -8000], // J2
      ["hold_changed", 6500], // J3: hold −80 → −15
      ["card_settlement", -6500], // J4
      ["hold_released", 1500], // J5
      ["card_refund", 6500], // J6
    ]);
    const [j1, j2, j3, , j5, j6] = journals;

    expect(j1.key).toBe(`txn:${accepted.transactionId}`);
    expect(j2.key).toBe(`hold:${auth.pendingId}:1`);
    expect(j3.key).toBe(`hold:${auth.pendingId}:2`);
    expect(j4.key).toBe(`txn:${settle.transactionId}`);
    expect(j5).toMatchObject({ key: `hold:${auth.pendingId}:3`, relatedJournalId: j2.id });

    // The refund links to J4, through our simulation_intents row; J4 itself is untouched.
    expect(j6).toMatchObject({ key: `txn:${refund.transactionId}`, relatedJournalId: j4.id, linkMethod: "simulation_intent" });
    expect(journals[3]).toEqual(j4);
    expect(await e.db.db.select().from(ledgerLines).where(eq(ledgerLines.journalId, j4.id))).toEqual(j4LinesBefore);

    // effective_at is Increase's time, and the synthesized order moves forward.
    const times = journals.map((j) => j.effectiveAt.getTime());
    expect([...times].sort((a, b) => a - b)).toEqual(times);
    expect(j4.effectiveAt.toISOString()).toBe(new Date(increase.get(settle.transactionId).created_at).toISOString());
    expect(j5.effectiveAt.toISOString()).toBe(new Date(increase.get(auth.pendingId).completed_at).toISOString());

    // The hold's mirror converged to Increase's final state.
    const [mirror] = await e.db.db.select().from(externalObjects).where(eq(externalObjects.externalId, auth.pendingId));
    expect(mirror).toMatchObject({ status: "complete", heldAmountCents: 0, amountCents: -1500 });
  });
});
