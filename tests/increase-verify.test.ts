import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signIncreaseWebhook, verifyIncreaseWebhook } from "@/lib/increase/verify";

const secret = "test_webhook_secret_not_real";
const otherSecret = "a_different_secret_not_real";
const NOW = new Date("2026-12-12T17:00:00Z");
const nowSeconds = Math.floor(NOW.getTime() / 1000);

const rawBody = JSON.stringify({
  id: "event_test_123",
  category: "transaction.created",
  associated_object_type: "transaction",
  associated_object_id: "transaction_test_456",
  created_at: "2026-12-12T17:00:00Z",
  type: "event",
});

function headersFor(opts: { body?: string; signWith?: string; timestamp?: number; signature?: string } = {}) {
  const timestamp = opts.timestamp ?? nowSeconds;
  const signature =
    opts.signature ??
    signIncreaseWebhook({ id: "event_test_123", timestamp, rawBody: opts.body ?? rawBody, secret: opts.signWith ?? secret });
  return {
    "webhook-id": "event_test_123",
    "webhook-timestamp": String(timestamp),
    "webhook-signature": signature,
  };
}

describe("verifyIncreaseWebhook", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("accepts a valid signature and returns the parsed event", () => {
    const result = verifyIncreaseWebhook({ rawBody, headers: headersFor(), secret });
    expect(result).toMatchObject({
      ok: true,
      eventId: "event_test_123",
      event: { category: "transaction.created", associated_object_id: "transaction_test_456" },
    });
  });

  it("accepts a Headers object with mixed-case names", () => {
    const h = headersFor();
    const headers = new Headers({
      "Webhook-Id": h["webhook-id"],
      "Webhook-Timestamp": h["webhook-timestamp"],
      "Webhook-Signature": h["webhook-signature"],
    });
    expect(verifyIncreaseWebhook({ rawBody, headers, secret }).ok).toBe(true);
  });

  it("rejects a tampered body", () => {
    const tampered = rawBody.replace("transaction_test_456", "transaction_test_999");
    const result = verifyIncreaseWebhook({ rawBody: tampered, headers: headersFor(), secret });
    expect(result).toEqual({ ok: false, reason: "No matching signature found" });
  });

  it("rejects a body that differs only in whitespace (raw body must be used)", () => {
    const reformatted = JSON.stringify(JSON.parse(rawBody), null, 2);
    expect(verifyIncreaseWebhook({ rawBody: reformatted, headers: headersFor(), secret }).ok).toBe(false);
  });

  it("rejects a signature made with the wrong secret", () => {
    const result = verifyIncreaseWebhook({ rawBody, headers: headersFor({ signWith: otherSecret }), secret });
    expect(result).toEqual({ ok: false, reason: "No matching signature found" });
  });

  it("rejects a stale timestamp (more than 300 s old), even if correctly signed", () => {
    const result = verifyIncreaseWebhook({ rawBody, headers: headersFor({ timestamp: nowSeconds - 301 }), secret });
    expect(result).toEqual({ ok: false, reason: "Message timestamp too old" });
  });

  it("accepts a timestamp just inside the window", () => {
    expect(verifyIncreaseWebhook({ rawBody, headers: headersFor({ timestamp: nowSeconds - 299 }), secret }).ok).toBe(true);
  });

  it("rejects a timestamp more than 300 s in the future", () => {
    const result = verifyIncreaseWebhook({ rawBody, headers: headersFor({ timestamp: nowSeconds + 301 }), secret });
    expect(result).toEqual({ ok: false, reason: "Message timestamp too new" });
  });

  it("accepts either of two signatures during secret rotation", () => {
    const sigOld = signIncreaseWebhook({ id: "event_test_123", timestamp: nowSeconds, rawBody, secret: otherSecret });
    const sigNew = signIncreaseWebhook({ id: "event_test_123", timestamp: nowSeconds, rawBody, secret });
    const headers = headersFor({ signature: `${sigOld} ${sigNew}` });
    expect(verifyIncreaseWebhook({ rawBody, headers, secret }).ok).toBe(true);
    expect(verifyIncreaseWebhook({ rawBody, headers, secret: otherSecret }).ok).toBe(true);
    expect(verifyIncreaseWebhook({ rawBody, headers, secret: "third_secret_not_real" }).ok).toBe(false);
  });

  it("rejects missing headers", () => {
    const { "webhook-signature": _omit, ...partial } = headersFor();
    void _omit;
    expect(verifyIncreaseWebhook({ rawBody, headers: partial, secret })).toEqual({
      ok: false,
      reason: "Missing required headers",
    });
  });

  it("rejects when no secret is configured", () => {
    expect(verifyIncreaseWebhook({ rawBody, headers: headersFor(), secret: "" })).toEqual({
      ok: false,
      reason: "Webhook secret is not configured",
    });
  });

  it("never echoes the secret in a failure reason", () => {
    const result = verifyIncreaseWebhook({ rawBody, headers: headersFor({ signWith: otherSecret }), secret });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).not.toContain(secret);
  });
});
