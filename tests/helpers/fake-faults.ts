import { asc, eq, sql } from "drizzle-orm";
import type { Session } from "@/lib/auth/session";
import { auditLog, journalEntries, profiles, webhookDeliveries, webhookEvents } from "@/lib/db/schema";
import type { TestEnv } from "./env";
import type { FakeIncrease } from "./fake-increase";

/** Helpers for the fault-injection and re-sync tests. They only read the fake, never change it. */

export const OPS_ACTOR: Session = {
  userId: "22222222-2222-4222-8222-222222222222",
  email: "ops@example.com",
  displayName: "Ops A",
  role: "ops",
};

/** audit_log.actor_id references profiles. */
export async function seedOpsProfile(env: TestEnv): Promise<Session> {
  await env.db.db
    .insert(profiles)
    .values({ id: OPS_ACTOR.userId, email: OPS_ACTOR.email, displayName: OPS_ACTOR.displayName, role: "ops" })
    .onConflictDoNothing();
  return OPS_ACTOR;
}

/**
 * The fake bank's balances, in cents: Σ of its Transactions (current) and that less what its Pending
 * Transactions still hold (available). Every fake Transaction and Pending Transaction emits an event,
 * so the emitted events find them all.
 */
export function fakeBankBalances(increase: FakeIncrease): { current: number; available: number } {
  const ids = (type: string) => [...new Set(increase.emitted.filter((e) => e.associated_object_type === type).map((e) => e.associated_object_id))];
  const current = ids("transaction").reduce((sum, id) => sum + (increase.get(id).amount as number), 0);
  const held = ids("pending_transaction").reduce((sum, id) => sum + (increase.get(id).held_amount as number), 0);
  return { current, available: current + held };
}

export async function deliveryOutcomes(env: TestEnv, eventIds: string[]) {
  const rows = await env.db.db
    .select({ eventId: webhookDeliveries.increaseEventId, source: webhookDeliveries.source, outcome: webhookDeliveries.outcome })
    .from(webhookDeliveries)
    .orderBy(asc(webhookDeliveries.id));
  return rows.filter((r) => r.eventId !== null && eventIds.includes(r.eventId));
}

export async function eventStatus(env: TestEnv, eventId: string) {
  const [row] = await env.db.db
    .select({ status: webhookEvents.status, lastError: webhookEvents.lastError })
    .from(webhookEvents)
    .where(eq(webhookEvents.increaseEventId, eventId));
  return row;
}

export async function journalByKey(env: TestEnv, key: string) {
  const [row] = await env.db.db
    .select({
      id: journalEntries.id,
      source: journalEntries.source,
      increaseEventId: journalEntries.increaseEventId,
      faultInjected: journalEntries.faultInjected,
      description: journalEntries.description,
      effectiveAt: journalEntries.effectiveAt,
      postedCents: sql<string>`(select sum(l.amount_cents) from ledger_lines l
                                 where l.journal_id = journal_entries.id and l.ledger_account_code = 'cust_posted')`,
    })
    .from(journalEntries)
    .where(eq(journalEntries.idempotencyKey, key));
  return row ? { ...row, postedCents: Number(row.postedCents) } : undefined;
}

export async function journalCount(env: TestEnv): Promise<number> {
  const [row] = await env.db.db.select({ n: sql<number>`count(*)::int` }).from(journalEntries);
  return row.n;
}

export async function auditActions(env: TestEnv): Promise<string[]> {
  const rows = await env.db.db.select({ action: auditLog.action }).from(auditLog).orderBy(asc(auditLog.id));
  return rows.map((r) => r.action);
}
