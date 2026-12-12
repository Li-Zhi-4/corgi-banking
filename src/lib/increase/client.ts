import Increase from "increase";
import { getEnv } from "@/lib/env";

export const INCREASE_SANDBOX_BASE_URL = "https://sandbox.increase.com";

/** Money rule 9: sandbox only. Refuse anything else, including near-misses. */
export function assertSandboxBaseUrl(baseURL: string | undefined): void {
  if (baseURL !== INCREASE_SANDBOX_BASE_URL) {
    throw new Error(`Refusing to use Increase: INCREASE_BASE_URL must be exactly ${INCREASE_SANDBOX_BASE_URL}`);
  }
}

export function createIncreaseClient(options: {
  apiKey: string;
  baseURL: string;
  webhookSecret?: string | null;
}): Increase {
  assertSandboxBaseUrl(options.baseURL);
  const client = new Increase({
    apiKey: options.apiKey,
    // Always explicit: never let the SDK fall back to its production default.
    baseURL: options.baseURL,
    webhookSecret: options.webhookSecret ?? null,
  });
  // Belt and braces: check what the SDK actually resolved.
  assertSandboxBaseUrl(client.baseURL);
  return client;
}

let cached: Increase | undefined;

/** The app's Increase client, built from validated env on first use. */
export function getIncrease(): Increase {
  if (!cached) {
    const env = getEnv();
    cached = createIncreaseClient({
      apiKey: env.INCREASE_API_KEY,
      baseURL: env.INCREASE_BASE_URL,
      webhookSecret: env.INCREASE_WEBHOOK_SECRET ?? null,
    });
  }
  return cached;
}
