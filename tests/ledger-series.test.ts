import { describe, expect, it } from "vitest";
import { simulationIntents } from "@/lib/db/schema";
import { getBalances } from "@/lib/ledger/balances";
import { getLedgerBalanceSeries } from "@/lib/ledger/series";
import { deliver, useTestEnv } from "./helpers/env";

/**
 * The Overview graph's series: one point per change in the ledger balance. Over the debrief
 * scenario that is fund +500 → settle −65 → refund +65; the authorization and the hold release only
 * touch holds, so they add no point.
 */
describe("getLedgerBalanceSeries", () => {
  const env = useTestEnv();

  it("is empty before any money posts", async () => {
    const e = env();
    expect(await getLedgerBalanceSeries(e.db.db, e.businessAccountId)).toEqual([]);
  });

  it("steps 500 → 435 → 500 over the debrief scenario and ends at the ledger balance", async () => {
    const e = env();
    const increase = e.increase;

    const received = increase.receiveInboundAch(50000);
    await deliver(e, received.events);
    await deliver(e, increase.acceptInboundAch(received.inboundTransferId).events);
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

    const series = await getLedgerBalanceSeries(e.db.db, e.businessAccountId);
    expect(series.map((p) => p.balanceCents)).toEqual([50000, 43500, 50000]);
    const times = series.map((p) => Date.parse(p.at));
    expect([...times].sort((a, b) => a - b)).toEqual(times);
    const { ledgerCents } = await getBalances(e.db.db, e.businessAccountId);
    expect(series.at(-1)?.balanceCents).toBe(ledgerCents);
  });
});
