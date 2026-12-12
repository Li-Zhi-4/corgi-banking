import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { appState, webhookDeliveries } from "@/lib/db/schema";
import { EVENTS_CURSOR_KEY, pollEvents } from "@/lib/increase/poller";
import { deliver, eventRow, expectBalances, journalsOf, useTestEnv } from "./helpers/env";

describe("events poller", () => {
  const env = useTestEnv();

  it("ingests events no webhook delivered, and stores a watermark", async () => {
    const e = env();
    e.increase.fund(50000);
    const auth = e.increase.authorize(8000);
    const settle = e.increase.settle(auth.pendingId, 6500);
    e.increase.reverse(auth.pendingId);

    const result = await pollEvents(e.deps);

    expect(result.outcomes.failed).toBe(0);
    expect(result.listed).toBe(e.increase.emitted.length);
    expect(result.watermark).toBe(e.increase.emitted.at(-1)!.created_at);
    await expectBalances(e, 43500, 43500);
    const [cursor] = await e.db.db.select().from(appState).where(eq(appState.key, EVENTS_CURSOR_KEY));
    expect(cursor.value).toMatchObject({ watermark: result.watermark });
    const settlement = (await journalsOf(e)).find((j) => j.kind === "card_settlement")!;
    expect(settlement).toMatchObject({ source: "poller", key: `txn:${settle.transactionId}` });
  });

  it("doesn't re-ingest events it or the webhook already applied", async () => {
    const e = env();
    const funded = e.increase.fund(50000);
    await deliver(e, funded.events); // the webhook got these
    e.increase.authorize(8000); // these were missed

    const first = await pollEvents(e.deps);
    expect(first).toMatchObject({ alreadyKnown: funded.events.length, outcomes: { applied: 2 } });
    const second = await pollEvents(e.deps);
    expect(second.outcomes).toEqual({ applied: 0, skipped: 0, duplicate_ignored: 0, failed: 0 });
    const deliveries = await e.db.db.select().from(webhookDeliveries);
    expect(deliveries).toHaveLength(funded.events.length + 2);
    await expectBalances(e, 50000, 42000);
  });

  it("retries failed events", async () => {
    const e = env();
    const funded = e.increase.fund(50000);
    e.increase.failOnce(funded.transactionId);
    await deliver(e, funded.events);
    const txnEvent = funded.events.find((ev) => ev.category === "transaction.created")!;
    expect((await eventRow(e, txnEvent.id))[0].status).toBe("failed");
    await expectBalances(e, 0, 0);

    const result = await pollEvents(e.deps);
    expect(result.retried).toBe(1);
    expect((await eventRow(e, txnEvent.id))[0].status).toBe("applied");
    await expectBalances(e, 50000, 50000);
  });

  it("looks back from the watermark for events that become visible late", async () => {
    const e = env();
    e.increase.fund(50000);
    await pollEvents(e.deps);
    // An event stamped slightly before the watermark, listed only now.
    const late = e.increase.authorize(8000);
    late.events.forEach((ev) => (ev.created_at = "2026-12-12T18:41:50Z"));
    e.increase.emitted.splice(-late.events.length, late.events.length, ...late.events.map((ev) => ({ ...ev })));
    const result = await pollEvents(e.deps, { lookbackSeconds: 3600 });
    expect(result.outcomes.applied).toBe(2);
    await expectBalances(e, 50000, 42000);
  });
});
