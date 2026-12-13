import { and, eq, isNull, or } from "drizzle-orm";
import type { Executor } from "@/lib/db/client";
import { outboundPayments } from "@/lib/db/schema";
import type { ACHTransfer } from "@/lib/increase/types";

/**
 * Outbound ACH status (PLAN §D4), always derived from Increase's ACH transfer, never set by hand:
 *
 * | Increase                                   | Ours        |
 * |--------------------------------------------|-------------|
 * | `returned`                                 | `returned`  |
 * | `rejected` / `canceled`                    | same        |
 * | `submitted` with `settlement.settled_at`   | `completed` |
 * | anything else (`pending_submission`, …)    | `pending`   |
 *
 * "Submitted" is a step inside `pending`, shown from `submitted_at`. A settled transfer keeps
 * Increase status `submitted` (SPIKE Q6). The return reason is the raw NACHA code, e.g. `R01`.
 */

export type PaymentStatus = "creating" | "pending" | "completed" | "returned" | "rejected" | "canceled" | "failed";

export interface PaymentState {
  status: PaymentStatus;
  increaseStatus: string;
  submittedAt: Date | null;
  settledAt: Date | null;
  returnedAt: Date | null;
  returnReasonCode: string | null;
}

const date = (value: string | null | undefined) => (value ? new Date(value) : null);

export function paymentStateFromTransfer(
  transfer: Pick<ACHTransfer, "status" | "submission" | "settlement" | "return">,
): PaymentState {
  const status: PaymentStatus =
    transfer.status === "returned"
      ? "returned"
      : transfer.status === "rejected"
        ? "rejected"
        : transfer.status === "canceled"
          ? "canceled"
          : transfer.settlement?.settled_at
            ? "completed"
            : "pending";
  return {
    status,
    increaseStatus: transfer.status,
    submittedAt: date(transfer.submission?.submitted_at),
    settledAt: date(transfer.settlement?.settled_at),
    returnedAt: date(transfer.return?.created_at),
    returnReasonCode: transfer.return ? (transfer.return.raw_return_reason_code ?? transfer.return.return_reason_code) : null,
  };
}

/**
 * Brings our `outbound_payments` row in line with Increase's transfer. Called by ingestion inside the
 * event's DB transaction, with the transfer fetched under the unit's lock, so the status changes in
 * the same commit as the hold and the postings.
 *
 * A webhook can arrive before the create call has returned and stored the transfer's ID on our row,
 * so a row without an ID is matched by the idempotency key we sent (Increase echoes it back).
 */
export async function convergeOutboundPayment(
  exec: Executor,
  businessAccountId: string,
  transfer: Pick<ACHTransfer, "id" | "idempotency_key" | "status" | "submission" | "settlement" | "return">,
): Promise<void> {
  const state = paymentStateFromTransfer(transfer);
  const byKey = transfer.idempotency_key
    ? and(isNull(outboundPayments.increaseAchTransferId), eq(outboundPayments.idempotencyKey, transfer.idempotency_key))
    : undefined;
  await exec
    .update(outboundPayments)
    .set({ ...state, increaseAchTransferId: transfer.id })
    .where(
      and(
        eq(outboundPayments.businessAccountId, businessAccountId),
        byKey ? or(eq(outboundPayments.increaseAchTransferId, transfer.id), byKey) : eq(outboundPayments.increaseAchTransferId, transfer.id),
      ),
    );
}
