import { isRedirectError } from "next/dist/client/components/redirect-error";
import { describe, expect, it } from "vitest";
import { DEV_OWNER, devStandInAllowed, isLocalDatabaseUrl, requireRole, resolveSession } from "@/lib/auth/session";

const LOCAL_DB = "postgresql://postgres:postgres@localhost:54329/corgi_test";
const REMOTE_DB = "postgresql://user:fake_password@aws-0-us-east-1.pooler.supabase.com:6543/postgres";
const dev = { NODE_ENV: "development", DATABASE_URL: LOCAL_DB };

async function refusal(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("Expected requireRole to refuse");
}

describe("requireRole until B4 (stand-in owner, fails closed)", () => {
  it("refuses in production on Vercel and redirects to the sign-in page", async () => {
    const error = await refusal(
      requireRole("owner", { env: { NODE_ENV: "production", VERCEL: "1", VERCEL_ENV: "production", DATABASE_URL: REMOTE_DB } }),
    );
    expect(isRedirectError(error)).toBe(true);
    expect((error as { digest: string }).digest).toContain("/sign-in");
  });

  it.each([
    ["production on Vercel", { NODE_ENV: "production", VERCEL: "1", VERCEL_ENV: "production", DATABASE_URL: LOCAL_DB }],
    ["a Vercel preview", { NODE_ENV: "production", VERCEL: "1", VERCEL_ENV: "preview", DATABASE_URL: LOCAL_DB }],
    ["Vercel without system variables exposed", { NODE_ENV: "production", DATABASE_URL: REMOTE_DB }],
    ["`next start` locally", { NODE_ENV: "production", DATABASE_URL: LOCAL_DB }],
    ["tests", { NODE_ENV: "test", DATABASE_URL: LOCAL_DB }],
    ["`next dev` against Supabase", { NODE_ENV: "development", DATABASE_URL: REMOTE_DB }],
    ["`next dev` with VERCEL_ENV set (vercel dev)", { ...dev, VERCEL_ENV: "development" }],
    ["`next dev` with no DATABASE_URL", { NODE_ENV: "development" }],
    ["no environment at all", {}],
  ])("gives no session in %s", async (_label, env) => {
    expect(devStandInAllowed(env)).toBe(false);
    expect(resolveSession(env)).toBeNull();
    expect(isRedirectError(await refusal(requireRole(["owner", "ops"], { env })))).toBe(true);
  });

  it("gives the stand-in owner under `next dev` against the local database", async () => {
    expect(resolveSession(dev)).toEqual(DEV_OWNER);
    await expect(requireRole("owner", { env: dev })).resolves.toEqual(DEV_OWNER);
    await expect(requireRole(["owner", "ops"], { env: dev })).resolves.toEqual(DEV_OWNER);
  });

  it("still checks the role: the stand-in owner is not ops", async () => {
    expect(isRedirectError(await refusal(requireRole("ops", { env: dev })))).toBe(true);
  });

  it.each([
    [LOCAL_DB, true],
    ["postgresql://postgres:postgres@127.0.0.1:54329/corgi_test", true],
    [REMOTE_DB, false],
    ["postgresql://localhost.attacker.example:5432/db", false],
    ["not a url", false],
    [undefined, false],
  ])("treats %s as local: %s", (url, local) => {
    expect(isLocalDatabaseUrl(url)).toBe(local);
  });
});
