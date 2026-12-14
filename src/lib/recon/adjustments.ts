import { and, desc, eq, ne, sql } from "drizzle-orm";
import { recordAudit } from "@/lib/audit/record";
import type { Executor, Tx } from "@/lib/db/client";
import { toNullableInteger } from "@/lib/db/values";
import { type LedgerAccountCode, adjustments, externalObjects, journalEntries } from "@/lib/db/schema";
import { getHoldState } from "@/lib/ledger/balances";
import { postJournal } from "@/lib/ledger/post-journal";
import { MAX_INPUT_CENTS } from "@/lib/money";
import {
  type AdjustmentView,
  type CaseDeps,
  CaseError,
  OPEN_STATUSES,
  adjustmentAccountFor,
  assertOps,
  caseSnapshot,
  isUuid,
  lockDiscrepancy,
  requireText,
  resolve,
  toAdjustmentView,
} from "./cases";
import type { DiscrepancyStatus } from "./types";

/**
 * Adjustments with maker-checker (PLAN §D4 "Adjustment", CONTRACTS §6).
 *
 *   — → proposed     ops user A, on an open or investigating discrepancy
 *   proposed → approved   ops user B ≠ A: posts the adjustment journal and resolves the case `adjusted`
 *   proposed → rejected   ops user B ≠ A, with a note; the case stays open
 *
 * The database is the authority for maker-checker (`adjustments_maker_checker_check`:
 * decided_by <> proposed_by). The code checks first only to give a clear message.
 *
 * A double approve posts once: the adjustment row is locked `FOR UPDATE` and its status checked under
 * the lock, and the journal's key `adj:{id}` (plus `adjustments.journal_id UNIQUE`) backs that up.
 */

export const MAKER_CHECKER_APPROVE = "You proposed this adjustment, so a different ops user must approve it.";
export const MAKER_CHECKER_REJECT = "You proposed this adjustment, so a different ops user must reject it.";
const MAKER_CHECKER_CONSTRAINT = "adjustments_maker_checker_check";

export interface ProposeAdjustmentInput {
  discrepancyId: string;
  ledgerAccountCode: "cust_posted" | "cust_holds";
  /** Signed, customer's point of view, never 0. */
  amountCents: number;
  reason: string;
}

type AdjustmentRow = typeof adjustments.$inferSelect;

function adjustmentSnapshot(row: AdjustmentRow) {
  return {
    id: row.id,
    discrepancyId: row.discrepancyId,
    ledgerAccountCode: row.ledgerAccountCode,
    amountCents: row.amountCents,
    reason: row.reason,
    status: row.status,
    proposedBy: row.proposedBy,
    decidedBy: row.decidedBy,
    decidedAt: row.decidedAt ? row.decidedAt.toISOString() : null,
    decisionNote: row.decisionNote,
    journalId: row.journalId,
  };
}

/** True if this error (or one it wraps) is the maker-checker CHECK failing. */
export function isMakerCheckerViolation(error: unknown): boolean {
  for (let e: unknown = error, depth = 0; e && depth < 5; e = (e as { cause?: unknown }).cause, depth++) {
    const pg = e as { code?: string; constraint_name?: string; constraint?: string };
    if (pg.code === "23514" && (pg.constraint_name ?? pg.constraint) === MAKER_CHECKER_CONSTRAINT) return true;
  }
  return false;
}

async function lockAdjustment(tx: Tx, adjustmentId: string): Promise<AdjustmentRow> {
  if (!isUuid(adjustmentId)) throw new CaseError("not_found", "That adjustment doesn't exist.");
  const [row] = await tx.select().from(adjustments).where(eq(adjustments.id, adjustmentId)).for("update");
  if (!row) throw new CaseError("not_found", "That adjustment doesn't exist.");
  return row;
}

function refuseUnlessProposed(row: AdjustmentRow): void {
  if (row.status !== "proposed") throw new CaseError("invalid_state", `This adjustment was already decided: it is ${row.status}.`);
}

/** The locked hold must stay ≤ 0 after the adjustment: a positive hold would make available exceed ledger. */
async function assertHoldStaysNonPositive(tx: Tx, pendingTransactionId: string, amountCents: number): Promise<void> {
  const { holdCents } = await getHoldState(tx, pendingTransactionId);
  if (holdCents + amountCents > 0) {
    throw new CaseError(
      "invalid_input",
      `That would leave a positive hold (${holdCents + amountCents} cents) on this Pending Transaction. A hold adjustment can release at most what is held.`,
    );
  }
}

export async function proposeAdjustment(deps: CaseDeps, input: ProposeAdjustmentInput): Promise<{ adjustmentId: string }> {
  assertOps(deps.actor);
  const reason = requireText(input.reason, "A reason");
  const { amountCents, ledgerAccountCode } = input;
  if (!Number.isSafeInteger(amountCents) || amountCents === 0) {
    throw new CaseError("invalid_input", "The amount must be a non-zero number of cents.");
  }
  if (Math.abs(amountCents) > MAX_INPUT_CENTS) throw new CaseError("invalid_input", "The amount is too large.");

  return deps.db.transaction(async (tx) => {
    const discrepancy = await lockDiscrepancy(tx, input.discrepancyId);
    if (!OPEN_STATUSES.includes(discrepancy.status as DiscrepancyStatus)) {
      throw new CaseError("invalid_state", `This discrepancy is already ${discrepancy.status}, so it can't be adjusted.`);
    }
    // An adjustment corrects one Increase object, and reconciliation counts it toward that object
    // only on the account it compares: cust_posted for a Transaction, cust_holds for a Pending
    // Transaction (CONTRACTS §5). Anything else would post money no check ever sees.
    const expected = adjustmentAccountFor(discrepancy.objectType);
    if (!expected || !discrepancy.externalId || !discrepancy.businessAccountId) {
      throw new CaseError("invalid_state", "Adjustments apply to one Increase Transaction or Pending Transaction. Explain this discrepancy instead.");
    }
    if (ledgerAccountCode !== expected) {
      throw new CaseError("invalid_input", `An adjustment to a ${discrepancy.objectType} moves ${expected}, not ${String(ledgerAccountCode)}.`);
    }
    if (ledgerAccountCode === "cust_holds") await assertHoldStaysNonPositive(tx, discrepancy.externalId, amountCents);

    // At most one proposal waiting per case. The discrepancy's row lock serializes proposals.
    const [waiting] = await tx
      .select({ id: adjustments.id })
      .from(adjustments)
      .where(and(eq(adjustments.discrepancyId, discrepancy.id), eq(adjustments.status, "proposed")));
    if (waiting) throw new CaseError("invalid_state", "An adjustment for this discrepancy is already waiting for approval.");

    const [row] = await tx
      .insert(adjustments)
      .values({ discrepancyId: discrepancy.id, ledgerAccountCode, amountCents, reason, status: "proposed", proposedBy: deps.actor.userId })
      .returning();
    await recordAudit(tx, {
      actor: deps.actor,
      action: "ops.adjustment.propose",
      targetType: "adjustment",
      targetId: row.id,
      before: { adjustment: null, discrepancy: caseSnapshot(discrepancy) },
      after: { adjustment: adjustmentSnapshot(row), discrepancy: caseSnapshot(discrepancy) },
    });
    return { adjustmentId: row.id };
  });
}

/**
 * proposed → approved, in one DB transaction: the decision, the adjustment journal, its link, the
 * case's resolution and the audit row commit together or not at all.
 */
export async function approveAdjustment(deps: CaseDeps, input: { adjustmentId: string; note?: string }): Promise<{ journalId: number }> {
  assertOps(deps.actor);
  const note = typeof input.note === "string" && input.note.trim() ? requireText(input.note, "The note") : null;

  return deps.db.transaction(async (tx) => {
    // 1–2. Lock, then check under the lock: a second approve waits here and then sees `approved`.
    const before = await lockAdjustment(tx, input.adjustmentId);
    refuseUnlessProposed(before);
    if (before.proposedBy === deps.actor.userId) throw new CaseError("maker_checker", MAKER_CHECKER_APPROVE);

    // The case must still be open: if it was resolved meanwhile (re-synced, explained, auto-cleared),
    // the correction is no longer needed. Lock order is adjustment → discrepancy, everywhere.
    const discrepancy = await lockDiscrepancy(tx, before.discrepancyId);
    if (!OPEN_STATUSES.includes(discrepancy.status as DiscrepancyStatus)) {
      throw new CaseError(
        "invalid_state",
        `The discrepancy is already resolved (${discrepancy.resolution ?? "resolved"}), so this adjustment can't be approved. Reject it instead.`,
      );
    }
    const objectType = discrepancy.objectType;
    const externalId = discrepancy.externalId;
    if (!objectType || !externalId || !discrepancy.businessAccountId || adjustmentAccountFor(objectType) !== before.ledgerAccountCode) {
      throw new Error(`Adjustment ${before.id} doesn't fit discrepancy ${discrepancy.id}`);
    }

    // 3. The decision. The CHECK constraint is the real maker-checker guard.
    let decided: AdjustmentRow;
    try {
      [decided] = await tx
        .update(adjustments)
        .set({ status: "approved", decidedBy: deps.actor.userId, decidedAt: sql`now()`, decisionNote: note })
        .where(eq(adjustments.id, before.id))
        .returning();
    } catch (error) {
      if (isMakerCheckerViolation(error)) throw new CaseError("maker_checker", MAKER_CHECKER_APPROVE);
      throw error;
    }

    // 4. The journal. It corrects the newest non-adjustment journal for the object (e.g. the
    // fault-injected settlement) and takes that journal's effective_at (D-3), so an "as of" query or
    // a rerun with an earlier cutoff sees the corrected figure. recorded_at is now.
    const [corrected] = await tx
      .select({ id: journalEntries.id, effectiveAt: journalEntries.effectiveAt })
      .from(journalEntries)
      .where(and(eq(journalEntries.externalObjectId, externalId), ne(journalEntries.kind, "adjustment")))
      .orderBy(desc(journalEntries.id))
      .limit(1);
    const effectiveAt = corrected?.effectiveAt ?? (await objectTimeOrNow(tx, externalId));

    if (before.ledgerAccountCode === "cust_holds") {
      // The same lock hold convergence takes, so no hold change interleaves with this check.
      await tx
        .select({ id: externalObjects.id })
        .from(externalObjects)
        .where(and(eq(externalObjects.provider, "increase"), eq(externalObjects.externalId, externalId)))
        .for("update");
      await assertHoldStaysNonPositive(tx, externalId, before.amountCents);
    }

    const code: LedgerAccountCode = before.ledgerAccountCode;
    const posted = await postJournal(tx, {
      businessAccountId: discrepancy.businessAccountId,
      kind: "adjustment",
      source: "adjustment",
      idempotencyKey: `adj:${before.id}`,
      adjustmentId: before.id,
      externalObjectType: objectType,
      externalObjectId: externalId,
      correctsJournalId: corrected?.id ?? null,
      effectiveAt,
      description: `Ops adjustment: ${before.reason}`.slice(0, 500),
      lines: [
        { account: code, amountCents: before.amountCents },
        { account: "adjustments", amountCents: -before.amountCents },
      ],
    });
    // Under the lock, with status `proposed`, the key can't have been used. If it was, the ledger and
    // the adjustment disagree: fail rather than link a journal this approval didn't post.
    if (!posted.created) throw new Error(`Adjustment journal adj:${before.id} already exists`);

    // 5. Link it. journal_id is UNIQUE.
    const [linked] = await tx.update(adjustments).set({ journalId: posted.journalId }).where(eq(adjustments.id, before.id)).returning();

    // 6. Resolve the case, by the approver.
    const resolvedCase = await resolve(tx, discrepancy, deps.actor, "adjusted", null);

    // 7. Audit.
    await recordAudit(tx, {
      actor: deps.actor,
      action: "ops.adjustment.approve",
      targetType: "adjustment",
      targetId: before.id,
      before: { adjustment: adjustmentSnapshot(before), discrepancy: caseSnapshot(discrepancy) },
      after: { adjustment: adjustmentSnapshot(linked ?? decided), discrepancy: caseSnapshot(resolvedCase), journalId: posted.journalId },
    });
    return { journalId: posted.journalId };
  });
}

/** No journal to correct (e.g. nothing was ever posted for it): the object's own Increase time, else now. */
async function objectTimeOrNow(tx: Tx, externalId: string): Promise<Date> {
  const [mirror] = await tx
    .select({ at: externalObjects.externalCreatedAt })
    .from(externalObjects)
    .where(and(eq(externalObjects.provider, "increase"), eq(externalObjects.externalId, externalId)));
  return mirror?.at ?? new Date();
}

/** proposed → rejected, with a required note. The discrepancy stays as it was. */
export async function rejectAdjustment(deps: CaseDeps, input: { adjustmentId: string; note: string }): Promise<void> {
  assertOps(deps.actor);
  const note = requireText(input.note, "A note");
  await deps.db.transaction(async (tx) => {
    const before = await lockAdjustment(tx, input.adjustmentId);
    refuseUnlessProposed(before);
    if (before.proposedBy === deps.actor.userId) throw new CaseError("maker_checker", MAKER_CHECKER_REJECT);

    let after: AdjustmentRow;
    try {
      [after] = await tx
        .update(adjustments)
        .set({ status: "rejected", decidedBy: deps.actor.userId, decidedAt: sql`now()`, decisionNote: note })
        .where(eq(adjustments.id, before.id))
        .returning();
    } catch (error) {
      if (isMakerCheckerViolation(error)) throw new CaseError("maker_checker", MAKER_CHECKER_REJECT);
      throw error;
    }
    await recordAudit(tx, {
      actor: deps.actor,
      action: "ops.adjustment.reject",
      targetType: "adjustment",
      targetId: before.id,
      before: { adjustment: adjustmentSnapshot(before) },
      after: { adjustment: adjustmentSnapshot(after) },
    });
  });
}

// ---- Approvals page ------------------------------------------------------------------------------

export interface ApprovalRow extends AdjustmentView {
  discrepancyId: string;
  discrepancyType: string;
  discrepancyStatus: string;
  objectType: string | null;
  externalId: string | null;
  accountName: string | null;
  /** From the latest reconciliation run that saw the case: what we had, and what Increase had. */
  oursCents: number | null;
  bankCents: number | null;
}

/** Proposed adjustments first, then decided ones; newest first within each. One customer's, or everyone's. */
export async function listApprovals(
  exec: Executor,
  options: { limit?: number; businessAccountId?: string | null } = {},
): Promise<ApprovalRow[]> {
  const limit = Math.min(Math.max(options.limit ?? 200, 1), 500);
  const rows = await exec.execute<Record<string, unknown>>(sql`
    select a.*, pp.email as proposed_by_email, dp.email as decided_by_email,
           d.type as discrepancy_type, d.status as discrepancy_status, d.object_type, d.external_id, b.name as account_name,
           ri.ours_amount_cents, ri.bank_amount_cents
      from adjustments a
      join discrepancies d on d.id = a.discrepancy_id
      left join business_accounts b on b.id = d.business_account_id
      left join profiles pp on pp.id = a.proposed_by
      left join profiles dp on dp.id = a.decided_by
      left join lateral (
        select x.ours_amount_cents, x.bank_amount_cents from reconciliation_items x
         where x.discrepancy_id = d.id order by x.run_id desc, x.id desc limit 1
      ) ri on true
     where ${options.businessAccountId ? sql`d.business_account_id = ${options.businessAccountId}` : sql`true`}
     order by (a.status = 'proposed') desc, coalesce(a.decided_at, a.proposed_at) desc, a.id
     limit ${limit}
  `);
  return Array.from(rows).map((r) => ({
    ...toAdjustmentView(r),
    discrepancyId: String(r.discrepancy_id),
    discrepancyType: String(r.discrepancy_type),
    discrepancyStatus: String(r.discrepancy_status),
    objectType: r.object_type == null ? null : String(r.object_type),
    externalId: r.external_id == null ? null : String(r.external_id),
    accountName: r.account_name == null ? null : String(r.account_name),
    oursCents: toNullableInteger(r.ours_amount_cents),
    bankCents: toNullableInteger(r.bank_amount_cents),
  }));
}
