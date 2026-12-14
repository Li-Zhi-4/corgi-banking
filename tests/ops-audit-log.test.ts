import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { recordAudit } from "@/lib/audit/record";
import { profiles } from "@/lib/db/schema";
import { summarizeAudit } from "@/lib/ops/audit-labels";
import { auditFilterQuery, auditTargetHref, diffAudit, getAuditRow, listAuditLog, parseAuditFilters } from "@/lib/ops/audit-log";
import { type TestDb, createTestSchema } from "./helpers/db";

/** The audit log read model behind /ops/audit (P1). */

const OPS_A = { userId: "00000000-0000-4000-8000-0000000000a1", role: "ops" as const };
const OPS_B = { userId: "00000000-0000-4000-8000-0000000000b2", role: "ops" as const };

let db: TestDb;

beforeEach(async () => {
  db = await createTestSchema();
  await db.db.insert(profiles).values([
    { id: OPS_A.userId, email: "ops@example.com", displayName: "Ops A", role: "ops" },
    { id: OPS_B.userId, email: "ops2@example.com", displayName: "Ops B", role: "ops" },
  ]);
});
afterEach(async () => db.drop());

async function seed() {
  await recordAudit(db.db, { actor: OPS_A, action: "ops.event.replay", targetType: "webhook_event", targetId: "sandbox_event_1", before: { status: "applied", journals: 2 }, after: { status: "applied", journals: 2 } });
  await recordAudit(db.db, { actor: OPS_B, action: "ops.event.retry", targetType: "webhook_event", targetId: "sandbox_event_2", before: { status: "failed", journals: 0 }, after: { status: "applied", journals: 0 } });
  await recordAudit(db.db, { actor: null, action: "ops.recon.run", targetType: "reconciliation_run", targetId: "run-1" });
  // A row written before recordAudit existed, with its own action name.
  await db.db.execute(sql`insert into audit_log (actor_id, actor_role, action, target_type, target_id) values (${OPS_A.userId}, 'ops', 'sandbox.fund', 'business_account', 'acct-1')`);
}

describe("listAuditLog", () => {
  it("returns every row newest first, with the actor's email and role", async () => {
    await seed();
    const { rows, hasMore } = await listAuditLog(db.db, {});
    expect(hasMore).toBe(false);
    expect(rows.map((r) => r.action)).toEqual(["sandbox.fund", "ops.recon.run", "ops.event.retry", "ops.event.replay"]);
    expect(rows[2]).toMatchObject({ actorEmail: "ops2@example.com", actorRole: "ops", targetType: "webhook_event", targetId: "sandbox_event_2" });
    expect(rows[1]).toMatchObject({ actorEmail: null, actorRole: null });
  });

  it("filters by actor email, action prefix, target type and target ID", async () => {
    await seed();
    const actions = async (filters: Parameters<typeof listAuditLog>[1]) => (await listAuditLog(db.db, filters)).rows.map((r) => r.action);
    expect(await actions({ actor: "OPS2@example.com" })).toEqual(["ops.event.retry"]);
    expect(await actions({ action: "ops.event." })).toEqual(["ops.event.retry", "ops.event.replay"]);
    expect(await actions({ action: "ops." })).toHaveLength(3);
    expect(await actions({ action: "ops_" })).toEqual([]);
    expect(await actions({ targetType: "reconciliation_run" })).toEqual(["ops.recon.run"]);
    expect(await actions({ targetId: "sandbox_event_1" })).toEqual(["ops.event.replay"]);
    expect(await actions({ actor: "ops@example.com", action: "sandbox." })).toEqual(["sandbox.fund"]);
  });

  it("searches who, what happened (by title), the target and the snapshots", async () => {
    await seed();
    await recordAudit(db.db, { actor: OPS_A, action: "ops.adjustment.approve", targetType: "adjustment", targetId: "adj-9", after: { adjustment: { reason: "Settlement $9.00 short" } } });
    const actions = async (q: string) => (await listAuditLog(db.db, { q })).rows.map((r) => r.action);
    expect(await actions("ops2@")).toEqual(["ops.event.retry"]);
    expect(await actions("retried")).toEqual(["ops.event.retry"]);
    expect(await actions("approved an")).toEqual(["ops.adjustment.approve"]);
    expect(await actions("SANDBOX_EVENT_1")).toEqual(["ops.event.replay"]);
    expect(await actions("9.00 short")).toEqual(["ops.adjustment.approve"]);
    expect(await actions("100%_none")).toEqual([]);
    const [row] = (await listAuditLog(db.db, { q: "adj-9" })).rows;
    expect(await getAuditRow(db.db, row.id)).toEqual(row);
    expect(await getAuditRow(db.db, 999_999)).toBeNull();
    expect(await getAuditRow(db.db, Number.NaN)).toBeNull();
    expect(row.summary).toEqual({ title: "Approved an adjustment", detail: "Settlement $9.00 short", failed: false, simulated: false });
  });

  it("pages 50 at a time", async () => {
    for (let i = 0; i < 51; i += 1) {
      await recordAudit(db.db, { actor: OPS_A, action: "ops.event.sync", targetType: "webhook_event", targetId: null, after: { i } });
    }
    const first = await listAuditLog(db.db, {});
    expect(first.rows).toHaveLength(50);
    expect(first.hasMore).toBe(true);
    const second = await listAuditLog(db.db, { page: 2 });
    expect(second.rows).toHaveLength(1);
    expect(second.hasMore).toBe(false);
    expect(second.rows[0].after).toEqual({ i: 0 });
  });

  it("parses and re-serialises the page's query string", () => {
    const filters = parseAuditFilters({ actor: " ops@example.com ", action: "ops.", page: "x" });
    expect(filters).toEqual({ actor: "ops@example.com", action: "ops.", targetType: undefined, targetId: undefined, q: undefined, page: 1 });
    expect(auditFilterQuery(filters, { page: 2 })).toBe("?actor=ops%40example.com&action=ops.&page=2");
  });
});

describe("diffAudit", () => {
  it("lists only the keys that changed, including added and removed ones", () => {
    expect(diffAudit({ status: "failed", journals: 0, same: { a: 1 } }, { status: "applied", journals: 0, same: { a: 1 }, extra: true })).toEqual([
      { key: "extra", before: undefined, after: true },
      { key: "status", before: "failed", after: "applied" },
    ]);
    expect(diffAudit({ a: 1 }, { a: 1 })).toEqual([]);
  });

  it("treats a missing or non-object side as one whole change", () => {
    expect(diffAudit(null, { a: 1 })).toEqual([{ key: "(value)", before: null, after: { a: 1 } }]);
    expect(diffAudit(null, null)).toEqual([]);
  });
});

describe("auditTargetHref", () => {
  it("links targets that have an ops page", () => {
    expect(auditTargetHref("webhook_event", "sandbox_event_1")).toBe("/ops/events/sandbox_event_1");
    expect(auditTargetHref("journal", "34")).toBe("/ops/ledger/34");
    expect(auditTargetHref("reconciliation_run", "r")).toBe("/ops/reconciliation/r");
    expect(auditTargetHref("discrepancy", "d")).toBe("/ops/discrepancies/d");
    expect(auditTargetHref("adjustment", "a")).toBe("/ops/approvals");
    expect(auditTargetHref("business_account", "x")).toBeNull();
    expect(auditTargetHref("webhook_event", null)).toBeNull();
  });
});

describe("summarizeAudit", () => {
  it("puts each row in words: amounts, recipients, balance moves and errors", () => {
    expect(summarizeAudit("payments.send", null, { amount_cents: 9600 })).toMatchObject({ title: "Sent a transfer", detail: "$96.00" });
    expect(summarizeAudit("payments.add_recipient", null, { name: "Ginger Star", mask: "4395" }).detail).toBe("Ginger Star ••4395");
    expect(
      summarizeAudit("sandbox.card_authorization", { balances: { availableCents: 221360 } }, { balances: { availableCents: 216860 } }),
    ).toEqual({ title: "Card purchase authorized", detail: "Available $2,213.60 → $2,168.60", failed: false, simulated: true });
    expect(summarizeAudit("sandbox.ach_transfer_submit", null, { error: "Increase 409: nope" })).toMatchObject({ failed: true, detail: "Increase 409: nope" });
    expect(summarizeAudit("ops.something_new", null, null)).toMatchObject({ title: "Something new", detail: null });
  });
});
