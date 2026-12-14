import { formatCents } from "@/lib/money";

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
  /**
   * From the customer's point of view: − is money out. Once journals are applied (`withJournals`),
   * it is what the event did to the customer's available balance; null when it moved no money.
   */
  amountCents: number | null;
  /** A short second note, e.g. "−$24.00 posted · +$24.00 from the hold" or "No money moved". */
  note?: string | null;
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

/** When an event wrote journals of several kinds, the one that names it best comes first. */
const KIND_ORDER = [
  "card_settlement",
  "card_refund",
  "card_dispute",
  "ach_out_posted",
  "ach_out_returned",
  "inbound_ach_credit",
  "inbound_ach_returned",
  "adjustment",
  "unmapped",
  "hold_placed",
  "hold_released",
  "hold_changed",
];

const KIND_TITLE: Record<string, string> = {
  card_settlement: "Card purchase settled",
  card_refund: "Card refund posted",
  card_dispute: "Card dispute",
  ach_out_posted: "Transfer sent, posted",
  ach_out_returned: "Transfer returned",
  inbound_ach_credit: "Money in (ACH), posted",
  inbound_ach_returned: "Incoming ACH returned",
  adjustment: "Adjustment",
  unmapped: "Unmapped transaction",
  hold_placed: "Hold placed",
  hold_released: "Hold released",
};

function signed(cents: number): string {
  return `${cents < 0 ? "−" : "+"}${formatCents(Math.abs(cents))}`;
}

/**
 * Re-reads an event through the journals it wrote, so the row says what *this* event did rather
 * than what its object looks like now: the title from the journals' kinds, and the amount as the
 * change to the customer's available balance (posted + hold lines). An event with no journals moved
 * no money (a notification, a duplicate, or one still to apply), so it has no amount.
 */
export function withJournals(
  category: string,
  kinds: string[],
  postedCents: number,
  holdCents: number,
  journalDescription: string | null,
  /** Another event already wrote this object's journals (e.g. the card payment event for its hold). */
  recordedElsewhere: boolean,
  summary: EventSummary,
): EventSummary {
  if (kinds.length === 0) {
    const object = category.split(".")[0];
    if (object === "card_payment") {
      return {
        title: category.endsWith(".created") ? "Card payment record opened" : "Card payment record updated",
        counterparty: summary.counterparty,
        amountCents: null,
        note: "No money moved: Increase's record of the card payment changed",
      };
    }
    return { ...summary, amountCents: null, note: recordedElsewhere ? "Already in the books from another event" : null };
  }
  const main = [...kinds].sort((a, b) => KIND_ORDER.indexOf(a) - KIND_ORDER.indexOf(b))[0];
  const title = main === "hold_changed" ? (holdCents > 0 ? "Hold reduced" : "Hold increased") : (KIND_TITLE[main] ?? summary.title);
  const note =
    postedCents !== 0 && holdCents !== 0 ? `${signed(postedCents)} posted · ${signed(holdCents)} ${holdCents > 0 ? "from the hold" : "held"}` : null;
  return { title, counterparty: summary.counterparty ?? journalDescription, amountCents: postedCents + holdCents, note };
}
