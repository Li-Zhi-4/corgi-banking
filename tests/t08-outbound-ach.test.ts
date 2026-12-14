import { randomUUID } from "node:crypto";
import { asc, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { getCurrentAccount } from "@/lib/accounts/current";
import { auditLog, businessAccounts, externalAccounts, journalEntries, outboundPayments } from "@/lib/db/schema";
import { ingestEvent } from "@/lib/increase/ingest";
import { getHistory } from "@/lib/activity/history";
import { getBalances } from "@/lib/ledger/balances";
import { getLinkedAccounts, linkBank, linkedLabel } from "@/lib/payments/link-bank";
import { getPayment, getPaymentJournals, paymentTimeline } from "@/lib/payments/read";
import { sendPayment } from "@/lib/payments/send";
import { achNetwork, fund, openAccount, syncNow } from "@/lib/sandbox/actions";
import { FAKE_ACCESS_TOKEN, FAKE_PUBLIC_TOKEN, FakePlaid } from "./helpers/fake-plaid";
import { type SandboxEnv, useSandboxEnv } from "./helpers/fake-sandbox";

/**
 * B4: Link bank (Plaid → Increase External Account), Send ACH payment with its idempotency key, the
 * drawer's ACH network actions, and T8 (PLAN §G):
 *   pending 500/380 → completed 380/380; a return brings it back to 500/500; a double submit
 *   creates one transfer.
 */

async function balances(e: SandboxEnv) {
  const account = await getCurrentAccount(e.db.db);
  const b = await getBalances(e.db.db, account!.id);
  return { ledger: b.ledgerCents, available: b.availableCents };
}

async function paymentRow(e: SandboxEnv, id: string) {
  const [row] = await e.db.db.select().from(outboundPayments).where(eq(outboundPayments.id, id));
  return row;
}

/** Open, fund $500 and link Plaid Checking ••0000. Returns our external account ID. */
async function ready(e: SandboxEnv, plaid = new FakePlaid()): Promise<string> {
  expect(await openAccount(e.deps, { name: "Corgi Coffee Co" })).toMatchObject({ ok: true });
  expect(await fund(e.deps, { amountCents: 50000, sender: "Acme Payroll", availableInMinutes: null })).toMatchObject({ ok: true });
  const linked = await linkBank({ ...e.deps, plaid }, { publicToken: FAKE_PUBLIC_TOKEN, plaidAccountId: null });
  if (!linked.ok) throw new Error(linked.message);
  return linked.linked.id;
}

async function send(e: SandboxEnv, payee: string, amountCents = 12000, key: string = randomUUID()) {
  const result = await sendPayment(e.deps, { idempotencyKey: key, amountCents, externalAccountId: payee, memo: "Invoice 42" });
  if (!result.ok) throw new Error(result.message);
  return result;
}

describe("Link bank (Plaid sandbox → Increase External Account)", () => {
  const env = useSandboxEnv();

  it("exchanges the public token, reads /auth/get and creates the External Account: Linked ••0000", async () => {
    const e = env();
    const plaid = new FakePlaid();
    await openAccount(e.deps, { name: "Corgi Coffee Co" });
    const result = await linkBank({ ...e.deps, plaid }, { publicToken: FAKE_PUBLIC_TOKEN, plaidAccountId: null });

    expect(result).toMatchObject({ ok: true, message: "Linked First Platypus Bank ••0000." });
    expect(plaid.calls).toEqual(["item.exchangePublicToken", "auth.get"]);
    expect(e.increase.creates.externalAccounts).toBe(1);
    const account = await getCurrentAccount(e.db.db);
    const [linked] = await getLinkedAccounts(e.db.db, account!.id);
    expect(linkedLabel(linked)).toBe("First Platypus Bank ••0000");
    const external = e.increase.get(linked.increaseExternalAccountId);
    expect(external).toMatchObject({ routing_number: "011401533", account_number: "****0000", funding: "checking" });
  });

  it("never returns or audits the Plaid access token; it's kept server-side only (sandbox)", async () => {
    const e = env();
    await openAccount(e.deps, { name: "Corgi Coffee Co" });
    const result = await linkBank({ ...e.deps, plaid: new FakePlaid() }, { publicToken: FAKE_PUBLIC_TOKEN, plaidAccountId: null });
    expect(JSON.stringify(result)).not.toContain("access-");
    const audits = await e.db.db.select().from(auditLog).where(eq(auditLog.action, "payments.link_bank"));
    expect(audits).toHaveLength(1);
    expect(JSON.stringify(audits)).not.toContain(FAKE_ACCESS_TOKEN);
    const [row] = await e.db.db.select().from(externalAccounts);
    expect(row.plaidAccessToken).toBe(FAKE_ACCESS_TOKEN);
  });

  it("links the account the owner picked in Link", async () => {
    const e = env();
    await openAccount(e.deps, { name: "Corgi Coffee Co" });
    const savingsId = "xGlGEbWzqNiXBJxAgxK9U1eGoJpxxwt9j5Klm";
    const result = await linkBank({ ...e.deps, plaid: new FakePlaid() }, { publicToken: FAKE_PUBLIC_TOKEN, plaidAccountId: savingsId });
    expect(result).toMatchObject({ ok: true, message: "Linked First Platypus Bank ••1111." });
  });

  it("reports a Plaid failure by status and code only, never the error's text", async () => {
    const e = env();
    await openAccount(e.deps, { name: "Corgi Coffee Co" });
    const plaid = new FakePlaid();
    plaid.failExchange = { statusCode: 400, body: { error_code: "INVALID_PUBLIC_TOKEN" } };
    const result = await linkBank({ ...e.deps, plaid }, { publicToken: FAKE_PUBLIC_TOKEN, plaidAccountId: null });
    expect(result).toEqual({ ok: false, message: "Plaid 400: INVALID_PUBLIC_TOKEN" });
    expect(e.increase.creates.externalAccounts).toBe(0);
  });
});

describe("T8: outbound ACH", () => {
  const env = useSandboxEnv();

  it("pending 500/380 → submitted 500/380 → completed 380/380, with the status timeline", async () => {
    const e = env();
    const payee = await ready(e);
    expect(await balances(e)).toEqual({ ledger: 50000, available: 50000 });

    const sent = await send(e, payee);
    expect(sent.duplicate).toBe(false);
    expect(await balances(e)).toEqual({ ledger: 50000, available: 38000 });
    let row = await paymentRow(e, sent.paymentId);
    expect(row).toMatchObject({ status: "pending", increaseStatus: "pending_submission", amountCents: 12000, memo: "Invoice 42" });
    const transfer = e.increase.get(row.increaseAchTransferId!);
    expect(transfer).toMatchObject({ amount: 12000, idempotency_key: row.idempotencyKey });

    expect(await achNetwork(e.deps, { paymentId: sent.paymentId, step: "submit" })).toMatchObject({ ok: true });
    expect(await balances(e)).toEqual({ ledger: 50000, available: 38000 });
    row = await paymentRow(e, sent.paymentId);
    expect(row).toMatchObject({ status: "pending", increaseStatus: "submitted" });
    expect(row.submittedAt).not.toBeNull();

    expect(await achNetwork(e.deps, { paymentId: sent.paymentId, step: "settle" })).toMatchObject({ ok: true });
    expect(await balances(e)).toEqual({ ledger: 38000, available: 38000 });
    row = await paymentRow(e, sent.paymentId);
    expect(row).toMatchObject({ status: "completed", increaseStatus: "submitted" });

    const account = await getCurrentAccount(e.db.db);
    const payment = await getPayment(e.db.db, account!.id, sent.paymentId);
    expect(paymentTimeline(payment!).map((s) => [s.label, s.state])).toEqual([
      ["Pending", "done"],
      ["Submitted", "done"],
      ["Completed", "done"],
    ]);
    const lines = await getPaymentJournals(e.db.db, account!.id, row.increaseAchTransferId!);
    expect(lines.map((j) => [j.kind, j.holdCents, j.postedCents])).toEqual([
      ["hold_placed", -12000, 0],
      ["hold_released", 12000, 0],
      ["ach_out_posted", 0, -12000],
    ]);
  });

  it("Submit after Increase already submitted it by itself succeeds instead of showing a 409", async () => {
    const e = env();
    const payee = await ready(e);
    const sent = await send(e, payee);
    const row = await paymentRow(e, sent.paymentId);
    e.increase.achSubmit(row.increaseAchTransferId!); // Increase submits on its own about a minute later

    const result = await achNetwork(e.deps, { paymentId: sent.paymentId, step: "submit" });
    expect(result).toMatchObject({ ok: true });
    expect(result.message).toContain("already submitted");
    expect(await paymentRow(e, sent.paymentId)).toMatchObject({ status: "pending", increaseStatus: "submitted" });
    expect(await balances(e)).toEqual({ ledger: 50000, available: 38000 });
  });

  it("Settle on a transfer nobody submitted yet submits it first, then settles", async () => {
    const e = env();
    const payee = await ready(e);
    const sent = await send(e, payee);

    const result = await achNetwork(e.deps, { paymentId: sent.paymentId, step: "settle" });
    expect(result).toMatchObject({ ok: true });
    expect(result.message).toContain("Submitted and settled");
    expect(await paymentRow(e, sent.paymentId)).toMatchObject({ status: "completed" });
    expect(await balances(e)).toEqual({ ledger: 38000, available: 38000 });
  });

  it("a return before settlement (R01) brings it back to 500/500: hold released, −X and +X at once", async () => {
    const e = env();
    const payee = await ready(e);
    const sent = await send(e, payee);
    await achNetwork(e.deps, { paymentId: sent.paymentId, step: "submit" });
    const result = await achNetwork(e.deps, { paymentId: sent.paymentId, step: "return", reason: "insufficient_fund" });
    expect(result).toMatchObject({ ok: true });
    expect(result.message).toContain("R01");
    expect(await balances(e)).toEqual({ ledger: 50000, available: 50000 });

    const row = await paymentRow(e, sent.paymentId);
    expect(row).toMatchObject({ status: "returned", increaseStatus: "returned", returnReasonCode: "R01" });
    expect(row.returnedAt).not.toBeNull();
    const account = await getCurrentAccount(e.db.db);
    const lines = await getPaymentJournals(e.db.db, account!.id, row.increaseAchTransferId!);
    expect(lines.map((j) => [j.kind, j.holdCents, j.postedCents])).toEqual([
      ["hold_placed", -12000, 0],
      ["hold_released", 12000, 0],
      ["ach_out_posted", 0, -12000],
      ["ach_out_returned", 0, 12000],
    ]);
    const payment = await getPayment(e.db.db, account!.id, sent.paymentId);
    expect(paymentTimeline(payment!).at(-1)).toMatchObject({ label: "Returned", state: "failed", detail: "R01 · Insufficient funds" });
  });

  it("a return after settlement: 380/380 → 500/500, with the chosen reason", async () => {
    const e = env();
    const payee = await ready(e);
    const sent = await send(e, payee);
    await achNetwork(e.deps, { paymentId: sent.paymentId, step: "submit" });
    await achNetwork(e.deps, { paymentId: sent.paymentId, step: "settle" });
    expect(await balances(e)).toEqual({ ledger: 38000, available: 38000 });
    await achNetwork(e.deps, { paymentId: sent.paymentId, step: "return", reason: "account_closed" });
    expect(await balances(e)).toEqual({ ledger: 50000, available: 50000 });
    expect(await paymentRow(e, sent.paymentId)).toMatchObject({ status: "returned", returnReasonCode: "R02" });
  });

  it("a double submit with the same key creates one payment and one transfer", async () => {
    const e = env();
    const payee = await ready(e);
    const key = randomUUID();
    const first = await send(e, payee, 12000, key);
    const second = await send(e, payee, 12000, key);
    expect(second).toMatchObject({ ok: true, duplicate: true, paymentId: first.paymentId });
    expect(e.increase.creates.achTransfers).toBe(1);
    expect(await e.db.db.select().from(outboundPayments)).toHaveLength(1);
    expect(await balances(e)).toEqual({ ledger: 50000, available: 38000 });
  });

  it("a concurrent double click creates one payment and one transfer", async () => {
    const e = env();
    const payee = await ready(e);
    const key = randomUUID();
    const input = { idempotencyKey: key, amountCents: 12000, externalAccountId: payee, memo: "" };
    const results = await Promise.all([sendPayment(e.deps, input), sendPayment(e.deps, input), sendPayment(e.deps, input)]);
    expect(results.every((r) => r.ok)).toBe(true);
    expect(new Set(results.map((r) => r.paymentId)).size).toBe(1);
    expect(results.filter((r) => r.ok && !r.duplicate)).toHaveLength(1);
    expect(e.increase.creates.achTransfers).toBe(1);
    await syncNow(e.deps);
    expect(await balances(e)).toEqual({ ledger: 50000, available: 38000 });
  });

  it("a failed create is stored as failed; resubmitting the same form retries with the same key", async () => {
    const e = env();
    const payee = await ready(e);
    const key = randomUUID();
    e.increase.failNext.add("achTransfers");
    const failed = await sendPayment(e.deps, { idempotencyKey: key, amountCents: 12000, externalAccountId: payee, memo: "" });
    expect(failed).toMatchObject({ ok: false });
    expect(await paymentRow(e, failed.paymentId!)).toMatchObject({ status: "failed", increaseAchTransferId: null });
    expect(await balances(e)).toEqual({ ledger: 50000, available: 50000 });

    const retried = await send(e, payee, 12000, key);
    expect(retried).toMatchObject({ duplicate: false, paymentId: failed.paymentId });
    expect(await paymentRow(e, retried.paymentId)).toMatchObject({ status: "pending" });
    expect(e.increase.creates.achTransfers).toBe(1);
    expect(await balances(e)).toEqual({ ledger: 50000, available: 38000 });
  });

  it("refuses more than the available balance, a payee from another account, and a malformed key", async () => {
    const e = env();
    const payee = await ready(e);
    expect(await sendPayment(e.deps, { idempotencyKey: randomUUID(), amountCents: 50001, externalAccountId: payee, memo: "" })).toEqual({
      ok: false,
      message: "That's more than your available balance of $500.00.",
    });
    const [other] = await e.db.db
      .insert(businessAccounts)
      .values({ name: "Someone else", increaseAccountId: "sandbox_account_other", status: "archived" })
      .returning();
    const [foreign] = await e.db.db
      .insert(externalAccounts)
      .values({ businessAccountId: other.id, increaseExternalAccountId: "sandbox_external_account_other", mask: "9999" })
      .returning();
    expect(await sendPayment(e.deps, { idempotencyKey: randomUUID(), amountCents: 100, externalAccountId: foreign.id, memo: "" })).toMatchObject({
      ok: false,
      message: "Pick a linked bank account to pay.",
    });
    expect(await sendPayment(e.deps, { idempotencyKey: "not-a-uuid", amountCents: 100, externalAccountId: payee, memo: "" })).toMatchObject({ ok: false });
    expect(e.increase.creates.achTransfers).toBe(0);
  });

  it("the drawer can't return a transfer before it's submitted (SPIKE Q6) and says so", async () => {
    const e = env();
    const payee = await ready(e);
    const sent = await send(e, payee);
    const result = await achNetwork(e.deps, { paymentId: sent.paymentId, step: "return", reason: "insufficient_fund" });
    expect(result.ok).toBe(false);
    expect(await balances(e)).toEqual({ ledger: 50000, available: 38000 });
    expect(await paymentRow(e, sent.paymentId)).toMatchObject({ status: "pending" });
  });
});

describe("outbound ACH status converges with the transfer, in either event order", () => {
  const env = useSandboxEnv();

  async function setUp(e: SandboxEnv) {
    const payee = await ready(e);
    const sent = await send(e, payee);
    const row = await paymentRow(e, sent.paymentId);
    const transferId = row.increaseAchTransferId!;
    e.increase.achSubmit(transferId);
    return { paymentId: sent.paymentId, transferId };
  }

  it.each([
    ["in Increase's order", false],
    ["reversed", true],
  ])("settlement events %s: never counts both, never neither; ends completed 380/380", async (_label, reversed) => {
    const e = env();
    const { paymentId, transferId } = await setUp(e);
    const settled = e.increase.achSettle(transferId).events;
    const events = reversed ? [...settled].reverse() : settled;
    for (const event of events) {
      await ingestEvent({ db: e.db.db, increase: e.increase }, { event, source: "increase_push" });
      // The transfer is one unit: the first event of it converges all of it.
      expect(await balances(e)).toEqual({ ledger: 38000, available: 38000 });
      expect(await paymentRow(e, paymentId)).toMatchObject({ status: "completed" });
    }
    const kinds = await e.db.db
      .select({ kind: journalEntries.kind })
      .from(journalEntries)
      .where(eq(journalEntries.kind, "ach_out_posted"))
      .orderBy(asc(journalEntries.id));
    expect(kinds).toHaveLength(1);
  });

  it.each([
    ["in Increase's order", false],
    ["reversed", true],
  ])("a return before settlement, events %s: lands whole at 500/500", async (_label, reversed) => {
    const e = env();
    const { paymentId, transferId } = await setUp(e);
    const returned = e.increase.achReturn(transferId).events;
    for (const event of reversed ? [...returned].reverse() : returned) {
      await ingestEvent({ db: e.db.db, increase: e.increase }, { event, source: "increase_push" });
      expect(await balances(e)).toEqual({ ledger: 50000, available: 50000 });
      expect(await paymentRow(e, paymentId)).toMatchObject({ status: "returned", returnReasonCode: "R01" });
    }
  });

  it("a webhook that arrives before the create call returns finds the payment by its idempotency key", async () => {
    const e = env();
    const payee = await ready(e);
    const account = await getCurrentAccount(e.db.db);
    const key = randomUUID();
    const [row] = await e.db.db
      .insert(outboundPayments)
      .values({ businessAccountId: account!.id, externalAccountId: payee, amountCents: 12000, idempotencyKey: key, status: "creating" })
      .returning();
    // Increase has created the transfer and sent its events; our call hasn't returned yet.
    const created = e.increase.achCreate(12000, { idempotencyKey: key });
    for (const event of created.events) await ingestEvent({ db: e.db.db, increase: e.increase }, { event, source: "increase_push" });
    expect(await paymentRow(e, row.id)).toMatchObject({ status: "pending", increaseAchTransferId: created.transferId });
    expect(await balances(e)).toEqual({ ledger: 50000, available: 38000 });
  });
});

describe("outbound payments in History", () => {
  const env = useSandboxEnv();

  it("names the payee, the account it left and the memo, not Increase's statement text", async () => {
    const e = env();
    const payee = await ready(e);
    const sent = await send(e, payee);
    const account = await getCurrentAccount(e.db.db);
    const row = (await getHistory(e.db.db, account!.id)).find((r) => r.kind === "ach_out");

    expect(row).toMatchObject({
      description: "Transfer to First Platypus Bank ••0000",
      secondary: `From checking ••${account!.accountNumberLast4} · “Invoice 42”`,
    });

    await achNetwork(e.deps, { paymentId: sent.paymentId, step: "submit" });
    await achNetwork(e.deps, { paymentId: sent.paymentId, step: "settle" });
    const posted = (await getHistory(e.db.db, account!.id)).find((r) => r.kind === "ach_out");
    expect(posted).toMatchObject({ description: "Transfer to First Platypus Bank ••0000", status: "Posted", postedCents: -12000 });
  });

  it("while pending it is a Hold of the payment's amount, not $0.00", async () => {
    const e = env();
    const payee = await ready(e);
    await send(e, payee, 400);
    const account = await getCurrentAccount(e.db.db);
    const row = (await getHistory(e.db.db, account!.id)).find((r) => r.kind === "ach_out");
    // RowAmount shows heldCents for any row on hold.
    expect(row).toMatchObject({ status: "Hold", heldCents: -400, postedCents: 0 });
  });
});
