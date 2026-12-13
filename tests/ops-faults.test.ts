import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { getCurrentAccount } from "@/lib/accounts/current";
import { auditLog, profiles, webhookDeliveries } from "@/lib/db/schema";
import { armOffset, disarm } from "@/lib/faults/actions";
import {
  DROPPED_BY_DEMO,
  armDropNextInboundAch,
  armSettlementOffset,
  disarmFaults,
  getFaultState,
} from "@/lib/faults/state";
import { resyncObject } from "@/lib/increase/ingest";
import { pollEvents } from "@/lib/increase/poller";
import { getBalances, getHoldState } from "@/lib/ledger/balances";
import { LOST_WEBHOOKS_FUNDING, authorize, fund, fundWithLostWebhooks, openAccount, settleFinal } from "@/lib/sandbox/actions";
import { parseLostWebhooksFund, parseSettlementOffset } from "@/lib/sandbox/form";
import { getOpenHolds } from "@/lib/sandbox/options";
import {
  OPS_ACTOR,
  auditActions,
  deliveryOutcomes,
  eventStatus,
  fakeBankBalances,
  journalByKey,
  journalCount,
  seedOpsProfile,
} from "./helpers/fake-faults";
import { type TestEnv, balancesOf, deliver, expectBalances, journalsOf, useTestEnv } from "./helpers/env";
import { type SandboxEnv, useSandboxEnv } from "./helpers/fake-sandbox";

async function funded(e: TestEnv, amount = 50000) {
  await deliver(e, e.increase.fund(amount).events);
}

describe("fault state", () => {
  const env = useTestEnv();

  it("arms, reports and disarms, each with an audit row; dropped units survive a disarm", async () => {
    const e = env();
    const actor = await seedOpsProfile(e);
    expect(await getFaultState(e.db.db)).toEqual({ dropNext: null, droppedUnits: [], settlementOffsetCents: null });

    await armDropNextInboundAch(e.db.db, actor);
    await armSettlementOffset(e.db.db, actor, 900);
    const armed = await getFaultState(e.db.db);
    expect(armed).toMatchObject({ dropNext: { unitType: "inbound_ach_transfer" }, droppedUnits: [], settlementOffsetCents: 900 });

    // A drop claimed before the disarm stays dropped.
    await deliver(e, e.increase.fund(20000).events);
    expect((await getFaultState(e.db.db)).droppedUnits).toHaveLength(1);

    await disarmFaults(e.db.db, actor);
    const after = await getFaultState(e.db.db);
    expect(after).toMatchObject({ dropNext: null, settlementOffsetCents: null });
    expect(after.droppedUnits).toHaveLength(1);
    expect(await auditActions(e)).toEqual(["ops.fault.arm_drop", "ops.fault.arm_offset", "ops.fault.disarm"]);
  });

  it("refuses an offset that isn't whole positive cents", async () => {
    const e = env();
    const actor = await seedOpsProfile(e);
    for (const cents of [0, -900, 9.5, 100_001]) {
      await expect(armSettlementOffset(e.db.db, actor, cents)).rejects.toThrow(RangeError);
    }
    expect(await auditActions(e)).toEqual([]);
  });
});

describe("lost webhooks (D-1)", () => {
  const env = useTestEnv();

  it("drops every event of the transfer on every path: push, poller, replay and a forged duplicate", async () => {
    const e = env();
    const actor = await seedOpsProfile(e);
    await funded(e);
    const journalsBefore = await journalCount(e);
    await armDropNextInboundAch(e.db.db, actor);

    const lost = e.increase.fund(20000);
    const ids = lost.events.map((ev) => ev.id);
    const pushed = await deliver(e, lost.events);
    expect(pushed.map((r) => [r.outcome, r.droppedByDemo, r.journalIds])).toEqual(
      lost.events.map(() => ["skipped", true, []]),
    );

    // The poller sees them stored and leaves them; it never applies them.
    const polled = await pollEvents(e.deps);
    expect(polled.outcomes.applied).toBe(0);

    const replayed = await deliver(e, lost.events, "ops_replay");
    expect(replayed.every((r) => r.droppedByDemo)).toBe(true);
    const forgedEvents = lost.events.map((ev) => e.increase.forge(ev));
    const forged = await deliver(e, forgedEvents, "demo_forged");
    expect(forged.every((r) => r.droppedByDemo)).toBe(true);

    const deliveries = await deliveryOutcomes(e, [...ids, ...forgedEvents.map((ev) => ev.id)]);
    expect(deliveries).toHaveLength(9);
    expect(new Set(deliveries.map((d) => d.outcome))).toEqual(new Set([DROPPED_BY_DEMO]));
    expect(new Set(deliveries.map((d) => d.source))).toEqual(new Set(["increase_push", "ops_replay", "demo_forged"]));
    for (const id of ids) expect(await eventStatus(e, id)).toEqual({ status: "skipped", lastError: DROPPED_BY_DEMO });

    expect(await journalCount(e)).toBe(journalsBefore);
    const state = await getFaultState(e.db.db);
    expect(state).toMatchObject({ dropNext: null, droppedUnits: [lost.inboundTransferId] });
    // Ours is unchanged; the bank has the +200.
    await expectBalances(e, 50000, 50000);
    expect(fakeBankBalances(e.increase)).toEqual({ current: 70000, available: 70000 });
  });

  it("drops events the poller finds first", async () => {
    const e = env();
    const actor = await seedOpsProfile(e);
    await armDropNextInboundAch(e.db.db, actor);
    const lost = e.increase.fund(20000);

    const polled = await pollEvents(e.deps);
    expect(polled.outcomes).toMatchObject({ applied: 0, skipped: lost.events.length, failed: 0 });
    const deliveries = await deliveryOutcomes(e, lost.events.map((ev) => ev.id));
    expect(deliveries.map((d) => [d.source, d.outcome])).toEqual(lost.events.map(() => ["poller", DROPPED_BY_DEMO]));
    await expectBalances(e, 0, 0);
    expect((await getFaultState(e.db.db)).droppedUnits).toEqual([lost.inboundTransferId]);
  });

  it("only a new unit claims it: events of existing units apply normally and leave it armed", async () => {
    const e = env();
    const actor = await seedOpsProfile(e);
    const existing = e.increase.fund(50000);
    await deliver(e, existing.events);
    const auth = e.increase.authorize(8000);
    await deliver(e, auth.events);
    await armDropNextInboundAch(e.db.db, actor);

    // An existing purchase moves on: applied as usual.
    const settled = await deliver(e, e.increase.settle(auth.pendingId, 8000).events);
    expect(settled.map((r) => r.outcome)).toEqual(["applied", "applied", "applied"]);
    // An event about the existing inbound transfer: applied (nothing new to post).
    const again = await deliver(e, e.increase.forge(existing.events[0]), "demo_forged");
    expect(again[0]).toMatchObject({ outcome: "applied", journalIds: [] });
    // A new unit of another type (a new purchase) doesn't claim it either.
    await deliver(e, e.increase.authorize(1000).events);
    await expectBalances(e, 42000, 41000);
    expect((await getFaultState(e.db.db)).dropNext).toMatchObject({ unitType: "inbound_ach_transfer" });

    // The next new inbound ACH transfer claims it.
    const lost = e.increase.fund(20000);
    await deliver(e, lost.events);
    expect(await getFaultState(e.db.db)).toMatchObject({ dropNext: null, droppedUnits: [lost.inboundTransferId] });
    await expectBalances(e, 42000, 41000);
  });

  it("two new transfers at once: exactly one claims it", async () => {
    const e = env();
    const actor = await seedOpsProfile(e);
    await armDropNextInboundAch(e.db.db, actor);
    const a = e.increase.fund(20000);
    const b = e.increase.fund(30000);

    const first = await Promise.all([deliver(e, a.events[0]), deliver(e, b.events[0])]);
    expect(first.map(([r]) => r.droppedByDemo === true).sort()).toEqual([false, true]);
    await deliver(e, [...a.events.slice(1), ...b.events.slice(1)]);

    const state = await getFaultState(e.db.db);
    expect(state.dropNext).toBeNull();
    expect(state.droppedUnits).toHaveLength(1);
    const droppedA = state.droppedUnits[0] === a.inboundTransferId;
    expect(state.droppedUnits[0]).toBe(droppedA ? a.inboundTransferId : b.inboundTransferId);
    const applied = droppedA ? 30000 : 20000;
    await expectBalances(e, applied, applied);
  });
});

describe("settlement offset", () => {
  const env = useTestEnv();

  it("posts the next card settlement $9 off, flagged, and leaves holds and later settlements alone", async () => {
    const e = env();
    const actor = await seedOpsProfile(e);
    await funded(e);
    await armSettlementOffset(e.db.db, actor, 900);

    const auth = e.increase.authorize(8000);
    await deliver(e, auth.events);
    // An authorization doesn't consume it.
    expect((await getFaultState(e.db.db)).settlementOffsetCents).toBe(900);
    const settle = e.increase.settle(auth.pendingId, 6500);
    await deliver(e, settle.events);
    await deliver(e, e.increase.reverse(auth.pendingId).events);

    const journal = await journalByKey(e, `txn:${settle.transactionId}`);
    expect(journal).toMatchObject({ postedCents: -5600, faultInjected: true });
    expect(journal?.description).toMatch(/simulated fault/);
    expect(e.increase.get(settle.transactionId).amount).toBe(-6500);
    expect((await getHoldState(e.db.db, auth.pendingId)).holdCents).toBe(0);
    expect((await getFaultState(e.db.db)).settlementOffsetCents).toBeNull();
    // Ours is $9.00 above the bank.
    await expectBalances(e, 44400, 44400);
    expect(fakeBankBalances(e.increase)).toEqual({ current: 43500, available: 43500 });

    // Replays of the settlement can't fix it: the key is used.
    const replayed = await deliver(e, settle.events, "ops_replay");
    expect(replayed.every((r) => r.journalIds.length === 0)).toBe(true);

    // The next settlement posts normally.
    const next = e.increase.authorize(1000);
    await deliver(e, next.events);
    const second = e.increase.settle(next.pendingId, 1000);
    await deliver(e, second.events);
    expect(await journalByKey(e, `txn:${second.transactionId}`)).toMatchObject({ postedCents: -1000, faultInjected: false });
    await expectBalances(e, 43400, 43400);
    const holds = (await journalsOf(e)).filter((j) => j.kind.startsWith("hold_"));
    expect(holds.reduce((sum, j) => sum + j.customerCents, 0)).toBe(0);
  });

  it("skips a settlement no larger than the offset, and stays armed for the next", async () => {
    const e = env();
    const actor = await seedOpsProfile(e);
    await funded(e);
    await armSettlementOffset(e.db.db, actor, 900);
    const small = e.increase.authorize(900);
    await deliver(e, small.events);
    const smallSettle = e.increase.settle(small.pendingId, 900);
    await deliver(e, smallSettle.events);
    expect(await journalByKey(e, `txn:${smallSettle.transactionId}`)).toMatchObject({ postedCents: -900, faultInjected: false });
    expect((await getFaultState(e.db.db)).settlementOffsetCents).toBe(900);
  });

  it("with nothing armed, a settlement posts at Increase's amount", async () => {
    const e = env();
    await funded(e);
    const auth = e.increase.authorize(8000);
    const settle = e.increase.settle(auth.pendingId, 6500);
    await deliver(e, [...auth.events, ...settle.events]);
    expect(await journalByKey(e, `txn:${settle.transactionId}`)).toMatchObject({ postedCents: -6500, faultInjected: false });
    const b = await balancesOf(e);
    expect(b.ledger).toBe(43500);
  });
});

describe("drawer fault actions (ops)", () => {
  const sandboxEnv = useSandboxEnv();

  async function opsDeps(e: SandboxEnv) {
    await e.db.db
      .insert(profiles)
      .values({ id: OPS_ACTOR.userId, email: OPS_ACTOR.email, displayName: OPS_ACTOR.displayName, role: "ops" });
    const deps = { ...e.deps, actor: OPS_ACTOR };
    expect(await openAccount(deps, { name: "Corgi Coffee Co" })).toMatchObject({ ok: true });
    expect(await fund(deps, { amountCents: 50000, sender: "Acme Payroll", availableInMinutes: null })).toMatchObject({ ok: true });
    return deps;
  }

  async function ours(e: SandboxEnv) {
    const account = await getCurrentAccount(e.db.db);
    const b = await getBalances(e.db.db, account!.id);
    return { ledger: b.ledgerCents, available: b.availableCents, holds: b.holdsCents };
  }

  it("fund with its webhooks lost: Increase has +$200, our ledger doesn't, and the drop is recorded", async () => {
    const e = sandboxEnv();
    const deps = await opsDeps(e);

    const result = await fundWithLostWebhooks(deps, LOST_WEBHOOKS_FUNDING);
    expect(result).toMatchObject({ ok: true, action: "fault_lost_webhooks" });
    expect(result.message).toBe("+$200.00 is at Increase but not in our ledger. Run reconciliation, then Re-sync from the discrepancy.");
    const transferId = result.responseIds?.inbound_ach_transfer_id as string;
    expect(await getFaultState(e.db.db)).toEqual({ dropNext: null, droppedUnits: [transferId], settlementOffsetCents: null });
    expect(await ours(e)).toMatchObject({ ledger: 50000, available: 50000 });
    const account = await getCurrentAccount(e.db.db);
    expect(e.increase.balanceOf(account!.increaseAccountId)).toEqual({ current_balance: 70000, available_balance: 70000 });
    const dropped = await e.db.db.select().from(webhookDeliveries).where(eq(webhookDeliveries.outcome, "dropped_by_demo"));
    expect(dropped.length).toBeGreaterThan(0);
    // The sync stopped at the drop; it didn't wait for balances that won't match.
    expect(result.sync?.polls).toBe(1);

    // Re-sync heals it.
    await resyncObject(e.deps, { objectType: "inbound_ach_transfer", externalId: transferId });
    expect(await ours(e)).toMatchObject({ ledger: 70000, available: 70000 });
  });

  it("disarms when the credit fails, so the drop can't catch a later one", async () => {
    const e = sandboxEnv();
    const deps = await opsDeps(e);
    e.increase.failNext.add("inboundACHTransfers");
    const result = await fundWithLostWebhooks(deps, LOST_WEBHOOKS_FUNDING);
    expect(result).toMatchObject({ ok: false, action: "fault_lost_webhooks" });
    expect(result.message).toMatch(/The fault was disarmed/);
    expect((await getFaultState(e.db.db)).dropNext).toBeNull();
    // A later credit applies normally.
    expect(await fund(deps, { amountCents: 1000, sender: "Acme Payroll", availableInMinutes: null })).toMatchObject({ ok: true });
    expect(await ours(e)).toMatchObject({ ledger: 51000 });
  });

  it("final settle with the offset armed: posts $9 off, releases the rest, and says so without waiting on the bank", async () => {
    const e = sandboxEnv();
    const deps = await opsDeps(e);
    expect(await armOffset(deps, { cents: 900 })).toMatchObject({ ok: true, message: expect.stringMatching(/Authorize and Settle/) });
    await authorize(deps, { amountCents: 8000, merchant: "Blue Bottle Coffee" });
    const account = await getCurrentAccount(e.db.db);
    const [hold] = await getOpenHolds(e.db.db, account!.id);

    const settled = await settleFinal(deps, { pendingTransactionId: hold.pendingTransactionId, amountCents: 6500 });
    expect(settled).toMatchObject({ ok: true, action: "card_settlement", sync: { matchesBank: null, polls: 1 } });
    expect(settled.message).toMatch(/\$15\.00 hold was released/);
    expect(settled.message).toMatch(/Fault injected: our ledger is \$9\.00 off Increase until an ops adjustment\./);
    expect(await ours(e)).toMatchObject({ ledger: 44400, available: 44400, holds: 0 });
    expect(e.increase.balanceOf(account!.increaseAccountId)).toEqual({ current_balance: 43500, available_balance: 43500 });
    expect((await getFaultState(e.db.db)).settlementOffsetCents).toBeNull();

    // With nothing armed, the next settle is the usual one.
    await authorize(deps, { amountCents: 1000, merchant: "Blue Bottle Coffee" });
    const [next] = await getOpenHolds(e.db.db, account!.id);
    const normal = await settleFinal(deps, { pendingTransactionId: next.pendingTransactionId, amountCents: 1000 });
    expect(normal.message).not.toMatch(/Fault injected/);
    expect(normal.sync?.matchesBank).toBe(false); // still $9 off from the first one
  });

  it("disarm clears the armed flags and writes an audit row", async () => {
    const e = sandboxEnv();
    const deps = await opsDeps(e);
    await armOffset(deps, { cents: 900 });
    expect(await disarm(deps)).toMatchObject({ ok: true, message: "Disarmed. Nothing is armed." });
    expect(await getFaultState(e.db.db)).toEqual({ dropNext: null, droppedUnits: [], settlementOffsetCents: null });
    const actions = (await e.db.db.select({ action: auditLog.action }).from(auditLog)).map((r) => r.action);
    expect(actions.filter((a) => a.startsWith("ops.fault."))).toEqual(["ops.fault.arm_offset", "ops.fault.disarm"]);
  });

  it("parses the fault forms as text into cents", () => {
    const form = (fields: Record<string, string>) => {
      const f = new FormData();
      for (const [k, v] of Object.entries(fields)) f.set(k, v);
      return f;
    };
    expect(parseSettlementOffset(form({ amount: "9.00" }))).toEqual({ ok: true, value: { cents: 900 } });
    expect(parseSettlementOffset(form({ amount: "abc" }))).toMatchObject({ ok: false });
    expect(parseSettlementOffset(form({ amount: "1000.01" }))).toMatchObject({ ok: false });
    expect(parseLostWebhooksFund(form({ amount: "200.00", sender: "LOST WEBHOOK CO" }))).toEqual({
      ok: true,
      value: { amountCents: 20000, sender: "LOST WEBHOOK CO" },
    });
  });
});
