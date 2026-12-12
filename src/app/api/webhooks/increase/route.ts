import { getEnv } from "@/lib/env";
import { verifyIncreaseWebhook } from "@/lib/increase/verify";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * B0: verify and log only. No DB writes yet; ingestion (PLAN §D5) arrives in B2.
 * The body is read raw, before any parsing, because the signature covers the exact bytes.
 */
export async function POST(req: Request): Promise<Response> {
  const rawBody = await req.text();
  const webhookId = req.headers.get("webhook-id");

  const secret = getEnv().INCREASE_WEBHOOK_SECRET;
  if (!secret) {
    console.error(
      JSON.stringify({ msg: "increase_webhook_rejected", reason: "INCREASE_WEBHOOK_SECRET is not set", webhook_id: webhookId }),
    );
    return Response.json({ error: "webhook secret not configured" }, { status: 500 });
  }

  const result = verifyIncreaseWebhook({ rawBody, headers: req.headers, secret });
  if (!result.ok) {
    console.warn(JSON.stringify({ msg: "increase_webhook_rejected", reason: result.reason, webhook_id: webhookId }));
    return Response.json({ error: "invalid signature" }, { status: 400 });
  }

  const { event } = result;
  console.log(
    JSON.stringify({
      msg: "increase_webhook_verified",
      webhook_id: result.eventId,
      category: event.category,
      associated_object_type: event.associated_object_type,
      associated_object_id: event.associated_object_id,
    }),
  );
  return Response.json({ ok: true });
}
