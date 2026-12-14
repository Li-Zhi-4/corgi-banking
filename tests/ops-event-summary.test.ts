import { describe, expect, it } from "vitest";
import { summarizeEvent } from "@/lib/ops/event-summary";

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
