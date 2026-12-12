import type { JournalKind, LedgerAccountCode } from "@/lib/db/schema";
import type { JournalLineInput } from "./post-journal";

/**
 * PLAN §D2: how each Increase Transaction category posts. Every Transaction posts
 * `cust_posted +amount / <counter account> −amount`, where `amount` is Increase's signed amount
 * (Increase signs from the account holder's side, which is our customer-side convention).
 *
 * We never compute or re-sign amounts: the Transaction's own `amount` is the money movement.
 * A category we haven't mapped still posts (to `suspense`), so money is never dropped silently,
 * and ingestion opens a discrepancy for it (PLAN E11).
 */

export interface TransactionMapping {
  kind: JournalKind;
  counterAccount: LedgerAccountCode;
  mapped: boolean;
}

const MAPPINGS: Readonly<Record<string, Omit<TransactionMapping, "mapped">>> = {
  inbound_ach_transfer: { kind: "inbound_ach_credit", counterAccount: "ach_network" }, // + (SPIKE Q1)
  card_settlement: { kind: "card_settlement", counterAccount: "card_network" }, // −
  card_refund: { kind: "card_refund", counterAccount: "card_network" }, // + (SPIKE Q3)
  ach_transfer_intention: { kind: "ach_out_posted", counterAccount: "ach_network" }, // − (SPIKE Q1)
  ach_transfer_return: { kind: "ach_out_returned", counterAccount: "ach_network" }, // + (SPIKE Q1, Q6)
  // Not observed in the sandbox spike; name from Increase's docs.
  inbound_ach_transfer_return_intention: { kind: "inbound_ach_returned", counterAccount: "ach_network" },
  card_dispute_financial: { kind: "card_dispute", counterAccount: "card_network" },
};

export function mapTransactionCategory(category: string): TransactionMapping {
  const mapping = MAPPINGS[category];
  return mapping ? { ...mapping, mapped: true } : { kind: "unmapped", counterAccount: "suspense", mapped: false };
}

export function transactionLines(mapping: TransactionMapping, amountCents: number): JournalLineInput[] {
  return [
    { account: "cust_posted", amountCents },
    { account: mapping.counterAccount, amountCents: -amountCents },
  ];
}

/** A hold change of `deltaCents` (customer side): `cust_holds Δ / hold_contra −Δ`. */
export function holdLines(deltaCents: number): JournalLineInput[] {
  return [
    { account: "cust_holds", amountCents: deltaCents },
    { account: "hold_contra", amountCents: -deltaCents },
  ];
}
