import { desc, eq, sql } from "drizzle-orm";
import type { Executor } from "@/lib/db/client";
import { discrepancies, profiles, reconciliationItems, reconciliationRuns } from "@/lib/db/schema";
import type { ReconSummary } from "./engine";
import { RECON_RESULTS, type ReconResult } from "./types";

/** Read models for the reconciliation pages. Reads only. */

export interface RunRow {
  id: number;
  businessAccountId: string | null;
  cutoffAt: Date;
  startedAt: Date;
  finishedAt: Date | null;
  status: string;
  triggeredByName: string | null;
  bankCurrentCents: number | null;
  bankAvailableCents: number | null;
  oursLedgerCents: number | null;
  oursAvailableCents: number | null;
  /** The counts of a completed run; null while running or after a failure. */
  summary: ReconSummary | null;
  /** A failed run's message. */
  error: string | null;
  /** The cases this run reported (its items' cases, and balance cases it saw), and how many are still open now. */
  cases: number;
  openCases: number;
}

export interface RunItemRow {
  id: number;
  objectType: string | null;
  externalId: string | null;
  result: ReconResult;
  oursAmountCents: number | null;
  bankAmountCents: number | null;
  oursStatus: string | null;
  bankStatus: string | null;
  discrepancyId: string | null;
  discrepancyType: string | null;
  discrepancyStatus: string | null;
  /** How the case was closed (re-synced, adjusted, explained, cleared), once it is. */
  discrepancyResolution: string | null;
}

// A run's cases: those its items opened or saw, and the customer's balance cases it saw (they have no item).
const caseOfRun = sql`(d.id in (select ri.discrepancy_id from reconciliation_items ri where ri.run_id = ${reconciliationRuns.id})
  or (d.type = 'balance_difference' and d.business_account_id = ${reconciliationRuns.businessAccountId}
      and d.first_run_id <= ${reconciliationRuns.id} and d.last_seen_run_id >= ${reconciliationRuns.id}))`;

const runColumns = {
  id: reconciliationRuns.id,
  businessAccountId: reconciliationRuns.businessAccountId,
  cutoffAt: reconciliationRuns.cutoffAt,
  startedAt: reconciliationRuns.startedAt,
  finishedAt: reconciliationRuns.finishedAt,
  status: reconciliationRuns.status,
  triggeredByName: sql<string | null>`coalesce(${profiles.displayName}, ${profiles.email})`,
  bankCurrentCents: reconciliationRuns.bankCurrentCents,
  bankAvailableCents: reconciliationRuns.bankAvailableCents,
  oursLedgerCents: reconciliationRuns.oursLedgerCents,
  oursAvailableCents: reconciliationRuns.oursAvailableCents,
  summary: reconciliationRuns.summary,
  cases: sql<number>`(select count(*) from discrepancies d where ${caseOfRun})`.mapWith(Number),
  openCases: sql<number>`(select count(*) from discrepancies d where d.status <> 'resolved' and ${caseOfRun})`.mapWith(Number),
};

type RawRun = Omit<RunRow, "summary" | "error"> & { summary: unknown };

function toRunRow(raw: RawRun): RunRow {
  const summary = raw.summary && typeof raw.summary === "object" ? (raw.summary as Record<string, unknown>) : null;
  const error = typeof summary?.error === "string" ? summary.error : null;
  return { ...raw, summary: summary && !error && "matched" in summary ? (summary as unknown as ReconSummary) : null, error };
}

/** The newest runs for one business account. */
/** Newest first; every customer's runs when `businessAccountId` is null. */
export async function listRuns(exec: Executor, businessAccountId: string | null, limit = 50): Promise<RunRow[]> {
  const rows = await exec
    .select(runColumns)
    .from(reconciliationRuns)
    .leftJoin(profiles, eq(profiles.id, reconciliationRuns.triggeredBy))
    .where(businessAccountId ? eq(reconciliationRuns.businessAccountId, businessAccountId) : undefined)
    .orderBy(desc(reconciliationRuns.id))
    .limit(limit);
  return rows.map(toRunRow);
}

export async function getRun(exec: Executor, runId: number): Promise<RunRow | null> {
  const [row] = await exec
    .select(runColumns)
    .from(reconciliationRuns)
    .leftJoin(profiles, eq(profiles.id, reconciliationRuns.triggeredBy))
    .where(eq(reconciliationRuns.id, runId));
  return row ? toRunRow(row) : null;
}

/** Problems first (in RECON_RESULTS order, `matched` last), then in the order the run wrote them. */
export async function getRunItems(exec: Executor, runId: number): Promise<RunItemRow[]> {
  const rows = await exec
    .select({
      id: reconciliationItems.id,
      objectType: reconciliationItems.objectType,
      externalId: reconciliationItems.externalId,
      result: reconciliationItems.result,
      oursAmountCents: reconciliationItems.oursAmountCents,
      bankAmountCents: reconciliationItems.bankAmountCents,
      oursStatus: reconciliationItems.oursStatus,
      bankStatus: reconciliationItems.bankStatus,
      discrepancyId: reconciliationItems.discrepancyId,
      discrepancyType: discrepancies.type,
      discrepancyStatus: discrepancies.status,
      discrepancyResolution: discrepancies.resolution,
    })
    .from(reconciliationItems)
    .leftJoin(discrepancies, eq(discrepancies.id, reconciliationItems.discrepancyId))
    .where(eq(reconciliationItems.runId, runId))
    .orderBy(
      sql`case ${reconciliationItems.result}
            when 'missing_in_ledger' then 0 when 'missing_at_bank' then 1 when 'amount_mismatch' then 2
            when 'status_mismatch' then 3 when 'timing' then 4 else 5 end`,
      reconciliationItems.id,
    );
  return rows.map((r) => ({ ...r, result: r.result as ReconResult }));
}

/** Parses a `?result=` filter; anything unknown means no filter. */
export function parseResultFilter(value: unknown): ReconResult | null {
  return typeof value === "string" && (RECON_RESULTS as readonly string[]).includes(value) ? (value as ReconResult) : null;
}
