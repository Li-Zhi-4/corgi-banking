import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signIncreaseWebhook } from "@/lib/increase/verify";

const secret = "route_test_secret_not_real";
const baseEnv = {
  INCREASE_API_KEY: "fake_increase_key",
  INCREASE_BASE_URL: "https://sandbox.increase.com",
  PLAID_CLIENT_ID: "fake_plaid_client",
  PLAID_SECRET: "fake_plaid_secret",
  PLAID_ENV: "sandbox",
  DATABASE_URL: "postgresql://user:fake@localhost:6543/postgres",
  NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_fake",
  SUPABASE_SECRET_KEY: "sb_secret_fake",
};

const rawBody = JSON.stringify({
  id: "event_route_1",
  category: "pending_transaction.created",
  associated_object_type: "pending_transaction",
  associated_object_id: "pending_transaction_route_1",
  created_at: "2026-12-12T17:00:00Z",
  type: "event",
});

async function loadRoute(env: Record<string, string>) {
  vi.resetModules(); // getEnv() caches, so each test gets a fresh module graph
  for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
  return import("@/app/api/webhooks/increase/route");
}

function signedRequest(opts: { body?: string; signWith?: string } = {}) {
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = signIncreaseWebhook({
    id: "event_route_1",
    timestamp,
    rawBody: rawBody,
    secret: opts.signWith ?? secret,
  });
  return new Request("http://localhost/api/webhooks/increase", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "webhook-id": "event_route_1",
      "webhook-timestamp": String(timestamp),
      "webhook-signature": signature,
    },
    body: opts.body ?? rawBody,
  });
}

describe("POST /api/webhooks/increase", () => {
  let log: ReturnType<typeof vi.spyOn>;
  let warn: ReturnType<typeof vi.spyOn>;
  let error: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.unstubAllEnvs();
    vi.stubEnv("INCREASE_WEBHOOK_SECRET", "");
    log = vi.spyOn(console, "log").mockImplementation(() => {});
    warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    error = vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it("returns 200 and logs one JSON line for a valid delivery", async () => {
    const { POST } = await loadRoute({ ...baseEnv, INCREASE_WEBHOOK_SECRET: secret });
    const res = await POST(signedRequest());
    expect(res.status).toBe(200);
    expect(log).toHaveBeenCalledTimes(1);
    expect(JSON.parse(log.mock.calls[0][0] as string)).toEqual({
      msg: "increase_webhook_verified",
      webhook_id: "event_route_1",
      category: "pending_transaction.created",
      associated_object_type: "pending_transaction",
      associated_object_id: "pending_transaction_route_1",
    });
  });

  it("returns 400 for a bad signature and logs the reason, not the body", async () => {
    const { POST } = await loadRoute({ ...baseEnv, INCREASE_WEBHOOK_SECRET: secret });
    const res = await POST(signedRequest({ signWith: "wrong_secret_not_real" }));
    expect(res.status).toBe(400);
    expect(log).not.toHaveBeenCalled();
    const line = warn.mock.calls[0][0] as string;
    expect(JSON.parse(line)).toMatchObject({ reason: "No matching signature found", webhook_id: "event_route_1" });
    expect(line).not.toContain("pending_transaction_route_1");
  });

  it("returns 400 for a tampered body", async () => {
    const { POST } = await loadRoute({ ...baseEnv, INCREASE_WEBHOOK_SECRET: secret });
    const tampered = rawBody.replace("pending_transaction_route_1", "pending_transaction_route_2");
    expect(tampered).not.toBe(rawBody);
    const res = await POST(signedRequest({ body: tampered }));
    expect(res.status).toBe(400);
  });

  it("returns 500 with a clear log line when the secret is not configured", async () => {
    const { POST } = await loadRoute(baseEnv);
    const res = await POST(signedRequest());
    expect(res.status).toBe(500);
    expect(JSON.parse(error.mock.calls[0][0] as string)).toMatchObject({
      reason: "INCREASE_WEBHOOK_SECRET is not set",
    });
  });
});
