import { formatCents } from "@/lib/money";

/**
 * A discrepancy case in words, for the top of its page: what's wrong, in one sentence, and the one
 * fix that fits it. The evidence (Increase's copy, our journals, the events) stays below on the page.
 */

export type CaseFix = "resync" | "adjust" | "explain";

export interface CaseFacts {
  type: string;
  objectType: string | null;
  oursCents: number | null;
  bankCents: number | null;
  oursStatus: string | null;
  bankStatus: string | null;
  /** Every event we have for it was dropped (simulated lost webhooks). */
  webhooksDropped: boolean;
  /** We have no event at all for it. */
  noEvents: boolean;
  /** Our journal that the "settlement posted off" fault wrote, if any. */
  faultJournalId: number | null;
  /** Whether an adjustment can target this case (one Transaction or Pending Transaction). */
  adjustable: boolean;
}

export interface CaseSummary {
  wrong: string;
  fix: CaseFix;
  /** Why that fix, and what happens when you use it. */
  fixWhy: string;
}

function signed(cents: number): string {
  return cents < 0 ? formatCents(cents) : `+${formatCents(cents)}`;
}

const SOURCE_TITLES: Record<string, string> = {
  inbound_ach_transfer: "Money in (ACH)",
  card_settlement: "Card purchase settled",
  card_refund: "Card refund",
  ach_transfer_intention: "Transfer sent",
  ach_transfer_return: "Transfer returned",
};

/** A name for an item we never recorded, from Increase's `source.category`. */
export function titleFromSource(category: string | null): string | null {
  if (!category) return null;
  if (SOURCE_TITLES[category]) return SOURCE_TITLES[category];
  const t = category.replace(/_/g, " ");
  return t.charAt(0).toUpperCase() + t.slice(1);
}

export function summarizeCase(f: CaseFacts): CaseSummary {
  // The page's header already names the item, so the sentence just points at it.
  const what = f.objectType === "pending_transaction" ? "this hold" : f.objectType === "transaction" ? "this transaction" : "this item";
  const bank = f.bankCents === null ? null : signed(f.bankCents);
  const ours = f.oursCents === null ? null : signed(f.oursCents);

  switch (f.type) {
    case "missing_in_ledger": {
      const why = f.webhooksDropped
        ? " Its webhooks were dropped, so we never heard about it."
        : f.noEvents
          ? " No event about it ever reached us."
          : "";
      return {
        wrong: `Increase has ${bank ? `${bank} for ` : ""}${what}, but it never made it into our books.${why}`,
        fix: "resync",
        fixWhy:
          "We missed it, so fetch it. Re-sync gets it from Increase, posts what our books are missing and checks it again. If it then matches, this case closes itself.",
      };
    }
    case "amount_mismatch": {
      const diff = f.oursCents !== null && f.bankCents !== null ? Math.abs(f.bankCents - f.oursCents) : null;
      const less = f.oursCents !== null && f.bankCents !== null && Math.abs(f.oursCents) < Math.abs(f.bankCents);
      const fault = f.faultJournalId ? ` Our journal #${f.faultJournalId} was posted wrong on purpose (simulated fault).` : "";
      return {
        wrong: `Increase has ${bank ?? "one amount"} for ${what}, but our books have ${ours ?? "another"}${diff !== null ? `: we recorded ${formatCents(diff)} ${less ? "less" : "more"}` : ""}.${fault}`,
        fix: f.adjustable ? "adjust" : "explain",
        fixWhy: f.adjustable
          ? "Increase is right: the money moved as it says, so correct our books to match. Re-sync can't help, since we already have this item, just wrong. Propose an adjustment; once another ops person approves it, it posts as a correcting journal and the original stays in the history."
          : "This can't be corrected with one adjustment. Look into it, then close it with a note.",
      };
    }
    case "status_mismatch":
      return {
        wrong: `We and Increase disagree on the status of ${what}: ours is ${f.oursStatus ?? "unknown"}, Increase's is ${f.bankStatus ?? "unknown"}.`,
        fix: "resync",
        fixWhy:
          "Usually we missed an update. Re-sync gets the latest from Increase, posts any change and checks it again. If it then matches, this case closes itself.",
      };
    case "missing_at_bank":
      return {
        wrong: `Our books have ${ours ?? "an entry"} for ${what}, but Increase has no such item.`,
        fix: f.adjustable ? "adjust" : "explain",
        fixWhy: f.adjustable
          ? "Increase is the record of the money, so our entry shouldn't be there. Check where it came from, then propose an adjustment to reverse it; another ops person approves it."
          : "Check where our entry came from, then close the case with a note.",
      };
    case "unmapped":
      return {
        wrong: `Increase has ${what}, but it's a kind of item we don't know how to book yet.`,
        fix: "explain",
        fixWhy: "There's nothing to correct automatically. Note what it is and close the case; engineering adds support for this kind of item.",
      };
    case "balance_difference":
      return {
        wrong: "Every item matches, but our balance and Increase's don't.",
        fix: "explain",
        fixWhy: "Look for an item reconciliation couldn't pair, then close the case with a note on what you found.",
      };
    default:
      return { wrong: "Our books and Increase disagree about this item.", fix: "explain", fixWhy: "Look into it, then close the case with a note." };
  }
}
