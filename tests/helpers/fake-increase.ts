/* eslint-disable @typescript-eslint/no-explicit-any -- fixture JSON is untyped; the fake hands it out as SDK types */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { EventListParams } from "increase/resources/events";
import type {
  ACHTransfer,
  CardPayment,
  DeclinedTransaction,
  Event,
  InboundACHTransfer,
  IncreaseEventBody,
  IncreaseReader,
  PendingTransaction,
  Transaction,
} from "@/lib/increase/types";

/**
 * A fake Increase that holds state and advances step by step, like the sandbox. Objects are built
 * from the spike's recorded fixtures (real shapes), with IDs, amounts, statuses and times set by
 * each step. `retrieve` always returns the *current* object, so converging on it behaves as it
 * would against Increase: an event processed late sees the latest state, not the state when the
 * event was emitted.
 *
 * Each step emits the events the sandbox emitted for it (SPIKE §3), in the same order.
 */

export type Json = Record<string, any>;

const FIXTURES_DIR = fileURLToPath(new URL("../../fixtures/increase/", import.meta.url));
const fixtureCache = new Map<string, unknown>();
export function fixture(name: string, index?: number): Json {
  if (!fixtureCache.has(name)) fixtureCache.set(name, JSON.parse(readFileSync(FIXTURES_DIR + name, "utf8")));
  const value = fixtureCache.get(name) as Json | Json[];
  return structuredClone(index === undefined ? (value as Json) : (value as Json[])[index]);
}

const clone = <T>(value: T): T => structuredClone(value);
const iso = (ms: number) => new Date(ms).toISOString().replace(".000Z", "Z");

/** The spike's account, as recorded in the fixtures. */
export const FAKE_ACCOUNT_ID = "sandbox_account_rcwqe7o9ezrnzt6yt6bn";

export interface FakeListParams {
  account_id?: string;
  created_at?: { on_or_before?: string };
  status?: { in?: string[] };
}

export class FakeNotFoundError extends Error {
  override name = "NotFoundError";
}

export type FakeEvent = IncreaseEventBody & { type: "event" };

export interface CallRecord {
  kind: string;
  id: string;
  /** The fake's state version when the object was read. */
  version: number;
}

export class FakeIncrease implements IncreaseReader {
  /** The account new objects belong to. The drawer fake moves it when it opens a new account. */
  accountId: string;
  /** Every event emitted, in order. */
  readonly emitted: FakeEvent[] = [];
  /** Every retrieve, in order. */
  readonly calls: CallRecord[] = [];
  /** Bumped on every state change. */
  version = 0;

  protected readonly objects = new Map<string, Json>();
  private readonly staleCopies = new Map<string, Json>();
  private readonly failures = new Map<string, Error>();
  private listFailure: Error | null = null;
  /** Added to every balance the fake reports, to make Increase disagree with a correct ledger. */
  balanceSkew = { current: 0, available: 0 };
  private counter = 0;
  private clock: number;

  constructor(options: { accountId?: string; start?: string } = {}) {
    this.accountId = options.accountId ?? FAKE_ACCOUNT_ID;
    this.clock = Date.parse(options.start ?? "2026-12-12T18:41:51Z");
  }

  // ---- IncreaseReader ------------------------------------------------------------------------

  readonly transactions = {
    retrieve: (id: string) => this.read<Transaction>("transaction", id),
    list: (params: FakeListParams) => this.listObjects<Transaction>("transaction", params),
  };
  readonly pendingTransactions = {
    retrieve: (id: string) => this.read<PendingTransaction>("pending_transaction", id),
    list: (params: FakeListParams) => this.listObjects<PendingTransaction>("pending_transaction", params),
  };
  readonly achTransfers = { retrieve: (id: string) => this.read<ACHTransfer>("ach_transfer", id) };
  readonly inboundACHTransfers = { retrieve: (id: string) => this.read<InboundACHTransfer>("inbound_ach_transfer", id) };
  readonly cardPayments = { retrieve: (id: string) => this.read<CardPayment>("card_payment", id) };
  readonly declinedTransactions = {
    retrieve: (id: string) => this.read<DeclinedTransaction>("declined_transaction", id),
  };
  readonly events = { list: (params?: EventListParams) => this.listEvents(params) };

  /** The balance endpoint, for reconciliation. FakeSandbox replaces this with its own. */
  readonly accounts = {
    balance: async (accountId: string, params?: { at_time?: string }) => {
      await Promise.resolve();
      return this.balanceAt(accountId, params?.at_time);
    },
  };

  protected async read<T>(kind: string, id: string): Promise<T> {
    await Promise.resolve(); // yield, like a network call
    this.calls.push({ kind, id, version: this.version });
    const failure = this.failures.get(id);
    if (failure) {
      this.failures.delete(id);
      throw failure;
    }
    const stale = this.staleCopies.get(id);
    if (stale) {
      this.staleCopies.delete(id);
      return clone(stale) as T;
    }
    const object = this.objects.get(id);
    if (!object || object.type !== kind) throw new FakeNotFoundError(`404: ${kind} ${id} not found`);
    return clone(object) as T;
  }

  private async *listEvents(params?: EventListParams): AsyncGenerator<Event> {
    const from = params?.created_at?.on_or_after ? Date.parse(params.created_at.on_or_after) : -Infinity;
    const selected = this.emitted.filter((e) => Date.parse(e.created_at) >= from);
    if (params?.order_by?.direction === "descending") selected.reverse();
    for (const event of selected) {
      await Promise.resolve();
      yield clone(event) as unknown as Event;
    }
  }

  /**
   * Lists like Increase's list endpoints: filtered by `account_id`, `created_at.on_or_before` and
   * `status.in`. As at Increase, Pending Transactions default to `pending` only.
   */
  private async *listObjects<T>(kind: "transaction" | "pending_transaction", params: FakeListParams): AsyncGenerator<T> {
    await Promise.resolve();
    if (this.listFailure) {
      const failure = this.listFailure;
      this.listFailure = null;
      throw failure;
    }
    const before = params.created_at?.on_or_before ? Date.parse(params.created_at.on_or_before) : Infinity;
    const statuses = kind === "pending_transaction" ? (params.status?.in ?? ["pending"]) : null;
    const selected = [...this.objects.values()].filter(
      (o) =>
        o.type === kind &&
        (!params.account_id || o.account_id === params.account_id) &&
        Date.parse(o.created_at) <= before &&
        (!statuses || statuses.includes(o.status)),
    );
    for (const object of selected) {
      await Promise.resolve();
      yield clone(object) as T;
    }
  }

  /**
   * Increase's balance rule (SPIKE Q9): current = Σ Transactions created by `at_time`; available =
   * that + the held amounts of holds pending *now* (a past available isn't historical). Plus any skew.
   */
  balanceAt(accountId: string, atTime?: string): { current_balance: number; available_balance: number } {
    const until = atTime ? Date.parse(atTime) : Infinity;
    let current = 0;
    let held = 0;
    for (const object of this.objects.values()) {
      if (object.account_id !== accountId || Date.parse(object.created_at) > until) continue;
      if (object.type === "transaction") current += object.amount;
      if (object.type === "pending_transaction" && object.status === "pending" && object.held_amount < 0) held += object.held_amount;
    }
    return { current_balance: current + this.balanceSkew.current, available_balance: current + held + this.balanceSkew.available };
  }

  /** The next list call throws. */
  failNextList(error = new Error("503: Increase is unavailable")): void {
    this.listFailure = error;
  }

  // ---- Test controls -------------------------------------------------------------------------

  now(): string {
    return iso(this.clock);
  }

  /** Moves the clock and returns the new time. Every step calls this first. */
  advance(seconds = 1): string {
    this.clock += seconds * 1000;
    return this.now();
  }

  /** The current object, for assertions. */
  get(id: string): Json {
    const object = this.objects.get(id);
    if (!object) throw new Error(`No object ${id}`);
    return clone(object);
  }

  /** Stores an object as the current copy (for shapes the steps below don't build, e.g. a decline). */
  storeObject(object: Json): void {
    this.store(object);
  }

  /** The next retrieve of `id` returns `copy` instead of the current object (simulates read lag). */
  serveStaleOnce(id: string, copy: Json): void {
    this.staleCopies.set(id, clone(copy));
  }

  /** The next retrieve of `id` throws. */
  failOnce(id: string, error = new Error("503: Increase is unavailable")): void {
    this.failures.set(id, error);
  }

  /** A new event ID pointing at the same object: the "inject duplicate with new event ID" demo. */
  forge(event: FakeEvent): FakeEvent {
    return { ...event, id: this.nextId("sandbox_event_forged") };
  }

  // ---- Inbound ACH ---------------------------------------------------------------------------

  /** An inbound ACH credit, pending (as with `resolve_at`). No Pending Transaction (SPIKE Q4). */
  receiveInboundAch(amount: number, originator = "ACME PAYROLL") {
    const at = this.advance();
    const id = this.nextId("sandbox_inbound_ach_transfer");
    this.store({
      ...fixture("09-a-inbound_ach_transfer-resolved.json"),
      id,
      account_id: this.accountId,
      amount,
      status: "pending",
      created_at: at,
      automatically_resolves_at: iso(this.clock + 90_000),
      acceptance: null,
      originator_company_name: originator,
    });
    return { inboundTransferId: id, events: [this.emit("inbound_ach_transfer.created", "inbound_ach_transfer", id)] };
  }

  acceptInboundAch(inboundTransferId: string) {
    const at = this.advance();
    const transfer = this.mutable(inboundTransferId);
    const transactionId = this.nextId("sandbox_transaction");
    transfer.status = "accepted";
    transfer.acceptance = { accepted_at: at, transaction_id: transactionId };
    this.store(transfer);
    this.store(
      this.makeTransaction(fixture("11-a-transactions-after-resolve.json", 0), {
        id: transactionId,
        at,
        amount: transfer.amount,
        description: transfer.originator_company_name,
        source: { transfer_id: inboundTransferId, amount: transfer.amount },
      }),
    );
    return {
      transactionId,
      events: [
        this.emit("inbound_ach_transfer.updated", "inbound_ach_transfer", inboundTransferId),
        this.emit("transaction.created", "transaction", transactionId),
      ],
    };
  }

  /** Receive and accept, as a funded account. */
  fund(amount: number) {
    const received = this.receiveInboundAch(amount);
    const accepted = this.acceptInboundAch(received.inboundTransferId);
    return { ...accepted, inboundTransferId: received.inboundTransferId, events: [...received.events, ...accepted.events] };
  }

  // ---- Card ----------------------------------------------------------------------------------

  authorize(amount: number, merchant = "BLUE BOTTLE COFFEE") {
    const at = this.advance();
    const pendingId = this.nextId("sandbox_pending_transaction");
    const cardPaymentId = this.nextId("sandbox_card_payment");
    const authorizationId = this.nextId("sandbox_card_authorization");
    const template = fixture("14-b-pending_transaction.json");
    this.store({
      ...template,
      id: pendingId,
      account_id: this.accountId,
      amount: -amount,
      held_amount: -amount,
      status: "pending",
      completed_at: null,
      created_at: at,
      date: at.slice(0, 10),
      description: merchant,
      source: {
        category: "card_authorization",
        card_authorization: {
          ...template.source.card_authorization,
          id: authorizationId,
          card_payment_id: cardPaymentId,
          pending_transaction_id: pendingId,
          amount,
          presentment_amount: amount,
          merchant_descriptor: merchant,
        },
      },
    });
    this.storeCardPayment(cardPaymentId, at, { authorized_amount: amount });
    this.addCardPaymentElement(cardPaymentId, "card_authorization", at, {
      id: authorizationId,
      card_payment_id: cardPaymentId,
      pending_transaction_id: pendingId,
      amount,
    });
    return {
      pendingId,
      cardPaymentId,
      events: [
        this.emit("card_payment.created", "card_payment", cardPaymentId),
        this.emit("pending_transaction.created", "pending_transaction", pendingId),
      ],
    };
  }

  /**
   * One settlement. Less than the remaining hold leaves the remainder held, still `pending`
   * (SPIKE Q2); the full amount or more completes the hold, which keeps its last `amount` (Q5).
   */
  settle(pendingId: string, amount: number) {
    const at = this.advance();
    const pending = this.mutable(pendingId);
    const remaining = -pending.held_amount;
    if (pending.status !== "pending" || remaining <= 0) throw new Error(`${pendingId} has nothing to settle`);
    const cardPaymentId = pending.source.card_authorization.card_payment_id;
    const transactionId = this.nextId("sandbox_transaction");
    this.store(
      this.makeTransaction(fixture("19-c-settlement_transaction.json"), {
        id: transactionId,
        at,
        amount: -amount,
        description: pending.description,
        routeId: pending.route_id,
        source: {
          id: this.nextId("sandbox_card_settlement"),
          card_authorization: pending.source.card_authorization.id,
          card_payment_id: cardPaymentId,
          pending_transaction_id: pendingId,
          transaction_id: transactionId,
          amount,
          presentment_amount: amount,
        },
      }),
    );
    if (amount >= remaining) {
      pending.status = "complete";
      pending.held_amount = 0;
      pending.completed_at = at;
    } else {
      pending.amount = -(remaining - amount);
      pending.held_amount = -(remaining - amount);
    }
    this.store(pending);
    this.bumpCardPayment(cardPaymentId, "settled_amount", amount);
    this.addCardPaymentElement(cardPaymentId, "card_settlement", at, {
      card_payment_id: cardPaymentId,
      pending_transaction_id: pendingId,
      transaction_id: transactionId,
      amount,
    });
    return {
      transactionId,
      cardPaymentId,
      events: [
        this.emit("card_payment.updated", "card_payment", cardPaymentId),
        this.emit("pending_transaction.updated", "pending_transaction", pendingId),
        this.emit("transaction.created", "transaction", transactionId),
      ],
    };
  }

  /** A merchant reversal: of `amount`, or of everything still held. Nothing posts. */
  reverse(pendingId: string, amount?: number) {
    // As in the sandbox (B3 walkthrough): with no amount, a reversal releases at most the original
    // authorization amount, so an increment stays held.
    const pending = this.get(pendingId);
    const original = pending.source.card_authorization.amount as number;
    return this.release(pendingId, amount ?? Math.min(-pending.held_amount, original), "card_reversal");
  }

  /** The authorization expires: the whole remaining hold is released. Nothing posts. */
  expire(pendingId: string) {
    return this.release(pendingId, undefined, "card_authorization_expiration");
  }

  /** A merchant refund: a new Transaction on a new card payment, with no link to the original (SPIKE Q3). */
  refund(settlementTransactionId: string, amount?: number) {
    const at = this.advance();
    const settlement = this.mutable(settlementTransactionId);
    const refundAmount = amount ?? -settlement.amount;
    const cardPaymentId = this.nextId("sandbox_card_payment");
    const transactionId = this.nextId("sandbox_transaction");
    this.store(
      this.makeTransaction(fixture("22-d-card_refund-response.json"), {
        id: transactionId,
        at,
        amount: refundAmount,
        description: settlement.description,
        routeId: settlement.route_id,
        source: {
          id: this.nextId("sandbox_card_refund"),
          card_payment_id: cardPaymentId,
          transaction_id: transactionId,
          amount: refundAmount,
          presentment_amount: refundAmount,
        },
      }),
    );
    this.storeCardPayment(cardPaymentId, at, { refunded_amount: refundAmount });
    this.addCardPaymentElement(cardPaymentId, "card_refund", at, { card_payment_id: cardPaymentId, transaction_id: transactionId, amount: refundAmount });
    return {
      transactionId,
      cardPaymentId,
      events: [
        this.emit("card_payment.created", "card_payment", cardPaymentId),
        this.emit("transaction.created", "transaction", transactionId),
      ],
    };
  }

  // ---- Outbound ACH --------------------------------------------------------------------------

  achCreate(amount: number, options: { idempotencyKey?: string | null; externalAccountId?: string } = {}) {
    const at = this.advance();
    const transferId = this.nextId("sandbox_ach_transfer");
    const pendingId = this.nextId("sandbox_pending_transaction");
    const template = fixture("52-h-ach_transfer-12000-created.json");
    this.store({
      ...template,
      id: transferId,
      account_id: this.accountId,
      idempotency_key: options.idempotencyKey ?? null,
      external_account_id: options.externalAccountId ?? template.external_account_id,
      amount,
      status: "pending_submission",
      created_at: at,
      pending_transaction_id: pendingId,
      transaction_id: null,
      submission: null,
      settlement: null,
      return: null,
    });
    const pendingTemplate = fixture("53-h-pending_transactions-after-create.json", 0);
    this.store({
      ...pendingTemplate,
      id: pendingId,
      account_id: this.accountId,
      amount: -amount,
      held_amount: -amount,
      status: "pending",
      completed_at: null,
      created_at: at,
      date: at.slice(0, 10),
      source: {
        category: "ach_transfer_instruction",
        ach_transfer_instruction: { ...pendingTemplate.source.ach_transfer_instruction, transfer_id: transferId, amount },
      },
    });
    return {
      transferId,
      pendingId,
      events: [
        this.emit("ach_transfer.created", "ach_transfer", transferId),
        this.emit("pending_transaction.created", "pending_transaction", pendingId),
      ],
    };
  }

  achSubmit(transferId: string) {
    const at = this.advance();
    const transfer = this.mutable(transferId);
    transfer.status = "submitted";
    transfer.submission = { submitted_at: at, trace_number: "000000000000000" };
    this.store(transfer);
    return { events: [this.emit("ach_transfer.updated", "ach_transfer", transferId)] };
  }

  /** Settlement completes the hold and posts the intention; the status stays `submitted` (SPIKE Q6). */
  achSettle(transferId: string) {
    const at = this.advance();
    const transfer = this.mutable(transferId);
    const transactionId = this.postAchIntention(transfer, at);
    transfer.settlement = { settled_at: at };
    transfer.transaction_id = transactionId;
    this.store(transfer);
    return {
      transactionId,
      events: [
        this.emit("ach_transfer.updated", "ach_transfer", transferId),
        this.emit("pending_transaction.updated", "pending_transaction", transfer.pending_transaction_id),
        this.emit("transaction.created", "transaction", transactionId),
        this.emit("ach_transfer.updated", "ach_transfer", transferId),
      ],
    };
  }

  /**
   * A return. Before settlement, Increase completes the hold and posts the intention and the
   * return at the same instant (SPIKE Q6); after settlement, only the return posts.
   */
  achReturn(transferId: string, reason: { code: string; raw: string } = { code: "insufficient_fund", raw: "R01" }) {
    const at = this.advance();
    const transfer = this.mutable(transferId);
    if (transfer.status !== "submitted") throw new Error("You may only perform this simulation on an ACH Transfer with status: submitted");
    const events: FakeEvent[] = [this.emit("ach_transfer.updated", "ach_transfer", transferId)];
    let intentionId: string | null = null;
    if (!transfer.settlement) {
      intentionId = this.postAchIntention(transfer, at);
      transfer.settlement = { settled_at: at };
      transfer.transaction_id = intentionId;
      events.push(this.emit("pending_transaction.updated", "pending_transaction", transfer.pending_transaction_id));
      events.push(this.emit("transaction.created", "transaction", intentionId));
    }
    const returnId = this.nextId("sandbox_transaction");
    const returnSource = {
      created_at: at,
      return_reason_code: reason.code,
      raw_return_reason_code: reason.raw,
      transfer_id: transferId,
      transaction_id: returnId,
    };
    this.store(
      this.makeTransaction(fixture("70-i-transactions-after-5000-return.json", 0), {
        id: returnId,
        at,
        amount: transfer.amount,
        description: "SPIKE CO PLAID CHECKING",
        source: returnSource,
      }),
    );
    transfer.status = "returned";
    transfer.return = { ...returnSource, class_name: "ach_transfer_return" };
    this.store(transfer);
    events.push(this.emit("transaction.created", "transaction", returnId));
    events.push(this.emit("ach_transfer.updated", "ach_transfer", transferId));
    return { intentionId, returnId, events };
  }

  // ---- Anything else -------------------------------------------------------------------------

  /** A Transaction of any category, e.g. one we haven't mapped. */
  postTransaction(category: string, amount: number, description = "OTHER") {
    const at = this.advance();
    const id = this.nextId("sandbox_transaction");
    const base = fixture("19-c-settlement_transaction.json");
    this.store({
      ...base,
      id,
      account_id: this.accountId,
      amount,
      created_at: at,
      date: at.slice(0, 10),
      description,
      route_id: null,
      route_type: null,
      source: { category, [category]: { amount } },
    });
    return { transactionId: id, events: [this.emit("transaction.created", "transaction", id)] };
  }

  /** An event that isn't about money (e.g. `account.created`). */
  emitOther(category: string, objectType: string, objectId: string): FakeEvent {
    this.advance();
    return this.emit(category, objectType, objectId);
  }

  // ---- Internals -----------------------------------------------------------------------------

  private release(
    pendingId: string,
    amount: number | undefined,
    element: "card_reversal" | "card_authorization_expiration",
  ) {
    const at = this.advance();
    const pending = this.mutable(pendingId);
    const remaining = -pending.held_amount;
    if (pending.status !== "pending") throw new Error(`${pendingId} is already complete`);
    const released = amount ?? remaining;
    if (released >= remaining) {
      pending.status = "complete";
      pending.held_amount = 0;
      pending.completed_at = at;
    } else {
      pending.amount = -(remaining - released);
      pending.held_amount = -(remaining - released);
    }
    this.store(pending);
    const cardPaymentId = pending.source.card_authorization.card_payment_id;
    this.bumpCardPayment(cardPaymentId, "reversed_amount", released);
    this.addCardPaymentElement(cardPaymentId, element, at, element === "card_reversal" ? { pending_transaction_id: pendingId } : {});
    return {
      events: [
        this.emit("card_payment.updated", "card_payment", cardPaymentId),
        this.emit("pending_transaction.updated", "pending_transaction", pendingId),
      ],
    };
  }

  private postAchIntention(transfer: Json, at: string): string {
    const pending = this.mutable(transfer.pending_transaction_id);
    pending.status = "complete";
    pending.held_amount = 0;
    pending.completed_at = at;
    this.store(pending);
    const transactionId = this.nextId("sandbox_transaction");
    this.store(
      this.makeTransaction(fixture("59-h-transactions-after-settle.json", 0), {
        id: transactionId,
        at,
        amount: -transfer.amount,
        description: pending.description,
        source: { transfer_id: transfer.id, amount: transfer.amount },
      }),
    );
    return transactionId;
  }

  private makeTransaction(
    template: Json,
    fields: { id: string; at: string; amount: number; description: string; routeId?: string | null; source: Json },
  ): Json {
    const category = template.source.category as string;
    return {
      ...template,
      id: fields.id,
      account_id: this.accountId,
      amount: fields.amount,
      created_at: fields.at,
      date: fields.at.slice(0, 10),
      description: fields.description,
      route_id: fields.routeId === undefined ? template.route_id : fields.routeId,
      route_type: fields.routeId === null ? null : template.route_type,
      source: { category, [category]: { ...template.source[category], ...fields.source } },
    };
  }

  protected storeCardPayment(id: string, at: string, state: Json): void {
    const template = fixture("15-b-card_payment.json");
    this.store({
      ...template,
      id,
      account_id: this.accountId,
      created_at: at,
      elements: [],
      state: {
        authorized_amount: 0,
        refund_authorized_amount: 0,
        incremented_amount: 0,
        reversed_amount: 0,
        fuel_confirmed_amount: 0,
        settled_amount: 0,
        refunded_amount: 0,
        ...state,
      },
    });
  }

  /**
   * Appends an element to a card payment's `elements`, as Increase does. Like the fixtures, an
   * authorization names its Pending Transaction and a settlement or refund its Transaction.
   */
  protected addCardPaymentElement(id: string, category: string, at: string, fields: Json = {}): void {
    const payment = this.mutable(id);
    payment.elements = [...(payment.elements ?? []), { category, created_at: at, [category]: { ...fields } }];
    this.store(payment);
  }

  protected bumpCardPayment(id: string, field: string, amount: number): void {
    const payment = this.mutable(id);
    payment.state[field] = (payment.state[field] ?? 0) + amount;
    this.store(payment);
  }

  protected mutable(id: string): Json {
    const object = this.objects.get(id);
    if (!object) throw new Error(`No object ${id}`);
    return clone(object);
  }

  protected store(object: Json): void {
    this.objects.set(object.id, clone(object));
    this.version += 1;
  }

  protected emit(category: string, objectType: string, objectId: string): FakeEvent {
    const event: FakeEvent = {
      id: this.nextId("sandbox_event"),
      category,
      associated_object_type: objectType,
      associated_object_id: objectId,
      created_at: this.now(),
      type: "event",
    };
    this.emitted.push(event);
    return clone(event);
  }

  protected nextId(prefix: string): string {
    this.counter += 1;
    return `${prefix}_fake${String(this.counter).padStart(4, "0")}`;
  }
}
