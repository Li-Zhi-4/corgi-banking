import type { Tx } from "@/lib/db/client";
import type { JournalKind, JournalSource } from "@/lib/db/schema";
import { getHoldState } from "./balances";
import { holdLines } from "./mapping";
import { postJournal } from "./post-journal";

/**
 * Hold convergence (PLAN §D4, §D5). A hold is our mirror of one Increase Pending Transaction. We
 * converge our hold total for it to the Pending Transaction's **`held_amount`**:
 *
 *   Δ = held_amount − Σ(our cust_holds lines for it);  post Δ only if it isn't zero.
 *
 * Never converge on `amount`: once a Pending Transaction completes, `held_amount` drops to 0 but
 * `amount` keeps its last value (SPIKE Q5). Reading `amount` would leave phantom holds.
 *
 * The caller must hold the `FOR UPDATE` lock on the Pending Transaction's external_objects row and
 * must have fetched `pending` from Increase *after* taking it, so the copy is at least as new as
 * anything already committed. Hold journal keys are `hold:{pending_id}:{seq}`; under the lock the
 * sequence is deterministic, and a replay computes Δ = 0 and posts nothing.
 */

export interface PendingSnapshot {
  id: string;
  status: "pending" | "complete";
  held_amount: number;
  amount: number;
  created_at: string;
  completed_at: string | null;
  description: string | null;
}

export interface ConvergeHoldInput {
  businessAccountId: string;
  /** Fetched from Increase under the row lock. */
  pending: PendingSnapshot;
  /** Our mirror's status before this update (from the locked row). */
  mirrorStatus: string | null;
  /** When the hold change took effect (Increase's time); see `holdEffectiveAt` in ingestion. */
  effectiveAt: Date | string;
  source: JournalSource;
  increaseEventId: string | null;
}

export interface ConvergeHoldResult {
  /** False when the copy was refused because our mirror is already complete (never reopen). */
  accepted: boolean;
  journalIds: number[];
  previousCents: number;
  targetCents: number;
}

export class HoldConvergenceError extends Error {
  override name = "HoldConvergenceError";
}

/**
 * Under the row lock the next hold key is always unused. If it isn't, our hold journals and the
 * lock disagree, and skipping the Δ would silently lose money: fail the event instead.
 */
function assertCreated(created: boolean, pendingId: string): void {
  if (!created) throw new HoldConvergenceError(`Hold journal key for ${pendingId} was already used`);
}

export async function convergeHold(tx: Tx, input: ConvergeHoldInput): Promise<ConvergeHoldResult> {
  const { pending } = input;
  const state = await getHoldState(tx, pending.id);

  // Never reopen a completed hold. Completion is final at Increase, so a `pending` copy after we've
  // seen `complete` can only be stale (e.g. read lag). Keep what we have.
  if (input.mirrorStatus === "complete" && pending.status !== "complete") {
    return { accepted: false, journalIds: [], previousCents: state.holdCents, targetCents: state.holdCents };
  }

  const target = pending.held_amount;
  if (!Number.isSafeInteger(target) || target > 0) {
    // held_amount is <= 0 by definition (it's what reduces available). Anything else is a surprise:
    // fail the event so ops sees it, rather than post a positive hold.
    throw new HoldConvergenceError(`Unexpected held_amount ${target} on ${pending.id}`);
  }

  const base = {
    businessAccountId: input.businessAccountId,
    source: input.source,
    externalObjectType: "pending_transaction",
    externalObjectId: pending.id,
    increaseEventId: input.increaseEventId,
    description: pending.description,
  } as const;

  // First sight of a hold that has already completed (PLAN E3: e.g. the settlement arrived before
  // we ever saw the authorization). Post the hold and its release as a pair so the history still
  // shows it. The pair nets to zero; the size shown is Increase's last `amount` for the hold.
  if (state.holdJournalCount === 0 && state.holdCents === 0 && target === 0 && pending.status === "complete") {
    if (pending.amount >= 0) return { accepted: true, journalIds: [], previousCents: 0, targetCents: 0 };
    const placed = await postJournal(tx, {
      ...base,
      kind: "hold_placed",
      idempotencyKey: `hold:${pending.id}:1`,
      effectiveAt: pending.created_at,
      lines: holdLines(pending.amount),
    });
    const released = await postJournal(tx, {
      ...base,
      kind: "hold_released",
      idempotencyKey: `hold:${pending.id}:2`,
      effectiveAt: input.effectiveAt,
      relatedJournalId: placed.journalId,
      lines: holdLines(-pending.amount),
    });
    assertCreated(placed.created && released.created, pending.id);
    return { accepted: true, journalIds: [placed.journalId, released.journalId], previousCents: 0, targetCents: 0 };
  }

  const delta = target - state.holdCents;
  if (delta === 0) return { accepted: true, journalIds: [], previousCents: state.holdCents, targetCents: target };

  const kind: JournalKind =
    state.holdJournalCount === 0 && state.holdCents === 0 ? "hold_placed" : target === 0 ? "hold_released" : "hold_changed";
  const posted = await postJournal(tx, {
    ...base,
    kind,
    idempotencyKey: `hold:${pending.id}:${state.holdJournalCount + 1}`,
    effectiveAt: input.effectiveAt,
    relatedJournalId: kind === "hold_released" ? state.placedJournalId : null,
    lines: holdLines(delta),
  });
  assertCreated(posted.created, pending.id);
  return { accepted: true, journalIds: [posted.journalId], previousCents: state.holdCents, targetCents: target };
}
