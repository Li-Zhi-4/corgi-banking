import { redirect } from "next/navigation";

/**
 * Who is calling, checked on the server. Every owner page, server action and user-facing route
 * handler goes through `requireRole()` (CLAUDE.md: never trust the client for the role).
 *
 * Until B4 wires up Supabase Auth there is no sign-in. `resolveSession()` then returns a fixed
 * stand-in owner, and only when all of these hold (it fails closed otherwise):
 *  - `NODE_ENV` is `development` (`next dev`); Vercel and `next start` always run as production;
 *  - the app is not running on Vercel at all (neither production nor preview);
 *  - `DATABASE_URL` points at a local database, so local development never writes to Supabase
 *    (use `pnpm dev:local`).
 * Anything else gets no session, and `requireRole()` sends the caller to the "Sign-in arrives in B4"
 * page. B4 replaces the body of `resolveSession()` with real auth.
 */

export type Role = "owner" | "ops";

export interface Session {
  userId: string;
  email: string;
  displayName: string;
  role: Role;
  /** True for the pre-B4 development stand-in. */
  standIn: boolean;
}

export const SIGN_IN_PATH = "/sign-in";

/** The pre-B4 development stand-in. A fixed UUID, so audit rows point at one profile. */
export const DEV_OWNER: Session = {
  userId: "00000000-0000-4000-8000-000000000001",
  email: "owner@example.com",
  displayName: "Dev owner (stand-in until B4)",
  role: "owner",
  standIn: true,
};

type EnvSource = Record<string, string | undefined>;

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

/** True only when DATABASE_URL parses and its host is this machine. */
export function isLocalDatabaseUrl(url: string | undefined): boolean {
  if (!url) return false;
  try {
    return LOCAL_HOSTS.has(new URL(url).hostname);
  } catch {
    return false;
  }
}

export function devStandInAllowed(env: EnvSource): boolean {
  if (env.NODE_ENV !== "development") return false;
  if (env.VERCEL || env.VERCEL_ENV) return false;
  return isLocalDatabaseUrl(env.DATABASE_URL);
}

export function resolveSession(env: EnvSource = process.env): Session | null {
  return devStandInAllowed(env) ? DEV_OWNER : null;
}

/** The session, if the caller has one of `roles`; otherwise a redirect to the sign-in page. */
export async function requireRole(roles: Role | readonly Role[], options: { env?: EnvSource } = {}): Promise<Session> {
  const allowed: readonly Role[] = typeof roles === "string" ? [roles] : roles;
  const session = resolveSession(options.env ?? process.env);
  if (!session || !allowed.includes(session.role)) redirect(SIGN_IN_PATH);
  return session;
}
