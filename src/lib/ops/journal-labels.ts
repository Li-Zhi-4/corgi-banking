import type { JournalKind } from "@/lib/db/schema";

/** A journal's kind in words, for the ops Ledger. The raw kind stays on hover and in the filters. */
export const JOURNAL_KIND_TITLES: Record<JournalKind, string> = {
  inbound_ach_credit: "Money in (ACH)",
  card_settlement: "Card purchase settled",
  card_refund: "Card refund",
  ach_out_posted: "Transfer sent",
  ach_out_returned: "Transfer returned",
  inbound_ach_returned: "Incoming ACH returned",
  card_dispute: "Card dispute",
  unmapped: "Unmapped transaction",
  hold_placed: "Hold placed",
  hold_changed: "Hold changed",
  hold_released: "Hold released",
  adjustment: "Adjustment",
};

export function journalTitle(kind: string): string {
  return JOURNAL_KIND_TITLES[kind as JournalKind] ?? kind.replace(/_/g, " ");
}

/** The kinds whose title contains the search text, so "hold placed" finds `hold_placed`. */
export function kindsMatching(search: string): JournalKind[] {
  const q = search.trim().toLowerCase();
  if (!q) return [];
  return (Object.entries(JOURNAL_KIND_TITLES) as [JournalKind, string][]).filter(([, title]) => title.toLowerCase().includes(q)).map(([k]) => k);
}
