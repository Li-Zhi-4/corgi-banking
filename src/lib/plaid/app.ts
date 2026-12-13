import type { PlaidLinker } from "@/lib/payments/link-bank";
import { createPlaidClient } from "./client";

let cached: PlaidLinker | undefined;

/** The app's Plaid sandbox client, as the parts Link bank uses. */
export function getPlaid(): PlaidLinker {
  cached ??= createPlaidClient() as unknown as PlaidLinker;
  return cached;
}
