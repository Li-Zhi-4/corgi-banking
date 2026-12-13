import { describe, expect, it } from "vitest";
import { getCardTimelines } from "@/lib/activity/card-timeline";
import { getHistory } from "@/lib/activity/history";
import { getIncomingFunds } from "@/lib/activity/incoming";
import { simulationIntents } from "@/lib/db/schema";
import { getBalances } from "@/lib/ledger/balances";
import { FIGURES, getBreakdown } from "@/lib/ledger/breakdown";
import { type TestEnv, deliver, useTestEnv } from "./helpers/env";

/**
 * The owner pages' server-side queries (B3): history rows, the card timeline, incoming funds and the
 * "How was this calculated?" breakdown, all over the brief's scenario run through the fake Increase.
 */

/** Fund $500, authorize $80, settle $65 with the remainder released, refund $65 (owner flow 3–6). */
async function runScenario(e: TestEnv, options: { stopAfter?: "auth" | "settle" } = {}) {
  const { increase } = e;
  const funded = increase.fund(50000);
  await deliver(e, funded.events);
  const auth = increase.authorize(8000, "BLUE BOTTLE COFFEE");
  await deliver(e, auth.events);
  if (options.stopAfter === "auth") return { funded, auth };
  // The drawer's final settle ingests the settlement before releasing the remainder.
  const settle = increase.settle(auth.pendingId, 6500);
  await deliver(e, settle.events);
  await deliver(e, increase.reverse(auth.pendingId).events);
  if (options.stopAfter === "settle") return { funded, auth, settle };
  const refund = increase.refund(settle.transactionId);
  await e.db.db.insert(simulationIntents).values({
    action: "card_refund",
    params: { transaction_id: settle.transactionId },
    increaseResponseIds: { transaction_id: refund.transactionId },
  });
  await deliver(e, refund.events);
  return { funded, auth, settle, refund };
}

describe("history", () => {
  const env = useTestEnv();

  it("shows a pending inbound ACH as Incoming, with no ledger effect, then Posted once accepted", async () => {
    const e = env();
    const received = e.increase.receiveInboundAch(50000, "ACME PAYROLL");
    await deliver(e, received.events);
    let [row] = await getHistory(e.db.db, e.businessAccountId);
    expect(row).toMatchObject({
      key: `inbound:${received.inboundTransferId}`,
      status: "Incoming",
      postedCents: 0,
      notInLedgerCents: 50000,
      description: "ACME PAYROLL",
    });
    expect(row.expectedAt).not.toBeNull();

    await deliver(e, e.increase.acceptInboundAch(received.inboundTransferId).events);
    const rows = await getHistory(e.db.db, e.businessAccountId);
    expect(rows).toHaveLength(1);
    [row] = rows;
    expect(row).toMatchObject({ key: `inbound:${received.inboundTransferId}`, status: "Posted", postedCents: 50000, notInLedgerCents: null });
  });

  it("step 4: the authorization is one Hold row of −$80 with its expiry", async () => {
    const e = env();
    const { auth } = await runScenario(e, { stopAfter: "auth" });
    const [card] = await getHistory(e.db.db, e.businessAccountId);
    expect(card).toMatchObject({
      key: `card:${auth.cardPaymentId}`,
      kind: "card",
      description: "BLUE BOTTLE COFFEE",
      status: "Hold",
      chips: ["Hold"],
      postedCents: 0,
      heldCents: -8000,
      holdPlacedCents: -8000,
    });
    expect(card.holdExpiresAt).toBe("2026-12-17T23:59:59.000Z");
  });

  it("step 5: the same row becomes Posted −$65 with the $80 hold released", async () => {
    const e = env();
    const { auth, settle } = await runScenario(e, { stopAfter: "settle" });
    if (!settle) throw new Error("no settlement");
    const rows = await getHistory(e.db.db, e.businessAccountId);
    expect(rows).toHaveLength(2);
    const card = rows.find((r) => r.key === `card:${auth.cardPaymentId}`)!;
    expect(card).toMatchObject({ status: "Posted", chips: ["Posted"], postedCents: -6500, heldCents: 0, holdPlacedCents: -8000 });
    expect(card.holdExpiresAt).toBeNull();
    expect(card.increaseObjectIds.sort()).toEqual([auth.pendingId, settle.transactionId].sort());
  });

  it("a partial settlement still holding the remainder shows Posted and Hold", async () => {
    const e = env();
    const { auth } = await runScenario(e, { stopAfter: "auth" });
    await deliver(e, e.increase.settle(auth.pendingId, 6500).events);
    const card = (await getHistory(e.db.db, e.businessAccountId)).find((r) => r.kind === "card")!;
    expect(card).toMatchObject({ status: "Posted", chips: ["Posted", "Hold"], postedCents: -6500, heldCents: -1500 });
  });

  it("step 6: the refund is a new +$65 row linked to the original, which stays −$65 and is marked Refunded", async () => {
    const e = env();
    const { auth, refund } = await runScenario(e);
    if (!refund) throw new Error("no refund");
    const rows = await getHistory(e.db.db, e.businessAccountId);
    expect(rows.map((r) => [r.key.split(":")[0], r.status, r.postedCents])).toEqual([
      ["refund", "Posted", 6500],
      ["card", "Posted", -6500],
      ["inbound", "Posted", 50000],
    ]);
    const [refundRow, card] = rows;
    expect(refundRow).toMatchObject({
      key: `refund:${refund.transactionId}`,
      kind: "refund",
      refundOf: { key: `card:${auth.cardPaymentId}`, description: "BLUE BOTTLE COFFEE" },
    });
    expect(card).toMatchObject({ chips: ["Posted", "Refunded"], refundedCents: 6500, refundedBy: [refundRow.key] });
  });

  it("a reversed authorization is Released, and a declined one is greyed with no balance effect", async () => {
    const e = env();
    await deliver(e, e.increase.fund(50000).events);
    const reversed = e.increase.authorize(4000, "REVERSED MERCHANT");
    await deliver(e, reversed.events);
    await deliver(e, e.increase.reverse(reversed.pendingId).events);

    const declined = {
      type: "declined_transaction",
      id: "sandbox_declined_transaction_fake",
      account_id: e.increase.accountId,
      amount: -90000,
      created_at: e.increase.advance(),
      description: "TOO MUCH COFFEE",
      route_id: null,
      route_type: "card",
      source: { category: "card_decline", card_decline: { reason: "insufficient_funds", card_payment_id: "sandbox_card_payment_declined" } },
    };
    e.increase.storeObject(declined);
    await deliver(e, e.increase.emitOther("declined_transaction.created", "declined_transaction", declined.id));

    const rows = await getHistory(e.db.db, e.businessAccountId);
    const released = rows.find((r) => r.key === `card:${reversed.cardPaymentId}`)!;
    expect(released).toMatchObject({ status: "Released", chips: ["Released"], postedCents: 0, heldCents: 0, holdPlacedCents: -4000 });
    const greyed = rows.find((r) => r.kind === "declined")!;
    expect(greyed).toMatchObject({
      status: "Declined",
      greyed: true,
      postedCents: 0,
      notInLedgerCents: -90000,
      description: "TOO MUCH COFFEE",
    });
    expect(await getBalances(e.db.db, e.businessAccountId)).toMatchObject({ ledgerCents: 50000, availableCents: 50000 });
  });
});

describe("card timeline", () => {
  const env = useTestEnv();

  it("Authorized $80 → Settled $65 (hold to $15) → $15 hold released → Refunded $65", async () => {
    const e = env();
    const { auth, settle, refund } = await runScenario(e);
    if (!settle || !refund) throw new Error("scenario incomplete");
    const [timeline] = await getCardTimelines(e.db.db, e.businessAccountId);
    expect(timeline).toMatchObject({ key: `card:${auth.cardPaymentId}`, description: "BLUE BOTTLE COFFEE", endedBy: "reversal" });
    expect(timeline.steps.map((s) => [s.kind, s.postedCents, s.holdCents, s.holdAfterCents])).toEqual([
      ["authorized", 0, -8000, -8000],
      ["settled", -6500, 0, null],
      ["hold_released", 0, 1500, 0],
      ["refunded", 6500, 0, null],
    ]);
    expect(timeline.steps[1].holdChange).toMatchObject({ holdCents: 6500, holdAfterCents: -1500 });
    expect(timeline.steps[1].increaseObjectId).toBe(settle.transactionId);
    expect(timeline.steps[3].increaseObjectId).toBe(refund.transactionId);
  });

  it("keeps the release as its own step when the settlement's hold change wasn't seen separately", async () => {
    const e = env();
    const { auth } = await runScenario(e, { stopAfter: "auth" });
    // Both calls happen before ingestion: the hold converges straight from −80 to 0.
    const settle = e.increase.settle(auth.pendingId, 6500);
    const release = e.increase.reverse(auth.pendingId);
    await deliver(e, [...settle.events, ...release.events]);
    const [timeline] = await getCardTimelines(e.db.db, e.businessAccountId);
    expect(timeline.steps.map((s) => [s.kind, s.postedCents, s.holdCents])).toEqual([
      ["authorized", 0, -8000],
      ["settled", -6500, 0],
      ["hold_released", 0, 8000], // the whole $80 at the reversal's time: too big to be the settlement's
    ]);
    expect(timeline.steps.every((s) => s.holdChange === null)).toBe(true);
  });

  it("an expired authorization says so and shows no expiry once released", async () => {
    const e = env();
    await deliver(e, e.increase.fund(50000).events);
    const auth = e.increase.authorize(3000, "EXPIRY MERCHANT");
    await deliver(e, auth.events);
    let [timeline] = await getCardTimelines(e.db.db, e.businessAccountId);
    expect(timeline.holdExpiresAt).not.toBeNull();
    await deliver(e, e.increase.expire(auth.pendingId).events);
    [timeline] = await getCardTimelines(e.db.db, e.businessAccountId);
    expect(timeline).toMatchObject({ endedBy: "expiration", holdExpiresAt: null });
    expect(timeline.steps.map((s) => s.kind)).toEqual(["authorized", "hold_released"]);
  });
});

describe("incoming funds", () => {
  const env = useTestEnv();

  it("Pending with the expected time, then Available with the ledger amount and acceptance time", async () => {
    const e = env();
    const received = e.increase.receiveInboundAch(50000, "ACME PAYROLL");
    await deliver(e, received.events);
    let [row] = await getIncomingFunds(e.db.db, e.businessAccountId);
    expect(row).toMatchObject({ status: "pending", amountCents: 50000, postedCents: null, sender: "ACME PAYROLL", acceptedAt: null });
    expect(row.expectedAt).toBe(e.increase.get(received.inboundTransferId).automatically_resolves_at.replace("Z", ".000Z"));

    const accepted = e.increase.acceptInboundAch(received.inboundTransferId);
    await deliver(e, accepted.events);
    [row] = await getIncomingFunds(e.db.db, e.businessAccountId);
    expect(row).toMatchObject({ status: "available", postedCents: 50000, transactionId: accepted.transactionId });
    expect(row.acceptedAt).toBe(new Date(e.increase.get(received.inboundTransferId).acceptance.accepted_at).toISOString());
  });
});

describe("balance breakdown (How was this calculated?)", () => {
  const env = useTestEnv();

  it("at $435: the lines behind available, with the total after each event ending at the figure", async () => {
    const e = env();
    const { funded, auth, settle } = await runScenario(e, { stopAfter: "settle" });
    if (!settle) throw new Error("no settlement");
    const breakdown = await getBreakdown(e.db.db, e.businessAccountId, "available");
    if (breakdown.figure === "pending-incoming") throw new Error("wrong figure");
    // The settlement's hold change and charge are one event's step: $420 → $420, never through $485.
    expect(breakdown.lines.map((l) => [l.kind, l.account, l.amountCents, l.runningCents, l.step, l.lastInStep])).toEqual([
      ["inbound_ach_credit", "cust_posted", 50000, 50000, 1, true],
      ["hold_placed", "cust_holds", -8000, 42000, 2, true],
      ["hold_changed", "cust_holds", 6500, 42000, 3, false],
      ["card_settlement", "cust_posted", -6500, 42000, 3, true],
      ["hold_released", "cust_holds", 1500, 43500, 4, true],
    ]);
    expect(breakdown).toMatchObject({ totalCents: 43500, figureCents: 43500, matches: true });

    const [credit, placed, , settlement] = breakdown.lines;
    // Whichever event of a unit arrives first converges it. The transfer was already accepted when its
    // first event was delivered, so that event posted the credit; the authorization's card payment
    // event placed the hold.
    expect(credit).toMatchObject({ increaseObjectType: "transaction", increaseObjectId: funded.transactionId, eventCategory: "inbound_ach_transfer.created" });
    expect(placed).toMatchObject({ increaseObjectId: auth.pendingId, eventCategory: "card_payment.created" });
    expect(settlement.increaseObjectId).toBe(settle.transactionId);
    expect(settlement.increaseEventId).toMatch(/^sandbox_event_/);
    for (const line of breakdown.lines) {
      expect(Date.parse(line.recordedAt)).toBeGreaterThan(Date.parse(line.effectiveAt));
    }
  });

  it("every figure's running total ends at the figure getBalances reports, at each step", async () => {
    const e = env();
    const check = async () => {
      for (const figure of FIGURES) {
        const b = await getBreakdown(e.db.db, e.businessAccountId, figure);
        expect(b.matches, figure).toBe(true);
      }
    };
    const received = e.increase.receiveInboundAch(50000);
    await deliver(e, received.events);
    await check();
    const pending = await getBreakdown(e.db.db, e.businessAccountId, "pending-incoming");
    expect(pending.figure === "pending-incoming" && pending.items.map((i) => [i.increaseObjectId, i.amountCents, i.runningCents])).toEqual([
      [received.inboundTransferId, 50000, 50000],
    ]);
    await deliver(e, e.increase.acceptInboundAch(received.inboundTransferId).events);
    await check();
    const auth = e.increase.authorize(8000);
    await deliver(e, auth.events);
    await check();
    const holds = await getBreakdown(e.db.db, e.businessAccountId, "holds");
    expect(holds).toMatchObject({ totalCents: -8000, figureCents: -8000 });
    await deliver(e, e.increase.settle(auth.pendingId, 6500).events);
    await check();
    const ledger = await getBreakdown(e.db.db, e.businessAccountId, "ledger");
    expect(ledger).toMatchObject({ totalCents: 43500 });
  });

  it("is empty and zero for a new account", async () => {
    const e = env();
    for (const figure of FIGURES) {
      expect(await getBreakdown(e.db.db, e.businessAccountId, figure)).toMatchObject({ totalCents: 0, figureCents: 0, matches: true });
    }
  });
});
