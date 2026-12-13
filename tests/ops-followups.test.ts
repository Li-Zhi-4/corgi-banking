import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { getCurrentAccount } from "@/lib/accounts/current";
import { discrepancies, externalObjects, profiles } from "@/lib/db/schema";
import { ingestEvent } from "@/lib/increase/ingest";
import { getBalances } from "@/lib/ledger/balances";
import { replayForOps } from "@/lib/ops/events";
import { type ReconDeps, runReconciliation } from "@/lib/recon/engine";
import { armOffset } from "@/lib/faults/actions";
import { hasOutstandingFault } from "@/lib/faults/state";
import { resyncObject } from "@/lib/increase/ingest";
import { LOST_WEBHOOKS_FUNDING, authorize, fund, fundWithLostWebhooks, openAccount, resetDemo, settleFinal } from "@/lib/sandbox/actions";
import { getOpenHolds } from "@/lib/sandbox/options";
import { OPS_ACTOR } from "./helpers/fake-faults";
import { type TestEnv, deliver, useTestEnv } from "./helpers/env";
import { type SandboxEnv, useSandboxEnv } from "./helpers/fake-sandbox";

/** P6: the small fixes from the wave-1 reviews, one describe each. */

function recon(e: TestEnv, seconds = 1): ReconDeps {
  const now = new Date(Date.parse(e.increase.now()) + seconds * 1000);
  return { db: e.db.db, increase: e.increase, now: () => now };
}

describe("follow-up 1: one unmapped case per suspense posting", () => {
  const env = useTestEnv();

  it("ingestion and reconciliation open the same `unmapped` case, not two", async () => {
    const e = env();
    const { transactionId, events } = e.increase.postTransaction("interest_payment", 123, "INTEREST");
    await deliver(e, events);

    const first = await runReconciliation(recon(e), { businessAccountId: e.businessAccountId, triggeredBy: null, graceSeconds: 0 });
    expect(first.summary.unmapped).toBe(1);
    const second = await runReconciliation(recon(e, 2), { businessAccountId: e.businessAccountId, triggeredBy: null, graceSeconds: 0 });
    expect(second.summary.unmapped).toBe(1);

    const cases = await e.db.db.select().from(discrepancies);
    expect(cases).toHaveLength(1);
    expect(cases[0]).toMatchObject({
      type: "unmapped",
      objectType: "transaction",
      externalId: transactionId,
      status: "open",
      lastSeenRunId: second.runId,
    });
  });
});

describe("follow-up 6: Retry reaches an event that failed before its object was mirrored", () => {
  const sandboxEnv = useSandboxEnv();

  async function opsDeps(e: SandboxEnv) {
    await e.db.db.insert(profiles).values({ id: OPS_ACTOR.userId, email: OPS_ACTOR.email, displayName: OPS_ACTOR.displayName, role: "ops" });
    const deps = { ...e.deps, actor: OPS_ACTOR };
    expect(await openAccount(deps, { name: "Corgi Coffee Co" })).toMatchObject({ ok: true });
    return deps;
  }

  it("the first fetch fails, so there's no mirror row; Retry finds the stored event and applies it", async () => {
    const e = sandboxEnv();
    const deps = await opsDeps(e);
    const funded = e.increase.fund(20000);
    const created = funded.events.find((ev) => ev.category === "transaction.created")!;

    e.increase.failOnce(funded.transactionId);
    const first = await ingestEvent({ db: e.db.db, increase: e.increase }, { event: created, source: "increase_push" });
    expect(first.outcome).toBe("failed");
    expect(await e.db.db.select().from(externalObjects).where(eq(externalObjects.externalId, funded.transactionId))).toEqual([]);

    const retried = await replayForOps(deps, { eventId: created.id, mode: "retry" });
    expect(retried).toMatchObject({ ok: true, before: { status: "failed" }, after: { status: "applied" } });
    const account = await getCurrentAccount(e.db.db);
    expect((await getBalances(e.db.db, account!.id)).ledgerCents).toBe(20000);
  });
});

describe("follow-up 2: drawer actions while a simulated fault is outstanding", () => {
  const sandboxEnv = useSandboxEnv();

  async function opsDeps(e: SandboxEnv) {
    await e.db.db.insert(profiles).values({ id: OPS_ACTOR.userId, email: OPS_ACTOR.email, displayName: OPS_ACTOR.displayName, role: "ops" });
    const deps = { ...e.deps, actor: OPS_ACTOR };
    expect(await openAccount(deps, { name: "Corgi Coffee Co" })).toMatchObject({ ok: true });
    expect(await fund(deps, { amountCents: 50000, sender: "Acme Payroll", availableInMinutes: null })).toMatchObject({ ok: true });
    return deps;
  }

  it("with lost webhooks outstanding, a later action stops after one poll and blames the fault; re-sync clears it", async () => {
    const e = sandboxEnv();
    const deps = await opsDeps(e);
    const account = (await getCurrentAccount(e.db.db))!;
    expect(await hasOutstandingFault(e.db.db, account.id)).toBe(false);

    const lost = await fundWithLostWebhooks(deps, LOST_WEBHOOKS_FUNDING);
    expect(lost.ok).toBe(true);
    expect(await hasOutstandingFault(e.db.db, account.id)).toBe(true);

    const auth = await authorize(deps, { amountCents: 1000, merchant: "Blue Bottle Coffee" });
    expect(auth.sync).toMatchObject({ polls: 1, matchesBank: false, faultExplains: true });

    await resyncObject(e.deps, { objectType: "inbound_ach_transfer", externalId: lost.responseIds!.inbound_ach_transfer_id as string });
    expect(await hasOutstandingFault(e.db.db, account.id)).toBe(false);
    const [hold] = await getOpenHolds(e.db.db, account.id);
    const settled = await settleFinal(deps, { pendingTransactionId: hold.pendingTransactionId, amountCents: 1000 });
    expect(settled.sync).toMatchObject({ matchesBank: true });
    expect(settled.sync?.faultExplains).toBeUndefined();
  });

  it("with an uncorrected fault-injected settlement, later actions stop early; another account's fault doesn't count", async () => {
    const e = sandboxEnv();
    const deps = await opsDeps(e);
    const account = (await getCurrentAccount(e.db.db))!;
    await armOffset(deps, { cents: 900 });
    await authorize(deps, { amountCents: 8000, merchant: "Blue Bottle Coffee" });
    const [hold] = await getOpenHolds(e.db.db, account.id);
    await settleFinal(deps, { pendingTransactionId: hold.pendingTransactionId, amountCents: 6500 });
    expect(await hasOutstandingFault(e.db.db, account.id)).toBe(true);

    const next = await authorize(deps, { amountCents: 1000, merchant: "Blue Bottle Coffee" });
    expect(next.sync).toMatchObject({ polls: 1, matchesBank: false, faultExplains: true });

    // Reset demo archives that account; the new one has no fault of its own.
    expect(await resetDemo(deps)).toMatchObject({ ok: true });
    const fresh = (await getCurrentAccount(e.db.db))!;
    expect(fresh.id).not.toBe(account.id);
    expect(await hasOutstandingFault(e.db.db, fresh.id)).toBe(false);
  });
});
