/* eslint-disable @typescript-eslint/no-explicit-any -- fixture JSON is untyped; the fake hands it out as SDK types */
import { afterEach, beforeEach } from "vitest";
import type { Session } from "@/lib/auth/session";
import { profiles } from "@/lib/db/schema";
import type { ACHTransfer } from "@/lib/increase/types";
import { handleIncreaseWebhook } from "@/lib/increase/webhook-handler";
import { ACH_RETURN_REASONS } from "@/lib/sandbox/ach-reasons";
import type { SandboxDeps, SandboxIncrease } from "@/lib/sandbox/types";
import { type TestDb, assertLedgerInvariants, createTestSchema } from "./db";
import { FakeIncrease, type Json, fixture } from "./fake-increase";

/**
 * The fake Increase, plus what the Sandbox drawer calls: opening accounts, the balance endpoint and
 * the card and ACH simulations. Each simulation drives the same step methods the ingestion tests use,
 * so the events it emits are the ones the sandbox emits, and the poller finds them.
 */
export class FakeSandbox extends FakeIncrease implements SandboxIncrease {
  private readonly pendingByCardPayment = new Map<string, string>();
  /** Simulations that should fail on their next call, by name. */
  readonly failNext = new Set<string>();
  /** How many create calls reached the fake (after idempotency), by resource. */
  readonly creates = { achTransfers: 0, externalAccounts: 0 };
  private readonly byIdempotencyKey = new Map<string, string>();

  readonly externalAccounts = {
    create: async (
      body: { account_number: string; routing_number: string; description: string; funding?: string },
      options?: { idempotencyKey?: string },
    ) => {
      await Promise.resolve();
      this.maybeFail("externalAccounts");
      const key = options?.idempotencyKey;
      const seen = key ? this.byIdempotencyKey.get(key) : undefined;
      if (seen) return this.get(seen) as any;
      this.creates.externalAccounts += 1;
      const external = {
        ...fixture("50-g-external_account.json"),
        id: this.nextId("sandbox_external_account"),
        created_at: this.now(),
        description: body.description,
        routing_number: body.routing_number,
        account_number: `****${body.account_number.slice(-4)}`,
        funding: body.funding ?? "checking",
        idempotency_key: key ?? null,
      };
      this.store(external);
      if (key) this.byIdempotencyKey.set(key, external.id);
      return external as any;
    },
  };

  /** Like Increase: the same Idempotency-Key returns the original transfer (SPIKE §j). */
  override readonly achTransfers = {
    retrieve: (id: string) => this.read<ACHTransfer>("ach_transfer", id),
    create: async (
      body: { account_id: string; amount: number; external_account_id?: string },
      options?: { idempotencyKey?: string },
    ) => {
      await Promise.resolve(); // yield, like a network call
      this.maybeFail("achTransfers");
      if (body.account_id !== this.accountId) throw new Error(`Increase 404: account ${body.account_id}`);
      const key = options?.idempotencyKey;
      const seen = key ? this.byIdempotencyKey.get(key) : undefined;
      if (seen) return this.get(seen) as any;
      this.creates.achTransfers += 1;
      const created = this.achCreate(body.amount, { idempotencyKey: key ?? null, externalAccountId: body.external_account_id });
      if (key) this.byIdempotencyKey.set(key, created.transferId);
      return this.get(created.transferId) as any;
    },
  };

  constructor() {
    super({ accountId: "sandbox_account_not_opened_yet" });
  }

  readonly accounts = {
    create: async (body: { name: string }) => {
      const at = this.advance();
      this.accountId = this.nextId("sandbox_account");
      const account = { ...fixture("01-0-account.json"), id: this.accountId, name: body.name, created_at: at };
      this.store(account);
      return account as any;
    },
    balance: async (accountId: string) => {
      await Promise.resolve();
      return { type: "balance_lookup", account_id: accountId, ...this.balanceOf(accountId), loan: null } as any;
    },
  };

  readonly accountNumbers = {
    create: async (body: { account_id: string; name: string }) => {
      const number = {
        ...fixture("02-0-account_number.json"),
        id: this.nextId("sandbox_account_number"),
        account_id: body.account_id,
        name: body.name,
        account_number: "987654323042",
        routing_number: "101050001",
        created_at: this.now(),
      };
      this.store(number);
      return number as any;
    },
  };

  readonly cards = {
    create: async (body: { account_id: string; description?: string }) => {
      const card: Json = { ...fixture("03-0-card.json"), id: this.nextId("sandbox_card"), account_id: body.account_id, created_at: this.now() };
      if (body.description) card.description = body.description;
      this.store(card);
      return card as any;
    },
  };

  readonly simulations = {
    achTransfers: {
      submit: async (id: string) => {
        this.maybeFail("achSubmit");
        if (this.get(id).status !== "pending_submission") throw new Error("Increase 409: transfer is not pending submission");
        this.achSubmit(id);
        return this.get(id) as any;
      },
      settle: async (id: string) => {
        this.maybeFail("achSettle");
        if (this.get(id).status !== "submitted") throw new Error("Increase 409: transfer is not submitted");
        this.achSettle(id);
        return this.get(id) as any;
      },
      return: async (id: string, body?: { reason?: string }) => {
        this.maybeFail("achReturn");
        const reason = ACH_RETURN_REASONS.find((r) => r.reason === (body?.reason ?? "insufficient_fund"));
        this.achReturn(id, { code: reason?.reason ?? "insufficient_fund", raw: reason?.code ?? "R01" });
        return this.get(id) as any;
      },
    },
    inboundACHTransfers: {
      create: async (body: { amount: number; company_name?: string; resolve_at?: string }) => {
        this.maybeFail("inboundACHTransfers");
        const received = this.receiveInboundAch(body.amount, body.company_name ?? "ACME PAYROLL");
        if (!body.resolve_at) this.acceptInboundAch(received.inboundTransferId);
        return this.get(received.inboundTransferId) as any;
      },
    },
    cardAuthorizations: {
      create: async (body: { amount: number; merchant_descriptor?: string }) => {
        this.maybeFail("cardAuthorizations");
        const merchant = body.merchant_descriptor ?? "MERCHANT";
        if (body.amount > this.balanceOf(this.accountId).available_balance) {
          return { type: "inbound_card_authorization_simulation_result", pending_transaction: null, declined_transaction: this.decline(body.amount, merchant) } as any;
        }
        const auth = this.authorize(body.amount, merchant);
        this.pendingByCardPayment.set(auth.cardPaymentId, auth.pendingId);
        return {
          type: "inbound_card_authorization_simulation_result",
          pending_transaction: this.get(auth.pendingId),
          declined_transaction: null,
        } as any;
      },
    },
    cardSettlements: {
      create: async (body: { pending_transaction_id?: string; amount?: number }) => {
        this.maybeFail("cardSettlements");
        const pendingId = body.pending_transaction_id!;
        const settled = this.settle(pendingId, body.amount ?? -this.get(pendingId).held_amount);
        return this.get(settled.transactionId) as any;
      },
    },
    cardReversals: {
      create: async (body: { card_payment_id: string; amount?: number }) => {
        this.maybeFail("cardReversals");
        this.reverse(this.pendingFor(body.card_payment_id), body.amount);
        return this.get(body.card_payment_id) as any;
      },
    },
    cardIncrements: {
      create: async (body: { card_payment_id: string; amount: number }) => {
        this.maybeFail("cardIncrements");
        this.increment(this.pendingFor(body.card_payment_id), body.amount);
        return this.get(body.card_payment_id) as any;
      },
    },
    cardAuthorizationExpirations: {
      create: async (body: { card_payment_id: string }) => {
        this.maybeFail("cardAuthorizationExpirations");
        this.expire(this.pendingFor(body.card_payment_id));
        return this.get(body.card_payment_id) as any;
      },
    },
    cardRefunds: {
      create: async (body: { transaction_id?: string }) => {
        this.maybeFail("cardRefunds");
        const refunded = this.refund(body.transaction_id!);
        return this.get(refunded.transactionId) as any;
      },
    },
  };

  /** Increase's balance rule: current = Σ Transactions; available = current + Σ negative pending held amounts. */
  balanceOf(accountId: string): { current_balance: number; available_balance: number } {
    let current = 0;
    let held = 0;
    for (const object of this.objects.values()) {
      if (object.account_id !== accountId) continue;
      if (object.type === "transaction") current += object.amount;
      if (object.type === "pending_transaction" && object.status === "pending" && object.held_amount < 0) held += object.held_amount;
    }
    return { current_balance: current, available_balance: current + held };
  }

  /** An authorization increment: the hold grows by `amount`. */
  increment(pendingId: string, amount: number) {
    this.advance();
    const pending = this.mutable(pendingId);
    pending.amount -= amount;
    pending.held_amount -= amount;
    this.store(pending);
    const cardPaymentId = pending.source.card_authorization.card_payment_id;
    this.bumpCardPayment(cardPaymentId, "incremented_amount", amount);
    this.addCardPaymentElement(cardPaymentId, "card_increment", this.now(), { amount });
    return {
      events: [
        this.emit("card_payment.updated", "card_payment", cardPaymentId),
        this.emit("pending_transaction.updated", "pending_transaction", pendingId),
      ],
    };
  }

  private decline(amount: number, merchant: string): Json {
    const at = this.advance();
    const cardPaymentId = this.nextId("sandbox_card_payment");
    this.storeCardPayment(cardPaymentId, at, {});
    const declined = {
      type: "declined_transaction",
      id: this.nextId("sandbox_declined_transaction"),
      account_id: this.accountId,
      amount: -amount,
      currency: "USD",
      created_at: at,
      description: merchant,
      route_id: null,
      route_type: "card",
      source: { category: "card_decline", card_decline: { reason: "insufficient_funds", card_payment_id: cardPaymentId, amount } },
    };
    this.store(declined);
    this.addCardPaymentElement(cardPaymentId, "card_decline", at, { card_payment_id: cardPaymentId, declined_transaction_id: declined.id });
    this.emit("card_payment.created", "card_payment", cardPaymentId);
    this.emit("declined_transaction.created", "declined_transaction", declined.id);
    return declined;
  }

  private pendingFor(cardPaymentId: string): string {
    const pendingId = this.pendingByCardPayment.get(cardPaymentId);
    if (!pendingId) throw new Error(`404: no authorization for ${cardPaymentId}`);
    return pendingId;
  }

  private maybeFail(name: string): void {
    if (this.failNext.delete(name)) throw new Error(`Increase 409: simulated ${name} failure`);
  }
}

export const TEST_WEBHOOK_SECRET = "drawer_test_secret_not_real";

/** The signed-in owner in drawer and payment tests. Each test schema gets their profile row. */
export const TEST_OWNER: Session = {
  userId: "00000000-0000-4000-8000-000000000001",
  email: "owner@example.com",
  displayName: "Test owner",
  role: "owner",
};

export interface SandboxEnv {
  db: TestDb;
  increase: FakeSandbox;
  deps: SandboxDeps;
}

/** A fresh schema with no account (the drawer opens one), and drawer deps wired to the fake. */
export function useSandboxEnv(): () => SandboxEnv {
  let env: SandboxEnv | undefined;
  beforeEach(async () => {
    const db = await createTestSchema();
    await db.db.insert(profiles).values({ id: TEST_OWNER.userId, email: TEST_OWNER.email, displayName: TEST_OWNER.displayName, role: "owner" });
    const increase = new FakeSandbox();
    const deps: SandboxDeps = {
      db: db.db,
      increase,
      actor: TEST_OWNER,
      webhookUrl: "http://localhost:3000/api/webhooks/increase",
      webhookSecret: TEST_WEBHOOK_SECRET,
      deliverWebhook: (request) => handleIncreaseWebhook(request, { db: db.db, increase, secret: TEST_WEBHOOK_SECRET }),
      sleep: async () => {},
    };
    env = { db, increase, deps };
  });
  afterEach(async () => {
    if (!env) return;
    const current = env;
    env = undefined;
    try {
      await assertLedgerInvariants(current.db.db);
    } finally {
      await current.db.drop();
    }
  });
  return () => {
    if (!env) throw new Error("Sandbox env is only available inside a test");
    return env;
  };
}
