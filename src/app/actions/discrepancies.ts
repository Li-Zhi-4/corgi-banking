"use server";

import { revalidatePath } from "next/cache";
import { requireRole } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { getIncrease } from "@/lib/increase/client";
import { parseDollarsToCents } from "@/lib/money";
import { approveAdjustment, proposeAdjustment, rejectAdjustment } from "@/lib/recon/adjustments";
import { CaseError, assignToSelf, markExplained } from "@/lib/recon/cases";
import { resyncDiscrepancy } from "@/lib/recon/resync";

/**
 * Ops actions on discrepancy cases and adjustments. Each is a public POST endpoint, so each checks
 * the role on the server first; the library functions check the from-state (and maker-checker)
 * under a row lock, and the database has the final say on maker-checker.
 */

export type CaseActionState = { ok: boolean; message: string } | null;

function field(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === "string" ? value : "";
}

async function attempt(label: string, work: () => Promise<string>): Promise<CaseActionState> {
  try {
    const message = await work();
    revalidatePath("/ops", "layout");
    return { ok: true, message };
  } catch (error) {
    if (error instanceof CaseError) return { ok: false, message: error.message };
    console.error(JSON.stringify({ msg: "ops_case_action_failed", action: label, error: error instanceof Error ? error.message : String(error) }));
    return { ok: false, message: "Something went wrong; nothing was changed. Try again, or check the server log." };
  }
}

export async function assignToSelfAction(_prev: CaseActionState, form: FormData): Promise<CaseActionState> {
  const session = await requireRole("ops");
  return attempt("assign", async () => {
    await assignToSelf({ db: getDb(), actor: session }, { discrepancyId: field(form, "discrepancyId") });
    return "Assigned to you. The case is now investigating.";
  });
}

export async function markExplainedAction(_prev: CaseActionState, form: FormData): Promise<CaseActionState> {
  const session = await requireRole("ops");
  return attempt("explain", async () => {
    await markExplained({ db: getDb(), actor: session }, { discrepancyId: field(form, "discrepancyId"), note: field(form, "note") });
    return "Resolved as explained.";
  });
}

/**
 * Re-sync from Increase: converge the case's object from Increase, recheck it, and resolve the case
 * as re-synced if it now matches. Otherwise the case stays open and the message says why.
 */
export async function resyncDiscrepancyAction(_prev: CaseActionState, form: FormData): Promise<CaseActionState> {
  const session = await requireRole("ops");
  return attempt("resync", async () => {
    const result = await resyncDiscrepancy({ db: getDb(), increase: getIncrease(), actor: session }, { discrepancyId: field(form, "discrepancyId") });
    return result.message;
  });
}

export async function proposeAdjustmentAction(_prev: CaseActionState, form: FormData): Promise<CaseActionState> {
  const session = await requireRole("ops");
  const direction = field(form, "direction");
  if (direction !== "reduce" && direction !== "increase") return { ok: false, message: "Choose whether to reduce or increase the customer's balance." };
  const cents = parseDollarsToCents(field(form, "amount"));
  if (cents === null) return { ok: false, message: "Enter a positive dollar amount, like 9.00." };
  const account = field(form, "ledgerAccountCode");
  if (account !== "cust_posted" && account !== "cust_holds") return { ok: false, message: "Choose the ledger account to adjust." };
  return attempt("propose", async () => {
    await proposeAdjustment(
      { db: getDb(), actor: session },
      {
        discrepancyId: field(form, "discrepancyId"),
        ledgerAccountCode: account,
        amountCents: direction === "reduce" ? -cents : cents,
        reason: field(form, "reason"),
      },
    );
    return "Adjustment proposed. A different ops user must approve it on the Approvals page.";
  });
}

export async function approveAdjustmentAction(_prev: CaseActionState, form: FormData): Promise<CaseActionState> {
  const session = await requireRole("ops");
  return attempt("approve", async () => {
    const { journalId } = await approveAdjustment({ db: getDb(), actor: session }, { adjustmentId: field(form, "adjustmentId"), note: field(form, "note") });
    return `Approved. Adjustment journal #${journalId} posted and the discrepancy is resolved.`;
  });
}

export async function rejectAdjustmentAction(_prev: CaseActionState, form: FormData): Promise<CaseActionState> {
  const session = await requireRole("ops");
  return attempt("reject", async () => {
    await rejectAdjustment({ db: getDb(), actor: session }, { adjustmentId: field(form, "adjustmentId"), note: field(form, "note") });
    return "Rejected. The discrepancy stays open.";
  });
}
