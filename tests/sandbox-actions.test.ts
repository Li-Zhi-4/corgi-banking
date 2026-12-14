import { asc, eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { getCurrentAccount } from "@/lib/accounts/current";
import { auditLog, businessAccounts, journalEntries, simulationIntents, webhookDeliveries } from "@/lib/db/schema";
import { getBalances } from "@/lib/ledger/balances";
import {
  authorize,
  expireAuthorization,
  fund,
  incrementAuthorization,
  injectDuplicate,
  openAccount,
  refundCharge,
  replayEvent,
  resetDemo,
  reverseAuthorization,
  settleFinal,
  syncNow,
} from "@/lib/sandbox/actions";
import { getOpenHolds, getReplayableEvents, getSettledCharges } from "@/lib/sandbox/options";
import { type SandboxEnv, useSandboxEnv } from "./helpers/fake-sandbox";

/**
 * The Sandbox drawer's server-side actions (B3) against the fake sandbox: each writes an intent row
 * and an audit row, calls Increase, and syncs through the real poller and ingestion.
 */

async function balances(e: SandboxEnv) {
  const account = await getCurrentAccount(e.db.db);
  const b = await getBalances(e.db.db, account!.id);
  return { ledger: b.ledgerCents, available: b.availableCents, holds: b.holdsCents, pendingIncoming: b.pendingIncomingCents };
}

async function journals(e: SandboxEnv) {
  const account = await getCurrentAccount(e.db.db);
  const rows = await e.db.db
    .select({ id: journalEntries.id, kind: journalEntries.kind, key: journalEntries.idempotencyKey, related: journalEntries.relatedJournalId, linkMethod: journalEntries.linkMethod })
    .from(journalEntries)
    .where(eq(journalEntries.businessAccountId, account!.id))
    .orderBy(asc(journalEntries.id));
  return rows;
}

const intents = (e: SandboxEnv) => e.db.db.select().from(simulationIntents).orderBy(asc(simulationIntents.id));

async function openAndFund(e: SandboxEnv) {
  expect(await openAccount(e.deps, { name: "Corgi Coffee Co" })).toMatchObject({ ok: true });
  expect(await fund(e.deps, { amountCents: 50000, sender: "Acme Payroll", availableInMinutes: null })).toMatchObject({ ok: true });
}

async function openHold(e: SandboxEnv) {
  const account = await getCurrentAccount(e.db.db);
  const [hold] = await getOpenHolds(e.db.db, account!.id);
  return hold;
}

describe("Sandbox drawer: account", () => {
  const env = useSandboxEnv();

  it("opens an Increase account, account number and card, keeping only the last four digits", async () => {
    const e = env();
    const result = await openAccount(e.deps, { name: "Corgi Coffee Co" });
    expect(result).toMatchObject({ ok: true, action: "open_account" });
    const account = await getCurrentAccount(e.db.db);
    expect(account).toMatchObject({
      name: "Corgi Coffee Co",
      increaseAccountId: e.increase.accountId,
      accountNumberLast4: "3042",
      routingNumber: "101050001",
      card: { last4: "2762", status: "active" },
    });
    const [intent] = await intents(e);
    expect(intent).toMatchObject({ action: "open_account", params: { name: "Corgi Coffee Co" }, actorId: e.deps.actor.userId });
    expect(intent.increaseResponseIds).toMatchObject({ account_id: e.increase.accountId });
    expect(JSON.stringify(intent)).not.toContain("987654323042");
    const [audit] = await e.db.db.select().from(auditLog);
    expect(audit).toMatchObject({ action: "sandbox.open_account", actorRole: "owner", targetId: account!.id });
  });

  it("refuses to open a second account while one is active", async () => {
    const e = env();
    await openAccount(e.deps, { name: "Corgi Coffee Co" });
    const second = await openAccount(e.deps, { name: "Another Co" });
    expect(second).toMatchObject({ ok: false });
    expect(second.message).toMatch(/Reset demo/);
    expect(await e.db.db.select().from(businessAccounts)).toHaveLength(1);
  });

  it("Reset demo archives the old account, keeps its ledger, and opens a fresh one funded $500", async () => {
    const e = env();
    await openAndFund(e);
    await authorize(e.deps, { amountCents: 8000, merchant: "Blue Bottle Coffee" });
    const old = await getCurrentAccount(e.db.db);
    const oldJournals = await journals(e);

    const result = await resetDemo(e.deps);
    expect(result).toMatchObject({ ok: true, action: "reset_demo" });
    const fresh = await getCurrentAccount(e.db.db);
    expect(fresh!.id).not.toBe(old!.id);
    expect(fresh!.name).toBe("Corgi Coffee Co");
    expect(await balances(e)).toEqual({ ledger: 50000, available: 50000, holds: 0, pendingIncoming: 0 });

    const [archived] = await e.db.db.select().from(businessAccounts).where(eq(businessAccounts.id, old!.id));
    expect(archived).toMatchObject({ status: "archived" });
    expect(archived.archivedAt).not.toBeNull();
    const stillThere = await e.db.db.select({ id: journalEntries.id }).from(journalEntries).where(eq(journalEntries.businessAccountId, old!.id));
    expect(stillThere.map((j) => j.id)).toEqual(oldJournals.map((j) => j.id));
    expect(await getBalances(e.db.db, old!.id)).toMatchObject({ ledgerCents: 50000, availableCents: 42000 });
  });
});

describe("Sandbox drawer: fund", () => {
  const env = useSandboxEnv();

  it("with a delay, shows pending incoming and nothing available until Increase accepts it", async () => {
    const e = env();
    await openAccount(e.deps, { name: "Corgi Coffee Co" });
    const result = await fund(e.deps, { amountCents: 50000, sender: "Acme Payroll", availableInMinutes: 2 });
    expect(result).toMatchObject({ ok: true, action: "inbound_ach_transfer" });
    expect(result.message).toMatch(/pending/);
    expect(await balances(e)).toEqual({ ledger: 0, available: 0, holds: 0, pendingIncoming: 50000 });
    const [, intent] = await intents(e);
    expect(intent.params).toMatchObject({ amount: 50000, company_name: "ACME PAYROLL" });
    expect(typeof (intent.params as { resolve_at?: string }).resolve_at).toBe("string");

    e.increase.acceptInboundAch((intent.increaseResponseIds as { inbound_ach_transfer_id: string }).inbound_ach_transfer_id);
    expect(await syncNow(e.deps)).toMatchObject({ ok: true });
    expect(await balances(e)).toEqual({ ledger: 50000, available: 50000, holds: 0, pendingIncoming: 0 });
  });

  it("refuses with no open account", async () => {
    const e = env();
    expect(await fund(e.deps, { amountCents: 100, sender: "X", availableInMinutes: null })).toMatchObject({ ok: false });
  });
});

describe("Sandbox drawer: merchant", () => {
  const env = useSandboxEnv();

  it("the brief: authorize $80, final settle $65, refund — 500/500 → 500/420 → 435/435 → 500/500", async () => {
    const e = env();
    await openAndFund(e);
    expect(await balances(e)).toMatchObject({ ledger: 50000, available: 50000 });

    const auth = await authorize(e.deps, { amountCents: 8000, merchant: "Blue Bottle Coffee" });
    expect(auth).toMatchObject({ ok: true, sync: { matchesBank: true } });
    expect(await balances(e)).toMatchObject({ ledger: 50000, available: 42000, holds: -8000 });

    const hold = await openHold(e);
    expect(hold).toMatchObject({ merchant: "BLUE BOTTLE COFFEE", heldCents: -8000 });
    const settled = await settleFinal(e.deps, { pendingTransactionId: hold.pendingTransactionId, amountCents: 6500 });
    expect(settled).toMatchObject({ ok: true, action: "card_settlement", sync: { matchesBank: true } });
    expect(settled.message).toMatch(/\$15\.00 hold was released/);
    expect(await balances(e)).toMatchObject({ ledger: 43500, available: 43500, holds: 0 });
    expect(await openHold(e)).toBeUndefined();

    const account = await getCurrentAccount(e.db.db);
    const [charge] = await getSettledCharges(e.db.db, account!.id);
    const refunded = await refundCharge(e.deps, { transactionId: charge.transactionId });
    expect(refunded).toMatchObject({ ok: true, action: "card_refund" });
    expect(await balances(e)).toMatchObject({ ledger: 50000, available: 50000 });
    expect(await getSettledCharges(e.db.db, account!.id)).toEqual([]);

    // The final settle synced between its two calls: −80 → −15 → 0, as in the debrief breakdown.
    expect((await journals(e)).map((j) => j.kind)).toEqual([
      "inbound_ach_credit",
      "hold_placed",
      "hold_changed",
      "card_settlement",
      "hold_released",
      "card_refund",
    ]);
  });

  it("final settle: one intent row with the settlement and the reversal of the remainder", async () => {
    const e = env();
    await openAndFund(e);
    await authorize(e.deps, { amountCents: 8000, merchant: "Blue Bottle Coffee" });
    const hold = await openHold(e);
    const result = await settleFinal(e.deps, { pendingTransactionId: hold.pendingTransactionId, amountCents: 6500 });
    const settleIntents = (await intents(e)).filter((i) => i.action === "card_settlement");
    expect(settleIntents).toHaveLength(1);
    const [intent] = settleIntents;
    expect(intent.params).toMatchObject({ pending_transaction_id: hold.pendingTransactionId, amount: 6500, final: true });
    expect(intent.increaseResponseIds).toEqual({
      transaction_id: expect.stringMatching(/^sandbox_transaction_/),
      reversal_card_payment_id: hold.cardPaymentId,
    });
    expect(result.responseIds).toEqual(intent.increaseResponseIds);
    const audits = await e.db.db.select().from(auditLog).where(eq(auditLog.action, "sandbox.card_settlement"));
    expect(audits).toHaveLength(1);
    expect(audits[0].before).toMatchObject({ balances: { ledgerCents: 50000, availableCents: 42000 } });
    expect(audits[0].after).toMatchObject({ balances: { ledgerCents: 43500, availableCents: 43500 } });
  });

  it("final settle of the whole hold makes no reversal call", async () => {
    const e = env();
    await openAndFund(e);
    await authorize(e.deps, { amountCents: 8000, merchant: "Blue Bottle Coffee" });
    const hold = await openHold(e);
    const result = await settleFinal(e.deps, { pendingTransactionId: hold.pendingTransactionId, amountCents: 8000 });
    expect(result.responseIds).toMatchObject({ reversal_card_payment_id: null });
    expect(await balances(e)).toMatchObject({ ledger: 42000, available: 42000 });
  });

  it("final settle reports a failed release and leaves the remainder held", async () => {
    const e = env();
    await openAndFund(e);
    await authorize(e.deps, { amountCents: 8000, merchant: "Blue Bottle Coffee" });
    const hold = await openHold(e);
    e.increase.failNext.add("cardReversals");
    const result = await settleFinal(e.deps, { pendingTransactionId: hold.pendingTransactionId, amountCents: 6500 });
    expect(result).toMatchObject({ ok: false });
    expect(result.message).toMatch(/use Reverse/);
    expect(result.responseIds).toMatchObject({ reversal_card_payment_id: null, reversal_error: expect.stringContaining("409") });
    expect(await balances(e)).toMatchObject({ ledger: 43500, available: 42000, holds: -1500 });
  });

  it("refund intent follows B2's refund-link contract, so the refund journal links to the settlement", async () => {
    const e = env();
    await openAndFund(e);
    await authorize(e.deps, { amountCents: 8000, merchant: "Blue Bottle Coffee" });
    await settleFinal(e.deps, { pendingTransactionId: (await openHold(e)).pendingTransactionId, amountCents: 6500 });
    const account = await getCurrentAccount(e.db.db);
    const [charge] = await getSettledCharges(e.db.db, account!.id);
    const result = await refundCharge(e.deps, { transactionId: charge.transactionId });

    const [intent] = (await intents(e)).filter((i) => i.action === "card_refund");
    expect(intent.params).toEqual({ transaction_id: charge.transactionId });
    const refundId = (intent.increaseResponseIds as { transaction_id: string }).transaction_id;
    expect(refundId).toBe(result.responseIds?.transaction_id);
    expect(e.increase.get(refundId).source.category).toBe("card_refund");

    const all = await journals(e);
    const settlement = all.find((j) => j.key === `txn:${charge.transactionId}`)!;
    const refund = all.find((j) => j.key === `txn:${refundId}`)!;
    expect(refund).toMatchObject({ kind: "card_refund", related: settlement.id, linkMethod: "simulation_intent" });
  });

  it("refuses a refund of something that isn't a settled charge on this account", async () => {
    const e = env();
    await openAndFund(e);
    const [credit] = await journals(e);
    const result = await refundCharge(e.deps, { transactionId: credit.key.slice("txn:".length) });
    expect(result).toMatchObject({ ok: false, message: expect.stringMatching(/settled card charge/) });
    expect((await intents(e)).filter((i) => i.action === "card_refund")).toEqual([]);
  });

  it("reverse, increment and expire move the hold and post nothing", async () => {
    const e = env();
    await openAndFund(e);
    await authorize(e.deps, { amountCents: 8000, merchant: "Hotel" });
    let hold = await openHold(e);
    await incrementAuthorization(e.deps, { pendingTransactionId: hold.pendingTransactionId, amountCents: 2000 });
    expect(await balances(e)).toMatchObject({ ledger: 50000, available: 40000, holds: -10000 });
    const reversed = await reverseAuthorization(e.deps, { pendingTransactionId: hold.pendingTransactionId, amountCents: 3000 });
    expect(reversed.message).toBe("HOTEL reversed $30.00 of the authorization. $70.00 is still held.");
    expect(await balances(e)).toMatchObject({ ledger: 50000, available: 43000, holds: -7000 });
    const tooMuch = await reverseAuthorization(e.deps, { pendingTransactionId: hold.pendingTransactionId, amountCents: 7001 });
    expect(tooMuch).toMatchObject({ ok: false, message: expect.stringMatching(/Only \$70\.00 is still held/) });
    hold = await openHold(e);
    expect(hold.heldCents).toBe(-7000);
    const expired = await expireAuthorization(e.deps, { pendingTransactionId: hold.pendingTransactionId });
    expect(expired).toMatchObject({ ok: true, sync: { matchesBank: true } });
    expect(await balances(e)).toMatchObject({ ledger: 50000, available: 50000, holds: 0 });
    expect(await openHold(e)).toBeUndefined();
    expect((await intents(e)).map((i) => i.action)).toEqual([
      "open_account",
      "inbound_ach_transfer",
      "card_authorization",
      "card_increment",
      "card_reversal",
      "card_authorization_expiration",
    ]);
    // A hold that's no longer open can't be acted on again.
    expect(await reverseAuthorization(e.deps, { pendingTransactionId: hold.pendingTransactionId, amountCents: null })).toMatchObject({ ok: false });
  });

  it("the fake, like the sandbox, leaves an increment held when a reversal has no amount", async () => {
    const e = env();
    await openAndFund(e);
    await authorize(e.deps, { amountCents: 4000, merchant: "Reverse Test" });
    const hold = await openHold(e);
    await incrementAuthorization(e.deps, { pendingTransactionId: hold.pendingTransactionId, amountCents: 1000 });
    await e.increase.simulations.cardReversals.create({ card_payment_id: hold.cardPaymentId });
    expect(e.increase.get(hold.pendingTransactionId)).toMatchObject({ status: "pending", held_amount: -1000 });
    await syncNow(e.deps);
  });

  it("Reverse with a blank amount releases an incremented hold in full", async () => {
    const e = env();
    await openAndFund(e);
    await authorize(e.deps, { amountCents: 4000, merchant: "Reverse Test" });
    const hold = await openHold(e);
    await incrementAuthorization(e.deps, { pendingTransactionId: hold.pendingTransactionId, amountCents: 1000 });
    expect(await balances(e)).toMatchObject({ ledger: 50000, available: 45000, holds: -5000 });

    const reversal = vi.spyOn(e.increase.simulations.cardReversals, "create");
    const result = await reverseAuthorization(e.deps, { pendingTransactionId: hold.pendingTransactionId, amountCents: null });
    expect(reversal).toHaveBeenCalledWith({ card_payment_id: hold.cardPaymentId, amount: 5000 });
    expect(result).toMatchObject({ ok: true, sync: { matchesBank: true } });
    expect(result.message).toBe("REVERSE TEST reversed $50.00 of the authorization. The hold is released.");
    expect(await balances(e)).toMatchObject({ ledger: 50000, available: 50000, holds: 0 });
    expect(await openHold(e)).toBeUndefined();
    const [intent] = (await intents(e)).filter((i) => i.action === "card_reversal");
    expect(intent.params).toMatchObject({ amount: 5000, reverse_all: true });
  });

  it("final settle after an increment releases the whole remainder", async () => {
    const e = env();
    await openAndFund(e);
    await authorize(e.deps, { amountCents: 4000, merchant: "Hotel" });
    const hold = await openHold(e);
    await incrementAuthorization(e.deps, { pendingTransactionId: hold.pendingTransactionId, amountCents: 2000 });
    const reversal = vi.spyOn(e.increase.simulations.cardReversals, "create");
    const result = await settleFinal(e.deps, { pendingTransactionId: hold.pendingTransactionId, amountCents: 1500 });
    expect(reversal).toHaveBeenCalledWith({ card_payment_id: hold.cardPaymentId, amount: 4500 });
    expect(result.message).toBe("HOTEL settled $15.00. The unsettled $45.00 hold was released.");
    expect(await balances(e)).toMatchObject({ ledger: 48500, available: 48500, holds: 0 });
  });

  it("an authorization Increase declines changes nothing", async () => {
    const e = env();
    await openAndFund(e);
    const result = await authorize(e.deps, { amountCents: 90000, merchant: "Too Much Coffee" });
    expect(result).toMatchObject({ ok: true });
    expect(result.message).toMatch(/declined/);
    expect(result.responseIds).toMatchObject({ pending_transaction_id: null, declined_transaction_id: expect.any(String) });
    expect(await balances(e)).toMatchObject({ ledger: 50000, available: 50000 });
  });

  it("stores the failure on the intent row when Increase refuses", async () => {
    const e = env();
    await openAndFund(e);
    e.increase.failNext.add("cardAuthorizations");
    const result = await authorize(e.deps, { amountCents: 8000, merchant: "Blue Bottle Coffee" });
    expect(result).toMatchObject({ ok: false, message: expect.stringContaining("409") });
    const [intent] = (await intents(e)).filter((i) => i.action === "card_authorization");
    expect(intent.increaseResponseIds).toEqual({ error: expect.stringContaining("409") });
  });
});

describe("Sandbox drawer: idempotency demos", () => {
  const env = useSandboxEnv();

  async function afterSettlement(e: SandboxEnv) {
    await openAndFund(e);
    await authorize(e.deps, { amountCents: 8000, merchant: "Blue Bottle Coffee" });
    await settleFinal(e.deps, { pendingTransactionId: (await openHold(e)).pendingTransactionId, amountCents: 6500 });
    const account = await getCurrentAccount(e.db.db);
    const events = await getReplayableEvents(e.db.db, account!.id);
    const settlementEvent = events.find((ev) => ev.category === "transaction.created" && ev.sourceCategory === "card_settlement")!;
    return { account: account!, settlementEvent };
  }

  it("Replay re-posts the stored event, signed afresh, and it's ignored as a duplicate", async () => {
    const e = env();
    const { settlementEvent } = await afterSettlement(e);
    const deliver = vi.spyOn(e.deps, "deliverWebhook");
    const result = await replayEvent(e.deps, { eventId: settlementEvent.eventId });

    const request = deliver.mock.calls[0][0];
    expect(request.url).toBe(e.deps.webhookUrl);
    expect(request.headers.get("webhook-id")).toBe(settlementEvent.eventId);
    expect(request.headers.get("corgi-delivery-source")).toBe("ops_replay");
    expect(Math.abs(Number(request.headers.get("webhook-timestamp")) - Date.now() / 1000)).toBeLessThan(5);

    expect(result.duplicate).toMatchObject({
      mode: "replay",
      eventId: settlementEvent.eventId,
      httpStatus: 200,
      outcome: "duplicate_ignored",
      deliverySource: "ops_replay",
      deliveryOutcome: "duplicate_ignored",
      journalsBefore: 5,
      journalsAfter: 5,
    });
    expect(result.duplicate!.balancesAfter).toEqual(result.duplicate!.balancesBefore);
    expect(result.duplicate!.balancesAfter).toMatchObject({ ledgerCents: 43500, availableCents: 43500 });
    expect(result.message).toMatch(/No new journals, balances unchanged/);
  });

  it("Inject duplicate sends a new, labelled event ID for the same object: applied, no new journal", async () => {
    const e = env();
    const { settlementEvent } = await afterSettlement(e);
    const result = await injectDuplicate(e.deps, { eventId: settlementEvent.eventId });
    expect(result.duplicate).toMatchObject({
      mode: "forged",
      originalEventId: settlementEvent.eventId,
      eventId: expect.stringMatching(/^demo_forged_event_/),
      associatedObjectId: settlementEvent.associatedObjectId,
      outcome: "applied",
      deliverySource: "demo_forged",
      deliveryOutcome: "applied",
      journalsBefore: 5,
      journalsAfter: 5,
    });
    expect(result.duplicate!.balancesAfter).toEqual(result.duplicate!.balancesBefore);
    const deliveries = await e.db.db.select().from(webhookDeliveries).where(eq(webhookDeliveries.increaseEventId, result.duplicate!.eventId));
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0]).toMatchObject({ source: "demo_forged", signatureValid: true, httpStatus: 200 });

    // Forged events aren't offered for replay.
    const account = await getCurrentAccount(e.db.db);
    const offered = await getReplayableEvents(e.db.db, account!.id);
    expect(offered.some((ev) => ev.eventId === result.duplicate!.eventId)).toBe(false);
  });

  it("both demos write intent and audit rows", async () => {
    const e = env();
    const { settlementEvent } = await afterSettlement(e);
    await replayEvent(e.deps, { eventId: settlementEvent.eventId });
    await injectDuplicate(e.deps, { eventId: settlementEvent.eventId });
    const actions = (await intents(e)).map((i) => i.action);
    expect(actions.slice(-2)).toEqual(["replay_event", "inject_duplicate"]);
    const audits = (await e.db.db.select().from(auditLog).orderBy(asc(auditLog.id))).map((a) => a.action);
    expect(audits.slice(-2)).toEqual(["sandbox.replay_event", "sandbox.inject_duplicate"]);
  });

  it("refuses an event that isn't this account's", async () => {
    const e = env();
    await afterSettlement(e);
    expect(await replayEvent(e.deps, { eventId: "sandbox_event_someone_elses" })).toMatchObject({ ok: false });
  });

  it("refuses to sign without a webhook secret", async () => {
    const e = env();
    const { settlementEvent } = await afterSettlement(e);
    const result = await replayEvent({ ...e.deps, webhookSecret: null }, { eventId: settlementEvent.eventId });
    expect(result).toMatchObject({ ok: false, message: expect.stringMatching(/secret/) });
  });
});
