import { describe, expect, it } from "vitest";
import { getCurrentAccount, listCustomers } from "@/lib/accounts/current";
import { auditLog } from "@/lib/db/schema";
import { listAuditLog } from "@/lib/ops/audit-log";
import { countNewRows } from "@/lib/ops/new-rows";
import { listDeliveriesForExport, listEvents } from "@/lib/ops/events";
import { listJournals } from "@/lib/ops/ledger";
import { resolveScope } from "@/lib/ops/scope";
import { authorize, fund, openAccount, openOtherCustomer, resetDemo } from "@/lib/sandbox/actions";
import { useSandboxEnv } from "./helpers/fake-sandbox";

/** The ops customer switcher: other customers, and every ops list narrowed to one customer. */

describe("other customers", () => {
  const env = useSandboxEnv();

  it("keeps the owner on their own account when another customer opens later", async () => {
    const e = env();
    await openAccount(e.deps, { name: "Corgi Coffee Co" });
    const owner = await getCurrentAccount(e.db.db);
    const other = await openOtherCustomer(e.deps, { name: "Pembroke Bakery" });
    expect(other.result).toMatchObject({ ok: true, action: "open_other_customer" });
    expect(other.account).toMatchObject({ name: "Pembroke Bakery" });
    expect(other.account!.card).not.toBeNull();

    expect((await getCurrentAccount(e.db.db))?.id).toBe(owner!.id);
    expect(await listCustomers(e.db.db)).toEqual([
      { id: owner!.id, name: "Corgi Coffee Co", isOwnerAccount: true },
      { id: other.account!.id, name: "Pembroke Bakery", isOwnerAccount: false },
    ]);
  });

  it("leaves other customers open through Reset demo", async () => {
    const e = env();
    await openAccount(e.deps, { name: "Corgi Coffee Co" });
    const other = await openOtherCustomer(e.deps, { name: "Pembroke Bakery" });
    expect(await resetDemo(e.deps)).toMatchObject({ ok: true });
    const names = (await listCustomers(e.db.db)).map((c) => [c.name, c.isOwnerAccount]);
    expect(names).toEqual([
      ["Corgi Coffee Co", true],
      ["Pembroke Bakery", false],
    ]);
    expect((await getCurrentAccount(e.db.db))?.id).not.toBe(other.account!.id);
  });

  it("acts on the given account when sandbox deps name one", async () => {
    const e = env();
    await openAccount(e.deps, { name: "Corgi Coffee Co" });
    const owner = await getCurrentAccount(e.db.db);
    const { account } = await openOtherCustomer(e.deps, { name: "Pembroke Bakery" });
    const deps = { ...e.deps, account: account! };
    expect(await fund(deps, { amountCents: 240000, sender: "Square Payouts", availableInMinutes: null })).toMatchObject({ ok: true });
    expect(await authorize(deps, { amountCents: 4500, merchant: "Welsh Dairy Co" })).toMatchObject({ ok: true });

    const theirs = await listJournals(e.db.db, { businessAccountId: account!.id });
    const ours = await listJournals(e.db.db, { businessAccountId: owner!.id });
    expect(theirs.total).toBeGreaterThan(0);
    expect(ours.total).toBe(0);
    expect((await listJournals(e.db.db, { businessAccountId: "all" })).total).toBe(theirs.total);
  });

  it("narrows events and the audit log to one customer", async () => {
    const e = env();
    await openAccount(e.deps, { name: "Corgi Coffee Co" });
    const owner = await getCurrentAccount(e.db.db);
    await fund(e.deps, { amountCents: 50000, sender: "Acme Payroll", availableInMinutes: null });
    const { account: other } = await openOtherCustomer(e.deps, { name: "Pembroke Bakery" });
    await fund({ ...e.deps, account: other! }, { amountCents: 240000, sender: "Square Payouts", availableInMinutes: null });

    const all = await listEvents(e.db.db, {});
    const mine = await listEvents(e.db.db, { businessAccountId: owner!.id });
    const theirs = await listEvents(e.db.db, { businessAccountId: other!.id });
    expect(mine.rows.length).toBeGreaterThan(0);
    expect(theirs.rows.length).toBeGreaterThan(0);
    expect(mine.rows.every((r) => r.businessAccountName === "Corgi Coffee Co")).toBe(true);
    expect(theirs.rows.every((r) => r.businessAccountName === "Pembroke Bakery")).toBe(true);
    expect(all.rows.length).toBeGreaterThanOrEqual(mine.rows.length + theirs.rows.length);

    await e.db.db.insert(auditLog).values({ action: "faults.arm", targetType: "fault", targetId: "fault_x" });
    const audit = await listAuditLog(e.db.db, { businessAccountId: other!.id });
    expect(audit.rows.length).toBeGreaterThan(0);
    expect(audit.rows.some((r) => r.targetType === "fault")).toBe(false);
    expect((await listAuditLog(e.db.db, {})).rows.some((r) => r.targetType === "fault")).toBe(true);
  });
});

describe("events search", () => {
  const env = useSandboxEnv();

  it("finds rows by customer, what happened, amount or ID, and the export follows it", async () => {
    const e = env();
    await openAccount(e.deps, { name: "Corgi Coffee Co" });
    await fund(e.deps, { amountCents: 50000, sender: "Acme Payroll", availableInMinutes: null });
    const { account: other } = await openOtherCustomer(e.deps, { name: "Pembroke Bakery" });
    const theirs = { ...e.deps, account: other! };
    await fund(theirs, { amountCents: 240000, sender: "Square Payouts", availableInMinutes: null });
    await authorize(theirs, { amountCents: 4500, merchant: "Welsh Dairy Co" });

    const byName = await listEvents(e.db.db, { q: "pembroke" });
    expect(byName.rows.length).toBeGreaterThan(0);
    expect(byName.rows.every((r) => r.businessAccountName === "Pembroke Bakery")).toBe(true);

    // The live bar: rows above the one that was on top, under the same search and customer.
    const keys = byName.rows.map((r) => r.eventId);
    expect(await countNewRows(e.db.db, "events", { q: "pembroke" }, null, keys[0])).toEqual({ count: 0, more: false });
    expect(await countNewRows(e.db.db, "events", { q: "pembroke" }, null, keys[1])).toEqual({ count: 1, more: false });
    expect(await countNewRows(e.db.db, "events", { q: "pembroke" }, null, null)).toEqual({ count: keys.length, more: false });
    expect(await countNewRows(e.db.db, "events", { q: "pembroke" }, other!.id, "gone")).toEqual({ count: keys.length, more: true });
    expect(await countNewRows(e.db.db, "ledger", { q: "welsh" }, other!.id, null)).toEqual({ count: 1, more: false });

    const byWhat = await listEvents(e.db.db, { q: "Hold placed" });
    // The authorization's two events: one wrote the hold, the other is marked as already recorded.
    expect(byWhat.rows.map((r) => [r.summary.title, r.summary.counterparty, r.summary.amountCents])).toEqual(
      expect.arrayContaining([
        ["Hold placed", "WELSH DAIRY CO", -4500],
        ["Hold placed", "WELSH DAIRY CO", null],
      ]),
    );
    expect(byWhat.rows).toHaveLength(2);

    const byAmount = await listEvents(e.db.db, { q: "2,400" });
    expect(byAmount.rows.length).toBeGreaterThan(0);
    expect(byAmount.rows.every((r) => Math.abs(r.summary.amountCents ?? 0) === 240000)).toBe(true);

    const target = byName.rows[0];
    const byEventId = await listEvents(e.db.db, { q: target.eventId });
    expect(byEventId.rows.map((r) => r.eventId)).toEqual([target.eventId]);
    const byObjectId = await listEvents(e.db.db, { q: target.associatedObjectId!.toUpperCase() });
    expect(byObjectId.rows.every((r) => r.associatedObjectId === target.associatedObjectId)).toBe(true);

    const exported = await listDeliveriesForExport(e.db.db, { q: target.eventId });
    expect(new Set(exported.map((d) => d.increaseEventId))).toEqual(new Set([target.eventId]));
    expect(await listDeliveriesForExport(e.db.db, { q: "no such thing" })).toEqual([]);
  });
});

describe("ledger search", () => {
  const env = useSandboxEnv();

  it("finds journals by number, customer, description, amount or ID", async () => {
    const e = env();
    await openAccount(e.deps, { name: "Corgi Coffee Co" });
    await fund(e.deps, { amountCents: 50000, sender: "Acme Payroll", availableInMinutes: null });
    const { account: other } = await openOtherCustomer(e.deps, { name: "Pembroke Bakery" });
    const theirs = { ...e.deps, account: other! };
    await fund(theirs, { amountCents: 240000, sender: "Square Payouts", availableInMinutes: null });
    await authorize(theirs, { amountCents: 4500, merchant: "Welsh Dairy Co" });
    const search = (q: string) => listJournals(e.db.db, { businessAccountId: "all", q });

    const byName = await search("pembroke");
    expect(byName.total).toBeGreaterThan(0);
    expect(byName.rows.every((r) => r.businessAccountName === "Pembroke Bakery")).toBe(true);
    expect((await search("welsh dairy")).rows.map((r) => r.customerCents)).toEqual([-4500]);
    expect((await search("$2,400")).rows.every((r) => Math.abs(r.customerCents) === 240000)).toBe(true);
    expect((await search("2400.00")).total).toBe((await search("$2,400.00")).total);

    const target = byName.rows[0];
    expect((await search(`#${target.id}`)).rows.map((r) => r.id)).toContain(target.id);
    expect((await search(target.idempotencyKey)).rows.map((r) => r.id)).toEqual([target.id]);
    expect((await search("100%_nothing")).total).toBe(0);
  });
});

describe("resolveScope", () => {
  const customers = [
    { id: "a", name: "Corgi Coffee Co", isOwnerAccount: true },
    { id: "b", name: "Pembroke Bakery", isOwnerAccount: false },
  ];
  it("reads one customer, or all for anything else", () => {
    expect(resolveScope(customers, "b").customer?.name).toBe("Pembroke Bakery");
    expect(resolveScope(customers, "all").customer).toBeNull();
    expect(resolveScope(customers, undefined).customer).toBeNull();
    expect(resolveScope(customers, "someone-else").customer).toBeNull();
  });
});
