"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireRole } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { getIncrease } from "@/lib/increase/client";
import { createLinkToken, describePlaidError, linkBank } from "@/lib/payments/link-bank";
import { addRecipient, parseAddRecipient } from "@/lib/payments/recipients";
import { sendPayment } from "@/lib/payments/send";
import { getPlaid } from "@/lib/plaid/app";
import { parseSendPayment } from "@/lib/sandbox/form";

/**
 * Owner payment actions: Link bank (Plaid) and Send ACH payment. Each is a public POST endpoint, so
 * each checks the role on the server first. Plaid tokens never come back from these: the public
 * token goes in, and only a label comes out.
 */

export type LinkTokenResult = { ok: true; linkToken: string } | { ok: false; message: string };

export async function createLinkTokenAction(): Promise<LinkTokenResult> {
  const session = await requireRole("owner");
  try {
    return { ok: true, linkToken: await createLinkToken({ plaid: getPlaid(), actor: session }) };
  } catch (error) {
    const message = describePlaidError(error);
    console.error(JSON.stringify({ msg: "plaid_link_token_failed", error: message }));
    return { ok: false, message: `Couldn't start Plaid Link: ${message}` };
  }
}

export type LinkBankResult = { ok: boolean; message: string };

export async function linkBankAction(publicToken: string, plaidAccountId: string | null): Promise<LinkBankResult> {
  const session = await requireRole("owner");
  if (typeof publicToken !== "string" || !publicToken.startsWith("public-") || publicToken.length > 200) {
    return { ok: false, message: "Plaid Link didn't return a valid token." };
  }
  const accountId = typeof plaidAccountId === "string" && plaidAccountId.length <= 100 ? plaidAccountId : null;
  const result = await linkBank({ db: getDb(), increase: getIncrease(), plaid: getPlaid(), actor: session }, { publicToken, plaidAccountId: accountId });
  if (!result.ok) console.error(JSON.stringify({ msg: "link_bank_failed", error: result.message }));
  revalidatePath("/app/payments");
  return { ok: result.ok, message: result.message };
}

export type SendPaymentState = { ok: false; message: string } | null;

const SEND_RETURN_PAGES = ["/app", "/app/history", "/app/payments", "/app/payments?tab=recipients"];

export async function sendPaymentAction(_prev: SendPaymentState, form: FormData): Promise<SendPaymentState> {
  const session = await requireRole("owner");
  const parsed = parseSendPayment(form);
  if (!parsed.ok) return { ok: false, message: parsed.message };
  const result = await sendPayment({ db: getDb(), increase: getIncrease(), actor: session }, parsed.value);
  revalidatePath("/app", "layout");
  if (!result.ok && !result.paymentId) return { ok: false, message: result.message };
  // Back to the page the sheet was opened from, with the new transfer's sheet open. Only our own
  // pages: the value comes from the form, so it's checked against a fixed list.
  const returnTo = form.get("returnTo");
  const base = typeof returnTo === "string" && SEND_RETURN_PAGES.includes(returnTo) ? returnTo : "/app/payments";
  redirect(`${base}${base.includes("?") ? "&" : "?"}payment=${result.paymentId}`);
}

export type AddRecipientState = { ok: false; message: string } | null;

/** Add recipient by routing and account number (no Plaid). Back to the Recipients table on success. */
export async function addRecipientAction(_prev: AddRecipientState, form: FormData): Promise<AddRecipientState> {
  const session = await requireRole("owner");
  const parsed = parseAddRecipient(Object.fromEntries(form));
  if (!parsed.ok) return { ok: false, message: parsed.message };
  const result = await addRecipient({ db: getDb(), increase: getIncrease(), actor: session }, parsed.value);
  if (!result.ok) {
    console.error(JSON.stringify({ msg: "add_recipient_failed", error: result.message }));
    return { ok: false, message: result.message };
  }
  revalidatePath("/app/payments");
  redirect("/app/payments?tab=recipients");
}
