import { PlaidClient, PlaidEnvironment } from "plaid";
import { getEnv } from "@/lib/env";

/**
 * Plaid sandbox client. getEnv() only accepts PLAID_ENV=sandbox, and the environment
 * is pinned here too.
 *
 * Never log a raw Plaid error: log only `statusCode` and `body` (see describePlaidError).
 */
export function createPlaidClient(): PlaidClient {
  const env = getEnv();
  return new PlaidClient({
    environment: PlaidEnvironment.Sandbox,
    clientId: env.PLAID_CLIENT_ID,
    secret: env.PLAID_SECRET,
  });
}
