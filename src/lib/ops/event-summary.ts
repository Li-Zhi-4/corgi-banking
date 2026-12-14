/**
 * A plain-English line for an Increase event, for the ops Events table: what happened, who the
 * other side was and the amount. It reads from our mirror of the event's object (the object as
 * Increase last gave it to us), never from the webhook, which only carries IDs.
 */

export interface EventMirror {
  objectType: string | null;
  status: string | null;
  /** The mirror's amount, in Increase's own sign for that object type. */
  amountCents: number | null;
  payload: unknown;
  /** The recipient's label (e.g. "Tartan Bank ••0000") for a transfer we sent, its hold, or an added recipient. */
  payee: string | null;
}

export interface EventSummary {
  /** e.g. "Card purchase", "Transfer submitted", "Hold released". */
  title: string;
  /** e.g. "BLUE BOTTLE COFFEE", "Tartan Bank ••0000". */
  counterparty: string | null;
  /** From the customer's point of view: − is money out. Null when there's no amount to show. */
  amountCents: number | null;
}

const ACH_STATUS: Record<string, string> = {
  pending_approval: "awaiting approval",
  pending_submission: "pending",
  submitted: "submitted",
  returned: "returned",
  rejected: "rejected",
  canceled: "canceled",
};

const INBOUND_STATUS: Record<string, string> = {
  pending: "pending",
  accepted: "accepted",
  declined: "declined",
  returned: "returned",
};

function obj(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function str(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

function num(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) ? value : null;
}

/** The merchant and the authorized (or settled) amount of a card payment, from its first element. */
function cardPaymentParts(payload: unknown): { merchant: string | null; amount: number | null } {
  const elements = obj(payload)?.elements;
  if (!Array.isArray(elements)) return { merchant: null, amount: null };
  for (const element of elements) {
    const e = obj(element);
    const inner = e ? obj(e[String(e.category)]) : null;
    if (!inner) continue;
    const merchant = str(inner.merchant_descriptor);
    if (merchant) return { merchant, amount: num(inner.amount) };
  }
  return { merchant: null, amount: null };
}

function humanize(category: string): string {
  const [object, action] = category.split(".");
  const noun = (object ?? category).replace(/_/g, " ");
  const text = action ? `${noun} ${action.replace(/_/g, " ")}` : noun;
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export function summarizeEvent(category: string, mirror: EventMirror | null): EventSummary {
  const action = category.split(".")[1] ?? "";
  const created = action === "created";
  const payload = obj(mirror?.payload);
  const description = str(payload?.description);
  const amount = mirror?.amountCents ?? null;

  switch (mirror?.objectType) {
    case "card_payment": {
      const { merchant, amount: authorized } = cardPaymentParts(mirror.payload);
      return {
        title: created ? "Card purchase" : "Card purchase updated",
        counterparty: merchant,
        amountCents: authorized === null ? null : -Math.abs(authorized),
      };
    }
    case "pending_transaction": {
      const released = mirror.status === "complete";
      return {
        title: created ? "Hold placed" : released ? "Hold released" : "Hold updated",
        counterparty: mirror.payee ?? description,
        amountCents: amount,
      };
    }
    case "transaction":
      return { title: amount !== null && amount > 0 ? "Money in, posted" : "Money out, posted", counterparty: description, amountCents: amount };
    case "declined_transaction":
      return { title: "Declined", counterparty: description, amountCents: amount };
    case "ach_transfer": {
      const status = ACH_STATUS[mirror.status ?? ""] ?? mirror.status;
      return {
        title: created ? "Transfer created" : status ? `Transfer ${status}` : "Transfer updated",
        counterparty: mirror.payee,
        amountCents: amount === null ? null : -Math.abs(amount),
      };
    }
    case "inbound_ach_transfer": {
      const status = INBOUND_STATUS[mirror.status ?? ""] ?? mirror.status;
      return {
        title: created ? "Incoming ACH" : status ? `Incoming ACH ${status}` : "Incoming ACH updated",
        counterparty: str(payload?.originator_company_name),
        amountCents: amount === null ? null : Math.abs(amount),
      };
    }
    default:
      // Objects we don't mirror; a recipient being added still names who it is.
      return { title: humanize(category), counterparty: mirror?.payee ?? null, amountCents: null };
  }
}
