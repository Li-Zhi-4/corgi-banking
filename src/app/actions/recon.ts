"use server";

import { eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getCurrentAccount } from "@/lib/accounts/current";
import { recordAudit } from "@/lib/audit/record";
import { requireRole } from "@/lib/auth/session";
import { type Db, getDb } from "@/lib/db/client";
import { reconciliationRuns } from "@/lib/db/schema";
import { getIncrease } from "@/lib/increase/client";
import { ReconRunError, runReconciliation } from "@/lib/recon/engine";
import { DEFAULT_GRACE_SECONDS } from "@/lib/recon/types";

/**
 * Reconciliation → Run now. Ops only. Runs against the active account with the default cutoff
 * (now − 2 min), or "Cutoff: now (demo)" (DECISIONS 09:40, D-2). Writes one `ops.recon.run` audit
 * row, then opens the run page, failed runs included: the page shows the error.
 */

export type RunReconState = { ok: false; message: string } | null;

export async function runReconciliationAction(_prev: RunReconState, form: FormData): Promise<RunReconState> {
  const session = await requireRole("ops");
  const graceSeconds = form.get("cutoff") === "now" ? 0 : DEFAULT_GRACE_SECONDS;
  const db = getDb();
  const account = await getCurrentAccount(db);
  if (!account) return { ok: false, message: "There's no active account to reconcile. Open one from Sandbox controls." };

  let runId: number;
  try {
    const result = await runReconciliation({ db, increase: getIncrease() }, { businessAccountId: account.id, triggeredBy: session.userId, graceSeconds });
    runId = result.runId;
    await recordAudit(db, {
      actor: session,
      action: "ops.recon.run",
      targetType: "reconciliation_run",
      targetId: String(runId),
      before: null,
      after: { runId, cutoff: await cutoffOf(db, runId), graceSeconds, summary: result.summary },
    });
  } catch (error) {
    if (!(error instanceof ReconRunError)) {
      console.error(JSON.stringify({ msg: "recon_run_failed", error: error instanceof Error ? error.message : String(error) }));
      return { ok: false, message: "Reconciliation couldn't start. Try again." };
    }
    runId = error.runId;
    await recordAudit(db, {
      actor: session,
      action: "ops.recon.run",
      targetType: "reconciliation_run",
      targetId: String(runId),
      before: null,
      after: { runId, cutoff: error.cutoff.toISOString(), graceSeconds, summary: { error: (error.cause as Error | undefined)?.message ?? error.message } },
    });
  }
  revalidatePath("/ops/reconciliation");
  redirect(`/ops/reconciliation/${runId}`);
}

async function cutoffOf(db: Db, runId: number): Promise<string | null> {
  const [run] = await db.select({ cutoffAt: reconciliationRuns.cutoffAt }).from(reconciliationRuns).where(eq(reconciliationRuns.id, runId));
  return run?.cutoffAt.toISOString() ?? null;
}
