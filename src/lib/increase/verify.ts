import { createHmac } from "node:crypto";
import type { UnwrapWebhookEvent } from "increase/resources/events";
import { INCREASE_SANDBOX_BASE_URL, createIncreaseClient } from "./client";

/**
 * Increase signs webhooks per Standard Webhooks:
 * - headers `webhook-id` (the event ID), `webhook-timestamp` (unix seconds), `webhook-signature`
 * - signature = base64(HMAC-SHA256(raw secret bytes, `${id}.${timestamp}.${rawBody}`)), sent as `v1,<sig>`;
 *   several space-separated values while secrets rotate
 * - timestamps more than 300 s from now are rejected
 *
 * Verification uses the SDK's `events.unwrap()` (backed by the `standardwebhooks` package:
 * constant-time compare, ±300 s tolerance). It must be given the raw body string, before any parsing.
 */

export type IncreaseWebhookEvent = UnwrapWebhookEvent;

export type WebhookVerification =
  | { ok: true; eventId: string; event: IncreaseWebhookEvent }
  | { ok: false; reason: string };

// Used only for its webhook helper. It never makes API calls, so the key is a placeholder.
const verifier = createIncreaseClient({
  apiKey: "verify-only-no-api-calls",
  baseURL: INCREASE_SANDBOX_BASE_URL,
});

function toHeaderRecord(headers: Headers | Record<string, string>): Record<string, string> {
  const entries = headers instanceof Headers ? [...headers.entries()] : Object.entries(headers);
  return Object.fromEntries(entries.map(([k, v]) => [k.toLowerCase(), v]));
}

export function verifyIncreaseWebhook(input: {
  rawBody: string;
  headers: Headers | Record<string, string>;
  secret: string;
}): WebhookVerification {
  if (!input.secret) return { ok: false, reason: "Webhook secret is not configured" };
  const headers = toHeaderRecord(input.headers);
  try {
    const event = verifier.events.unwrap(input.rawBody, { headers, key: input.secret });
    return { ok: true, eventId: headers["webhook-id"], event };
  } catch (error) {
    // Library messages are fixed strings ("No matching signature found", "Message timestamp too old", ...)
    // and never contain the secret or the body.
    return { ok: false, reason: error instanceof Error ? error.message : "Verification failed" };
  }
}

/**
 * Produces a `webhook-signature` value. Used by tests, and by ops Replay (B5), which re-posts a stored
 * body to our own endpoint with a fresh timestamp so it goes through the same front door.
 */
export function signIncreaseWebhook(input: {
  id: string;
  timestamp: number;
  rawBody: string;
  secret: string;
}): string {
  const digest = createHmac("sha256", Buffer.from(input.secret, "utf8"))
    .update(`${input.id}.${input.timestamp}.${input.rawBody}`)
    .digest("base64");
  return `v1,${digest}`;
}
