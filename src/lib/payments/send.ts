import { and, eq } from "drizzle-orm";
import { getCurrentAccount } from "@/lib/accounts/current";
import type { Executor } from "@/lib/db/client";
import { auditLog, externalAccounts, outboundPayments } from "@/lib/db/schema";
import { getBalances } from "@/lib/ledger/balances";
import { formatCents } from "@/lib/money";
import { describeError, syncFromIncrease } from "@/lib/sandbox/actions";
import type { SandboxDeps } from "@/lib/sandbox/types";
import { paymentStateFromTransfer } from "./status";

/**
 * Send ACH payment (PLAN §A, owner flow step 8; §D4 outbound ACH; §D5 double-submit).
 *
 * The form carries an idempotency key, a UUID made when the form was rendered. It is unique in
 * `outbound_payments` and is sent to Increase as `Idempotency-Key`, so:
 *  - a double click: the second insert conflicts and returns the first payment; one Increase call;
 *  - a retry after a failed or timed-out call: the same key at Increase returns the original
 *    transfer rather than creating a second (SPIKE: repeating a create returned the original).
 *
 * The row is inserted (`creating`) before the Increase call. The hold, the postings and every later
 * status come from ingestion, which converges the transfer as one money unit.
 */

export type PaymentDeps = Pick<SandboxDeps, "db" | "increase" | "actor" | "sleep">;

export interface SendPaymentInput {
  idempotencyKey: string;
  amountCents: number;
  /** Our `external_accounts.id`. */
  externalAccountId: string;
  memo: string;
}

export type SendPaymentResult =
  | { ok: true; paymentId: string; duplicate: boolean; message: string }
  | { ok: false; paymentId?: string; message: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isIdempotencyKey(value: string): boolean {
  return UUID.test(value);
}

async function findByKey(exec: Executor, key: string) {
  const [row] = await exec.select().from(outboundPayments).where(eq(outboundPayments.idempotencyKey, key)).limit(1);
  return row ?? null;
}

export async function sendPayment(deps: PaymentDeps, input: SendPaymentInput): Promise<SendPaymentResult> {
  if (!isIdempotencyKey(input.idempotencyKey)) return { ok: false, message: "This form has expired. Reload the page and try again." };
  const account = await getCurrentAccount(deps.db);
  if (!account) return { ok: false, message: "There is no open account." };

  // A key we've seen: the same submit again. Answer with that payment, before any other check
  // (a balance check would now count the first payment's hold against it).
  const existing = await findByKey(deps.db, input.idempotencyKey);
  if (existing && existing.status !== "failed") {
    if (existing.businessAccountId !== account.id) return { ok: false, message: "This form has expired. Reload the page and try again." };
    return { ok: true, paymentId: existing.id, duplicate: true, message: "This payment was already sent." };
  }

  const [payee] = await deps.db
    .select()
    .from(externalAccounts)
    .where(and(eq(externalAccounts.id, input.externalAccountId), eq(externalAccounts.businessAccountId, account.id)))
    .limit(1);
  if (!payee?.increaseExternalAccountId) return { ok: false, message: "Pick a linked bank account to pay." };

  const balances = await getBalances(deps.db, account.id);
  if (!existing && input.amountCents > balances.availableCents) {
    return { ok: false, message: `That's more than your available balance of ${formatCents(balances.availableCents)}.` };
  }

  // Claim the key. A concurrent submit of the same form waits on this insert, then conflicts.
  let paymentId: string;
  if (existing) {
    const [claimed] = await deps.db
      .update(outboundPayments)
      .set({ status: "creating" })
      .where(and(eq(outboundPayments.id, existing.id), eq(outboundPayments.status, "failed")))
      .returning({ id: outboundPayments.id });
    if (!claimed) return { ok: true, paymentId: existing.id, duplicate: true, message: "This payment is already being sent." };
    paymentId = claimed.id;
  } else {
    const [inserted] = await deps.db
      .insert(outboundPayments)
      .values({
        businessAccountId: account.id,
        externalAccountId: payee.id,
        amountCents: input.amountCents,
        memo: input.memo || null,
        idempotencyKey: input.idempotencyKey,
        status: "creating",
        createdBy: deps.actor.userId,
      })
      .onConflictDoNothing({ target: outboundPayments.idempotencyKey })
      .returning({ id: outboundPayments.id });
    if (!inserted) {
      const winner = await findByKey(deps.db, input.idempotencyKey);
      return { ok: true, paymentId: winner!.id, duplicate: true, message: "This payment was already sent." };
    }
    paymentId = inserted.id;
  }

  // Retries use the stored amount, payee and memo: the key stands for that first request.
  const [row] = await deps.db.select().from(outboundPayments).where(eq(outboundPayments.id, paymentId));
  const memo = row.memo ?? "";
  let transfer;
  try {
    transfer = await deps.increase.achTransfers.create(
      {
        account_id: account.increaseAccountId,
        amount: row.amountCents,
        external_account_id: payee.increaseExternalAccountId,
        // NACHA field limits: company name 16, individual name 22, entry description 10.
        company_name: account.name.toUpperCase().slice(0, 16),
        individual_name: (payee.holderName ?? payee.institutionName ?? "PAYEE").toUpperCase().slice(0, 22),
        company_entry_description: "PAYMENT",
        ...(memo ? { addenda: { category: "freeform" as const, freeform: { entries: [{ payment_related_information: memo }] } } } : {}),
      },
      { idempotencyKey: row.idempotencyKey },
    );
  } catch (error) {
    const message = describeError(error);
    await deps.db
      .update(outboundPayments)
      .set({ status: "failed" })
      .where(and(eq(outboundPayments.id, paymentId), eq(outboundPayments.status, "creating")));
    await audit(deps, paymentId, { status: "creating" }, { status: "failed", error: message });
    return { ok: false, paymentId, message: `The payment couldn't be sent: ${message}` };
  }

  // Ingestion may already have matched the row by its key and moved it on; only fill in a row
  // still `creating`.
  const state = paymentStateFromTransfer(transfer);
  await deps.db
    .update(outboundPayments)
    .set({ ...state, increaseAchTransferId: transfer.id })
    .where(and(eq(outboundPayments.id, paymentId), eq(outboundPayments.status, "creating")));
  await audit(deps, paymentId, { status: "creating" }, {
    status: state.status,
    increase_ach_transfer_id: transfer.id,
    amount_cents: row.amountCents,
    external_account_id: payee.id,
  });

  // Show the hold right away, as the drawer does (locally the poller is the only ingestion path).
  await syncFromIncrease(deps, account, { waitFor: [transfer.id, transfer.pending_transaction_id ?? ""].filter(Boolean) });
  return {
    ok: true,
    paymentId,
    duplicate: false,
    message: `Sent ${formatCents(row.amountCents)}. It's pending: the amount is held until the transfer settles.`,
  };
}

async function audit(deps: PaymentDeps, paymentId: string, before: Record<string, unknown>, after: Record<string, unknown>) {
  await deps.db.insert(auditLog).values({
    actorId: deps.actor.userId,
    actorRole: deps.actor.role,
    action: "payments.send",
    targetType: "outbound_payment",
    targetId: paymentId,
    before,
    after,
  });
}
