import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { PlaidLinker } from "@/lib/payments/link-bank";

const AUTH_GET = JSON.parse(
  readFileSync(fileURLToPath(new URL("../../fixtures/plaid/49-g-plaid-auth_get.json", import.meta.url)), "utf8"),
) as Awaited<ReturnType<PlaidLinker["auth"]["get"]>>;

/** Fake tokens. They look like Plaid's so tests can check they never leak. */
export const FAKE_ACCESS_TOKEN = "access-sandbox-fake-0000-not-real";
export const FAKE_PUBLIC_TOKEN = "public-sandbox-fake-0000-not-real";

/** Plaid sandbox, answering with the spike's recorded `/auth/get` (First Platypus Bank, ••0000). */
export class FakePlaid implements PlaidLinker {
  readonly calls: string[] = [];
  failExchange: { statusCode: number; body: { error_code: string } } | null = null;

  readonly link = {
    createToken: async (request: { user: { client_user_id: string } }) => {
      this.calls.push(`link.createToken:${request.user.client_user_id}`);
      return { link_token: "link-sandbox-fake" };
    },
  };

  readonly item = {
    exchangePublicToken: async (request: { public_token: string }) => {
      this.calls.push("item.exchangePublicToken");
      if (this.failExchange) throw Object.assign(new Error(`failed for ${FAKE_ACCESS_TOKEN}`), this.failExchange);
      if (request.public_token !== FAKE_PUBLIC_TOKEN) throw Object.assign(new Error("bad token"), { statusCode: 400, body: { error_code: "INVALID_PUBLIC_TOKEN" } });
      return { access_token: FAKE_ACCESS_TOKEN, item_id: AUTH_GET.item.item_id };
    },
  };

  readonly auth = {
    get: async (request: { access_token: string }) => {
      this.calls.push("auth.get");
      if (request.access_token !== FAKE_ACCESS_TOKEN) throw new Error("bad access token");
      // The fixture's account numbers are masked; Increase needs digits.
      return {
        ...structuredClone(AUTH_GET),
        numbers: { ach: AUTH_GET.numbers.ach.map((n) => ({ ...n, account: `111122${n.account.slice(-4)}` })) },
      };
    },
  };
}
