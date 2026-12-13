import { eq } from "drizzle-orm";
import { recordAudit } from "@/lib/audit/record";
import type { Session } from "@/lib/auth/session";
import type { Db } from "@/lib/db/client";
import { reconciliationRuns } from "@/lib/db/schema";
import { type ReconDeps, ReconRunError, type ReconSummary, runReconciliation } from "./engine";
import { DEFAULT_GRACE_SECONDS } from "./types";

/**
 * Reconciliation → Run now, as an ops user: one run and its `ops.recon.run` audit row, failed runs
 * included. The server action and `scripts/ops-run.ts` both call this.
 */
export type OpsRunResult =
  | { ok: true; runId: number; cutoff: string | null; summary: ReconSummary }
  | { ok: false; runId: number; cutoff: string; error: string };

export async function runReconciliationForOps(
  deps: ReconDeps & { actor: Session },
  input: { businessAccountId: string; graceSeconds?: number },
): Promise<OpsRunResult> {
  const graceSeconds = input.graceSeconds ?? DEFAULT_GRACE_SECONDS;
  try {
    const { runId, summary } = await runReconciliation(deps, {
      businessAccountId: input.businessAccountId,
      triggeredBy: deps.actor.userId,
      graceSeconds,
    });
    const cutoff = await cutoffOf(deps.db, runId);
    await recordAudit(deps.db, {
      actor: deps.actor,
      action: "ops.recon.run",
      targetType: "reconciliation_run",
      targetId: String(runId),
      before: null,
      after: { runId, cutoff, graceSeconds, summary },
    });
    return { ok: true, runId, cutoff, summary };
  } catch (error) {
    if (!(error instanceof ReconRunError)) throw error;
    const message = (error.cause as Error | undefined)?.message ?? error.message;
    await recordAudit(deps.db, {
      actor: deps.actor,
      action: "ops.recon.run",
      targetType: "reconciliation_run",
      targetId: String(error.runId),
      before: null,
      after: { runId: error.runId, cutoff: error.cutoff.toISOString(), graceSeconds, summary: { error: message } },
    });
    return { ok: false, runId: error.runId, cutoff: error.cutoff.toISOString(), error: message };
  }
}

async function cutoffOf(db: Db, runId: number): Promise<string | null> {
  const [run] = await db.select({ cutoffAt: reconciliationRuns.cutoffAt }).from(reconciliationRuns).where(eq(reconciliationRuns.id, runId));
  return run?.cutoffAt.toISOString() ?? null;
}
