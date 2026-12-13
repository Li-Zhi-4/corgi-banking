import type { AccountNumber, AccountNumberCreateParams } from "increase/resources/account-numbers";
import type { Account, AccountCreateParams, BalanceLookup } from "increase/resources/accounts";
import type { Card, CardCreateParams } from "increase/resources/cards";
import type {
  CardAuthorizationCreateParams,
  CardAuthorizationCreateResponse,
} from "increase/resources/simulations/card-authorizations";
import type { CardAuthorizationExpirationCreateParams } from "increase/resources/simulations/card-authorization-expirations";
import type { CardIncrementCreateParams } from "increase/resources/simulations/card-increments";
import type { CardRefundCreateParams } from "increase/resources/simulations/card-refunds";
import type { CardReversalCreateParams } from "increase/resources/simulations/card-reversals";
import type { CardSettlementCreateParams } from "increase/resources/simulations/card-settlements";
import type { InboundACHTransferCreateParams } from "increase/resources/simulations/inbound-ach-transfers";
import type { Db } from "@/lib/db/client";
import type { Session } from "@/lib/auth/session";
import type { CardPayment, InboundACHTransfer, IncreaseReader, Transaction } from "@/lib/increase/types";

export type { Account, AccountNumber, BalanceLookup, Card, CardAuthorizationCreateResponse };

/**
 * The part of the Increase SDK the Sandbox drawer uses: ingestion's reads, plus opening accounts, the
 * balance endpoint and the card and ACH network simulations. The real client (`getIncrease()`)
 * satisfies it structurally; tests pass a fake that steps the sandbox's state.
 */
export interface SandboxIncrease extends IncreaseReader {
  accounts: {
    create(body: AccountCreateParams): PromiseLike<Account>;
    balance(accountId: string): PromiseLike<BalanceLookup>;
  };
  accountNumbers: { create(body: AccountNumberCreateParams): PromiseLike<AccountNumber> };
  cards: { create(body: CardCreateParams): PromiseLike<Card> };
  simulations: {
    inboundACHTransfers: { create(body: InboundACHTransferCreateParams): PromiseLike<InboundACHTransfer> };
    cardAuthorizations: { create(body: CardAuthorizationCreateParams): PromiseLike<CardAuthorizationCreateResponse> };
    cardSettlements: { create(body: CardSettlementCreateParams): PromiseLike<Transaction> };
    cardReversals: { create(body: CardReversalCreateParams): PromiseLike<CardPayment> };
    cardIncrements: { create(body: CardIncrementCreateParams): PromiseLike<CardPayment> };
    cardAuthorizationExpirations: { create(body: CardAuthorizationExpirationCreateParams): PromiseLike<CardPayment> };
    cardRefunds: { create(body: CardRefundCreateParams): PromiseLike<Transaction> };
  };
}

export interface SandboxDeps {
  db: Db;
  increase: SandboxIncrease;
  actor: Session;
  /** Our own webhook endpoint, for Replay and Inject duplicate. */
  webhookUrl: string;
  webhookSecret: string | null;
  /** Sends a request to our webhook endpoint: `fetch` in the app, the handler itself in tests. */
  deliverWebhook(request: Request): Promise<Response>;
  sleep?(ms: number): Promise<void>;
  now?(): Date;
}
