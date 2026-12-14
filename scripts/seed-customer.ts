/**
 * Seeds a second customer for the ops customer switcher: "Pembroke Bakery", a real Increase sandbox
 * account with a card, marked as another customer (the owner sign-in never sees it). Then gives it
 * a little activity through the same sandbox actions the drawer uses:
 *
 *   +$2,400.00 by ACH from SQUARE PAYOUTS (accepted)
 *   −$186.40 card purchase at RESTAURANT DEPOT, authorized and settled
 *   −$45.00 card hold at WELSH DAIRY CO, left pending
 *
 *   pnpm seed:customer --db=local      the local Docker DB (corgi_test), for `pnpm dev:local`
 *   pnpm seed:customer --db=supabase   production (DIRECT_URL)
 *
 * Safe to re-run: if the customer is already open it does nothing. Creates real objects on the
 * Increase sandbox (the client refuses any other base URL). Prints IDs and amounts only.
 */
import { config } from "dotenv";
import { and, eq, sql } from "drizzle-orm";
import { OTHER_CUSTOMERS_KEY, getAccountById } from "../src/lib/accounts/current";
import type { Session } from "../src/lib/auth/session";
import { createTestDb } from "../src/lib/db/client";
import { businessAccounts, profiles } from "../src/lib/db/schema";
import { getEnv } from "../src/lib/env";
import { createIncreaseClient } from "../src/lib/increase/client";
import { getBalances } from "../src/lib/ledger/balances";
import { formatCents } from "../src/lib/money";
import { type SandboxResult, authorize, fund, openOtherCustomer, settleFinal } from "../src/lib/sandbox/actions";
import type { SandboxDeps, SandboxIncrease } from "../src/lib/sandbox/types";

config({ path: ".env.local", quiet: true });

const NAME = "Pembroke Bakery";

function requireOk(result: SandboxResult, what: string): SandboxResult {
  if (!result.ok) throw new Error(`${what} failed: ${result.message}`);
  console.log(`  ✓ ${result.message}`);
  return result;
}

async function main() {
  const target = process.argv.find((a) => a.startsWith("--db="))?.slice("--db=".length);
  if (target !== "supabase" && target !== "local") throw new Error("Pass --db=supabase or --db=local");
  const env = getEnv();
  const url = target === "supabase" ? process.env.DIRECT_URL : env.TEST_DATABASE_URL;
  if (!url) throw new Error(target === "supabase" ? "Missing DIRECT_URL" : "Missing TEST_DATABASE_URL");
  const handle = createTestDb(url, { max: 2 });
  const db = handle.db;
  try {
    const [existing] = await db
      .select({ id: businessAccounts.id })
      .from(businessAccounts)
      .where(
        and(
          eq(businessAccounts.name, NAME),
          eq(businessAccounts.status, "active"),
          sql`${businessAccounts.id}::text in (select jsonb_array_elements_text(value) from app_state where key = ${OTHER_CUSTOMERS_KEY})`,
        ),
      );
    if (existing) {
      console.log(`${NAME} is already open (${existing.id}). Nothing to do.`);
      return;
    }

    const [p] = await db.select().from(profiles).where(eq(profiles.email, "ops@example.com"));
    if (!p) throw new Error("No ops@example.com profile. Run pnpm seed first.");
    const actor: Session = { userId: p.id, email: p.email, displayName: p.displayName ?? p.email, role: "ops" };
    const increase = createIncreaseClient({ apiKey: env.INCREASE_API_KEY, baseURL: env.INCREASE_BASE_URL }) as unknown as SandboxIncrease;
    const base: SandboxDeps = {
      db,
      increase,
      actor,
      webhookUrl: "http://localhost/api/webhooks/increase",
      webhookSecret: null,
      deliverWebhook: () => Promise.reject(new Error("Not used by the seed")),
      sleep: (ms) => new Promise((r) => setTimeout(r, Math.max(ms, 3000))),
    };

    console.log(`Opening ${NAME} (${target})…`);
    const opened = await openOtherCustomer(base, { name: NAME });
    requireOk(opened.result, "Open");
    const account = opened.account ?? (await getAccountById(db, String(opened.result.responseIds?.account_id ?? "")));
    if (!account) throw new Error("The new account wasn't found.");
    const deps: SandboxDeps = { ...base, account };

    requireOk(await fund(deps, { amountCents: 240000, sender: "SQUARE PAYOUTS", availableInMinutes: null }), "Fund");
    const purchase = requireOk(await authorize(deps, { amountCents: 18640, merchant: "RESTAURANT DEPOT" }), "Authorize");
    const pendingId = purchase.responseIds?.pending_transaction_id;
    if (typeof pendingId !== "string") throw new Error("The authorization has no pending transaction.");
    requireOk(await settleFinal(deps, { pendingTransactionId: pendingId, amountCents: 18640 }), "Settle");
    requireOk(await authorize(deps, { amountCents: 4500, merchant: "WELSH DAIRY CO" }), "Hold");

    const b = await getBalances(db, account.id);
    console.log(`${NAME}: ledger ${formatCents(b.ledgerCents)}, available ${formatCents(b.availableCents)} (${account.id})`);
  } finally {
    await handle.sql.end();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
