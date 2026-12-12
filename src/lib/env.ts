import { z } from "zod";

/**
 * Server environment, validated lazily on first use (not at import time, so
 * `next build` and tests don't need every secret).
 *
 * Errors name the missing or invalid variables only. They never include values.
 */

const required = z.string().trim().min(1);

const serverEnvSchema = z.object({
  INCREASE_API_KEY: required,
  INCREASE_BASE_URL: z.url(),
  // Optional until the first Vercel deploy creates the Increase event subscription.
  // The webhook route returns 500 with a clear log line while it is missing.
  INCREASE_WEBHOOK_SECRET: required.optional(),

  PLAID_CLIENT_ID: required,
  PLAID_SECRET: required,
  PLAID_ENV: z.literal("sandbox"),

  DATABASE_URL: required,
  NEXT_PUBLIC_SUPABASE_URL: z.url(),
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: required,
  SUPABASE_SECRET_KEY: required,

  // Tooling only: migrations and tests. Not needed by the running app.
  DIRECT_URL: required.optional(),
  TEST_DATABASE_URL: required.optional(),

  DEMO_MODE: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
});

export type ServerEnv = z.infer<typeof serverEnvSchema>;

type EnvSource = Record<string, string | undefined>;

/** Pure parse, for tests. Empty strings count as missing. */
export function parseServerEnv(source: EnvSource): ServerEnv {
  const cleaned: EnvSource = {};
  for (const [key, value] of Object.entries(source)) {
    cleaned[key] = value === "" ? undefined : value;
  }
  const result = serverEnvSchema.safeParse(cleaned);
  if (!result.success) {
    const names = [...new Set(result.error.issues.map((issue) => String(issue.path[0])))].sort();
    throw new Error(`Missing or invalid environment variables: ${names.join(", ")}`);
  }
  return result.data;
}

let cached: ServerEnv | undefined;

export function getEnv(): ServerEnv {
  cached ??= parseServerEnv(process.env);
  return cached;
}
