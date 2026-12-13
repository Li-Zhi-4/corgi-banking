"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getCurrentAccount } from "@/lib/accounts/current";
import { requireRole } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { getIncrease } from "@/lib/increase/client";
import { runReconciliationForOps } from "@/lib/recon/run-for-ops";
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
    ({ runId } = await runReconciliationForOps({ db, increase: getIncrease(), actor: session }, { businessAccountId: account.id, graceSeconds }));
  } catch (error) {
    console.error(JSON.stringify({ msg: "recon_run_failed", error: error instanceof Error ? error.message : String(error) }));
    return { ok: false, message: "Reconciliation couldn't start. Try again." };
  }
  revalidatePath("/ops/reconciliation");
  redirect(`/ops/reconciliation/${runId}`);
}
