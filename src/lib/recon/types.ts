/**
 * The reconciliation vocabulary shared by the engine, discrepancy cases and adjustments. The DB
 * stores these as text; these arrays are the allowed values.
 */

/** What one object's comparison found in a run. */
export const RECON_RESULTS = ["matched", "missing_in_ledger", "missing_at_bank", "amount_mismatch", "status_mismatch", "timing"] as const;
export type ReconResult = (typeof RECON_RESULTS)[number];

export const DISCREPANCY_TYPES = [
  "missing_in_ledger",
  "missing_at_bank",
  "amount_mismatch",
  "status_mismatch",
  "unmapped",
  "balance_difference",
] as const;
export type DiscrepancyType = (typeof DISCREPANCY_TYPES)[number];

export const DISCREPANCY_STATUSES = ["open", "investigating", "resolved"] as const;
export type DiscrepancyStatus = (typeof DISCREPANCY_STATUSES)[number];

export const DISCREPANCY_RESOLUTIONS = ["resynced", "adjusted", "explained", "auto_cleared"] as const;
export type DiscrepancyResolution = (typeof DISCREPANCY_RESOLUTIONS)[number];

export const ADJUSTMENT_STATUSES = ["proposed", "approved", "rejected"] as const;
export type AdjustmentStatus = (typeof ADJUSTMENT_STATUSES)[number];

/**
 * discrepancies has a partial unique index on (type, external_id) WHERE status <> 'resolved', and
 * NULLs never conflict, so non-object cases need a synthetic external_id.
 */
export function balanceDifferenceExternalId(businessAccountId: string, which: "current" | "available"): string {
  return `balance:${businessAccountId}:${which}`;
}

/** How long an object may lag before a missing or different ledger entry counts as a discrepancy (PLAN §D6 step 1). */
export const DEFAULT_GRACE_SECONDS = 120;

/** "timing", not a discrepancy: a received or failed event under 10 minutes old is still in flight (PLAN §D6). */
export const IN_FLIGHT_SECONDS = 600;
