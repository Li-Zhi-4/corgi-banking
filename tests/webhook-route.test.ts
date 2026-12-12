import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { webhookDeliveries, webhookEvents } from "@/lib/db/schema";
import { signIncreaseWebhook } from "@/lib/increase/verify";
import { handleIncreaseWebhook } from "@/lib/increase/webhook-handler";
import { expectBalances, journalsOf, useTestEnv } from "./helpers/env";
import type { FakeEvent } from "./helpers/fake-increase";

const secret = "route_test_secret_not_real";

function signedRequest(event: FakeEvent, opts: { body?: string; signWith?: string; timestamp?: number } = {}) {
  const rawBody = JSON.stringify(event);
  const timestamp = opts.timestamp ?? Math.floor(Date.now() / 1000);
  const signature = signIncreaseWebhook({ id: event.id, timestamp, rawBody, secret: opts.signWith ?? secret });
  return new Request("http://localhost/api/webhooks/increase", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "webhook-id": event.id,
      "webhook-timestamp": String(timestamp),
      "webhook-signature": signature,
    },
    body: opts.body ?? rawBody,
  });
}

describe("POST /api/webhooks/increase (handler)", () => {
  const env = useTestEnv();
  let log: ReturnType<typeof vi.spyOn>;
  let warn: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    log = vi.spyOn(console, "log").mockImplementation(() => {});
    warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  const handle = (req: Request) => {
    const e = env();
    return handleIncreaseWebhook(req, { ...e.deps, secret });
  };

  it("verifies, ingests and answers 200 for a valid delivery", async () => {
    const e = env();
    const funded = e.increase.fund(50000);
    for (const event of funded.events) {
      const res = await handle(signedRequest(event));
      expect(res.status).toBe(200);
    }
    await expectBalances(e, 50000, 50000);
    const deliveries = await e.db.db.select().from(webhookDeliveries);
    expect(deliveries.every((d) => d.signatureValid === true && d.httpStatus === 200 && d.source === "increase_push")).toBe(true);
    const line = JSON.parse(log.mock.calls.at(-1)![0] as string);
    expect(line).toMatchObject({ msg: "increase_webhook_ingested", outcome: "applied", journals: 1 });
  });

  it("T15: a bad signature gets 400, a delivery row, and no event row", async () => {
    const e = env();
    const funded = e.increase.fund(50000);
    const event = funded.events.find((ev) => ev.category === "transaction.created")!;

    const res = await handle(signedRequest(event, { signWith: "wrong_secret_not_real" }));

    expect(res.status).toBe(400);
    expect(await e.db.db.select().from(webhookEvents)).toEqual([]);
    expect(await journalsOf(e)).toEqual([]);
    const deliveries = await e.db.db.select().from(webhookDeliveries);
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0]).toMatchObject({
      increaseEventId: event.id,
      outcome: "invalid_signature",
      signatureValid: false,
      httpStatus: 400,
    });
    // The log line has the reason, not the body.
    const line = warn.mock.calls[0][0] as string;
    expect(JSON.parse(line)).toMatchObject({ reason: "No matching signature found", webhook_id: event.id });
    expect(line).not.toContain(funded.transactionId);
    expect(e.increase.calls).toEqual([]);
  });

  it("T15: a tampered body gets 400", async () => {
    const e = env();
    const event = e.increase.fund(50000).events.at(-1)!;
    const tampered = JSON.stringify({ ...event, associated_object_id: "sandbox_transaction_someone_elses" });
    const res = await handle(signedRequest(event, { body: tampered }));
    expect(res.status).toBe(400);
    expect(await e.db.db.select().from(webhookEvents)).toEqual([]);
  });

  it("T15: an old timestamp gets 400", async () => {
    const e = env();
    const event = e.increase.fund(50000).events.at(-1)!;
    const res = await handle(signedRequest(event, { timestamp: Math.floor(Date.now() / 1000) - 600 }));
    expect(res.status).toBe(400);
    expect(await e.db.db.select().from(webhookEvents)).toEqual([]);
  });

  it("answers 200 even when applying fails, with the failure stored", async () => {
    const e = env();
    const funded = e.increase.fund(50000);
    const event = funded.events.find((ev) => ev.category === "transaction.created")!;
    e.increase.failOnce(funded.transactionId);
    const res = await handle(signedRequest(event));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, outcome: "failed" });
    const [row] = await e.db.db.select().from(webhookEvents);
    expect(row).toMatchObject({ status: "failed" });
  });
});

describe("POST /api/webhooks/increase (route)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it("returns 500 with a clear log line when the secret is not configured", async () => {
    vi.resetModules(); // getEnv() caches
    vi.stubEnv("INCREASE_API_KEY", "fake_increase_key");
    vi.stubEnv("INCREASE_BASE_URL", "https://sandbox.increase.com");
    vi.stubEnv("INCREASE_WEBHOOK_SECRET", "");
    vi.stubEnv("PLAID_CLIENT_ID", "fake_plaid_client");
    vi.stubEnv("PLAID_SECRET", "fake_plaid_secret");
    vi.stubEnv("PLAID_ENV", "sandbox");
    vi.stubEnv("DATABASE_URL", "postgresql://user:fake@localhost:6543/postgres");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "sb_publishable_fake");
    vi.stubEnv("SUPABASE_SECRET_KEY", "sb_secret_fake");
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { POST } = await import("@/app/api/webhooks/increase/route");

    const res = await POST(new Request("http://localhost/api/webhooks/increase", { method: "POST", body: "{}" }));

    expect(res.status).toBe(500);
    expect(JSON.parse(error.mock.calls[0][0] as string)).toMatchObject({ reason: "INCREASE_WEBHOOK_SECRET is not set" });
  });
});
