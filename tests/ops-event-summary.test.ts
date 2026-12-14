import { describe, expect, it } from "vitest";
import { summarizeEvent, withJournals } from "@/lib/ops/event-summary";

const cardPayload = {
  elements: [{ category: "card_authorization", card_authorization: { merchant_descriptor: "BLUE BOTTLE COFFEE", amount: 8000 } }],
};

describe("summarizeEvent", () => {
  it("names the merchant and amount of a card purchase", () => {
    const s = summarizeEvent("card_payment.created", { objectType: "card_payment", status: null, amountCents: null, payload: cardPayload, payee: null });
    expect(s).toEqual({ title: "Card purchase", counterparty: "BLUE BOTTLE COFFEE", amountCents: -8000 });
  });

  it("tells a placed hold from a released one", () => {
    const base = { objectType: "pending_transaction", amountCents: -8000, payload: { description: "BLUE BOTTLE COFFEE" }, payee: null };
    expect(summarizeEvent("pending_transaction.created", { ...base, status: "pending" }).title).toBe("Hold placed");
    expect(summarizeEvent("pending_transaction.updated", { ...base, status: "complete" }).title).toBe("Hold released");
  });

  it("shows a sent transfer as money out, to its recipient", () => {
    const s = summarizeEvent("ach_transfer.updated", { objectType: "ach_transfer", status: "submitted", amountCents: 12000, payload: {}, payee: "Tartan Bank ••0000" });
    expect(s).toEqual({ title: "Transfer submitted", counterparty: "Tartan Bank ••0000", amountCents: -12000 });
  });

  it("shows incoming ACH as money in, from the sender", () => {
    const s = summarizeEvent("inbound_ach_transfer.created", { objectType: "inbound_ach_transfer", status: "pending", amountCents: 50000, payload: { originator_company_name: "ACME PAYROLL" }, payee: null });
    expect(s).toEqual({ title: "Incoming ACH", counterparty: "ACME PAYROLL", amountCents: 50000 });
  });

  it("falls back to the category in words when we hold no copy of the object", () => {
    expect(summarizeEvent("account_number.created", null)).toEqual({ title: "Account number created", counterparty: null, amountCents: null });
  });
});

describe("summarizeEvent, recipients", () => {
  it("names the recipient on a transfer's hold and on an added recipient", () => {
    expect(
      summarizeEvent("pending_transaction.created", { objectType: "pending_transaction", status: "pending", amountCents: -9600, payload: { description: "CORGI COFFEE CO GINGER STAR" }, payee: "Ginger Star ••4395" }).counterparty,
    ).toBe("Ginger Star ••4395");
    expect(summarizeEvent("external_account.created", { objectType: null, status: null, amountCents: null, payload: null, payee: "Ginger Star ••4395" })).toEqual({
      title: "External account created",
      counterparty: "Ginger Star ••4395",
      amountCents: null,
    });
  });
});

describe("withJournals", () => {
  const base = { title: "Hold released", counterparty: "BLUE BOTTLE COFFEE", amountCents: -5600 };

  it("says what the event did, from its journals, not what the object looks like now", () => {
    // The settlement: $24 posts and the hold shrinks by $24, so available doesn't move.
    expect(withJournals("transaction.created", ["card_settlement"], -2400, 0, null, false, base)).toMatchObject({ title: "Card purchase settled", amountCents: -2400 });
    expect(withJournals("pending_transaction.updated", ["hold_changed"], 0, 2400, null, false, base)).toEqual({
      title: "Hold reduced",
      counterparty: "BLUE BOTTLE COFFEE",
      amountCents: 2400,
      note: null,
    });
    expect(withJournals("pending_transaction.updated", ["hold_released"], 0, 5600, null, false, base)).toMatchObject({ title: "Hold released", amountCents: 5600 });
    expect(withJournals("x.updated", ["card_settlement", "hold_changed"], -2400, 2400, null, false, base)).toMatchObject({
      title: "Card purchase settled",
      amountCents: 0,
      note: "−$24.00 posted · +$24.00 from the hold",
    });
  });

  it("names a refund from its journal when Increase's record has no merchant", () => {
    expect(withJournals("transaction.created", ["card_refund"], 2400, 0, "BLUE BOTTLE COFFEE", false, { title: "Money in, posted", counterparty: null, amountCents: 2400 })).toMatchObject({
      title: "Card refund posted",
      counterparty: "BLUE BOTTLE COFFEE",
      amountCents: 2400,
    });
  });

  it("gives no amount to an event that wrote no journal", () => {
    expect(withJournals("card_payment.updated", [], 0, 0, null, false, { title: "Card purchase updated", counterparty: "BLUE BOTTLE COFFEE", amountCents: -8000 })).toMatchObject({
      title: "Card payment record updated",
      amountCents: null,
    });
    expect(withJournals("pending_transaction.created", [], 0, 0, null, true, { title: "Hold placed", counterparty: "X", amountCents: -4500 })).toMatchObject({
      title: "Hold placed",
      amountCents: null,
      note: "Already in the books from another event",
    });
    expect(withJournals("external_account.created", [], 0, 0, null, false, { title: "Recipient added", counterparty: "Ginger Star", amountCents: null })).toMatchObject({
      title: "Recipient added",
      amountCents: null,
    });
  });
});
