import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  bigint,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

/**
 * PLAN §D1. Money is integer cents in `bigint` columns (mode "number": values are checked to be safe
 * integers where they're read in bulk). Times are `timestamptz`, UTC.
 *
 * Every table has RLS enabled with no policies. The app connects as the table owner, which bypasses
 * RLS; Supabase's Data API roles (`anon`, `authenticated`) get nothing (see the triggers migration).
 *
 * Enforced in SQL, not here (db/migrations/0002_ledger_triggers.sql):
 *   - every journal's lines sum to zero, with at least two lines (deferred constraint triggers)
 *   - journal_entries, ledger_lines and audit_log reject UPDATE, DELETE and TRUNCATE
 *   - the seven ledger_accounts rows
 */

const ts = (name: string) => timestamp(name, { withTimezone: true });
const cents = (name: string) => bigint(name, { mode: "number" });
const serialId = () => bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity();

export const appState = pgTable("app_state", {
  key: text("key").primaryKey(),
  value: jsonb("value").notNull(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
}).enableRLS();

export const profiles = pgTable(
  "profiles",
  {
    // = auth.users.id. No FK: Docker Postgres (tests) has no auth schema.
    id: uuid("id").primaryKey(),
    email: text("email").notNull().unique(),
    displayName: text("display_name"),
    role: text("role").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  () => [check("profiles_role_check", sql`role in ('owner', 'ops')`)],
).enableRLS();

export const businessAccounts = pgTable(
  "business_accounts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    status: text("status").notNull().default("active"),
    increaseAccountId: text("increase_account_id").notNull().unique(),
    increaseAccountNumberId: text("increase_account_number_id"),
    routingNumber: text("routing_number"),
    accountNumberLast4: text("account_number_last4"),
    openedAt: ts("opened_at").notNull().defaultNow(),
    archivedAt: ts("archived_at"),
  },
  () => [check("business_accounts_status_check", sql`status in ('active', 'archived')`)],
).enableRLS();

export const cards = pgTable("cards", {
  id: uuid("id").primaryKey().defaultRandom(),
  businessAccountId: uuid("business_account_id")
    .notNull()
    .references(() => businessAccounts.id),
  increaseCardId: text("increase_card_id").notNull().unique(),
  last4: text("last4"),
  expMonth: smallint("exp_month"),
  expYear: smallint("exp_year"),
  status: text("status"),
}).enableRLS();

export const externalAccounts = pgTable("external_accounts", {
  id: uuid("id").primaryKey().defaultRandom(),
  businessAccountId: uuid("business_account_id")
    .notNull()
    .references(() => businessAccounts.id),
  plaidItemId: text("plaid_item_id"),
  plaidAccountId: text("plaid_account_id"),
  // Sandbox only; a production build would encrypt this at rest (README).
  plaidAccessToken: text("plaid_access_token"),
  increaseExternalAccountId: text("increase_external_account_id").unique(),
  institutionName: text("institution_name"),
  mask: text("mask"),
  holderName: text("holder_name"),
  routingNumber: text("routing_number"),
  createdAt: ts("created_at").notNull().defaultNow(),
}).enableRLS();

export const EXTERNAL_OBJECT_TYPES = [
  "transaction",
  "pending_transaction",
  "card_payment",
  "ach_transfer",
  "inbound_ach_transfer",
  "declined_transaction",
] as const;
export type ExternalObjectType = (typeof EXTERNAL_OBJECT_TYPES)[number];

/** Our mirror of Increase objects: the latest copy we converged to, locked FOR UPDATE during ingestion. */
export const externalObjects = pgTable(
  "external_objects",
  {
    id: serialId(),
    provider: text("provider").notNull(),
    objectType: text("object_type").notNull().$type<ExternalObjectType>(),
    externalId: text("external_id").notNull(),
    businessAccountId: uuid("business_account_id")
      .notNull()
      .references(() => businessAccounts.id),
    status: text("status"),
    amountCents: cents("amount_cents"),
    heldAmountCents: cents("held_amount_cents"),
    payload: jsonb("payload"),
    externalCreatedAt: ts("external_created_at"),
    firstSeenAt: ts("first_seen_at").notNull().defaultNow(),
    lastSyncedAt: ts("last_synced_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("external_objects_provider_external_id_key").on(t.provider, t.externalId),
    index("external_objects_account_type_idx").on(t.businessAccountId, t.objectType),
    check("external_objects_provider_check", sql`provider in ('increase', 'plaid')`),
    check(
      "external_objects_object_type_check",
      sql`object_type in ('transaction', 'pending_transaction', 'card_payment', 'ach_transfer', 'inbound_ach_transfer', 'declined_transaction')`,
    ),
  ],
).enableRLS();

export const WEBHOOK_EVENT_STATUSES = ["received", "applied", "failed", "skipped"] as const;
export type WebhookEventStatus = (typeof WEBHOOK_EVENT_STATUSES)[number];

/** Idempotency layer 1: one row per Increase event ID, however many times it's delivered. */
export const webhookEvents = pgTable(
  "webhook_events",
  {
    id: serialId(),
    increaseEventId: text("increase_event_id").notNull().unique(),
    category: text("category").notNull(),
    associatedObjectType: text("associated_object_type"),
    associatedObjectId: text("associated_object_id"),
    eventCreatedAt: ts("event_created_at"),
    rawBody: jsonb("raw_body"),
    status: text("status").notNull().$type<WebhookEventStatus>(),
    attempts: integer("attempts").notNull().default(0),
    lastError: text("last_error"),
    // Why an event was skipped: an object type we don't route, or an Increase account we don't track.
    skipReason: text("skip_reason"),
    firstReceivedAt: ts("first_received_at").notNull().defaultNow(),
    appliedAt: ts("applied_at"),
  },
  () => [check("webhook_events_status_check", sql`status in ('received', 'applied', 'failed', 'skipped')`)],
).enableRLS();

export const DELIVERY_SOURCES = ["increase_push", "poller", "ops_replay", "demo_forged"] as const;
export type DeliverySource = (typeof DELIVERY_SOURCES)[number];
export const DELIVERY_OUTCOMES = [
  "applied",
  "skipped",
  "duplicate_ignored",
  "failed",
  "invalid_signature",
  "dropped_by_demo",
] as const;
export type DeliveryOutcome = (typeof DELIVERY_OUTCOMES)[number];

/** Every delivery, duplicates included. This is how ops "sees" a duplicate. */
export const webhookDeliveries = pgTable(
  "webhook_deliveries",
  {
    id: serialId(),
    // Null only for a rejected delivery that carried no webhook-id header.
    increaseEventId: text("increase_event_id"),
    receivedAt: ts("received_at").notNull().defaultNow(),
    source: text("source").notNull().$type<DeliverySource>(),
    // Null when there is no signature to check (poller, re-sync).
    signatureValid: boolean("signature_valid"),
    // Null while the delivery is being processed.
    outcome: text("outcome").$type<DeliveryOutcome>(),
    error: text("error"),
    httpStatus: integer("http_status"),
  },
  (t) => [
    index("webhook_deliveries_event_idx").on(t.increaseEventId),
    check("webhook_deliveries_source_check", sql`source in ('increase_push', 'poller', 'ops_replay', 'demo_forged')`),
    check(
      "webhook_deliveries_outcome_check",
      sql`outcome in ('applied', 'skipped', 'duplicate_ignored', 'failed', 'invalid_signature', 'dropped_by_demo')`,
    ),
  ],
).enableRLS();

export const LEDGER_ACCOUNT_CODES = [
  "cust_posted",
  "cust_holds",
  "hold_contra",
  "card_network",
  "ach_network",
  "adjustments",
  "suspense",
] as const;
export type LedgerAccountCode = (typeof LEDGER_ACCOUNT_CODES)[number];

/** The chart of accounts (PLAN §D2). Seven rows, seeded by the triggers migration. */
export const ledgerAccounts = pgTable(
  "ledger_accounts",
  {
    code: text("code").primaryKey().$type<LedgerAccountCode>(),
    name: text("name").notNull(),
    kind: text("kind").notNull(),
    description: text("description"),
  },
  () => [check("ledger_accounts_kind_check", sql`kind in ('customer', 'system')`)],
).enableRLS();

export const JOURNAL_KINDS = [
  "inbound_ach_credit",
  "card_settlement",
  "card_refund",
  "ach_out_posted",
  "ach_out_returned",
  "inbound_ach_returned",
  "card_dispute",
  "unmapped",
  "hold_placed",
  "hold_changed",
  "hold_released",
  "adjustment",
] as const;
export type JournalKind = (typeof JOURNAL_KINDS)[number];

export const JOURNAL_SOURCES = ["webhook", "poller", "resync", "adjustment", "replay"] as const;
export type JournalSource = (typeof JOURNAL_SOURCES)[number];

/**
 * Append-only. Idempotency layer 2 is `idempotency_key UNIQUE`:
 * `txn:{transaction_id}`, `hold:{pending_transaction_id}:{seq}`, `adj:{adjustment_id}`.
 */
export const journalEntries = pgTable(
  "journal_entries",
  {
    id: serialId(),
    businessAccountId: uuid("business_account_id")
      .notNull()
      .references(() => businessAccounts.id),
    kind: text("kind").notNull().$type<JournalKind>(),
    idempotencyKey: text("idempotency_key").notNull().unique(),
    externalObjectType: text("external_object_type"),
    externalObjectId: text("external_object_id"),
    increaseEventId: text("increase_event_id"),
    source: text("source").notNull().$type<JournalSource>(),
    // The Increase object's timestamp. recorded_at is ours.
    effectiveAt: ts("effective_at").notNull(),
    recordedAt: ts("recorded_at").notNull().defaultNow(),
    description: text("description"),
    // refund -> the settlement it refunds; hold release -> the hold it releases.
    relatedJournalId: bigint("related_journal_id", { mode: "number" }).references((): AnyPgColumn => journalEntries.id),
    // How a refund was linked to its settlement (PLAN §D4): our simulation_intents row, or the heuristic.
    linkMethod: text("link_method"),
    correctsJournalId: bigint("corrects_journal_id", { mode: "number" }).references(
      (): AnyPgColumn => journalEntries.id,
    ),
    adjustmentId: uuid("adjustment_id").references((): AnyPgColumn => adjustments.id),
    faultInjected: boolean("fault_injected").notNull().default(false),
  },
  (t) => [
    index("journal_entries_external_object_idx").on(t.externalObjectType, t.externalObjectId),
    index("journal_entries_account_effective_idx").on(t.businessAccountId, t.effectiveAt),
    check(
      "journal_entries_kind_check",
      sql`kind in ('inbound_ach_credit', 'card_settlement', 'card_refund', 'ach_out_posted', 'ach_out_returned', 'inbound_ach_returned', 'card_dispute', 'unmapped', 'hold_placed', 'hold_changed', 'hold_released', 'adjustment')`,
    ),
    check("journal_entries_source_check", sql`source in ('webhook', 'poller', 'resync', 'adjustment', 'replay')`),
    check("journal_entries_link_method_check", sql`link_method in ('simulation_intent', 'heuristic')`),
  ],
).enableRLS();

/** Append-only. Signed from the customer's point of view: + is more money for the customer. */
export const ledgerLines = pgTable(
  "ledger_lines",
  {
    id: serialId(),
    journalId: bigint("journal_id", { mode: "number" })
      .notNull()
      .references(() => journalEntries.id),
    ledgerAccountCode: text("ledger_account_code")
      .notNull()
      .$type<LedgerAccountCode>()
      .references(() => ledgerAccounts.code),
    amountCents: cents("amount_cents").notNull(),
    currency: text("currency").notNull().default("USD"),
  },
  (t) => [
    index("ledger_lines_journal_idx").on(t.journalId),
    index("ledger_lines_account_idx").on(t.ledgerAccountCode),
    check("ledger_lines_amount_nonzero_check", sql`amount_cents <> 0`),
    check("ledger_lines_currency_check", sql`currency = 'USD'`),
  ],
).enableRLS();

export const outboundPayments = pgTable(
  "outbound_payments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    businessAccountId: uuid("business_account_id")
      .notNull()
      .references(() => businessAccounts.id),
    externalAccountId: uuid("external_account_id")
      .notNull()
      .references(() => externalAccounts.id),
    amountCents: cents("amount_cents").notNull(),
    memo: text("memo"),
    idempotencyKey: text("idempotency_key").notNull().unique(),
    increaseAchTransferId: text("increase_ach_transfer_id").unique(),
    status: text("status").notNull().default("creating"),
    increaseStatus: text("increase_status"),
    returnReasonCode: text("return_reason_code"),
    createdBy: uuid("created_by").references(() => profiles.id),
    createdAt: ts("created_at").notNull().defaultNow(),
    submittedAt: ts("submitted_at"),
    settledAt: ts("settled_at"),
    returnedAt: ts("returned_at"),
  },
  () => [
    check("outbound_payments_amount_positive_check", sql`amount_cents > 0`),
    check(
      "outbound_payments_status_check",
      sql`status in ('creating', 'pending', 'completed', 'returned', 'rejected', 'canceled', 'failed')`,
    ),
  ],
).enableRLS();

/** What we asked the sandbox to do. Also the only refund -> original settlement link (SPIKE Q3). */
export const simulationIntents = pgTable("simulation_intents", {
  id: serialId(),
  action: text("action").notNull(),
  params: jsonb("params").notNull().default({}),
  increaseResponseIds: jsonb("increase_response_ids"),
  actorId: uuid("actor_id").references(() => profiles.id),
  createdAt: ts("created_at").notNull().defaultNow(),
}).enableRLS();

export const reconciliationRuns = pgTable("reconciliation_runs", {
  id: serialId(),
  // Reconciliation pulls Increase's lists per account, so each run is for one business account.
  businessAccountId: uuid("business_account_id").references(() => businessAccounts.id),
  cutoffAt: ts("cutoff_at").notNull(),
  startedAt: ts("started_at").notNull().defaultNow(),
  finishedAt: ts("finished_at"),
  triggeredBy: uuid("triggered_by").references(() => profiles.id),
  status: text("status").notNull(),
  bankCurrentCents: cents("bank_current_cents"),
  bankAvailableCents: cents("bank_available_cents"),
  oursLedgerCents: cents("ours_ledger_cents"),
  oursAvailableCents: cents("ours_available_cents"),
  summary: jsonb("summary"),
}).enableRLS();

export const discrepancies = pgTable(
  "discrepancies",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    businessAccountId: uuid("business_account_id").references(() => businessAccounts.id),
    type: text("type").notNull(),
    objectType: text("object_type"),
    externalId: text("external_id"),
    status: text("status").notNull().default("open"),
    resolution: text("resolution"),
    assigneeId: uuid("assignee_id").references(() => profiles.id),
    note: text("note"),
    firstRunId: bigint("first_run_id", { mode: "number" }).references(() => reconciliationRuns.id),
    lastSeenRunId: bigint("last_seen_run_id", { mode: "number" }).references(() => reconciliationRuns.id),
    openedAt: ts("opened_at").notNull().defaultNow(),
    resolvedAt: ts("resolved_at"),
    resolvedBy: uuid("resolved_by").references(() => profiles.id),
  },
  (t) => [
    // One open case per (type, object): repeated runs update it instead of opening duplicates.
    uniqueIndex("discrepancies_open_key")
      .on(t.type, t.externalId)
      .where(sql`status <> 'resolved'`),
    check("discrepancies_status_check", sql`status in ('open', 'investigating', 'resolved')`),
    check("discrepancies_resolution_check", sql`resolution in ('resynced', 'adjusted', 'explained', 'auto_cleared')`),
  ],
).enableRLS();

export const reconciliationItems = pgTable(
  "reconciliation_items",
  {
    id: serialId(),
    runId: bigint("run_id", { mode: "number" })
      .notNull()
      .references(() => reconciliationRuns.id),
    objectType: text("object_type"),
    externalId: text("external_id"),
    oursAmountCents: cents("ours_amount_cents"),
    bankAmountCents: cents("bank_amount_cents"),
    oursStatus: text("ours_status"),
    bankStatus: text("bank_status"),
    result: text("result").notNull(),
    discrepancyId: uuid("discrepancy_id").references(() => discrepancies.id),
  },
  (t) => [
    index("reconciliation_items_run_idx").on(t.runId),
    check(
      "reconciliation_items_result_check",
      sql`result in ('matched', 'missing_in_ledger', 'missing_at_bank', 'amount_mismatch', 'status_mismatch', 'timing')`,
    ),
  ],
).enableRLS();

export const adjustments = pgTable(
  "adjustments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    discrepancyId: uuid("discrepancy_id")
      .notNull()
      .references(() => discrepancies.id),
    ledgerAccountCode: text("ledger_account_code")
      .notNull()
      .$type<LedgerAccountCode>()
      .references(() => ledgerAccounts.code),
    amountCents: cents("amount_cents").notNull(),
    reason: text("reason").notNull(),
    status: text("status").notNull().default("proposed"),
    proposedBy: uuid("proposed_by")
      .notNull()
      .references(() => profiles.id),
    proposedAt: ts("proposed_at").notNull().defaultNow(),
    decidedBy: uuid("decided_by").references(() => profiles.id),
    decidedAt: ts("decided_at"),
    decisionNote: text("decision_note"),
    journalId: bigint("journal_id", { mode: "number" })
      .unique()
      .references((): AnyPgColumn => journalEntries.id),
  },
  () => [
    check("adjustments_account_check", sql`ledger_account_code in ('cust_posted', 'cust_holds')`),
    check("adjustments_amount_nonzero_check", sql`amount_cents <> 0`),
    check("adjustments_status_check", sql`status in ('proposed', 'approved', 'rejected')`),
    // Maker-checker in the database: nobody approves their own proposal.
    check("adjustments_maker_checker_check", sql`decided_by is null or decided_by <> proposed_by`),
  ],
).enableRLS();

/** Append-only (trigger). */
export const auditLog = pgTable("audit_log", {
  id: serialId(),
  at: ts("at").notNull().defaultNow(),
  actorId: uuid("actor_id").references(() => profiles.id),
  actorRole: text("actor_role"),
  action: text("action").notNull(),
  targetType: text("target_type"),
  targetId: text("target_id"),
  before: jsonb("before"),
  after: jsonb("after"),
}).enableRLS();
