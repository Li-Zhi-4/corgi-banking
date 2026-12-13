import { describe, expect, it } from "vitest";
import { simulationIntents } from "@/lib/db/schema";
import { getBalances } from "@/lib/ledger/balances";
import { type Breakdown, getBreakdown } from "@/lib/ledger/breakdown";
import { checkInvariants } from "@/lib/ledger/invariants";
import { getSystemAccountBalances } from "@/lib/ops/system-balances";
import { type TestEnv, deliver, useTestEnv } from "./helpers/env";

/**
 * Ops balances (P2) over the debrief scenario: fund $500, authorize $80, settle $65 and release the
 * unsettled $15, then the merchant refunds. Each step's "after" moment is the fake's clock once that
 * step is delivered, since effective_at is Increase's time.
 */
async function runDebrief(e: TestEnv) {
  const increase = e.increase;
  const received = increase.receiveInboundAch(50000);
  await deliver(e, received.events);
  const accepted = increase.acceptInboundAch(received.inboundTransferId);
  await deliver(e, accepted.events);
  const afterFund = new Date(increase.now());

  const auth = increase.authorize(8000);
  await deliver(e, auth.events);
  const afterAuth = new Date(increase.now());

  const settle = increase.settle(auth.pendingId, 6500);
  await deliver(e, settle.events);
  const afterSettleOnly = new Date(increase.now());
  const release = increase.reverse(auth.pendingId);
  await deliver(e, release.events);
  const afterSettle = new Date(increase.now());

  const refund = increase.refund(settle.transactionId);
  await e.db.db.insert(simulationIntents).values({
    action: "card_refund",
    params: { transaction_id: settle.transactionId },
    increaseResponseIds: { transaction_id: refund.transactionId },
  });
  await deliver(e, refund.events);
  const afterRefund = new Date(increase.now());

  return { afterFund, afterAuth, afterSettleOnly, afterSettle, afterRefund, settleTransactionId: settle.transactionId };
}

/** recorded_at is the wall clock, so it's left out of the snapshot; everything else is deterministic. */
function stable(b: Breakdown) {
  if (b.figure === "pending-incoming") return b;
  return {
    ...b,
    lines: b.lines.map((l) => {
      const rest: Partial<typeof l> = { ...l };
      delete rest.recordedAt;
      return rest;
    }),
  };
}

describe("getBreakdown, owner output unchanged", () => {
  const env = useTestEnv();

  it("returns the same available breakdown as before asOf existed", async () => {
    const e = env();
    await runDebrief(e);
    const b = await getBreakdown(e.db.db, e.businessAccountId, "available");
    expect(stable(b)).toMatchInlineSnapshot(`
      {
        "balances": {
          "availableCents": 50000,
          "holdsCents": 0,
          "ledgerCents": 50000,
          "pendingIncomingCents": 0,
        },
        "figure": "available",
        "figureCents": 50000,
        "lines": [
          {
            "account": "cust_posted",
            "amountCents": 50000,
            "description": "ACME PAYROLL",
            "effectiveAt": "2026-12-12T18:41:53.000Z",
            "eventCategory": "inbound_ach_transfer.updated",
            "idempotencyKey": "txn:sandbox_transaction_fake0003",
            "increaseEventId": "sandbox_event_fake0004",
            "increaseObjectId": "sandbox_transaction_fake0003",
            "increaseObjectType": "transaction",
            "journalId": 1,
            "kind": "inbound_ach_credit",
            "lastInStep": true,
            "lineId": 1,
            "relatedJournalId": null,
            "runningCents": 50000,
            "source": "webhook",
            "step": 1,
          },
          {
            "account": "cust_holds",
            "amountCents": -8000,
            "description": "BLUE BOTTLE COFFEE",
            "effectiveAt": "2026-12-12T18:41:54.000Z",
            "eventCategory": "card_payment.created",
            "idempotencyKey": "hold:sandbox_pending_transaction_fake0006:1",
            "increaseEventId": "sandbox_event_fake0009",
            "increaseObjectId": "sandbox_pending_transaction_fake0006",
            "increaseObjectType": "pending_transaction",
            "journalId": 2,
            "kind": "hold_placed",
            "lastInStep": true,
            "lineId": 3,
            "relatedJournalId": null,
            "runningCents": 42000,
            "source": "webhook",
            "step": 2,
          },
          {
            "account": "cust_holds",
            "amountCents": 6500,
            "description": "BLUE BOTTLE COFFEE",
            "effectiveAt": "2026-12-12T18:41:55.000Z",
            "eventCategory": "card_payment.updated",
            "idempotencyKey": "hold:sandbox_pending_transaction_fake0006:2",
            "increaseEventId": "sandbox_event_fake0013",
            "increaseObjectId": "sandbox_pending_transaction_fake0006",
            "increaseObjectType": "pending_transaction",
            "journalId": 3,
            "kind": "hold_changed",
            "lastInStep": false,
            "lineId": 5,
            "relatedJournalId": null,
            "runningCents": 42000,
            "source": "webhook",
            "step": 3,
          },
          {
            "account": "cust_posted",
            "amountCents": -6500,
            "description": "BLUE BOTTLE COFFEE",
            "effectiveAt": "2026-12-12T18:41:55.000Z",
            "eventCategory": "card_payment.updated",
            "idempotencyKey": "txn:sandbox_transaction_fake0011",
            "increaseEventId": "sandbox_event_fake0013",
            "increaseObjectId": "sandbox_transaction_fake0011",
            "increaseObjectType": "transaction",
            "journalId": 4,
            "kind": "card_settlement",
            "lastInStep": true,
            "lineId": 7,
            "relatedJournalId": null,
            "runningCents": 42000,
            "source": "webhook",
            "step": 3,
          },
          {
            "account": "cust_holds",
            "amountCents": 1500,
            "description": "BLUE BOTTLE COFFEE",
            "effectiveAt": "2026-12-12T18:41:56.000Z",
            "eventCategory": "card_payment.updated",
            "idempotencyKey": "hold:sandbox_pending_transaction_fake0006:3",
            "increaseEventId": "sandbox_event_fake0016",
            "increaseObjectId": "sandbox_pending_transaction_fake0006",
            "increaseObjectType": "pending_transaction",
            "journalId": 5,
            "kind": "hold_released",
            "lastInStep": true,
            "lineId": 9,
            "relatedJournalId": 2,
            "runningCents": 43500,
            "source": "webhook",
            "step": 4,
          },
          {
            "account": "cust_posted",
            "amountCents": 6500,
            "description": "BLUE BOTTLE COFFEE",
            "effectiveAt": "2026-12-12T18:41:57.000Z",
            "eventCategory": "card_payment.created",
            "idempotencyKey": "txn:sandbox_transaction_fake0019",
            "increaseEventId": "sandbox_event_fake0021",
            "increaseObjectId": "sandbox_transaction_fake0019",
            "increaseObjectType": "transaction",
            "journalId": 6,
            "kind": "card_refund",
            "lastInStep": true,
            "lineId": 11,
            "relatedJournalId": 4,
            "runningCents": 50000,
            "source": "webhook",
            "step": 5,
          },
        ],
        "matches": true,
        "totalCents": 50000,
      }
    `);
  });
});

describe("ops balances as of a time", () => {
  const env = useTestEnv();

  it("ends the available breakdown at 420 right after the authorization and at 435 after the final settle", async () => {
    const e = env();
    const t = await runDebrief(e);

    const afterAuth = await getBreakdown(e.db.db, e.businessAccountId, "available", { asOf: t.afterAuth });
    expect(afterAuth.figure === "available" && afterAuth.lines.map((l) => l.kind)).toEqual(["inbound_ach_credit", "hold_placed"]);
    expect({ total: afterAuth.totalCents, figure: afterAuth.figureCents, matches: afterAuth.matches }).toEqual({
      total: 42000,
      figure: 42000,
      matches: true,
    });

    const afterSettle = await getBreakdown(e.db.db, e.businessAccountId, "available", { asOf: t.afterSettle });
    expect({ total: afterSettle.totalCents, figure: afterSettle.figureCents, matches: afterSettle.matches }).toEqual({
      total: 43500,
      figure: 43500,
      matches: true,
    });
    const ledger = await getBreakdown(e.db.db, e.businessAccountId, "ledger", { asOf: t.afterSettle });
    expect(ledger.totalCents).toBe(43500);
  });

  it("shows where the money went: card_network +6500 after the settlement, 0 after the refund, Σ 0 at every step", async () => {
    const e = env();
    const t = await runDebrief(e);
    const at = async (asOf?: Date) => {
      const rows = await getSystemAccountBalances(e.db.db, e.businessAccountId, asOf ? { asOf } : undefined);
      return Object.fromEntries(rows.map((r) => [r.code, r.cents]));
    };

    const codes = (await getSystemAccountBalances(e.db.db, e.businessAccountId)).map((r) => r.code);
    expect(codes).toEqual(["cust_posted", "cust_holds", "hold_contra", "card_network", "ach_network", "adjustments", "suspense"]);

    const steps = [new Date("2000-01-01T00:00:00Z"), t.afterFund, t.afterAuth, t.afterSettleOnly, t.afterSettle, t.afterRefund];
    for (const asOf of steps) {
      const balances = await at(asOf);
      expect(Object.values(balances).reduce((a, b) => a + b, 0), `Σ at ${asOf.toISOString()}`).toBe(0);
      const owner = await getBalances(e.db.db, e.businessAccountId, { asOf });
      expect(balances.cust_posted).toBe(owner.ledgerCents);
      expect(balances.cust_holds).toBe(owner.holdsCents);
    }
    expect((await at(t.afterSettle)).card_network).toBe(6500);
    expect((await at(t.afterRefund)).card_network).toBe(0);
    expect(await at()).toEqual(await at(t.afterRefund));
  });

  it("checkInvariants is ok after the scenario", async () => {
    const e = env();
    await runDebrief(e);
    expect(await checkInvariants(e.db.db)).toEqual({ totalCents: 0, unbalancedJournalIds: [], positiveHoldAccounts: [], ok: true });
  });
});
