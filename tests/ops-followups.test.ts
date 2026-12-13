import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { getCurrentAccount } from "@/lib/accounts/current";
import { discrepancies, externalObjects, profiles } from "@/lib/db/schema";
import { ingestEvent } from "@/lib/increase/ingest";
import { getBalances } from "@/lib/ledger/balances";
import { replayForOps } from "@/lib/ops/events";
import { type ReconDeps, runReconciliation } from "@/lib/recon/engine";
import { openAccount } from "@/lib/sandbox/actions";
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
