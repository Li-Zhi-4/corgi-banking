import { parseDollarsToCents } from "@/lib/money";

/**
 * Reads the drawer's form fields. Amounts are typed in dollars and parsed to integer cents as text
 * (never through a float). Each parser returns the input, or a message for the person.
 */

export type Parsed<T> = { ok: true; value: T } | { ok: false; message: string };

const text = (form: FormData, name: string) => String(form.get(name) ?? "").trim();

function amount(form: FormData, name = "amount"): number | null {
  return parseDollarsToCents(text(form, name));
}

const AMOUNT_HELP = "Enter an amount in dollars, like 80 or 65.00.";

export function parseOpenAccount(form: FormData): Parsed<{ name: string }> {
  const name = text(form, "name");
  if (!name || name.length > 60) return { ok: false, message: "Enter a business name (up to 60 characters)." };
  return { ok: true, value: { name } };
}

export function parseFund(form: FormData): Parsed<{ amountCents: number; sender: string; availableInMinutes: number | null }> {
  const amountCents = amount(form);
  if (!amountCents) return { ok: false, message: AMOUNT_HELP };
  const sender = text(form, "sender");
  // An ACH company name is at most 16 characters.
  if (!sender || sender.length > 16) return { ok: false, message: "Enter the sender's name (up to 16 characters)." };
  const minutesText = text(form, "availableInMinutes");
  let availableInMinutes: number | null = null;
  if (minutesText) {
    if (!/^\d{1,3}$/.test(minutesText) || Number(minutesText) > 600) {
      return { ok: false, message: "Available in: enter whole minutes from 0 to 600, or leave it blank." };
    }
    availableInMinutes = Number(minutesText) || null;
  }
  return { ok: true, value: { amountCents, sender, availableInMinutes } };
}

export function parseAuthorize(form: FormData): Parsed<{ amountCents: number; merchant: string }> {
  const amountCents = amount(form);
  if (!amountCents) return { ok: false, message: AMOUNT_HELP };
  const merchant = text(form, "merchant");
  if (!merchant || merchant.length > 22) return { ok: false, message: "Enter the merchant's name (up to 22 characters)." };
  return { ok: true, value: { amountCents, merchant } };
}

function hold(form: FormData): string | null {
  const id = text(form, "pendingTransactionId");
  return id && id.length <= 200 ? id : null;
}

export function parseSettle(form: FormData): Parsed<{ pendingTransactionId: string; amountCents: number }> {
  const pendingTransactionId = hold(form);
  if (!pendingTransactionId) return { ok: false, message: "Pick an open hold." };
  const amountCents = amount(form);
  if (!amountCents) return { ok: false, message: AMOUNT_HELP };
  return { ok: true, value: { pendingTransactionId, amountCents } };
}

export function parseReverse(form: FormData): Parsed<{ pendingTransactionId: string; amountCents: number | null }> {
  const pendingTransactionId = hold(form);
  if (!pendingTransactionId) return { ok: false, message: "Pick an open hold." };
  if (!text(form, "amount")) return { ok: true, value: { pendingTransactionId, amountCents: null } };
  const amountCents = amount(form);
  if (!amountCents) return { ok: false, message: `${AMOUNT_HELP} Leave it blank to reverse all of it.` };
  return { ok: true, value: { pendingTransactionId, amountCents } };
}

export function parseIncrement(form: FormData): Parsed<{ pendingTransactionId: string; amountCents: number }> {
  return parseSettle(form);
}

export function parseHold(form: FormData): Parsed<{ pendingTransactionId: string }> {
  const pendingTransactionId = hold(form);
  return pendingTransactionId ? { ok: true, value: { pendingTransactionId } } : { ok: false, message: "Pick an open hold." };
}

export function parseRefund(form: FormData): Parsed<{ transactionId: string }> {
  const transactionId = text(form, "transactionId");
  if (!transactionId || transactionId.length > 200) return { ok: false, message: "Pick a settled charge." };
  return { ok: true, value: { transactionId } };
}

export function parseEvent(form: FormData): Parsed<{ eventId: string }> {
  const eventId = text(form, "eventId");
  if (!eventId || eventId.length > 200) return { ok: false, message: "Pick a stored event." };
  return { ok: true, value: { eventId } };
}
