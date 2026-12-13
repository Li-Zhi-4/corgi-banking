import { type CurrentAccount, getCurrentAccount } from "@/lib/accounts/current";
import { type Session, requireRole } from "@/lib/auth/session";
import { type Db, getDb } from "@/lib/db/client";

/**
 * Every owner page starts here: the server-side role check (a layout alone isn't enough, since a
 * client navigation can render a page without re-running its layout), then the newest active account.
 */
export async function loadOwner(): Promise<{ session: Session; db: Db; account: CurrentAccount | null }> {
  const session = await requireRole(["owner"]);
  const db = getDb();
  return { session, db, account: await getCurrentAccount(db) };
}
