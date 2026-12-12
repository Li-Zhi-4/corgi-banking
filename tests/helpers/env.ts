import { asc, eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, expect } from "vitest";
import { type DeliverySource, journalEntries, webhookDeliveries, webhookEvents } from "@/lib/db/schema";
import { getBalances } from "@/lib/ledger/balances";
import { type IngestDeps, type IngestResult, ingestEvent } from "@/lib/increase/ingest";
import { type TestDb, assertLedgerInvariants, createTestSchema, seedBusinessAccount } from "./db";
import { FakeIncrease, type FakeEvent } from "./fake-increase";

export interface TestEnv {
  db: TestDb;
  increase: FakeIncrease;
  deps: IngestDeps;
  businessAccountId: string;
}

/**
 * Registers beforeEach/afterEach: a fresh schema and a fresh fake Increase per test, with the
 * T16 invariants (Σ lines = 0, every journal balanced, no positive hold) checked after every test.
 */
export function useTestEnv(): () => TestEnv {
  let env: TestEnv | undefined;
  beforeEach(async () => {
    const db = await createTestSchema();
    const increase = new FakeIncrease();
    const businessAccountId = await seedBusinessAccount(db.db, increase.accountId);
    env = { db, increase, deps: { db: db.db, increase }, businessAccountId };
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
    if (!env) throw new Error("Test env is only available inside a test");
    return env;
  };
}

/** Delivers events one at a time, in order. */
export async function deliver(
  env: TestEnv,
  events: FakeEvent | FakeEvent[],
  source: DeliverySource = "increase_push",
): Promise<IngestResult[]> {
  const results: IngestResult[] = [];
  for (const event of Array.isArray(events) ? events : [events]) {
    results.push(await ingestEvent(env.deps, { event, source }));
  }
  return results;
}

/** Balances in cents. */
export async function balancesOf(env: TestEnv) {
  const b = await getBalances(env.db.db, env.businessAccountId);
  return { ledger: b.ledgerCents, available: b.availableCents, holds: b.holdsCents, pendingIncoming: b.pendingIncomingCents };
}

/** Asserts (ledger, available) in cents, the way PLAN §G writes T1. */
export async function expectBalances(env: TestEnv, ledger: number, available: number, label?: string) {
  const b = await balancesOf(env);
  expect({ ledger: b.ledger, available: b.available }, label).toEqual({ ledger, available });
}

export async function journalsOf(env: TestEnv) {
  const rows = await env.db.db
    .select({
      id: journalEntries.id,
      kind: journalEntries.kind,
      key: journalEntries.idempotencyKey,
      externalObjectId: journalEntries.externalObjectId,
      relatedJournalId: journalEntries.relatedJournalId,
      linkMethod: journalEntries.linkMethod,
      effectiveAt: journalEntries.effectiveAt,
      source: journalEntries.source,
      increaseEventId: journalEntries.increaseEventId,
      customerCents: sql<string>`(select sum(l.amount_cents) from ledger_lines l
                                   where l.journal_id = journal_entries.id
                                     and l.ledger_account_code in ('cust_posted', 'cust_holds'))`,
    })
    .from(journalEntries)
    .orderBy(asc(journalEntries.id));
  return rows.map((r) => ({ ...r, customerCents: Number(r.customerCents) }));
}

export async function deliveriesFor(env: TestEnv, eventId: string) {
  return env.db.db
    .select({ outcome: webhookDeliveries.outcome, source: webhookDeliveries.source, error: webhookDeliveries.error })
    .from(webhookDeliveries)
    .where(eq(webhookDeliveries.increaseEventId, eventId))
    .orderBy(asc(webhookDeliveries.id));
}

export async function eventRow(env: TestEnv, eventId: string) {
  const rows = await env.db.db.select().from(webhookEvents).where(eq(webhookEvents.increaseEventId, eventId));
  return rows;
}
