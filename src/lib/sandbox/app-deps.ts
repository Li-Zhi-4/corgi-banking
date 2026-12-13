import { headers } from "next/headers";
import type { Session } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { getEnv } from "@/lib/env";
import { getIncrease } from "@/lib/increase/client";
import type { SandboxDeps, SandboxIncrease } from "./types";
import { ownWebhookUrl } from "./webhook-url";

/** The drawer's dependencies in the running app: the app database, the sandbox client, real HTTP. */
export async function appSandboxDeps(actor: Session): Promise<SandboxDeps> {
  const env = getEnv();
  const increase: SandboxIncrease = getIncrease();
  const host = (await headers()).get("host");
  return {
    db: getDb(),
    increase,
    actor,
    get webhookUrl() {
      return ownWebhookUrl(process.env, host);
    },
    webhookSecret: env.INCREASE_WEBHOOK_SECRET ?? null,
    deliverWebhook: (request) => fetch(request),
  };
}
