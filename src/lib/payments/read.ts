import { and, desc, eq, sql } from "drizzle-orm";
import { keyedJournalsCte } from "@/lib/activity/journals";
import type { Executor } from "@/lib/db/client";
import { externalAccounts, outboundPayments } from "@/lib/db/schema";
import { toIso, toSafeInteger } from "@/lib/db/values";
import type { PaymentStatus } from "./status";

/** Read models for the Payments pages. Amounts on the ledger side are always sums of ledger lines. */

export interface PaymentRow {
  id: string;
  amountCents: number;
  memo: string | null;
  status: PaymentStatus;
  increaseStatus: string | null;
  increaseAchTransferId: string | null;
  returnReasonCode: string | null;
  createdAt: Date;
  submittedAt: Date | null;
  settledAt: Date | null;
  returnedAt: Date | null;
  payee: { id: string; holderName: string | null; institutionName: string | null; mask: string | null };
}

const columns = {
  id: outboundPayments.id,
  amountCents: outboundPayments.amountCents,
  memo: outboundPayments.memo,
  status: outboundPayments.status,
  increaseStatus: outboundPayments.increaseStatus,
  increaseAchTransferId: outboundPayments.increaseAchTransferId,
  returnReasonCode: outboundPayments.returnReasonCode,
  createdAt: outboundPayments.createdAt,
  submittedAt: outboundPayments.submittedAt,
  settledAt: outboundPayments.settledAt,
  returnedAt: outboundPayments.returnedAt,
  payeeId: externalAccounts.id,
  holderName: externalAccounts.holderName,
  institutionName: externalAccounts.institutionName,
  mask: externalAccounts.mask,
};

type Selected = { [K in keyof typeof columns]: unknown } & Record<string, unknown>;

function toRow(r: Selected): PaymentRow {
  return {
    id: r.id as string,
    amountCents: r.amountCents as number,
    memo: r.memo as string | null,
    status: r.status as PaymentStatus,
    increaseStatus: r.increaseStatus as string | null,
    increaseAchTransferId: r.increaseAchTransferId as string | null,
    returnReasonCode: r.returnReasonCode as string | null,
    createdAt: r.createdAt as Date,
    submittedAt: r.submittedAt as Date | null,
    settledAt: r.settledAt as Date | null,
    returnedAt: r.returnedAt as Date | null,
    payee: { id: r.payeeId as string, holderName: r.holderName as string | null, institutionName: r.institutionName as string | null, mask: r.mask as string | null },
  };
}

export async function listPayments(exec: Executor, businessAccountId: string): Promise<PaymentRow[]> {
  const rows = await exec
    .select(columns)
    .from(outboundPayments)
    .innerJoin(externalAccounts, eq(externalAccounts.id, outboundPayments.externalAccountId))
    .where(eq(outboundPayments.businessAccountId, businessAccountId))
    .orderBy(desc(outboundPayments.createdAt));
  return rows.map(toRow);
}

export async function getPayment(exec: Executor, businessAccountId: string, paymentId: string): Promise<PaymentRow | null> {
  if (!/^[0-9a-f-]{36}$/i.test(paymentId)) return null;
  const [row] = await exec
    .select(columns)
    .from(outboundPayments)
    .innerJoin(externalAccounts, eq(externalAccounts.id, outboundPayments.externalAccountId))
    .where(and(eq(outboundPayments.businessAccountId, businessAccountId), eq(outboundPayments.id, paymentId)))
    .limit(1);
  return row ? toRow(row) : null;
}

/** The payment behind an Increase ACH transfer ID: History rows are keyed by the transfer. */
export async function getPaymentByTransferId(exec: Executor, businessAccountId: string, transferId: string): Promise<PaymentRow | null> {
  if (!/^[A-Za-z0-9_]{1,100}$/.test(transferId)) return null;
  const [row] = await exec
    .select(columns)
    .from(outboundPayments)
    .innerJoin(externalAccounts, eq(externalAccounts.id, outboundPayments.externalAccountId))
    .where(and(eq(outboundPayments.businessAccountId, businessAccountId), eq(outboundPayments.increaseAchTransferId, transferId)))
    .limit(1);
  return row ? toRow(row) : null;
}

export interface PaymentJournal {
  id: number;
  kind: string;
  effectiveAt: string;
  postedCents: number;
  holdCents: number;
  increaseObjectId: string | null;
}

/** The ledger's side of one payment: its hold, posting and any return, in order. */
export async function getPaymentJournals(exec: Executor, businessAccountId: string, transferId: string): Promise<PaymentJournal[]> {
  const rows = await exec.execute<Record<string, unknown>>(sql`
    ${keyedJournalsCte(businessAccountId)}
    select id, kind, effective_at, posted_cents, hold_cents, external_object_id
      from keyed
     where movement_key = ${`ach:${transferId}`}
     order by effective_at, id
  `);
  return rows.map((r) => ({
    id: toSafeInteger(r.id),
    kind: String(r.kind),
    effectiveAt: toIso(r.effective_at),
    postedCents: toSafeInteger(r.posted_cents),
    holdCents: toSafeInteger(r.hold_cents),
    increaseObjectId: (r.external_object_id as string | null) ?? null,
  }));
}

export type TimelineState = "done" | "current" | "upcoming" | "failed";

export interface TimelineStep {
  label: string;
  at: Date | null;
  state: TimelineState;
  detail?: string;
}

/** NACHA return codes the drawer offers, for display. */
export const RETURN_CODE_LABELS: Record<string, string> = {
  R01: "Insufficient funds",
  R02: "Account closed",
  R03: "No account / unable to locate account",
  R04: "Invalid account number",
  R08: "Payment stopped",
  R16: "Account frozen",
  R29: "Corporate customer advises not authorized",
};

export function returnReasonLabel(code: string | null): string {
  if (!code) return "Returned";
  const label = RETURN_CODE_LABELS[code];
  return label ? `${code} · ${label}` : code;
}

/** Pending → Submitted → Completed, or Returned with its reason (PLAN §A). */
export function paymentTimeline(p: Pick<PaymentRow, "status" | "createdAt" | "submittedAt" | "settledAt" | "returnedAt" | "returnReasonCode">): TimelineStep[] {
  if (p.status === "creating" || p.status === "failed") {
    return [
      { label: "Created", at: p.createdAt, state: "done" },
      {
        label: p.status === "failed" ? "Failed" : "Sending to the bank…",
        at: null,
        state: p.status === "failed" ? "failed" : "current",
        detail: p.status === "failed" ? "Increase refused the transfer. Nothing was held or sent." : undefined,
      },
    ];
  }
  const pending: TimelineStep = { label: "Pending", at: p.createdAt, state: "done", detail: "The amount is held from your available balance." };
  const submitted: TimelineStep = { label: "Submitted", at: p.submittedAt, state: p.submittedAt ? "done" : "upcoming", detail: "Sent to the ACH network." };
  if (p.status === "returned") {
    return [pending, { ...submitted, state: "done" }, { label: "Returned", at: p.returnedAt, state: "failed", detail: returnReasonLabel(p.returnReasonCode) }];
  }
  if (p.status === "rejected" || p.status === "canceled") {
    return [pending, { label: p.status === "rejected" ? "Rejected" : "Canceled", at: null, state: "failed", detail: "The hold was released." }];
  }
  const completed: TimelineStep = {
    label: "Completed",
    at: p.settledAt,
    state: p.status === "completed" ? "done" : "upcoming",
    detail: "Settled. It can still be returned for about two banking days.",
  };
  return [pending, submitted, completed];
}
