import { eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { journalEntries, webhookEvents } from "@/lib/db/schema";
import { ingestEvent } from "@/lib/increase/ingest";
import { installJournalInsertProbe, journalInsertAttempts } from "./helpers/db";
import type { FakeEvent } from "./helpers/fake-increase";
import { type TestEnv, balancesOf, deliver, deliveriesFor, eventRow, expectBalances, journalsOf, useTestEnv } from "./helpers/env";

/**
 * "The same settlement event twice" needs two independent layers (PLAN §D5):
 *  - layer 1: webhook_events.increase_event_id UNIQUE catches a repeated delivery;
 *  - layer 2: journal_entries.idempotency_key = 'txn:{id}' catches the same money movement under a
 *    new event ID.
 * A probe trigger records every attempted journal insert, so each test shows which layer stopped
 * the duplicate with the other one out of the picture.
 */

const txnEventOf = (events: FakeEvent[]) => events.find((e) => e.category === "transaction.created")!;
const pendingEventOf = (events: FakeEvent[]) => events.find((e) => e.category.startsWith("pending_transaction."))!;

async function fundAuthorizeSettle(e: TestEnv) {
  await deliver(e, e.increase.fund(50000).events);
  const auth = e.increase.authorize(8000);
  await deliver(e, auth.events);
  const settle = e.increase.settle(auth.pendingId, 6500);
  return { auth, settle };
}

async function countJournals(e: TestEnv): Promise<number> {
  const [row] = await e.db.db.select({ n: sql<number>`count(*)::int` }).from(journalEntries);
  return row.n;
}

describe("T2: the same event ID twice (layer 1)", () => {
  const env = useTestEnv();

  it("logs 2 deliveries (applied, duplicate_ignored), keeps 1 event row, and posts nothing new", async () => {
    const e = env();
    await installJournalInsertProbe(e.db);
    const { settle } = await fundAuthorizeSettle(e);
    await deliver(e, settle.events);
    const settlementEvent = txnEventOf(settle.events);
    const key = `txn:${settle.transactionId}`;
    const journalsBefore = await countJournals(e);
    const attemptsBefore = await journalInsertAttempts(e.db, key);
    expect(attemptsBefore).toBe(1);

    const [duplicate] = await deliver(e, settlementEvent);

    expect(duplicate).toMatchObject({ outcome: "duplicate_ignored", journalIds: [] });
    expect((await deliveriesFor(e, settlementEvent.id)).map((d) => d.outcome)).toEqual(["applied", "duplicate_ignored"]);
    const rows = await eventRow(e, settlementEvent.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: "applied", attempts: 1 });
    expect(await countJournals(e)).toBe(journalsBefore);
    // Layer 2 was never consulted: no journal insert was even attempted.
    expect(await journalInsertAttempts(e.db, key)).toBe(attemptsBefore);
    await expectBalances(e, 43500, 42000);
  });

  it("a repeated delivery makes no Increase calls", async () => {
    const e = env();
    const { settle } = await fundAuthorizeSettle(e);
    await deliver(e, settle.events);
    const callsBefore = e.increase.calls.length;
    await deliver(e, settle.events);
    expect(e.increase.calls.length).toBe(callsBefore);
  });
});

describe("T3: a new event ID for the same Transaction (layer 2)", () => {
  const env = useTestEnv();

  it("applies the event, posts 0 journals, and leaves the balances alone", async () => {
    const e = env();
    await installJournalInsertProbe(e.db);
    const { settle } = await fundAuthorizeSettle(e);
    await deliver(e, settle.events);
    const key = `txn:${settle.transactionId}`;
    const journalsBefore = await countJournals(e);
    const balancesBefore = await balancesOf(e);

    const forged = e.increase.forge(txnEventOf(settle.events));
    const [result] = await deliver(e, forged, "demo_forged");

    expect(result).toMatchObject({ outcome: "applied", journalIds: [] });
    expect((await eventRow(e, forged.id))[0]).toMatchObject({ status: "applied" });
    expect(await countJournals(e)).toBe(journalsBefore);
    expect(await balancesOf(e)).toEqual(balancesBefore);
    // Layer 1 didn't apply (new event ID). Converging the card payment found the Transaction already
    // posted, so no second insert was even attempted; the key's unique index stays the backstop.
    expect(await journalInsertAttempts(e.db, key)).toBe(1);
    const [{ n }] = await e.db.sql<{ n: number }[]>`select count(*)::int as n from journal_entries where idempotency_key = ${key}`;
    expect(n).toBe(1);
  });

  it("a new event ID for the same Pending Transaction converges to Δ = 0", async () => {
    const e = env();
    const { settle } = await fundAuthorizeSettle(e);
    await deliver(e, settle.events);
    const journalsBefore = await countJournals(e);
    const [result] = await deliver(e, e.increase.forge(pendingEventOf(settle.events)), "demo_forged");
    expect(result).toMatchObject({ outcome: "applied", journalIds: [] });
    expect(await countJournals(e)).toBe(journalsBefore);
    await expectBalances(e, 43500, 42000);
  });
});

describe("T4: concurrent duplicates against real Postgres", () => {
  const env = useTestEnv();

  it("three concurrent deliveries of one event produce exactly one journal", async () => {
    const e = env();
    const { settle } = await fundAuthorizeSettle(e);
    const settlementEvent = txnEventOf(settle.events);

    const results = await Promise.all(
      [1, 2, 3].map(() => ingestEvent(e.deps, { event: settlementEvent, source: "increase_push" })),
    );

    expect(results.map((r) => r.outcome).sort()).toEqual(["applied", "duplicate_ignored", "duplicate_ignored"]);
    const [{ n }] = await e.db.sql<{ n: number }[]>`
      select count(*)::int as n from journal_entries where idempotency_key = ${`txn:${settle.transactionId}`}`;
    expect(n).toBe(1);
    expect(await e.db.db.select().from(webhookEvents).where(eq(webhookEvents.increaseEventId, settlementEvent.id))).toHaveLength(1);
    // The Transaction converged its hold alongside it (−80 → −15).
    await expectBalances(e, 43500, 42000);
  });

  it("different events about the same money, all at once, converge once and never deadlock", async () => {
    const e = env();
    await deliver(e, e.increase.fund(100000).events);
    let ledger = 100000;

    for (let round = 0; round < 5; round += 1) {
      const auth = e.increase.authorize(8000);
      await deliver(e, auth.events);
      const settle = e.increase.settle(auth.pendingId, 6500);
      const release = e.increase.reverse(auth.pendingId);
      // The final settle's events, plus forged duplicates of each money event, plus a repeat of
      // each, all at once: every one of them locks the same Pending Transaction row.
      const burst = [
        ...settle.events,
        ...release.events,
        e.increase.forge(txnEventOf(settle.events)),
        e.increase.forge(pendingEventOf(release.events)),
        txnEventOf(settle.events),
        pendingEventOf(settle.events),
      ];
      const results = await Promise.all(burst.map((event) => ingestEvent(e.deps, { event, source: "increase_push" })));

      expect(results.filter((r) => r.outcome === "failed").map((r) => r.error)).toEqual([]);
      ledger -= 6500;
      await expectBalances(e, ledger, ledger, `round ${round + 1}`);
    }

    const journals = await journalsOf(e);
    expect(journals.filter((j) => j.kind === "card_settlement")).toHaveLength(5);
  });
});
