import { and, asc, desc, eq, sql } from "drizzle-orm";
import type { Executor } from "@/lib/db/client";
import { businessAccounts, cards } from "@/lib/db/schema";

/**
 * The owner UI shows the newest `active` business account that isn't another customer (below). Reset
 * demo archives it and opens a fresh one. Only the last four digits of the account and
 * card numbers are stored or shown.
 */

export interface CurrentCard {
  id: string;
  increaseCardId: string;
  last4: string | null;
  expMonth: number | null;
  expYear: number | null;
  status: string | null;
}

export interface CurrentAccount {
  id: string;
  name: string;
  increaseAccountId: string;
  increaseAccountNumberId: string | null;
  routingNumber: string | null;
  accountNumberLast4: string | null;
  openedAt: Date;
  card: CurrentCard | null;
}

/**
 * Businesses seeded as other customers of the platform (ops sees them; they have no owner sign-in
 * in this demo). Kept as a list of business account IDs in `app_state`, so the owner UI's "newest
 * active account" rule skips them and Reset demo leaves them alone.
 */
export const OTHER_CUSTOMERS_KEY = "other_customers";

const notOtherCustomer = sql`${businessAccounts.id}::text not in (
  select jsonb_array_elements_text(value) from app_state where key = ${OTHER_CUSTOMERS_KEY})`;

/** The owner's account: the newest active one that isn't another customer. */
export async function getCurrentAccount(exec: Executor): Promise<CurrentAccount | null> {
  const [account] = await exec
    .select()
    .from(businessAccounts)
    .where(and(eq(businessAccounts.status, "active"), notOtherCustomer))
    .orderBy(desc(businessAccounts.openedAt), desc(businessAccounts.id))
    .limit(1);
  return account ? withCard(exec, account) : null;
}

/** Any business account by ID, archived ones included. */
export async function getAccountById(exec: Executor, id: string): Promise<CurrentAccount | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const [account] = await exec.select().from(businessAccounts).where(eq(businessAccounts.id, id)).limit(1);
  return account ? withCard(exec, account) : null;
}

export interface Customer {
  id: string;
  name: string;
  /** The account the demo owner signs into. */
  isOwnerAccount: boolean;
}

/** The platform's customers for the ops switcher: every active business, the owner's first. */
export async function listCustomers(exec: Executor): Promise<Customer[]> {
  const owner = await getCurrentAccount(exec);
  const rows = await exec
    .select({ id: businessAccounts.id, name: businessAccounts.name })
    .from(businessAccounts)
    .where(eq(businessAccounts.status, "active"))
    .orderBy(asc(businessAccounts.name), asc(businessAccounts.id));
  return rows
    .map((r) => ({ id: r.id, name: r.name, isOwnerAccount: r.id === owner?.id }))
    .sort((x, y) => Number(y.isOwnerAccount) - Number(x.isOwnerAccount));
}

async function withCard(exec: Executor, account: typeof businessAccounts.$inferSelect): Promise<CurrentAccount> {
  const [card] = await exec
    .select({
      id: cards.id,
      increaseCardId: cards.increaseCardId,
      last4: cards.last4,
      expMonth: cards.expMonth,
      expYear: cards.expYear,
      status: cards.status,
    })
    .from(cards)
    .where(eq(cards.businessAccountId, account.id))
    .limit(1);
  return {
    id: account.id,
    name: account.name,
    increaseAccountId: account.increaseAccountId,
    increaseAccountNumberId: account.increaseAccountNumberId,
    routingNumber: account.routingNumber,
    accountNumberLast4: account.accountNumberLast4,
    openedAt: account.openedAt,
    card: card ?? null,
  };
}
