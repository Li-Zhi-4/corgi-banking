import { describe, expect, it } from "vitest";
import { discrepancies } from "@/lib/db/schema";
import { type ReconDeps, runReconciliation } from "@/lib/recon/engine";
import { type TestEnv, deliver, useTestEnv } from "./helpers/env";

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
