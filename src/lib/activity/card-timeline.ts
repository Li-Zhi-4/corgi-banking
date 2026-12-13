import { sql } from "drizzle-orm";
import type { Executor } from "@/lib/db/client";
import { toIso, toNullableInteger, toNullableIso, toNullableString, toSafeInteger } from "@/lib/db/values";
import { keyedJournalsCte } from "./journals";

/**
 * The Card page timeline (PLAN §A, owner flow steps 4–6), grouped by card payment:
 *   Authorized $80 → Settled $65 → $15 hold released → Refunded $65
 *
 * Steps are journals, so every amount is a ledger-line sum. The hold change that a settlement causes
 * (−$80 → −$15) is folded into that settlement's step when the two are next to each other in the
 * ledger and the change is no bigger than the settlement; otherwise it is a step of its own, so the
 * timeline never hides a ledger effect. A refund lands on a new card payment (SPIKE Q3) and joins its
 * original's timeline through the refund link. Declined authorizations are listed with Increase's
 * amount and no ledger effect.
 */

export type TimelineStepKind =
  | "authorized"
  | "incremented"
  | "settled"
  | "hold_reduced"
  | "hold_released"
  | "refunded"
  | "other";

export interface TimelineHoldChange {
  journalId: number;
  /** The hold change, customer side: +6500 when an $80 hold shrinks to $15. */
  holdCents: number;
  /** The hold after it (≤ 0). */
  holdAfterCents: number;
}

export interface TimelineStep {
  journalId: number;
  kind: TimelineStepKind;
  at: string;
  /** Customer-side posted amount (settlement −6500, refund +6500). */
  postedCents: number;
  /** Customer-side hold change (authorization −8000, release +1500). */
  holdCents: number;
  /** The hold after this step, for hold steps. */
  holdAfterCents: number | null;
  /** For a settlement: the hold change it caused, folded into this step. */
  holdChange: TimelineHoldChange | null;
  increaseObjectId: string | null;
  increaseEventId: string | null;
}

export interface CardPaymentTimeline {
  key: string;
  cardPaymentId: string | null;
  description: string;
  startedAt: string;
  /** How an unsettled hold ended, from Increase's card payment: expired or reversed by the merchant. */
  endedBy: "expiration" | "reversal" | null;
  holdExpiresAt: string | null;
  /** A declined authorization: Increase's amount, no ledger effect. */
  declined: { amountCents: number | null; reason: string | null } | null;
  steps: TimelineStep[];
}

interface StepRow {
  id: unknown;
  kind: string;
  effective_at: unknown;
  posted_cents: unknown;
  hold_cents: unknown;
  hold_after_cents: unknown;
  hold_id: string | null;
  external_object_id: string | null;
  increase_event_id: string | null;
  group_key: string;
  description: string | null;
}

export async function getCardTimelines(exec: Executor, businessAccountId: string): Promise<CardPaymentTimeline[]> {
  const rows = await exec.execute<Record<string, unknown>>(sql`
    ${keyedJournalsCte(businessAccountId)}
    select k.id, k.kind, k.effective_at, k.posted_cents, k.hold_cents, k.hold_after_cents, k.hold_id,
           k.external_object_id, k.increase_event_id, k.description,
           case when k.kind = 'card_refund' and k.related_movement_key like 'card:%' then k.related_movement_key
                else k.movement_key end as group_key
      from keyed k
     where k.movement_key like 'card:%'
        or (k.kind = 'card_refund' and k.related_movement_key like 'card:%')
     order by k.effective_at, k.id
  `);

  const groups = new Map<string, CardPaymentTimeline>();
  for (const raw of rows) {
    const r = raw as unknown as StepRow;
    let group = groups.get(r.group_key);
    if (!group) {
      group = {
        key: r.group_key,
        cardPaymentId: r.group_key.slice("card:".length),
        description: r.description ?? "Card payment",
        startedAt: toIso(r.effective_at),
        endedBy: null,
        holdExpiresAt: null,
        declined: null,
        steps: [],
      };
      groups.set(r.group_key, group);
    }
    const postedCents = toSafeInteger(r.posted_cents);
    const holdCents = toSafeInteger(r.hold_cents);
    group.steps.push({
      journalId: toSafeInteger(r.id),
      kind: stepKind(r.kind, holdCents),
      at: toIso(r.effective_at),
      postedCents,
      holdCents,
      holdAfterCents: holdCents === 0 ? null : toNullableInteger(r.hold_after_cents),
      holdChange: null,
      increaseObjectId: r.external_object_id,
      increaseEventId: r.increase_event_id,
    });
  }
  for (const group of groups.values()) group.steps = foldSettlementHoldChanges(group.steps);

  await annotateFromCardPayments(exec, businessAccountId, groups);

  const timelines = [...groups.values()];
  timelines.push(...(await declinedTimelines(exec, businessAccountId)));
  return timelines.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}

function stepKind(kind: string, holdCents: number): TimelineStepKind {
  switch (kind) {
    case "hold_placed":
      return "authorized";
    case "hold_changed":
      return holdCents < 0 ? "incremented" : "hold_reduced";
    case "hold_released":
      return "hold_released";
    case "card_settlement":
      return "settled";
    case "card_refund":
      return "refunded";
    default:
      return "other";
  }
}

/**
 * Folds the hold reduction a settlement causes into the settlement's step: a reduction or release
 * right before or after a settlement (in ledger order), no bigger than the amount settled.
 */
export function foldSettlementHoldChanges(steps: TimelineStep[]): TimelineStep[] {
  const folded = new Set<number>();
  const out = steps.map((s) => ({ ...s }));
  for (let i = 0; i < out.length; i += 1) {
    const step = out[i];
    if (step.kind !== "settled") continue;
    for (const j of [i - 1, i + 1]) {
      const candidate = out[j];
      if (!candidate || folded.has(j)) continue;
      const isReduction = candidate.kind === "hold_reduced" || candidate.kind === "hold_released";
      if (!isReduction || candidate.holdAfterCents === null) continue;
      if (candidate.holdCents > -step.postedCents) continue;
      step.holdChange = {
        journalId: candidate.journalId,
        holdCents: candidate.holdCents,
        holdAfterCents: candidate.holdAfterCents,
      };
      folded.add(j);
      break;
    }
  }
  return out.filter((_, index) => !folded.has(index));
}

async function annotateFromCardPayments(
  exec: Executor,
  businessAccountId: string,
  groups: Map<string, CardPaymentTimeline>,
): Promise<void> {
  if (groups.size === 0) return;
  const rows = await exec.execute<Record<string, unknown>>(sql`
    select 'card:' || (p.payload -> 'source' -> 'card_authorization' ->> 'card_payment_id') as group_key,
           p.status,
           p.payload -> 'source' -> 'card_authorization' ->> 'expires_at' as expires_at,
           coalesce((select bool_or(el ->> 'category' = 'card_authorization_expiration')
                       from jsonb_array_elements(coalesce(cp.payload -> 'elements', '[]'::jsonb)) el), false) as expired,
           coalesce((select bool_or(el ->> 'category' = 'card_reversal')
                       from jsonb_array_elements(coalesce(cp.payload -> 'elements', '[]'::jsonb)) el), false) as reversed
      from external_objects p
      left join external_objects cp
        on cp.provider = 'increase'
       and cp.object_type = 'card_payment'
       and cp.external_id = p.payload -> 'source' -> 'card_authorization' ->> 'card_payment_id'
     where p.business_account_id = ${businessAccountId}
       and p.provider = 'increase'
       and p.object_type = 'pending_transaction'
       and p.payload -> 'source' ->> 'category' = 'card_authorization'
  `);
  for (const r of rows) {
    const group = groups.get(String(r.group_key));
    if (!group) continue;
    if (r.status === "pending") group.holdExpiresAt = toNullableIso(r.expires_at);
    group.endedBy = r.expired === true ? "expiration" : r.reversed === true ? "reversal" : null;
  }
}

async function declinedTimelines(exec: Executor, businessAccountId: string): Promise<CardPaymentTimeline[]> {
  const rows = await exec.execute<Record<string, unknown>>(sql`
    select external_id, amount_cents, external_created_at,
           payload ->> 'description' as description,
           payload -> 'source' -> 'card_decline' ->> 'reason' as reason,
           payload -> 'source' -> 'card_decline' ->> 'card_payment_id' as card_payment_id
      from external_objects
     where business_account_id = ${businessAccountId}
       and provider = 'increase'
       and object_type = 'declined_transaction'
  `);
  return rows.map((r) => ({
    key: `declined:${String(r.external_id)}`,
    cardPaymentId: toNullableString(r.card_payment_id),
    description: toNullableString(r.description) ?? "Declined authorization",
    startedAt: toNullableIso(r.external_created_at) ?? new Date(0).toISOString(),
    endedBy: null,
    holdExpiresAt: null,
    declined: { amountCents: toNullableInteger(r.amount_cents), reason: toNullableString(r.reason) },
    steps: [],
  }));
}
