import { and, desc, eq, isNotNull } from "drizzle-orm";
import { getCurrentAccount } from "@/lib/accounts/current";
import type { Session } from "@/lib/auth/session";
import type { Db, Executor } from "@/lib/db/client";
import { auditLog, externalAccounts } from "@/lib/db/schema";
import type { SandboxIncrease } from "@/lib/sandbox/types";

/**
 * Link bank (PLAN §A, owner flow step 7): Plaid Link (sandbox) → `/item/public_token/exchange` →
 * `/auth/get` → an Increase External Account, which becomes the payee for outbound ACH.
 *
 * Plaid tokens never leave the server: not in a result, not in a log line, not in an error message.
 * The access token is stored on `external_accounts` (sandbox only, see README). Only the last four
 * digits of the account number are kept; Increase holds the full number.
 */

/** The part of the Plaid SDK this uses. Each call resolves to the response body. */
export interface PlaidLinker {
  link: {
    createToken(request: {
      user: { client_user_id: string };
      client_name: string;
      products: "auth"[];
      country_codes: "US"[];
      language: string;
    }): PromiseLike<{ link_token: string }>;
  };
  item: { exchangePublicToken(request: { public_token: string }): PromiseLike<{ access_token: string; item_id: string }> };
  auth: {
    get(request: { access_token: string }): PromiseLike<{
      accounts: { account_id: string; mask?: string | null; name: string; subtype?: string | null; type: string }[];
      numbers: { ach: { account_id: string; account: string; routing: string }[] };
      item: { item_id: string; institution_name?: string | null };
    }>;
  };
}

export interface LinkDeps {
  db: Db;
  increase: Pick<SandboxIncrease, "externalAccounts">;
  plaid: PlaidLinker;
  actor: Session;
}

export interface LinkedAccount {
  id: string;
  institutionName: string | null;
  mask: string | null;
  holderName: string | null;
  increaseExternalAccountId: string;
  createdAt: Date;
  /** Linked through Plaid (the owner's own account) or added by hand (someone else's). */
  source: "plaid" | "manual";
}

export type LinkResult = { ok: true; message: string; linked: LinkedAccount } | { ok: false; message: string };

/** Plaid errors as status and error code only: the raw error carries the request, tokens included. */
export function describePlaidError(error: unknown): string {
  const e = error as { statusCode?: number; body?: { error_code?: string; error_message?: string } } | null;
  if (e && typeof e === "object" && (e.statusCode || e.body?.error_code)) {
    return `Plaid ${e.statusCode ?? "error"}${e.body?.error_code ? `: ${e.body.error_code}` : ""}`;
  }
  return "Plaid request failed";
}

export async function createLinkToken(deps: Pick<LinkDeps, "plaid" | "actor">): Promise<string> {
  const response = await deps.plaid.link.createToken({
    user: { client_user_id: deps.actor.userId },
    client_name: "Corgi Banking",
    products: ["auth"],
    country_codes: ["US"],
    language: "en",
  });
  return response.link_token;
}

export async function getLinkedAccounts(exec: Executor, businessAccountId: string): Promise<LinkedAccount[]> {
  const rows = await exec
    .select({
      id: externalAccounts.id,
      institutionName: externalAccounts.institutionName,
      mask: externalAccounts.mask,
      holderName: externalAccounts.holderName,
      increaseExternalAccountId: externalAccounts.increaseExternalAccountId,
      createdAt: externalAccounts.createdAt,
      plaidItemId: externalAccounts.plaidItemId,
    })
    .from(externalAccounts)
    .where(and(eq(externalAccounts.businessAccountId, businessAccountId), isNotNull(externalAccounts.increaseExternalAccountId)))
    .orderBy(desc(externalAccounts.createdAt));
  return rows.map(({ plaidItemId, ...r }) => ({
    ...r,
    increaseExternalAccountId: r.increaseExternalAccountId!,
    source: plaidItemId ? ("plaid" as const) : ("manual" as const),
  }));
}

/** "Tartan Bank ••0000" for a Plaid-linked account; the recipient's name for one added by hand. */
export function linkedLabel(account: Pick<LinkedAccount, "institutionName" | "mask"> & { holderName?: string | null }): string {
  return `${account.institutionName ?? account.holderName ?? "Linked bank"} ••${account.mask ?? "????"}`;
}

/**
 * Exchanges Link's public token and links the account the owner picked in Link (or the first
 * checking account), as an Increase External Account.
 */
export async function linkBank(deps: LinkDeps, input: { publicToken: string; plaidAccountId: string | null }): Promise<LinkResult> {
  const account = await getCurrentAccount(deps.db);
  if (!account) return { ok: false, message: "There is no open account to link a bank to." };

  let accessToken: string;
  let itemId: string;
  let auth: Awaited<ReturnType<PlaidLinker["auth"]["get"]>>;
  try {
    const exchanged = await deps.plaid.item.exchangePublicToken({ public_token: input.publicToken });
    accessToken = exchanged.access_token;
    itemId = exchanged.item_id;
    auth = await deps.plaid.auth.get({ access_token: accessToken });
  } catch (error) {
    return { ok: false, message: describePlaidError(error) };
  }

  const candidates = auth.accounts.filter((a) => a.type === "depository" && (a.subtype === "checking" || a.subtype === "savings"));
  const chosen =
    candidates.find((a) => a.account_id === input.plaidAccountId) ?? candidates.find((a) => a.subtype === "checking") ?? candidates[0];
  const numbers = chosen ? auth.numbers.ach.find((n) => n.account_id === chosen.account_id) : undefined;
  if (!chosen || !numbers?.account || !numbers.routing) {
    return { ok: false, message: "Plaid returned no checking or savings account with ACH numbers." };
  }

  const institutionName = auth.item.institution_name ?? "Linked bank";
  const mask = chosen.mask ?? numbers.account.slice(-4);
  let externalAccountId: string;
  try {
    const external = await deps.increase.externalAccounts.create(
      {
        account_number: numbers.account,
        routing_number: numbers.routing,
        description: `${institutionName} ${chosen.name} ${mask}`.slice(0, 200),
        account_holder: "business",
        funding: chosen.subtype === "savings" ? "savings" : "checking",
      },
      // A retry of the same link can't create a second External Account.
      { idempotencyKey: `plaid:${itemId}:${chosen.account_id}` },
    );
    externalAccountId = external.id;
  } catch (error) {
    const status = (error as { status?: number }).status;
    return { ok: false, message: `Increase ${status ?? "error"}: couldn't create the External Account.` };
  }

  const [row] = await deps.db
    .insert(externalAccounts)
    .values({
      businessAccountId: account.id,
      plaidItemId: itemId,
      plaidAccountId: chosen.account_id,
      plaidAccessToken: accessToken,
      increaseExternalAccountId: externalAccountId,
      institutionName,
      mask,
      holderName: account.name,
      routingNumber: numbers.routing,
    })
    .onConflictDoUpdate({ target: externalAccounts.increaseExternalAccountId, set: { mask, institutionName } })
    .returning({ id: externalAccounts.id, createdAt: externalAccounts.createdAt });

  await deps.db.insert(auditLog).values({
    actorId: deps.actor.userId,
    actorRole: deps.actor.role,
    action: "payments.link_bank",
    targetType: "external_account",
    targetId: row.id,
    before: null,
    after: { increase_external_account_id: externalAccountId, institution_name: institutionName, mask, plaid_item_id: itemId },
  });

  const linked: LinkedAccount = {
    id: row.id,
    institutionName,
    mask,
    holderName: account.name,
    increaseExternalAccountId: externalAccountId,
    createdAt: row.createdAt,
    source: "plaid",
  };
  return { ok: true, message: `Linked ${linkedLabel(linked)}.`, linked };
}
