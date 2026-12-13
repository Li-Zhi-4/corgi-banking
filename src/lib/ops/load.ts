import { type CurrentAccount, getCurrentAccount } from "@/lib/accounts/current";
import { type Session, requireRole } from "@/lib/auth/session";
import { type Db, getDb } from "@/lib/db/client";

/**
 * Every ops page starts here, as owner pages start with `loadOwner()`: the server-side role check
 * (a layout alone isn't enough, since a client navigation can render a page without re-running its
 * layout), then the newest active account. Server actions don't use this: they start literally
 * with `const session = await requireRole("ops")`, which a source-scan test checks.
 */
export async function loadOps(): Promise<{ session: Session; db: Db; account: CurrentAccount | null }> {
  const session = await requireRole("ops");
  const db = getDb();
  return { session, db, account: await getCurrentAccount(db) };
}
