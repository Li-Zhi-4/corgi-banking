import { describe, expect, it } from "vitest";
import { profiles } from "@/lib/db/schema";
import { ReconRunError, runReconciliation } from "@/lib/recon/engine";
import { getRun, getRunItems, listRuns, parseResultFilter } from "@/lib/recon/runs";
import { type TestEnv, deliver, useTestEnv } from "./helpers/env";

/** The reconciliation pages' read models. */

const OPS_ID = "22222222-2222-4222-8222-222222222222";

function run(e: TestEnv, seconds: number, triggeredBy: string | null = null) {
  const now = new Date(Date.parse(e.increase.now()) + seconds * 1000);
  return runReconciliation({ db: e.db.db, increase: e.increase, now: () => now }, { businessAccountId: e.businessAccountId, triggeredBy, graceSeconds: 0 });
}

describe("reconciliation read models", () => {
  const env = useTestEnv();

  it("lists runs newest first with who ran them, and a failed run's error", async () => {
    const e = env();
    await e.db.db.insert(profiles).values({ id: OPS_ID, email: "ops@example.com", displayName: "Ops A", role: "ops" });
    await deliver(e, e.increase.fund(50000).events);
    const ok = await run(e, 1, OPS_ID);
    e.increase.failNextList();
    const failure = (await run(e, 2).catch((err: unknown) => err)) as ReconRunError;

    const runs = await listRuns(e.db.db, e.businessAccountId);
    expect(runs.map((r) => [r.id, r.status, r.triggeredByName])).toEqual([
      [failure.runId, "failed", null],
      [ok.runId, "completed", "Ops A"],
    ]);
    expect(runs[0]).toMatchObject({ summary: null, error: "503: Increase is unavailable" });
    expect(runs[1]).toMatchObject({ summary: ok.summary, error: null, oursLedgerCents: 50000, bankCurrentCents: 50000 });
    expect(await getRun(e.db.db, ok.runId)).toEqual(runs[1]);
    expect(await getRun(e.db.db, 999_999)).toBeNull();
  });

  it("puts problems first, then timing, then matched, with each item's case", async () => {
    const e = env();
    await deliver(e, e.increase.fund(50000).events);
    const missing = e.increase.fund(100);
    const { runId } = await run(e, 1);

    const items = await getRunItems(e.db.db, runId);
    expect(items.map((i) => i.result)).toEqual(["missing_in_ledger", "matched"]);
    expect(items[0]).toMatchObject({ externalId: missing.transactionId, discrepancyType: "missing_in_ledger", discrepancyStatus: "open" });
    expect(items[1]).toMatchObject({ discrepancyId: null, discrepancyType: null });
  });

  it("accepts only known results as a filter", () => {
    expect(parseResultFilter("timing")).toBe("timing");
    expect(parseResultFilter("unmapped")).toBeNull();
    expect(parseResultFilter(undefined)).toBeNull();
    expect(parseResultFilter(["timing"])).toBeNull();
  });
});
