import { eq } from "drizzle-orm";
import { redirect } from "next/navigation";
import { type Executor, getDb } from "@/lib/db/client";
import { profiles } from "@/lib/db/schema";

/**
 * Who is calling, checked on the server. Every owner and ops page, server action and user-facing
 * route handler goes through `requireRole()` (CLAUDE.md: never trust the client for the role).
 *
 * A session is a Supabase Auth user (email and password) **and** a `profiles` row with their role.
 * The user comes from `auth.getUser()`, which asks Supabase to validate the token rather than
 * trusting the cookie's contents. A signed-in user with no profile has no session: the role lives
 * only in our database, and we fail closed without it.
 *
 * The webhook route is not covered: its signature is its authentication. `/api/health` is public.
 */

export type Role = "owner" | "ops";

export interface Session {
  userId: string;
  email: string;
  displayName: string;
  role: Role;
}

export const SIGN_IN_PATH = "/sign-in";

/** Where each role lands after signing in. */
export const HOME_BY_ROLE: Record<Role, string> = { owner: "/app", ops: "/ops" };

export interface AuthUser {
  id: string;
  email: string | null;
}

/** How a session is found. The app asks Supabase and the database; tests pass their own. */
export interface AuthDeps {
  getAuthUser(): Promise<AuthUser | null>;
  db: Executor;
}

export async function loadProfile(exec: Executor, userId: string) {
  const [row] = await exec
    .select({ email: profiles.email, displayName: profiles.displayName, role: profiles.role })
    .from(profiles)
    .where(eq(profiles.id, userId))
    .limit(1);
  return row ?? null;
}

export function isRole(value: unknown): value is Role {
  return value === "owner" || value === "ops";
}

export async function resolveSession(deps?: AuthDeps): Promise<Session | null> {
  const { getAuthUser, db } = deps ?? (await appAuthDeps());
  const user = await getAuthUser();
  if (!user) return null;
  const profile = await loadProfile(db, user.id);
  if (!profile || !isRole(profile.role)) return null;
  return {
    userId: user.id,
    email: profile.email,
    displayName: profile.displayName ?? profile.email,
    role: profile.role,
  };
}

/**
 * The session, if the caller has one of `roles`. Otherwise a redirect: to the sign-in page when
 * signed out, or to the caller's own home when signed in with another role.
 */
export async function requireRole(roles: Role | readonly Role[], options: { deps?: AuthDeps } = {}): Promise<Session> {
  const allowed: readonly Role[] = typeof roles === "string" ? [roles] : roles;
  const session = await resolveSession(options.deps);
  if (!session) redirect(SIGN_IN_PATH);
  if (!allowed.includes(session.role)) redirect(HOME_BY_ROLE[session.role]);
  return session;
}

async function appAuthDeps(): Promise<AuthDeps> {
  const { createSupabaseServerClient } = await import("@/lib/supabase/server");
  return {
    db: getDb(),
    async getAuthUser() {
      const supabase = await createSupabaseServerClient();
      const { data, error } = await supabase.auth.getUser();
      if (error || !data.user) return null;
      return { id: data.user.id, email: data.user.email ?? null };
    },
  };
}
