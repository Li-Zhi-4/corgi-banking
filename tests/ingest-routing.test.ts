import { eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { discrepancies, externalObjects, webhookEvents } from "@/lib/db/schema";
import { ingestEvent, routeEvent } from "@/lib/increase/ingest";
import { FakeIncrease } from "./helpers/fake-increase";
import { balancesOf, deliver, deliveriesFor, eventRow, expectBalances, journalsOf, useTestEnv } from "./helpers/env";

describe("routeEvent", () => {
  it.each([
    ["transaction.created", "unit"],
    ["pending_transaction.created", "unit"],
    ["pending_transaction.updated", "unit"],
    ["ach_transfer.updated", "unit"],
    ["inbound_ach_transfer.created", "unit"],
    ["card_payment.updated", "unit"],
    ["declined_transaction.created", "mirror"],
    ["inbound_ach_transfer_return.created", "unrouted"],
    ["account.created", "unrouted"],
    ["card.created", "unrouted"],
    ["external_account.created", "unrouted"],
  ])("%s → %s", (category, kind) => {
    expect(routeEvent(category).kind).toBe(kind);
  });
});

describe("ingestion routing and failures", () => {
  const env = useTestEnv();

  it("skips events for an Increase account we don't track, with no journals or mirrors", async () => {
    const e = env();
    const other = new FakeIncrease({ accountId: "sandbox_account_spike_leftovers" });
    const deps = { db: e.db.db, increase: other };
    const funded = other.fund(50000);
    const auth = other.authorize(1000);
    const results = [];
    for (const event of [...funded.events, ...auth.events]) results.push(await ingestEvent(deps, { event, source: "increase_push" }));

    expect(results.map((r) => r.outcome)).toEqual(["skipped", "skipped", "skipped", "skipped", "skipped"]);
    expect(results[0].skipReason).toMatch(/sandbox_account_spike_leftovers is not one of ours/);
    expect(await journalsOf(e)).toEqual([]);
    expect(await e.db.db.select().from(externalObjects)).toEqual([]);
    const [row] = await eventRow(e, funded.events[0].id);
    expect(row).toMatchObject({ status: "skipped" });

    // A repeat of a skipped event is a duplicate.
    const [again] = await ingestEvent(deps, { event: funded.events[0], source: "poller" }).then((r) => [r]);
    expect(again.outcome).toBe("duplicate_ignored");
  });

  it("skips categories we don't route, without calling Increase", async () => {
    const e = env();
    const event = e.increase.emitOther("account.created", "account", e.increase.accountId);
    const [result] = await deliver(e, event);
    expect(result).toMatchObject({ outcome: "skipped", skipReason: "Not routed: account.created" });
    expect(e.increase.calls).toEqual([]);
    expect((await deliveriesFor(e, event.id)).map((d) => d.outcome)).toEqual(["skipped"]);
  });

  it("posts an unmapped Transaction category to suspense and opens a discrepancy (E11)", async () => {
    const e = env();
    const { transactionId, events } = e.increase.postTransaction("interest_payment", 123, "INTEREST");
    await deliver(e, events);

    const [journal] = await journalsOf(e);
    expect(journal).toMatchObject({ kind: "unmapped", key: `txn:${transactionId}`, customerCents: 123 });
    const [{ suspense }] = await e.db.sql<{ suspense: string }[]>`
      select sum(amount_cents) as suspense from ledger_lines where ledger_account_code = 'suspense'`;
    expect(Number(suspense)).toBe(-123);
    const cases = await e.db.db.select().from(discrepancies);
    expect(cases).toHaveLength(1);
    expect(cases[0]).toMatchObject({ type: "unmapped_category", externalId: transactionId, status: "open" });

    // Redelivery under a new ID neither posts again nor opens a second case.
    await deliver(e, e.increase.forge(events[0]));
    expect(await e.db.db.select().from(discrepancies)).toHaveLength(1);
  });

  it("stores a failed event with its error, answers normally, and applies it on retry", async () => {
    const e = env();
    await deliver(e, e.increase.fund(50000).events);
    const auth = e.increase.authorize(8000);
    await deliver(e, auth.events);
    const settle = e.increase.settle(auth.pendingId, 6500);
    const txnEvent = settle.events.find((ev) => ev.category === "transaction.created")!;

    e.increase.failOnce(settle.transactionId);
    const [failed] = await deliver(e, txnEvent);
    expect(failed).toMatchObject({ outcome: "failed", journalIds: [] });
    expect(failed.error).toMatch(/503/);
    const [row] = await eventRow(e, txnEvent.id);
    expect(row).toMatchObject({ status: "failed", attempts: 1 });
    expect(row.lastError).toMatch(/503/);
    await expectBalances(e, 50000, 42000, "nothing applied");

    const [retried] = await deliver(e, txnEvent, "poller");
    expect(retried.outcome).toBe("applied");
    expect((await eventRow(e, txnEvent.id))[0]).toMatchObject({ status: "applied", attempts: 2, lastError: null });
    expect((await deliveriesFor(e, txnEvent.id)).map((d) => d.outcome)).toEqual(["failed", "applied"]);
    await expectBalances(e, 43500, 42000);
  });

  it("rolls the whole event back when a hold fetch fails mid-transaction", async () => {
    const e = env();
    await deliver(e, e.increase.fund(50000).events);
    const auth = e.increase.authorize(8000);
    await deliver(e, auth.events);
    const settle = e.increase.settle(auth.pendingId, 6500);
    const txnEvent = settle.events.find((ev) => ev.category === "transaction.created")!;

    // The Transaction fetch (before BEGIN) succeeds; the hold fetch (under the lock) fails.
    e.increase.failOnce(auth.pendingId);
    const [failed] = await deliver(e, txnEvent);
    expect(failed.outcome).toBe("failed");
    expect(await journalsOf(e)).toHaveLength(2); // inbound + hold placed: nothing from the settlement
    const [mirror] = await e.db.db.select().from(externalObjects).where(eq(externalObjects.externalId, settle.transactionId));
    expect(mirror).toBeUndefined();
  });

  it("links a refund to its settlement by heuristic when there's no simulation intent", async () => {
    const e = env();
    await deliver(e, e.increase.fund(50000).events);
    const auth = e.increase.authorize(8000);
    await deliver(e, auth.events);
    const settle = e.increase.settle(auth.pendingId, 8000);
    await deliver(e, settle.events);

    const partial = e.increase.refund(settle.transactionId, 3000);
    await deliver(e, partial.events);
    const rest = e.increase.refund(settle.transactionId, 5000);
    await deliver(e, rest.events);
    const tooMuch = e.increase.refund(settle.transactionId, 100);
    await deliver(e, tooMuch.events);

    const journals = await journalsOf(e);
    const settlement = journals.find((j) => j.kind === "card_settlement")!;
    const refunds = journals.filter((j) => j.kind === "card_refund");
    expect(refunds.map((j) => [j.customerCents, j.relatedJournalId, j.linkMethod])).toEqual([
      [3000, settlement.id, "heuristic"],
      [5000, settlement.id, "heuristic"],
      [100, null, null], // nothing left unrefunded on that settlement: no guess
    ]);
    await expectBalances(e, 50100, 50100);
  });

  it("an inbound transfer's or card payment's own event converges its unit", async () => {
    const e = env();
    const received = e.increase.receiveInboundAch(20000);
    await deliver(e, received.events);
    expect(await balancesOf(e)).toEqual({ ledger: 0, holds: 0, available: 0, pendingIncoming: 20000 });
    expect(await journalsOf(e)).toEqual([]);

    // The card payment's event alone places the hold: it lists the authorization's Pending Transaction.
    const auth = e.increase.authorize(1000);
    await deliver(e, auth.events.filter((ev) => ev.category === "card_payment.created"));
    const [cardPayment] = await e.db.db.select().from(externalObjects).where(eq(externalObjects.externalId, auth.cardPaymentId));
    expect(cardPayment).toMatchObject({ objectType: "card_payment", status: null });
    expect((await journalsOf(e)).map((j) => [j.kind, j.externalObjectId, j.customerCents])).toEqual([["hold_placed", auth.pendingId, -1000]]);
    const [late] = await deliver(e, auth.events.filter((ev) => ev.category === "pending_transaction.created"));
    expect(late).toMatchObject({ outcome: "applied", journalIds: [] });
  });

  it("records the event's raw body and category, and counts deliveries", async () => {
    const e = env();
    const funded = e.increase.fund(50000);
    await deliver(e, funded.events);
    const txnEvent = funded.events.find((ev) => ev.category === "transaction.created")!;
    const [row] = await e.db.db.select().from(webhookEvents).where(eq(webhookEvents.increaseEventId, txnEvent.id));
    expect(row).toMatchObject({
      category: "transaction.created",
      associatedObjectType: "transaction",
      associatedObjectId: funded.transactionId,
      status: "applied",
      rawBody: txnEvent,
    });
    const [{ n }] = await e.db.db.select({ n: sql<number>`count(*)::int` }).from(webhookEvents);
    expect(n).toBe(funded.events.length);
  });
});
