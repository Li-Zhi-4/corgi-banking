import { describe, expect, it } from "vitest";
import { getBalances } from "@/lib/ledger/balances";
import { simulationIntents } from "@/lib/db/schema";
import { type TestEnv, deliver, useTestEnv } from "./helpers/env";

/**
 * getBalances(…, { asOf }) replays the debrief scenario (T1) through history (PLAN §D3: lines count
 * when their journal's effective_at ≤ asOf). effective_at is Increase's time, which the fake's clock
 * sets, so each step's "after" moment is the fake's clock once that step is delivered: every later
 * step advances the clock before creating anything.
 */
describe("getBalances as of a time", () => {
  const env = useTestEnv();

  const at = async (e: TestEnv, asOf?: Date) => {
    const b = await getBalances(e.db.db, e.businessAccountId, asOf ? { asOf } : undefined);
    return { ledger: b.ledgerCents, available: b.availableCents };
  };

  it("returns each debrief step's ledger and available: 500/500, 500/420, 435/435, 500/500", async () => {
    const e = env();
    const increase = e.increase;
    const beforeAnything = new Date(increase.now());

    // Step 0: fund $500.
    const received = increase.receiveInboundAch(50000);
    await deliver(e, received.events);
    const accepted = increase.acceptInboundAch(received.inboundTransferId);
    await deliver(e, accepted.events);
    const afterFund = new Date(increase.now());

    // Step 1: authorize $80.
    const auth = increase.authorize(8000);
    await deliver(e, auth.events);
    const afterAuth = new Date(increase.now());

    // Step 2: final settlement of $65: settle, then release the unsettled $15.
    const settle = increase.settle(auth.pendingId, 6500);
    await deliver(e, settle.events);
    const afterSettleOnly = new Date(increase.now());
    const release = increase.reverse(auth.pendingId);
    await deliver(e, release.events);
    const afterSettle = new Date(increase.now());

    // Step 3: the merchant refunds the settled charge (linked through simulation_intents, as the drawer does).
    const refund = increase.refund(settle.transactionId);
    await e.db.db.insert(simulationIntents).values({
      action: "card_refund",
      params: { transaction_id: settle.transactionId },
      increaseResponseIds: { transaction_id: refund.transactionId },
    });
    await deliver(e, refund.events);
    const afterRefund = new Date(increase.now());

    expect(await at(e, beforeAnything)).toEqual({ ledger: 0, available: 0 });
    expect(await at(e, afterFund)).toEqual({ ledger: 50000, available: 50000 });
    expect(await at(e, afterAuth)).toEqual({ ledger: 50000, available: 42000 });
    expect(await at(e, afterSettleOnly)).toEqual({ ledger: 43500, available: 42000 });
    expect(await at(e, afterSettle)).toEqual({ ledger: 43500, available: 43500 });
    expect(await at(e, afterRefund)).toEqual({ ledger: 50000, available: 50000 });

    // Without asOf: now, which is the latest step. The bound is inclusive (effective_at ≤ asOf).
    expect(await at(e)).toEqual(await at(e, afterRefund));
    expect(await getBalances(e.db.db, e.businessAccountId)).toEqual(await getBalances(e.db.db, e.businessAccountId, {}));
  });

  it("counts a journal effective exactly at asOf, and not one a millisecond later", async () => {
    const e = env();
    const received = e.increase.receiveInboundAch(50000);
    await deliver(e, received.events);
    const accepted = e.increase.acceptInboundAch(received.inboundTransferId);
    await deliver(e, accepted.events);
    const postedAt = new Date(e.increase.get(accepted.transactionId).created_at);

    expect(await at(e, postedAt)).toEqual({ ledger: 50000, available: 50000 });
    expect(await at(e, new Date(postedAt.getTime() - 1))).toEqual({ ledger: 0, available: 0 });
  });

  it("keeps pending incoming as of now: the mirror has no history", async () => {
    const e = env();
    const received = e.increase.receiveInboundAch(50000);
    await deliver(e, received.events);
    const longAgo = new Date("2000-01-01T00:00:00Z");
    const past = await getBalances(e.db.db, e.businessAccountId, { asOf: longAgo });
    expect(past).toEqual({ ledgerCents: 0, holdsCents: 0, availableCents: 0, pendingIncomingCents: 50000 });
  });
});
