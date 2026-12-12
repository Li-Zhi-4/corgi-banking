import { getDb } from "@/lib/db/client";
import { getEnv } from "@/lib/env";
import { getIncrease } from "@/lib/increase/client";
import { handleIncreaseWebhook } from "@/lib/increase/webhook-handler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Increase webhooks: verify the signature on the raw body, then ingest (PLAN §D5).
 * The body is read raw, before any parsing, because the signature covers the exact bytes.
 */
export async function POST(req: Request): Promise<Response> {
  const secret = getEnv().INCREASE_WEBHOOK_SECRET;
  if (!secret) {
    console.error(
      JSON.stringify({
        msg: "increase_webhook_rejected",
        reason: "INCREASE_WEBHOOK_SECRET is not set",
        webhook_id: req.headers.get("webhook-id"),
      }),
    );
    return Response.json({ error: "webhook secret not configured" }, { status: 500 });
  }
  return handleIncreaseWebhook(req, { db: getDb(), increase: getIncrease(), secret });
}
