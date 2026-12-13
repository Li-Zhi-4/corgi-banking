import type { Balances } from "@/lib/ledger/balances";

/**
 * The Overview's "Bank reports" check: our derived figures against Increase's balance lookup, now.
 * Our ledger balance should equal Increase's current_balance, and our available its available_balance.
 */

export interface BankBalanceReader {
  accounts: { balance(accountId: string): Promise<{ current_balance: number; available_balance: number }> };
}

export type BankCheck =
  | { state: "match" | "mismatch"; bank: { currentCents: number; availableCents: number }; ledgerMatches: boolean; availableMatches: boolean }
  | { state: "unavailable"; error: string };

export async function checkAgainstBank(increase: BankBalanceReader, increaseAccountId: string, ours: Balances): Promise<BankCheck> {
  let bank: { currentCents: number; availableCents: number };
  try {
    const b = await increase.accounts.balance(increaseAccountId);
    bank = { currentCents: b.current_balance, availableCents: b.available_balance };
  } catch (error) {
    return { state: "unavailable", error: error instanceof Error ? error.message : String(error) };
  }
  const ledgerMatches = bank.currentCents === ours.ledgerCents;
  const availableMatches = bank.availableCents === ours.availableCents;
  return { state: ledgerMatches && availableMatches ? "match" : "mismatch", bank, ledgerMatches, availableMatches };
}
