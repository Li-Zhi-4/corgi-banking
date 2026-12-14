import { describe, expect, it } from "vitest";
import { type CaseFacts, summarizeCase, titleFromSource } from "@/lib/ops/case-summary";

const base: CaseFacts = {
  type: "amount_mismatch",
  objectType: "transaction",
  oursCents: -1100,
  bankCents: -2000,
  oursStatus: null,
  bankStatus: null,
  webhooksDropped: false,
  noEvents: false,
  faultJournalId: null,
  adjustable: true,
};

describe("summarizeCase", () => {
  it("says how far off an amount is and points to an adjustment", () => {
    const s = summarizeCase({ ...base, faultJournalId: 66 });
    expect(s.fix).toBe("adjust");
    expect(s.wrong).toContain("−$20.00");
    expect(s.wrong).toContain("−$11.00");
    expect(s.wrong).toContain("we recorded $9.00 less");
    expect(s.wrong).toContain("journal #66");
  });

  it("points a missing item to re-sync and says when its webhooks were dropped", () => {
    const s = summarizeCase({ ...base, type: "missing_in_ledger", oursCents: null, bankCents: 5000, webhooksDropped: true });
    expect(s.fix).toBe("resync");
    expect(s.wrong).toBe("Increase has +$50.00 for this transaction, but it never made it into our books. Its webhooks were dropped, so we never heard about it.");
  });

  it("falls back to a note when no adjustment fits", () => {
    expect(summarizeCase({ ...base, adjustable: false }).fix).toBe("explain");
    expect(summarizeCase({ ...base, type: "unmapped" }).fix).toBe("explain");
    expect(summarizeCase({ ...base, type: "balance_difference" }).fix).toBe("explain");
  });

  it("names items we never recorded from Increase's source category", () => {
    expect(titleFromSource("inbound_ach_transfer")).toBe("Money in (ACH)");
    expect(titleFromSource("wire_transfer_intention")).toBe("Wire transfer intention");
    expect(titleFromSource(null)).toBeNull();
  });
});
