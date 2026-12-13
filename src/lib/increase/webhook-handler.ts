import { type DeliverySource, webhookDeliveries } from "@/lib/db/schema";
import { type IngestDeps, ingestEvent } from "./ingest";
import { parseIncreaseEventBody } from "./types";
import { verifyIncreaseWebhook } from "./verify";

/**
 * Our own deliveries (the Sandbox drawer's Replay and Inject duplicate) say so in this header, so the
 * delivery log shows `ops_replay` or `demo_forged` rather than `increase_push`. It is read only after
 * the signature verifies, so only a holder of the webhook secret (Increase or this app) can set it,
 * and it only labels the delivery: ingestion is the same whatever it says.
 */
export const DELIVERY_SOURCE_HEADER = "corgi-delivery-source";
const SELF_DELIVERY_SOURCES: ReadonlySet<DeliverySource> = new Set(["ops_replay", "demo_forged"]);

function deliverySource(headers: Headers): DeliverySource {
  const value = headers.get(DELIVERY_SOURCE_HEADER) as DeliverySource | null;
  return value && SELF_DELIVERY_SOURCES.has(value) ? value : "increase_push";
}

/**
 * POST /api/webhooks/increase, minus the env lookup (so tests can pass a test DB and a fake client).
 *
 * - Bad signature: 400, a delivery row with `invalid_signature`, and no event row.
 * - Otherwise: ingest, and answer 200 whatever the outcome, including `failed`. The event is
 *   stored with its error; sandbox never retries, so recovery is ours (poller, Retry, Re-sync).
 * - 500 only if we couldn't store anything at all.
 *
 * Log lines carry IDs and outcomes only, never the body or the secret.
 */
export async function handleIncreaseWebhook(
  req: Request,
  deps: IngestDeps & { secret: string },
): Promise<Response> {
  const rawBody = await req.text();
  const webhookId = req.headers.get("webhook-id")?.slice(0, 200) ?? null;

  const verification = verifyIncreaseWebhook({ rawBody, headers: req.headers, secret: deps.secret });
  if (!verification.ok) {
    console.warn(JSON.stringify({ msg: "increase_webhook_rejected", reason: verification.reason, webhook_id: webhookId }));
    await recordRejectedDelivery(deps, webhookId, verification.reason, 400);
    return Response.json({ error: "invalid signature" }, { status: 400 });
  }

  let event;
  try {
    event = parseIncreaseEventBody(verification.event);
  } catch {
    console.warn(JSON.stringify({ msg: "increase_webhook_rejected", reason: "malformed event body", webhook_id: webhookId }));
    await recordRejectedDelivery(deps, webhookId, "malformed event body", 400, true);
    return Response.json({ error: "malformed event body" }, { status: 400 });
  }

  const source = deliverySource(req.headers);
  try {
    const result = await ingestEvent(deps, {
      event,
      rawBody: verification.event,
      source,
      signatureValid: true,
      httpStatus: 200,
    });
    const line = {
      msg: "increase_webhook_ingested",
      event_id: event.id,
      source,
      category: event.category,
      associated_object_id: event.associated_object_id,
      outcome: result.outcome,
      journals: result.journalIds.length,
      ...(result.skipReason ? { skip_reason: result.skipReason } : {}),
      ...(result.error ? { error: result.error } : {}),
    };
    if (result.outcome === "failed") console.error(JSON.stringify(line));
    else console.log(JSON.stringify(line));
    return Response.json({ ok: true, outcome: result.outcome });
  } catch (error) {
    console.error(
      JSON.stringify({
        msg: "increase_webhook_store_failed",
        event_id: event.id,
        error: error instanceof Error ? error.message : "unknown error",
      }),
    );
    return Response.json({ error: "could not store event" }, { status: 500 });
  }
}

async function recordRejectedDelivery(
  deps: IngestDeps,
  webhookId: string | null,
  reason: string,
  httpStatus: number,
  signatureValid = false,
): Promise<void> {
  try {
    await deps.db.insert(webhookDeliveries).values({
      increaseEventId: webhookId,
      source: "increase_push",
      signatureValid,
      outcome: signatureValid ? "failed" : "invalid_signature",
      error: reason.slice(0, 500),
      httpStatus,
    });
  } catch (error) {
    // Best effort: a rejected delivery is still rejected if we can't log it.
    console.error(
      JSON.stringify({
        msg: "increase_webhook_reject_log_failed",
        webhook_id: webhookId,
        error: error instanceof Error ? error.message : "unknown error",
      }),
    );
  }
}
