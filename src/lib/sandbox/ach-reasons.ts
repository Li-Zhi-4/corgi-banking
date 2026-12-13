import type { AchReturnReason } from "./types";

/** ACH return reasons the drawer offers, with their NACHA codes. Safe to import from client code. */
export const ACH_RETURN_REASONS: { reason: AchReturnReason; code: string; label: string }[] = [
  { reason: "insufficient_fund", code: "R01", label: "Insufficient funds" },
  { reason: "account_closed", code: "R02", label: "Account closed" },
  { reason: "no_account", code: "R03", label: "No account / unable to locate account" },
  { reason: "invalid_account_number_structure", code: "R04", label: "Invalid account number" },
  { reason: "payment_stopped", code: "R08", label: "Payment stopped" },
];

export function isAchReturnReason(value: string): value is AchReturnReason {
  return ACH_RETURN_REASONS.some((r) => r.reason === value);
}
