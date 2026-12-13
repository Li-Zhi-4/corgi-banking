import { and, desc, eq } from "drizzle-orm";
import type { Executor } from "@/lib/db/client";
import { businessAccounts, cards } from "@/lib/db/schema";

/**
 * The owner UI shows the newest `active` business account. Reset demo archives the current one and
 * opens a fresh one, so there is normally exactly one. Only the last four digits of the account and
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

export async function getCurrentAccount(exec: Executor): Promise<CurrentAccount | null> {
  const [account] = await exec
    .select()
    .from(businessAccounts)
    .where(eq(businessAccounts.status, "active"))
    .orderBy(desc(businessAccounts.openedAt), desc(businessAccounts.id))
    .limit(1);
  if (!account) return null;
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
    .where(and(eq(cards.businessAccountId, account.id)))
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
