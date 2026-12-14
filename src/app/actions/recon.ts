"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { listCustomers } from "@/lib/accounts/current";
import { requireRole } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { getIncrease } from "@/lib/increase/client";
import { runReconciliationForOps } from "@/lib/recon/run-for-ops";
import { DEFAULT_GRACE_SECONDS } from "@/lib/recon/types";

/**
 * Reconciliation → Run now. Ops only. Runs for the customer chosen in the sidebar (the form's
 * `customer`), or for every customer under "All", with the default cutoff (now − 2 min) or "Cutoff:
 * now (demo)" (DECISIONS 09:40, D-2). Writes one `ops.recon.run` audit row per run. One run opens
 * its page, failed runs included: the page shows the error. Several stay on the list.
 */

export type RunReconState = { ok: false; message: string } | null;

export async function runReconciliationAction(_prev: RunReconState, form: FormData): Promise<RunReconState> {
  const session = await requireRole("ops");
  const graceSeconds = form.get("cutoff") === "now" ? 0 : DEFAULT_GRACE_SECONDS;
  const db = getDb();
  const customers = await listCustomers(db);
  const chosen = form.get("customer");
  const targets = typeof chosen === "string" && chosen !== "all" ? customers.filter((c) => c.id === chosen) : customers;
  if (targets.length === 0) return { ok: false, message: "There's no customer to reconcile. Open an account from Sandbox controls." };

  const runIds: number[] = [];
  try {
    for (const customer of targets) {
      const { runId } = await runReconciliationForOps(
        { db, increase: getIncrease(), actor: session },
        { businessAccountId: customer.id, graceSeconds },
      );
      runIds.push(runId);
    }
  } catch (error) {
    console.error(JSON.stringify({ msg: "recon_run_failed", error: error instanceof Error ? error.message : String(error) }));
    if (runIds.length === 0) return { ok: false, message: "Reconciliation couldn't start. Try again." };
  }
  revalidatePath("/ops/reconciliation");
  redirect(runIds.length === 1 ? `/ops/reconciliation/${runIds[0]}` : "/ops/reconciliation");
}
