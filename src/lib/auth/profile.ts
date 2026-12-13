import type { Executor } from "@/lib/db/client";
import { profiles } from "@/lib/db/schema";
import type { Session } from "./session";

/**
 * `simulation_intents.actor_id` and `audit_log.actor_id` reference `profiles`. Real users get their
 * row from the B4 seed script; the pre-B4 development stand-in gets one here, in the local database
 * only (`resolveSession` never returns the stand-in against a remote database).
 */
const ensured = new Set<string>();

export async function ensureProfile(exec: Executor, session: Session): Promise<void> {
  if (!session.standIn || ensured.has(session.userId)) return;
  await exec
    .insert(profiles)
    .values({ id: session.userId, email: session.email, displayName: session.displayName, role: session.role })
    .onConflictDoNothing();
  ensured.add(session.userId);
}

/** Tests use a fresh schema each time, so they need the cache cleared. */
export function resetEnsuredProfiles(): void {
  ensured.clear();
}
