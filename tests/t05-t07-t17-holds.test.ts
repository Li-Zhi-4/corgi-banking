import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { externalObjects } from "@/lib/db/schema";
import { holdEffectiveAt } from "@/lib/increase/ingest";
import { getBreakdown } from "@/lib/ledger/breakdown";
import { waitForLockWait } from "./helpers/db";
import type { FakeEvent } from "./helpers/fake-increase";
import { type TestEnv, balancesOf, deliver, expectBalances, journalsOf, useTestEnv } from "./helpers/env";

const only = (events: FakeEvent[], category: string) => events.filter((e) => e.category === category);
const one = (events: FakeEvent[], category: string) => {
  const found = only(events, category);
  if (found.length !== 1) throw new Error(`Expected one ${category}, got ${found.length}`);
  return found[0];
};

async function funded(e: TestEnv, amount = 50000) {
  await deliver(e, e.increase.fund(amount).events);
}

/** Every ordering of `items`. */
function permutations<T>(items: T[]): T[][] {
  if (items.length <= 1) return [items];
  return items.flatMap((item, i) => permutations([...items.slice(0, i), ...items.slice(i + 1)]).map((rest) => [item, ...rest]));
}

async function mirrorOf(e: TestEnv, externalId: string) {
  const [row] = await e.db.db.select().from(externalObjects).where(eq(externalObjects.externalId, externalId));
  return row;
}

describe("T5: out of order", () => {
  const env = useTestEnv();

  it("card: the settlement Transaction before the Pending Transaction update never counts both", async () => {
    const e = env();
    await funded(e);
    const auth = e.increase.authorize(8000);
    await deliver(e, auth.events);
    await expectBalances(e, 50000, 42000);

    const settle = e.increase.settle(auth.pendingId, 8000);
    // The Transaction first. Its hold converges in the same DB transaction: −80 released, −80 posted.
    await deliver(e, one(settle.events, "transaction.created"));
    await expectBalances(e, 42000, 42000, "Transaction applied, Pending update not yet");
    // Then the Pending Transaction update: Δ = 0.
    const [late] = await deliver(e, one(settle.events, "pending_transaction.updated"));
    expect(late.journalIds).toEqual([]);
    await deliver(e, one(settle.events, "card_payment.updated"));
    await expectBalances(e, 42000, 42000, "everything applied");

    // The history still has the hold and its release.
    const journals = await journalsOf(e);
    expect(journals.slice(1).map((j) => [j.kind, j.customerCents])).toEqual([
      ["hold_placed", -8000],
      ["hold_released", 8000],
      ["card_settlement", -8000],
    ]);
    expect(journals[2].relatedJournalId).toBe(journals[1].id);
  });

  it("card: a partial settlement before its Pending update converges the hold to the remainder", async () => {
    const e = env();
    await funded(e);
    const auth = e.increase.authorize(8000);
    await deliver(e, auth.events);
    const settle = e.increase.settle(auth.pendingId, 6500);
    await deliver(e, one(settle.events, "transaction.created"));
    await expectBalances(e, 43500, 42000);
    await deliver(e, settle.events);
    await expectBalances(e, 43500, 42000);
  });

  it("card: first sight of an already-complete hold posts the hold and its release as a pair (E3)", async () => {
    const e = env();
    await funded(e);
    const auth = e.increase.authorize(8000); // its events are lost
    const settle = e.increase.settle(auth.pendingId, 8000);

    await deliver(e, one(settle.events, "transaction.created"));
    await expectBalances(e, 42000, 42000);
    // The lost events turn up late: nothing more to do.
    const late = await deliver(e, [...auth.events, ...settle.events]);
    expect(late.flatMap((r) => r.journalIds)).toEqual([]);
    await expectBalances(e, 42000, 42000);

    const journals = await journalsOf(e);
    expect(journals.slice(1).map((j) => [j.kind, j.customerCents])).toEqual([
      ["hold_placed", -8000],
      ["hold_released", 8000],
      ["card_settlement", -8000],
    ]);
    const pending = e.increase.get(auth.pendingId);
    expect(journals[1].effectiveAt.toISOString()).toBe(new Date(pending.created_at).toISOString());
    expect(journals[2].effectiveAt.toISOString()).toBe(new Date(pending.completed_at).toISOString());
  });

  it("ACH: the intention Transaction before its Pending update never counts both", async () => {
    const e = env();
    await funded(e);
    const created = e.increase.achCreate(12000);
    await deliver(e, created.events);
    await expectBalances(e, 50000, 38000, "pending");
    await deliver(e, e.increase.achSubmit(created.transferId).events);
    await expectBalances(e, 50000, 38000, "submitted");

    const settled = e.increase.achSettle(created.transferId);
    // The intention names only the transfer; the hold is found through it.
    await deliver(e, one(settled.events, "transaction.created"));
    await expectBalances(e, 38000, 38000, "intention applied, Pending update not yet");
    const rest = await deliver(e, settled.events);
    expect(rest.flatMap((r) => r.journalIds)).toEqual([]);
    await expectBalances(e, 38000, 38000, "completed");

    const journals = await journalsOf(e);
    expect(journals.slice(1).map((j) => [j.kind, j.customerCents])).toEqual([
      ["hold_placed", -12000],
      ["hold_released", 12000],
      ["ach_out_posted", -12000],
    ]);
    expect(await mirrorOf(e, created.transferId)).toMatchObject({ status: "submitted" });
  });

  it.each(["intention first", "return first"])(
    "ACH: a return before settlement (hold release, −X and +X at once) lands whole: %s",
    async (order) => {
    const e = env();
    await funded(e);
    const created = e.increase.achCreate(5000);
    await deliver(e, [...created.events, ...e.increase.achSubmit(created.transferId).events]);
    await expectBalances(e, 50000, 45000);

    const returned = e.increase.achReturn(created.transferId);
    const [intention, returnTxn] = only(returned.events, "transaction.created");
    // Either Transaction's event converges the whole transfer: the hold's release, the intention
    // and the return land together, so available is never 450 (hold gone, return not yet) or 400.
    await deliver(e, order === "intention first" ? intention : returnTxn);
    await expectBalances(e, 50000, 50000, "after the first Transaction's event");
    await deliver(e, returned.events);
    await expectBalances(e, 50000, 50000);
    expect(await mirrorOf(e, created.transferId)).toMatchObject({ status: "returned" });
    expect((await journalsOf(e)).map((j) => j.kind)).toEqual([
      "inbound_ach_credit",
      "hold_placed",
      "hold_released",
      "ach_out_posted",
      "ach_out_returned",
    ]);
    },
  );

  it("ACH: a return after settlement posts +X only", async () => {
    const e = env();
    await funded(e);
    const created = e.increase.achCreate(2500);
    await deliver(e, [
      ...created.events,
      ...e.increase.achSubmit(created.transferId).events,
      ...e.increase.achSettle(created.transferId).events,
    ]);
    await expectBalances(e, 47500, 47500);
    const returned = e.increase.achReturn(created.transferId);
    const results = await deliver(e, returned.events);
    expect(results.flatMap((r) => r.journalIds)).toHaveLength(1);
    await expectBalances(e, 50000, 50000);
  });
});

describe("T5: a settlement's events in every order", () => {
  const env = useTestEnv();

  // Whichever event arrives first converges the whole card payment: the hold shrinks and the charge
  // posts in the same DB transaction. Increase's truth after the brief's settlement is 435 posted,
  // 15 still held: 435 / 420. Available is never 485 (hold shrunk, charge not yet) or 355.
  const cardOrders = permutations(["card_payment.updated", "pending_transaction.updated", "transaction.created"]);
  it.each(cardOrders.map((order) => [order.join(" → "), order] as const))("card, $65 of an $80 hold: %s", async (_label, order) => {
    const e = env();
    await funded(e);
    const auth = e.increase.authorize(8000);
    await deliver(e, auth.events);
    await expectBalances(e, 50000, 42000);

    const settle = e.increase.settle(auth.pendingId, 6500);
    for (const [i, category] of order.entries()) {
      const [result] = await deliver(e, one(settle.events, category));
      expect(result.journalIds, category).toHaveLength(i === 0 ? 2 : 0);
      await expectBalances(e, 43500, 42000, `after ${category}`);
    }

    // The history keeps the hold and its change, which landed with the charge.
    expect((await journalsOf(e)).slice(1).map((j) => [j.kind, j.customerCents])).toEqual([
      ["hold_placed", -8000],
      ["hold_changed", 6500],
      ["card_settlement", -6500],
    ]);
    // The breakdown's total after each event: 500 → 420 → 420, with no step through 485.
    const breakdown = await getBreakdown(e.db.db, e.businessAccountId, "available");
    if (breakdown.figure === "pending-incoming") throw new Error("wrong figure");
    expect(breakdown.lines.filter((l) => l.lastInStep).map((l) => l.runningCents)).toEqual([50000, 42000, 42000]);
  });

  // The same for an outbound ACH transfer settling, with the spike's ACH fixtures: the transfer's
  // events, the hold's update and the intention, in all 24 orders. Truth after settlement: 380 / 380.
  it.each(permutations([0, 1, 2, 3]).map((order) => [order.join(" → "), order] as const))(
    "outbound ACH, $120 settling: events %s",
    async (_label, order) => {
      const e = env();
      await funded(e);
      const created = e.increase.achCreate(12000);
      await deliver(e, [...created.events, ...e.increase.achSubmit(created.transferId).events]);
      await expectBalances(e, 50000, 38000);

      const settled = e.increase.achSettle(created.transferId);
      expect(settled.events.map((ev) => ev.category)).toEqual([
        "ach_transfer.updated",
        "pending_transaction.updated",
        "transaction.created",
        "ach_transfer.updated",
      ]);
      for (const i of order) {
        await deliver(e, settled.events[i]);
        await expectBalances(e, 38000, 38000, `after ${settled.events[i].category} (#${i})`);
      }
      expect((await journalsOf(e)).slice(1).map((j) => [j.kind, j.customerCents])).toEqual([
        ["hold_placed", -12000],
        ["hold_released", 12000],
        ["ach_out_posted", -12000],
      ]);
    },
  );
});

describe("T6: settlement amounts", () => {
  const env = useTestEnv();

  it("less than authorized: the remainder stays held until it's released or expires", async () => {
    const e = env();
    await funded(e);
    const auth = e.increase.authorize(8000);
    await deliver(e, auth.events);
    await deliver(e, e.increase.settle(auth.pendingId, 3000).events);
    expect(await balancesOf(e)).toMatchObject({ ledger: 47000, holds: -5000, available: 42000 });
    await deliver(e, e.increase.expire(auth.pendingId).events);
    await expectBalances(e, 47000, 47000);
  });

  it("more than authorized (a tip): the hold is released and the full amount posts", async () => {
    const e = env();
    await funded(e);
    const auth = e.increase.authorize(5000);
    await deliver(e, auth.events);
    await deliver(e, e.increase.settle(auth.pendingId, 6000).events);
    // SPIKE step f: 440.00 / 440.00. The completed hold keeps amount −5000 but held_amount 0.
    expect(e.increase.get(auth.pendingId)).toMatchObject({ status: "complete", amount: -5000, held_amount: 0 });
    await expectBalances(e, 44000, 44000);
  });

  it("two partial settlements: each posts once, and the hold shrinks until it completes", async () => {
    const e = env();
    await funded(e);
    const auth = e.increase.authorize(8000);
    await deliver(e, auth.events);
    await deliver(e, e.increase.settle(auth.pendingId, 3000).events);
    await expectBalances(e, 47000, 42000);
    await deliver(e, e.increase.settle(auth.pendingId, 5000).events);
    await expectBalances(e, 42000, 42000);
    expect((await journalsOf(e)).filter((j) => j.kind === "card_settlement").map((j) => j.customerCents)).toEqual([
      -3000, -5000,
    ]);
  });

  it("over-settlement can make available negative, and we show it", async () => {
    const e = env();
    await funded(e, 5000);
    const auth = e.increase.authorize(5000);
    await deliver(e, auth.events);
    await expectBalances(e, 5000, 0);
    await deliver(e, e.increase.settle(auth.pendingId, 6000).events);
    await expectBalances(e, -1000, -1000);
  });
});

describe("T7: authorization reversal and expiry", () => {
  const env = useTestEnv();

  it("a reversal releases the whole hold and nothing posts", async () => {
    const e = env();
    await funded(e);
    const auth = e.increase.authorize(4000);
    await deliver(e, auth.events);
    await expectBalances(e, 50000, 46000);
    await deliver(e, e.increase.reverse(auth.pendingId).events);
    await expectBalances(e, 50000, 50000);
    const journals = (await journalsOf(e)).filter((j) => j.externalObjectId === auth.pendingId);
    expect(journals.map((j) => [j.kind, j.customerCents])).toEqual([
      ["hold_placed", -4000],
      ["hold_released", 4000],
    ]);
  });

  it("an expiry releases the whole hold and nothing posts", async () => {
    const e = env();
    await funded(e);
    const auth = e.increase.authorize(3000);
    await deliver(e, auth.events);
    await deliver(e, e.increase.expire(auth.pendingId).events);
    await expectBalances(e, 50000, 50000);
    expect((await journalsOf(e)).filter((j) => j.kind === "card_settlement")).toEqual([]);
  });

  it("a partial reversal shrinks the hold", async () => {
    const e = env();
    await funded(e);
    const auth = e.increase.authorize(8000);
    await deliver(e, auth.events);
    await deliver(e, e.increase.reverse(auth.pendingId, 2000).events);
    expect(await balancesOf(e)).toMatchObject({ ledger: 50000, holds: -6000, available: 44000 });
    await deliver(e, e.increase.reverse(auth.pendingId).events);
    await expectBalances(e, 50000, 50000);
  });
});

describe("T17: a stale hold copy", () => {
  const env = useTestEnv();

  /**
   * Runs `firstEvent`'s processor up to the point where it would take its locks, and holds it
   * there (a test transaction holds its event ID, so its insert waits, as a concurrent duplicate's
   * would). While it waits, `meanwhile` changes Increase and processes the newer update to
   * completion. Then the first processor resumes and commits last: the case where a copy fetched
   * before the lock would move the hold backwards.
   */
  async function processLast(e: TestEnv, pendingId: string, firstEvent: FakeEvent, meanwhile: () => Promise<void>) {
    const pendingFetches = () => e.increase.calls.filter((c) => c.kind === "pending_transaction" && c.id === pendingId);
    let releaseGate!: () => void;
    let gateHeld!: () => void;
    const held = new Promise<void>((resolve) => (gateHeld = resolve));
    const gate = e.db.sql
      .begin(async (tx) => {
        await tx`insert into webhook_events (increase_event_id, category, status)
                 values (${firstEvent.id}, 'test.gate', 'received')`;
        gateHeld();
        await new Promise<void>((resolve) => (releaseGate = resolve));
        throw new Error("roll back the gate");
      })
      .catch((error: Error) => {
        if (error.message !== "roll back the gate") throw error;
      });
    await held;

    const fetchesBefore = pendingFetches().length;
    const first = deliver(e, firstEvent);
    let versionBeforeResume: number;
    try {
      await waitForLockWait(e.db);
      // The first processor has started but hasn't read the Pending Transaction: that happens under the lock.
      expect(pendingFetches()).toHaveLength(fetchesBefore);
      await meanwhile();
      versionBeforeResume = e.increase.version;
    } finally {
      // Always let the first processor finish, so a failed assertion doesn't leave it waiting.
      releaseGate();
      await gate;
    }
    const [late] = await first;
    expect(late.outcome).toBe("applied");
    // Its one read of the Pending Transaction came after the newer update.
    expect(pendingFetches().at(-1)!.version).toBe(versionBeforeResume);
    return late;
  }

  it("the final settle's updates (−15, then complete at 0) in reverse order: final hold 0, available 435", async () => {
    const e = env();
    await funded(e);
    const auth = e.increase.authorize(8000);
    await deliver(e, auth.events);
    const settle = e.increase.settle(auth.pendingId, 6500);
    // When the settle's update is first delivered, Increase says −15: an early fetch would see that.
    expect(e.increase.get(auth.pendingId)).toMatchObject({ status: "pending", held_amount: -1500 });

    const late = await processLast(e, auth.pendingId, one(settle.events, "pending_transaction.updated"), async () => {
      const release = e.increase.reverse(auth.pendingId);
      await deliver(e, one(release.events, "pending_transaction.updated"));
      expect((await balancesOf(e)).holds).toBe(0);
    });
    expect(late.journalIds).toEqual([]);

    await deliver(e, settle.events);
    expect(await balancesOf(e)).toEqual({ ledger: 43500, holds: 0, available: 43500, pendingIncoming: 0 });
    expect(await mirrorOf(e, auth.pendingId)).toMatchObject({ status: "complete", heldAmountCents: 0 });
  });

  it("two pending-to-pending updates (−15, then −10) in reverse order: the hold ends at Increase's −10", async () => {
    // Neither copy is complete, so "never reopen" can't help here: only fetching under the lock does.
    const e = env();
    await funded(e);
    const auth = e.increase.authorize(8000);
    await deliver(e, auth.events);
    const settle = e.increase.settle(auth.pendingId, 6500);

    await processLast(e, auth.pendingId, one(settle.events, "pending_transaction.updated"), async () => {
      const partial = e.increase.reverse(auth.pendingId, 500);
      expect(e.increase.get(auth.pendingId)).toMatchObject({ status: "pending", held_amount: -1000 });
      await deliver(e, one(partial.events, "pending_transaction.updated"));
    });

    await deliver(e, settle.events);
    expect(await balancesOf(e)).toEqual({ ledger: 43500, holds: -1000, available: 42500, pendingIncoming: 0 });
  });

  it("never reopens a completed hold, even if Increase serves a stale pending copy", async () => {
    const e = env();
    await funded(e);
    const auth = e.increase.authorize(8000);
    await deliver(e, auth.events);
    const release = e.increase.reverse(auth.pendingId);
    await deliver(e, release.events);
    await expectBalances(e, 50000, 50000);

    const stale = { ...e.increase.get(auth.pendingId), status: "pending", held_amount: -8000, amount: -8000, completed_at: null };
    e.increase.serveStaleOnce(auth.pendingId, stale);
    const [result] = await deliver(e, e.increase.forge(one(release.events, "pending_transaction.updated")));

    expect(result).toMatchObject({ outcome: "applied", journalIds: [] });
    await expectBalances(e, 50000, 50000);
    expect(await mirrorOf(e, auth.pendingId)).toMatchObject({ status: "complete", heldAmountCents: 0 });
  });
});

describe("holdEffectiveAt", () => {
  const pending = { status: "pending" as const, completed_at: null };
  const complete = { status: "complete" as const, completed_at: "2026-12-12T18:45:14Z" };
  const base = { eventCreatedAt: "2026-12-12T18:45:15Z" };

  it("uses the Transaction's time when converging alongside it", () => {
    expect(holdEffectiveAt(pending, { ...base, alongsideTransactionAt: "2026-12-12T18:44:16Z" })).toBe("2026-12-12T18:44:16Z");
    expect(holdEffectiveAt(complete, { ...base, alongsideTransactionAt: "2026-12-12T18:45:14Z" })).toBe("2026-12-12T18:45:14Z");
  });
  it("uses completed_at when the hold completed after that Transaction (settled, then the rest released)", () => {
    expect(holdEffectiveAt(complete, { ...base, alongsideTransactionAt: "2026-12-12T18:44:16Z" })).toBe("2026-12-12T18:45:14Z");
  });
  it("uses completed_at for a completion", () => {
    expect(holdEffectiveAt(complete, { ...base, alongsideTransactionAt: null })).toBe("2026-12-12T18:45:14Z");
  });
  it("otherwise uses the event's time", () => {
    expect(holdEffectiveAt(pending, { ...base, alongsideTransactionAt: null })).toBe("2026-12-12T18:45:15Z");
  });
});
