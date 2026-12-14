import { asc, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Session } from "@/lib/auth/session";
import { auditLog, profiles, webhookDeliveries } from "@/lib/db/schema";
import { handleIncreaseWebhook } from "@/lib/increase/webhook-handler";
import { type DeliverySource } from "@/lib/db/schema";
import { ingestEvent } from "@/lib/increase/ingest";
import {
  type ExportDeliveryRow,
  buildEventsCsv,
  csvField,
  eventFilterQuery,
  getEventDetail,
  listDeliveriesForExport,
  listEvents,
  listInvalidSignatureDeliveries,
  parseEventFilters,
  replayForOps,
  retryAllFailed,
} from "@/lib/ops/events";
import type { SandboxDeps } from "@/lib/sandbox/types";
import { type TestDb, assertLedgerInvariants, createTestSchema, seedBusinessAccount } from "./helpers/db";
import type { FakeEvent } from "./helpers/fake-increase";
import { FakeSandbox, TEST_WEBHOOK_SECRET } from "./helpers/fake-sandbox";

/**
 * The ops event log (P1): the read models behind /ops/events and its detail page, the CSV builder,
 * and Replay / Retry through the same path the page's buttons use (the drawer's replayEvent, which
 * posts the stored body to our own webhook endpoint).
 */

const OPS: Session = { userId: "00000000-0000-4000-8000-0000000000a1", email: "ops@example.com", displayName: "Ops", role: "ops" };

interface Env {
  db: TestDb;
  increase: FakeSandbox;
  deps: SandboxDeps;
}

let env: Env | undefined;
const e = () => {
  if (!env) throw new Error("no env");
  return env;
};

beforeEach(async () => {
  const db = await createTestSchema();
  await db.db.insert(profiles).values({ id: OPS.userId, email: OPS.email, displayName: OPS.displayName, role: "ops" });
  const increase = new FakeSandbox();
  await seedBusinessAccount(db.db, increase.accountId, "Corgi Coffee Co");
  const deps: SandboxDeps = {
    db: db.db,
    increase,
    actor: OPS,
    webhookUrl: "http://localhost:3101/api/webhooks/increase",
    webhookSecret: TEST_WEBHOOK_SECRET,
    deliverWebhook: (request) => handleIncreaseWebhook(request, { db: db.db, increase, secret: TEST_WEBHOOK_SECRET }),
    sleep: async () => {},
  };
  env = { db, increase, deps };
});

afterEach(async () => {
  const current = env;
  env = undefined;
  if (!current) return;
  try {
    await assertLedgerInvariants(current.db.db);
  } finally {
    await current.db.drop();
  }
});

async function deliver(events: FakeEvent[], source: DeliverySource = "increase_push") {
  const results = [];
  for (const event of events) results.push(await ingestEvent({ db: e().db.db, increase: e().increase }, { event, source }));
  return results;
}

/** Fund $500, authorize $80, settle $65: returns the settlement's transaction.created event. */
async function settlement(options: { deliverSettlement?: boolean } = {}) {
  const { increase } = e();
  await deliver(increase.fund(50000).events);
  const auth = increase.authorize(8000);
  await deliver(auth.events);
  const settled = increase.settle(auth.pendingId, 6500);
  const created = settled.events.find((ev) => ev.category === "transaction.created")!;
  const others = settled.events.filter((ev) => ev !== created);
  // The settlement's own event first, so the journals it converges carry its ID.
  if (options.deliverSettlement !== false) await deliver([created, ...others]);
  return { created, others, settled, auth };
}

describe("event detail and the duplicate demo", () => {
  it("duplicate, same ID: two deliveries (applied, duplicate_ignored), one journal, listed under duplicates", async () => {
    const { created } = await settlement();
    const journalsBefore = (await getEventDetail(e().db.db, created.id))!.journals;
    await deliver([created]);

    const detail = await getEventDetail(e().db.db, created.id);
    expect(detail).not.toBeNull();
    expect(detail!.deliveries.map((d) => d.outcome)).toEqual(["applied", "duplicate_ignored"]);
    // The event converges its whole money unit, so it produced the charge and the hold change that
    // lands with it. One charge journal, and the duplicate added nothing.
    expect(detail!.journals).toEqual(journalsBefore);
    const charges = detail!.journals.filter((j) => j.kind === "card_settlement");
    expect(charges).toHaveLength(1);
    expect(charges[0].idempotencyKey).toBe(`txn:${created.associated_object_id}`);
    expect(charges[0].lines).toContainEqual({ ledgerAccountCode: "cust_posted", amountCents: -6500 });
    for (const j of detail!.journals) expect(j.lines.reduce((s, l) => s + l.amountCents, 0)).toBe(0);
    expect(detail!.status).toBe("applied");
    expect(detail!.businessAccountName).toBe("Corgi Coffee Co");
    // The fetched object: the Transaction, then its money unit (the card payment).
    expect(detail!.fetched.map((f) => f.objectType)).toEqual(["transaction", "card_payment"]);

    const dupes = await listEvents(e().db.db, { duplicates: true });
    expect(dupes.rows.map((r) => r.eventId)).toEqual([created.id]);
    expect(dupes.rows[0]).toMatchObject({ deliveryCount: 2, journalCount: journalsBefore.length, outcomes: ["applied", "duplicate_ignored"], forged: false });
    // Increase pushed it twice: a real re-delivery, so the row gets the duplicate tag.
    expect(dupes.rows[0].redelivered).toBe(true);
  });

  it("the poller bringing an event the webhook already brought is overlap, not a re-delivery", async () => {
    const { created } = await settlement();
    await deliver([created], "poller");
    const row = (await listEvents(e().db.db, {})).rows.find((r) => r.eventId === created.id)!;
    expect(row).toMatchObject({ deliveryCount: 2, outcomes: ["applied", "duplicate_ignored"], redelivered: false });

    await replayForOps(e().deps, { eventId: created.id, mode: "replay" });
    const replayed = (await listEvents(e().db.db, {})).rows.find((r) => r.eventId === created.id)!;
    expect(replayed).toMatchObject({ deliveryCount: 3, redelivered: true });
  });

  it("Replay through the ops path adds a duplicate_ignored delivery, no journal, and an ops.event.replay audit row", async () => {
    const { created } = await settlement();
    const result = await replayForOps(e().deps, { eventId: created.id, mode: "replay" });
    expect(result.ok).toBe(true);
    expect(result.duplicate).toMatchObject({ deliveryOutcome: "duplicate_ignored" });
    expect(result.duplicate!.journalsAfter).toBe(result.duplicate!.journalsBefore);
    expect(result.before).toEqual(result.after);

    const detail = await getEventDetail(e().db.db, created.id);
    expect(detail!.deliveries.map((d) => [d.source, d.outcome])).toEqual([
      ["increase_push", "applied"],
      ["ops_replay", "duplicate_ignored"],
    ]);
    const [audit] = await e().db.db.select().from(auditLog).where(eq(auditLog.action, "ops.event.replay"));
    expect(audit).toMatchObject({ actorId: OPS.userId, actorRole: "ops", targetType: "webhook_event", targetId: created.id });
    expect(audit.before).toMatchObject({ status: "applied" });
    expect(audit.after).toMatchObject({ status: "applied", delivery_outcome: "duplicate_ignored" });
  });

  it("forged duplicate: listed with its forged flag and 0 journals", async () => {
    const { created } = await settlement();
    const forged = e().increase.forge(created);
    const [result] = await deliver([forged], "demo_forged");
    expect(result.outcome).toBe("applied");

    const list = await listEvents(e().db.db, {});
    const row = list.rows.find((r) => r.eventId === forged.id)!;
    expect(row).toMatchObject({ forged: true, journalCount: 0, deliveryCount: 1, status: "applied" });
    expect(list.rows.find((r) => r.eventId === created.id)).toMatchObject({ forged: false });
    expect(list.rows.find((r) => r.eventId === created.id)!.journalCount).toBeGreaterThan(0);
  });

  it("failed, then retried: applied, and the deliveries show both attempts", async () => {
    const { created, others, settled } = await settlement({ deliverSettlement: false });
    // The unit's other events post the charge and mirror the Transaction; then the
    // transaction.created event fails fetching its card payment.
    await deliver(others);
    e().increase.failOnce(settled.cardPaymentId);
    const [first] = await deliver([created]);
    expect(first.outcome).toBe("failed");
    expect((await listEvents(e().db.db, { status: "failed" })).rows.map((r) => r.eventId)).toEqual([created.id]);

    const result = await replayForOps(e().deps, { eventId: created.id, mode: "retry" });
    expect(result.ok).toBe(true);
    expect(result.before).toMatchObject({ status: "failed" });
    expect(result.after).toMatchObject({ status: "applied" });

    const detail = await getEventDetail(e().db.db, created.id);
    expect(detail!.status).toBe("applied");
    expect(detail!.deliveries.map((d) => [d.source, d.outcome])).toEqual([
      ["increase_push", "failed"],
      ["ops_replay", "applied"],
    ]);
    expect(detail!.deliveries[0].error).toMatch(/unavailable/);
    const audits = await e().db.db.select().from(auditLog).where(eq(auditLog.action, "ops.event.retry"));
    expect(audits).toHaveLength(1);
  });

  it("Retry refuses an event that isn't failed, and Retry all failed retries each failed event", async () => {
    const { created, others, settled } = await settlement({ deliverSettlement: false });
    await deliver(others);
    expect(await replayForOps(e().deps, { eventId: others[0].id, mode: "retry" })).toMatchObject({ ok: false });

    e().increase.failOnce(settled.cardPaymentId);
    await deliver([created]);
    const all = await retryAllFailed(e().deps);
    expect(all.results).toEqual([expect.objectContaining({ eventId: created.id, ok: true, status: "applied" })]);
    expect(all.message).toMatch(/1 now applied/);
    expect(await retryAllFailed(e().deps)).toMatchObject({ results: [], message: "No failed events to retry." });
  });
});

describe("filters", () => {
  it("status, outcome, source, category prefix and object ID each narrow the list", async () => {
    const { created, others, settled } = await settlement({ deliverSettlement: false });
    await deliver(others);
    e().increase.failOnce(settled.cardPaymentId);
    await deliver([created]);
    const db = e().db.db;

    const all = await listEvents(db, {});
    expect(all.rows.length).toBeGreaterThan(4);
    // Newest first.
    const times = all.rows.map((r) => r.eventCreatedAt ?? "");
    expect([...times].sort().reverse()).toEqual(times);

    expect((await listEvents(db, { status: "failed" })).rows.map((r) => r.eventId)).toEqual([created.id]);
    expect((await listEvents(db, { outcome: "failed" })).rows.map((r) => r.eventId)).toEqual([created.id]);
    expect((await listEvents(db, { status: "applied" })).rows.every((r) => r.status === "applied")).toBe(true);

    const cardPayment = await listEvents(db, { category: "card_payment." });
    expect(cardPayment.rows.length).toBeGreaterThan(0);
    expect(cardPayment.rows.every((r) => r.category.startsWith("card_payment."))).toBe(true);
    // The prefix is literal: a wildcard in the text doesn't widen it.
    expect((await listEvents(db, { category: "%" })).rows).toEqual([]);

    expect((await listEvents(db, { objectId: settled.cardPaymentId })).rows.every((r) => r.associatedObjectId === settled.cardPaymentId)).toBe(true);
    expect((await listEvents(db, { source: "demo_forged" })).rows).toEqual([]);
    expect((await listEvents(db, { duplicates: true })).rows).toEqual([]);
  });

  it("parses and re-serialises the page's query string, dropping unknown values", () => {
    const filters = parseEventFilters({ status: "failed", outcome: "nope", category: " card_payment. ", duplicates: "1", page: "2" });
    expect(filters).toEqual({
      status: "failed",
      outcome: undefined,
      source: undefined,
      category: "card_payment.",
      objectId: undefined,
      duplicates: true,
      page: 2,
    });
    expect(eventFilterQuery(filters)).toBe("?status=failed&category=card_payment.&duplicates=1");
    expect(eventFilterQuery(filters, { page: 3 })).toContain("page=3");
  });

  it("lists invalid-signature deliveries on their own (they have no event row)", async () => {
    const { db, increase } = e();
    const request = new Request("http://localhost/api/webhooks/increase", {
      method: "POST",
      headers: { "webhook-id": "sandbox_event_bad_sig", "webhook-timestamp": String(Math.floor(Date.now() / 1000)), "webhook-signature": "v1,AAAA" },
      body: JSON.stringify({ id: "sandbox_event_bad_sig" }),
    });
    const response = await handleIncreaseWebhook(request, { db: db.db, increase, secret: TEST_WEBHOOK_SECRET });
    expect(response.status).toBe(400);
    const invalid = await listInvalidSignatureDeliveries(db.db);
    expect(invalid).toEqual([expect.objectContaining({ increaseEventId: "sandbox_event_bad_sig", outcome: "invalid_signature", httpStatus: 400 })]);
    expect((await listEvents(db.db, {})).rows).toEqual([]);
  });
});

describe("CSV export", () => {
  const row = (over: Partial<ExportDeliveryRow> = {}): ExportDeliveryRow => ({
    increaseEventId: "sandbox_event_1",
    category: "transaction.created",
    associatedObjectId: "sandbox_transaction_1",
    eventCreatedAt: "2026-12-12T18:41:00.000Z",
    receivedAt: "2026-12-12T18:41:01.000Z",
    source: "increase_push",
    signatureValid: true,
    outcome: "applied",
    httpStatus: 200,
    journalIds: [7, 8],
    ...over,
  });

  it("escapes quotes, commas and newlines", () => {
    expect(csvField('say "hi", ok')).toBe('"say ""hi"", ok"');
    expect(csvField("two\nlines")).toBe('"two\nlines"');
    expect(csvField("plain")).toBe("plain");
    expect(csvField(null)).toBe("");
    expect(csvField(false)).toBe("false");
  });

  it("writes a header and one row per delivery, with no raw bodies", () => {
    const csv = buildEventsCsv([row(), row({ source: "ops_replay", outcome: "duplicate_ignored", signatureValid: null, category: 'odd,"cat"' })]);
    const lines = csv.trimEnd().split("\r\n");
    expect(lines).toHaveLength(3);
    expect(lines[0]).toBe(
      "increase_event_id,category,associated_object_id,event_created_at,received_at,source,signature_valid,outcome,http_status,journal_ids",
    );
    expect(lines[1]).toBe(
      "sandbox_event_1,transaction.created,sandbox_transaction_1,2026-12-12T18:41:00.000Z,2026-12-12T18:41:01.000Z,increase_push,true,applied,200,7 8",
    );
    expect(lines[2]).toContain(',"odd,""cat""",');
    expect(lines[2]).toContain(",ops_replay,,duplicate_ignored,");
  });

  it("reads one row per delivery with the page's filters", async () => {
    const { created } = await settlement();
    await deliver([created]);
    const rows = await listDeliveriesForExport(e().db.db, { duplicates: true });
    expect(rows.map((r) => [r.increaseEventId, r.outcome])).toEqual([
      [created.id, "applied"],
      [created.id, "duplicate_ignored"],
    ]);
    expect(rows[0].journalIds.length).toBeGreaterThan(0);
    expect(rows[1].journalIds).toEqual(rows[0].journalIds);
    const deliveries = await e().db.db.select().from(webhookDeliveries).orderBy(asc(webhookDeliveries.id));
    expect((await listDeliveriesForExport(e().db.db, {})).length).toBe(deliveries.length);
  });
});
