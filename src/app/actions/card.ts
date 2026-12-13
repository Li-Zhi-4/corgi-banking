"use server";

import { getCurrentAccount } from "@/lib/accounts/current";
import { requireRole } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { getIncrease } from "@/lib/increase/client";

export type CardDetailsResult =
  | { ok: true; number: string; expiry: string; cvc: string }
  | { ok: false; message: string };

/**
 * The owner's own debit card details, fetched from Increase on request (the sandbox card's number,
 * expiry and CVC). Never stored, never logged; the PIN is not returned at all.
 */
export async function revealCardDetailsAction(): Promise<CardDetailsResult> {
  const session = await requireRole("owner");
  void session;
  const account = await getCurrentAccount(getDb());
  if (!account?.card) return { ok: false, message: "This account has no card." };
  try {
    const details = await getIncrease().cards.details(account.card.increaseCardId);
    return {
      ok: true,
      number: details.primary_account_number,
      expiry: `${String(details.expiration_month).padStart(2, "0")}/${String(details.expiration_year).slice(-2)}`,
      cvc: details.verification_code,
    };
  } catch {
    console.error(JSON.stringify({ msg: "card_details_failed" }));
    return { ok: false, message: "Couldn't get the card details from Increase just now." };
  }
}
