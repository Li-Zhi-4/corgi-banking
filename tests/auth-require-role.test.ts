import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { isRedirectError } from "next/dist/client/components/redirect-error";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type AuthDeps, type AuthUser, requireRole, resolveSession } from "@/lib/auth/session";
import { profiles } from "@/lib/db/schema";
import { config as proxyConfig, isProtectedPath, proxy } from "@/proxy";
import { type TestDb, createTestSchema } from "./helpers/db";

const OWNER_ID = "11111111-1111-4111-8111-111111111111";
const OPS_ID = "22222222-2222-4222-8222-222222222222";
const NO_PROFILE_ID = "33333333-3333-4333-8333-333333333333";

async function refusal(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (!isRedirectError(error)) throw error;
    // digest: NEXT_REDIRECT;replace;/path;307;
    return (error as { digest: string }).digest.split(";")[2];
  }
  throw new Error("Expected requireRole to refuse");
}

describe("requireRole (Supabase user + profiles.role)", () => {
  let db: TestDb;
  const as = (user: AuthUser | null): { deps: AuthDeps } => ({ deps: { db: db.db, getAuthUser: async () => user } });

  beforeEach(async () => {
    db = await createTestSchema();
    await db.db.insert(profiles).values([
      { id: OWNER_ID, email: "owner@example.com", displayName: "Owner", role: "owner" },
      { id: OPS_ID, email: "ops@example.com", displayName: "Ops A", role: "ops" },
    ]);
  });
  afterEach(async () => db.drop());

  it("sends a signed-out caller to the sign-in page", async () => {
    expect(await refusal(requireRole("owner", as(null)))).toBe("/sign-in");
    expect(await refusal(requireRole(["owner", "ops"], as(null)))).toBe("/sign-in");
  });

  it("refuses a Supabase user with no profile: the role lives only in our database", async () => {
    const user = { id: NO_PROFILE_ID, email: "stranger@example.com" };
    expect(await resolveSession(as(user).deps)).toBeNull();
    expect(await refusal(requireRole(["owner", "ops"], as(user)))).toBe("/sign-in");
  });

  it("gives the owner an owner session, with the role from profiles", async () => {
    const session = await requireRole("owner", as({ id: OWNER_ID, email: "owner@example.com" }));
    expect(session).toEqual({ userId: OWNER_ID, email: "owner@example.com", displayName: "Owner", role: "owner" });
  });

  it("sends the owner away from ops pages, to their own home", async () => {
    expect(await refusal(requireRole("ops", as({ id: OWNER_ID, email: "owner@example.com" })))).toBe("/app");
  });

  it("sends ops away from owner pages, and lets ops use what both roles share (the drawer)", async () => {
    const ops = as({ id: OPS_ID, email: "ops@example.com" });
    expect(await refusal(requireRole("owner", ops))).toBe("/ops");
    await expect(requireRole("ops", ops)).resolves.toMatchObject({ role: "ops" });
    await expect(requireRole(["owner", "ops"], ops)).resolves.toMatchObject({ role: "ops" });
  });

  it("takes the role from the profile, never from the auth user's own claims", async () => {
    const forged = { id: OPS_ID, email: "owner@example.com", role: "owner" } as AuthUser;
    expect(await refusal(requireRole("owner", as(forged)))).toBe("/ops");
  });
});

describe("proxy (first gate; pages and actions check the role again)", () => {
  it.each([
    ["/app", true],
    ["/app/payments/abc", true],
    ["/ops", true],
    ["/ops/events", true],
    ["/application", false],
    ["/sign-in", false],
    ["/", false],
  ])("treats %s as protected: %s", (path, expected) => {
    expect(isProtectedPath(path)).toBe(expected);
  });

  it("never runs on the webhook or health routes, which stay public", () => {
    const matcher = new RegExp(`^${proxyConfig.matcher[0]}$`);
    expect(matcher.test("/api/webhooks/increase")).toBe(false);
    expect(matcher.test("/api/health")).toBe(false);
    expect(matcher.test("/app")).toBe(true);
    expect(matcher.test("/ops")).toBe(true);
    expect(matcher.test("/sign-in")).toBe(true);
  });

  it("fails closed without Supabase settings: protected pages redirect to sign-in", async () => {
    const saved = { url: process.env.NEXT_PUBLIC_SUPABASE_URL, key: process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY };
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    delete process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
    try {
      const refused = await proxy(new NextRequest("http://localhost:3000/app/payments"));
      expect(refused.status).toBe(307);
      expect(new URL(refused.headers.get("location")!).pathname).toBe("/sign-in");
      const open = await proxy(new NextRequest("http://localhost:3000/sign-in"));
      expect(open.headers.get("location")).toBeNull();
    } finally {
      if (saved.url) process.env.NEXT_PUBLIC_SUPABASE_URL = saved.url;
      if (saved.key) process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = saved.key;
    }
  });
});

describe("every server action checks the role on the server", () => {
  const dir = fileURLToPath(new URL("../src/app/actions/", import.meta.url));
  // Sign-in and sign-out are how a caller gets or drops a session, so they can't require one.
  const PUBLIC = new Set(["signInAction", "signOutAction"]);
  const actions = readdirSync(dir)
    .filter((f) => f.endsWith(".ts"))
    .flatMap((file) => {
      const text = readFileSync(dir + file, "utf8");
      return [...text.matchAll(/export async function (\w+)\([^)]*\)[^{]*\{([\s\S]*?)\n\}/g)].map((m) => ({ file, name: m[1], body: m[2] }));
    });

  it("finds the actions", () => {
    expect(actions.map((a) => a.name)).toEqual(expect.arrayContaining(["sendPaymentAction", "linkBankAction", "achReturnAction", "fundAction"]));
  });

  it.each(actions.filter((a) => !PUBLIC.has(a.name)).map((a) => [a.name, a] as const))("%s calls requireRole", (_name, action) => {
    const body = action.body.trim();
    // Either directly, as the first statement, or through the drawer's `run` wrapper, which does.
    expect(body.startsWith("const session = await requireRole(") || /^return run\(/.test(body)).toBe(true);
  });

  it("the drawer's run wrapper checks the role first", () => {
    const text = readFileSync(dir + "sandbox.ts", "utf8");
    expect(text).toMatch(/async function run<T>\([\s\S]*?\{\s*const session = await requireRole\(\["owner", "ops"\]\);/);
  });
});
