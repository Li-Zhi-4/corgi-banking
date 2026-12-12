import type { ACHTransfer } from "increase/resources/ach-transfers";
import type { CardPayment } from "increase/resources/card-payments";
import type { DeclinedTransaction } from "increase/resources/declined-transactions";
import type { Event, EventListParams } from "increase/resources/events";
import type { InboundACHTransfer } from "increase/resources/inbound-ach-transfers";
import type { PendingTransaction } from "increase/resources/pending-transactions";
import type { Transaction } from "increase/resources/transactions";
import { z } from "zod";

export type { ACHTransfer, CardPayment, DeclinedTransaction, Event, InboundACHTransfer, PendingTransaction, Transaction };

/**
 * The part of the Increase SDK that ingestion reads. The real client (`getIncrease()`) satisfies it
 * structurally; tests pass a fake that holds state and returns *current* objects.
 */
export interface IncreaseReader {
  transactions: { retrieve(id: string): PromiseLike<Transaction> };
  pendingTransactions: { retrieve(id: string): PromiseLike<PendingTransaction> };
  achTransfers: { retrieve(id: string): PromiseLike<ACHTransfer> };
  inboundACHTransfers: { retrieve(id: string): PromiseLike<InboundACHTransfer> };
  cardPayments: { retrieve(id: string): PromiseLike<CardPayment> };
  declinedTransactions: { retrieve(id: string): PromiseLike<DeclinedTransaction> };
  events: { list(params?: EventListParams): AsyncIterable<Event> };
}

/**
 * A webhook body (or a List Events item). It carries only IDs (SPIKE §3): amounts always come from
 * fetching the object.
 */
export const increaseEventBodySchema = z.object({
  id: z.string().min(1).max(200),
  category: z.string().min(1).max(200),
  associated_object_type: z.string().min(1).max(200),
  associated_object_id: z.string().min(1).max(200),
  created_at: z.iso.datetime({ offset: true }),
});

export type IncreaseEventBody = z.infer<typeof increaseEventBodySchema>;

export function parseIncreaseEventBody(value: unknown): IncreaseEventBody {
  return increaseEventBodySchema.parse(value);
}
