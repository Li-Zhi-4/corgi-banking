import { eq } from "drizzle-orm";
import { recordAudit } from "@/lib/audit/record";
import type { Session } from "@/lib/auth/session";
import type { Db } from "@/lib/db/client";
import { discrepancies } from "@/lib/db/schema";
import { resyncObject } from "@/lib/increase/ingest";
import type { IncreaseReader } from "@/lib/increase/types";
import { formatCents } from "@/lib/money";
import { assertOps, CaseError, lockDiscrepancy, OPEN_STATUSES, isUuid, resolveResynced } from "./cases";
import { type ReconIncrease, reconcileObject } from "./engine";
import type { DiscrepancyStatus, ReconResult } from "./types";

/**
 * Re-sync from Increase, for one discrepancy (PLAN §B "Ops flow" step 4): fetch the case's object,
 * converge its money unit (`resyncObject`), then recheck that one object now (`reconcileObject`).
 *  - Matched: the case resolves as `resynced` (the lost-webhooks demo).
 *  - Anything else: the case stays open. With no journals posted, re-sync can't help: Increase's
 *    object is already posted under its key, so the difference is ours and needs an adjustment
 *    (the settlement-offset demo).
 * Either way it writes one `ops.discrepancy.resync` audit row. The server action and
 * `scripts/ops-run.ts` both call this, so the real-sandbox run exercises the button's code path.
 */

export interface ResyncCaseDeps {
  db: Db;
  increase: IncreaseReader & ReconIncrease;
  actor: Session;
  now?: () => Date;
}

export interface ResyncCaseResult {
  /** The case's status afterwards. */
  status: DiscrepancyStatus;
  result: ReconResult;
  journalIds: number[];
  oursCents: number | null;
  bankCents: number | null;
  message: string;
}

export const RESYNC_NOTHING_TO_CHANGE =
  "Re-sync found nothing to change: Increase's object is already posted under its key, so the difference is ours. Propose an adjustment.";

export async function resyncDiscrepancy(deps: ResyncCaseDeps, input: { discrepancyId: string }): Promise<ResyncCaseResult> {
  assertOps(deps.actor);
  if (!isUuid(input.discrepancyId)) throw new CaseError("not_found", "That discrepancy doesn't exist.");
  const [row] = await deps.db.select().from(discrepancies).where(eq(discrepancies.id, input.discrepancyId));
  if (!row) throw new CaseError("not_found", "That discrepancy doesn't exist.");
  if (!OPEN_STATUSES.includes(row.status as DiscrepancyStatus)) {
    throw new CaseError("invalid_state", `This discrepancy is already ${row.status}${row.resolution ? ` (${row.resolution})` : ""}, so there's nothing to re-sync.`);
  }
  const objectType = row.objectType;
  if ((objectType !== "transaction" && objectType !== "pending_transaction") || !row.externalId || !row.businessAccountId) {
    throw new CaseError("invalid_input", "Re-sync works on one Increase Transaction or Pending Transaction. This case isn't about one.");
  }
  const externalId = row.externalId;
  const businessAccountId = row.businessAccountId;

  let journalIds: number[];
  try {
    ({ journalIds } = await resyncObject({ db: deps.db, increase: deps.increase }, { objectType, externalId }));
  } catch (error) {
    throw new CaseError("invalid_state", `Re-sync from Increase failed, so nothing changed: ${shortError(error)}`);
  }
  const recheck = await reconcileObject(
    { db: deps.db, increase: deps.increase, now: deps.now },
    { businessAccountId, objectType, externalId },
  );
  const details = { journalIds, result: recheck.result, oursCents: recheck.oursCents, bankCents: recheck.bankCents };
  const posted = journalIds.length === 0 ? "posted nothing" : `posted journal${journalIds.length === 1 ? "" : "s"} ${journalIds.map((id) => `#${id}`).join(", ")}`;

  if (recheck.result === "matched") {
    await resolveResynced({ db: deps.db, actor: deps.actor }, { discrepancyId: row.id, details });
    return {
      status: "resolved",
      ...details,
      message: `Re-synced from Increase: ${posted}. The recheck matches, so the case is resolved as re-synced.`,
    };
  }

  // Not matched: the case stays as it is, and the audit row records what the attempt found.
  const status = await deps.db.transaction(async (tx) => {
    const locked = await lockDiscrepancy(tx, row.id);
    await recordAudit(tx, {
      actor: deps.actor,
      action: "ops.discrepancy.resync",
      targetType: "discrepancy",
      targetId: row.id,
      before: { status: row.status },
      after: { ...details, status: locked.status },
    });
    return locked.status as DiscrepancyStatus;
  });
  const message =
    journalIds.length === 0
      ? RESYNC_NOTHING_TO_CHANGE
      : `Re-sync ${posted}, but the recheck still says ${recheck.result.replaceAll("_", " ")}` +
        ` (ours ${cents(recheck.oursCents)}, Increase ${cents(recheck.bankCents)}). The case stays open.`;
  return { status, ...details, message };
}

function cents(value: number | null): string {
  return value === null ? "none" : formatCents(value);
}

/** Status and message only: never the request, which can carry account numbers. */
function shortError(error: unknown): string {
  const status = (error as { status?: number }).status;
  const text = error instanceof Error ? error.message : String(error);
  return `${status ? `HTTP ${status}: ` : ""}${text}`.slice(0, 300);
}
