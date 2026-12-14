import { type CurrentAccount, getCurrentAccount } from "@/lib/accounts/current";
import { type Session, requireRole } from "@/lib/auth/session";
import { type Db, getDb } from "@/lib/db/client";
import { type OpsScope, getOpsScope } from "@/lib/ops/scope";

/**
 * Every ops page starts here, as owner pages start with `loadOwner()`: the server-side role check
 * (a layout alone isn't enough, since a client navigation can render a page without re-running its
 * layout), then the owner's account (what Sandbox controls act on) and the customer ops chose in the
 * sidebar (`scope.customer`, null for all customers), which every page filters by. Server actions don't use this: they start literally
 * with `const session = await requireRole("ops")`, which a source-scan test checks.
 */
export async function loadOps(): Promise<{ session: Session; db: Db; account: CurrentAccount | null; scope: OpsScope }> {
  const session = await requireRole("ops");
  const db = getDb();
  const [account, scope] = await Promise.all([getCurrentAccount(db), getOpsScope(db)]);
  return { session, db, account, scope };
}
