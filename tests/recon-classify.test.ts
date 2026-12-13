import { describe, expect, it } from "vitest";
import { type BankItem, type OurItem, bankStatusClass, classify, classifyObject } from "@/lib/recon/classify";
import type { ReconResult } from "@/lib/recon/types";

/**
 * The classifier alone (PLAN §D6): every rule and the precedence between them, with no database.
 * Rule order: matched → timing → missing_in_ledger → missing_at_bank → status_mismatch → amount_mismatch.
 */

const CUTOFF = new Date("2026-12-12T19:00:00Z");
const BEFORE = new Date("2026-12-12T18:50:00Z");
const AFTER = new Date("2026-12-12T19:00:30Z");

const txn = (amountCents: number, createdAt = BEFORE, unitId = "card_payment_1"): BankItem => ({
  objectType: "transaction",
  externalId: "txn_1",
  amountCents,
  status: null,
  createdAt,
  unitId,
});
const pending = (heldCents: number, status: "pending" | "complete", createdAt = BEFORE): BankItem => ({
  objectType: "pending_transaction",
  externalId: "pt_1",
  amountCents: heldCents,
  status,
  createdAt,
  unitId: "card_payment_1",
});
const oursTxn = (oursCents: number, journalCount = 1): OurItem => ({ objectType: "transaction", externalId: "txn_1", oursCents, journalCount });
const oursHold = (oursCents: number, journalCount = 1): OurItem => ({
  objectType: "pending_transaction",
  externalId: "pt_1",
  oursCents,
  journalCount,
});

interface Case {
  name: string;
  bank?: BankItem;
  ours?: OurItem;
  inFlight?: string[];
  expected: ReconResult;
}

const cases: Case[] = [
  // 1. matched
  { name: "Transaction, same amount", bank: txn(-6500), ours: oursTxn(-6500), expected: "matched" },
  { name: "agreement wins over created-after-cutoff", bank: txn(-6500, AFTER), ours: oursTxn(-6500), expected: "matched" },
  { name: "agreement wins over an in-flight event", bank: txn(-6500), ours: oursTxn(-6500), inFlight: ["txn_1"], expected: "matched" },
  { name: "hold, same held amount, both active", bank: pending(-8000, "pending"), ours: oursHold(-8000), expected: "matched" },
  { name: "hold released on both sides", bank: pending(0, "complete"), ours: oursHold(0, 2), expected: "matched" },
  { name: "complete hold we never saw (ours 0, held 0)", bank: pending(0, "complete"), expected: "matched" },
  { name: "pending object that holds nothing, no journal", bank: pending(0, "pending"), expected: "matched" },
  // 2. timing
  { name: "no journal, created after the cutoff", bank: txn(50000, AFTER), expected: "timing" },
  { name: "no journal, created exactly at the cutoff is judged", bank: txn(50000, CUTOFF), expected: "missing_in_ledger" },
  { name: "no journal, in-flight event for the object", bank: txn(50000), inFlight: ["txn_1"], expected: "timing" },
  { name: "no journal, in-flight event for its money unit", bank: txn(50000), inFlight: ["card_payment_1"], expected: "timing" },
  { name: "timing beats amount_mismatch", bank: txn(-6500, AFTER), ours: oursTxn(-5600), expected: "timing" },
  { name: "timing beats status_mismatch", bank: pending(0, "complete"), ours: oursHold(-8000), inFlight: ["card_payment_1"], expected: "timing" },
  { name: "ours only, in-flight event for it", ours: oursTxn(-100), inFlight: ["txn_1"], expected: "timing" },
  // 3. missing_in_ledger
  { name: "Transaction with no journal", bank: txn(50000), expected: "missing_in_ledger" },
  { name: "active hold with no journal", bank: pending(-8000, "pending"), expected: "missing_in_ledger" },
  { name: "an unrelated in-flight ID doesn't make it timing", bank: txn(50000), inFlight: ["txn_other"], expected: "missing_in_ledger" },
  // 4. missing_at_bank
  { name: "journal for an ID Increase doesn't return", ours: oursTxn(-100), expected: "missing_at_bank" },
  { name: "hold journal for an ID Increase doesn't return", ours: oursHold(-100), expected: "missing_at_bank" },
  { name: "phantom whose journals net to zero", ours: oursTxn(0, 2), expected: "missing_at_bank" },
  // 5. status_mismatch
  { name: "ours active, bank complete (reversal not ingested)", bank: pending(0, "complete"), ours: oursHold(-8000), expected: "status_mismatch" },
  { name: "ours released, bank still holding", bank: pending(-1500, "pending"), ours: oursHold(0, 2), expected: "status_mismatch" },
  // 6. amount_mismatch
  { name: "Transaction, different amount", bank: txn(-6500), ours: oursTxn(-5600), expected: "amount_mismatch" },
  { name: "Transaction whose journals net to zero", bank: txn(-6500), ours: oursTxn(0, 2), expected: "amount_mismatch" },
  { name: "both holds active, different amounts", bank: pending(-1500, "pending"), ours: oursHold(-8000), expected: "amount_mismatch" },
];

describe("classifyObject: rules and precedence", () => {
  it.each(cases)("$name → $expected", ({ bank, ours, inFlight, expected }) => {
    const item = classifyObject(bank, ours, { inFlightIds: new Set(inFlight ?? []), cutoff: CUTOFF });
    expect(item.result).toBe(expected);
  });

  it("reports both sides' amounts and statuses, null where a side has nothing", () => {
    const ctx = { inFlightIds: new Set<string>(), cutoff: CUTOFF };
    expect(classifyObject(pending(0, "complete"), oursHold(-8000), ctx)).toEqual({
      objectType: "pending_transaction",
      externalId: "pt_1",
      result: "status_mismatch",
      oursCents: -8000,
      bankCents: 0,
      oursStatus: "active",
      bankStatus: "complete",
    });
    expect(classifyObject(txn(50000), undefined, ctx)).toMatchObject({ oursCents: null, bankCents: 50000, oursStatus: null, bankStatus: null });
    expect(classifyObject(undefined, oursTxn(-100), ctx)).toMatchObject({ oursCents: -100, bankCents: null });
  });

  it("refuses an object neither side has", () => {
    expect(() => classifyObject(undefined, undefined, { inFlightIds: new Set(), cutoff: CUTOFF })).toThrow();
  });

  it("counts a pending object as active only while it holds money", () => {
    expect(bankStatusClass({ status: "pending", amountCents: -1 })).toBe("active");
    expect(bankStatusClass({ status: "pending", amountCents: 0 })).toBe("complete");
    expect(bankStatusClass({ status: "complete", amountCents: 0 })).toBe("complete");
  });
});

describe("classify: the whole account", () => {
  it("takes the union of both sides, bank order first, and adds orphan journals as phantoms", () => {
    const out = classify({
      bank: [txn(-6500), pending(0, "complete")],
      ours: [oursTxn(-6500), { objectType: "transaction", externalId: "transaction_doesnotexist", oursCents: -100, journalCount: 1 }],
      orphanJournals: [{ journalId: 42, oursCents: 250 }],
      unmappedJournals: [],
      inFlightIds: new Set(),
      cutoff: CUTOFF,
    });
    expect(out.items.map((i) => [i.externalId, i.result])).toEqual([
      ["txn_1", "matched"],
      ["pt_1", "matched"],
      ["transaction_doesnotexist", "missing_at_bank"],
      ["journal:42", "missing_at_bank"],
    ]);
    expect(out.items[3]).toMatchObject({ objectType: null, oursCents: 250, bankCents: null });
    expect(out.unmapped).toEqual([]);
  });

  it("returns one unmapped entry per object, separately from the item results", () => {
    const out = classify({
      bank: [txn(-1234)],
      ours: [oursTxn(-1234)],
      orphanJournals: [],
      unmappedJournals: [
        { journalId: 7, objectType: "transaction", externalId: "txn_1" },
        { journalId: 8, objectType: "transaction", externalId: "txn_1" },
        { journalId: 9, objectType: null, externalId: null },
      ],
      inFlightIds: new Set(),
      cutoff: CUTOFF,
    });
    expect(out.items.map((i) => i.result)).toEqual(["matched"]);
    expect(out.unmapped).toEqual([
      { objectType: "transaction", externalId: "txn_1" },
      { objectType: null, externalId: "journal:9" },
    ]);
  });
});
