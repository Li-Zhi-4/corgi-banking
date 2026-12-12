/**
 * End-of-B2 (M1) real sandbox run. It drives a NEW Increase sandbox account through the brief's
 * scenario. After every step it ingests events through the poller and waits until our derived
 * balances equal both Increase's balance endpoint and the expected figures.
 *
 *   pnpm sandbox:run                  against the local Docker DB (run `pnpm db:migrate:test` first)
 *   pnpm sandbox:run --db=supabase    against DATABASE_URL (needs `pnpm db:migrate` on Supabase)
 *
 * Steps follow the brief: fund $500, authorize $80, settle $65 (final), reverse the remaining $15,
 * replay two duplicates, then refund $65.
 *
 * Ingestion uses the events poller, the same function the webhook calls. If the deployed app also
 * receives these events and writes to the same DB, both paths converge and each event applies
 * once. The summary at the end shows which path recorded which delivery.
 *
 * Creates real objects on Increase. Sandbox only: the client refuses any other base URL. Each run
 * opens its own account. It prints no account numbers or keys, and writes a summary with IDs and
 * amounts only to docs/evidence/b2-sandbox-run.json. Errors print as status and body only.
 */
import { config } from "dotenv";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { and, eq, sql } from "drizzle-orm";
import { APIError } from "increase";
import type Increase from "increase";
import { type Db, createTestDb, getDb } from "../src/lib/db/client";
import { businessAccounts, cards, externalObjects, simulationIntents, webhookEvents } from "../src/lib/db/schema";
import { getEnv } from "../src/lib/env";
import { createIncreaseClient } from "../src/lib/increase/client";
import { type IngestDeps, type IngestOutcome, ingestEvent } from "../src/lib/increase/ingest";
import { pollEvents } from "../src/lib/increase/poller";
import { parseIncreaseEventBody } from "../src/lib/increase/types";
import { type Balances, getBalances, toSafeInteger } from "../src/lib/ledger/balances";
import { formatCents } from "../src/lib/money";

config({ path: ".env.local", quiet: true });

const EVIDENCE_FILE = path.join(process.cwd(), "docs/evidence/b2-sandbox-run.json");
const POLL_INTERVAL_MS = 4000;

const args = process.argv.slice(2);
const target = args.find((a) => a.startsWith("--db="))?.split("=")[1] ?? "local";
if (target !== "local" && target !== "supabase") {
  console.error("Usage: pnpm sandbox:run [--db=local|supabase]");
  process.exit(2);
}

const env = getEnv();
const inc = createIncreaseClient({ apiKey: env.INCREASE_API_KEY, baseURL: env.INCREASE_BASE_URL });

let db: Db;
let closeDb: () => Promise<void> = async () => {};
if (target === "supabase") {
  db = getDb();
} else {
  const handle = createTestDb(env.TEST_DATABASE_URL, { max: 3 });
  db = handle.db;
  closeDb = () => handle.sql.end();
}
const deps: IngestDeps = { db, increase: inc };

// ---------- run record ----------

type Expected = { ledger: number; available: number; pendingIncoming?: number };
type Row = {
  label: string;
  expected: Expected;
  ours: Balances;
  bank: { current: number; available: number };
  ok: boolean;
  polls: number;
  waitedMs: number;
};
type Check = { name: string; ok: boolean; detail?: unknown };

const run = {
  startedAt: new Date().toISOString(),
  finishedAt: null as string | null,
  db: target,
  ids: {} as Record<string, string>,
  rows: [] as Row[],
  checks: [] as Check[],
  pollOutcomes: { applied: 0, skipped: 0, duplicate_ignored: 0, failed: 0 } as Record<IngestOutcome, number>,
  journals: [] as unknown[],
  events: [] as unknown[],
  deliveries: [] as unknown[],
  error: null as unknown,
};

let businessAccountId = "";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const pad = (s: string, n: number) => s.padEnd(n);

function describeError(e: unknown) {
  if (e instanceof APIError) return { provider: "increase", status: e.status, body: e.error };
  return { message: e instanceof Error ? e.message : String(e) };
}

function check(name: string, ok: boolean, detail?: unknown) {
  run.checks.push({ name, ok, ...(detail === undefined ? {} : { detail }) });
  console.log(`  ${ok ? "✓" : "✗"} ${name}${ok || detail === undefined ? "" : `: ${JSON.stringify(detail)}`}`);
}

function printRow(r: Row) {
  const exp = `${formatCents(r.expected.ledger)} / ${formatCents(r.expected.available)}`;
  const ours = `${formatCents(r.ours.ledgerCents)} / ${formatCents(r.ours.availableCents)}`;
  const bank = `${formatCents(r.bank.current)} / ${formatCents(r.bank.available)}`;
  const extra = r.ours.pendingIncomingCents ? `  pending incoming ${formatCents(r.ours.pendingIncomingCents)}` : "";
  console.log(
    `  ${r.ok ? "✓" : "✗"} ${pad(r.label, 26)} ours ${pad(ours, 22)} bank ${pad(bank, 22)} expected ${exp}${extra}` +
      `  (${r.polls} polls, ${Math.round(r.waitedMs / 1000)} s)`,
  );
}

// ---------- helpers ----------

/** Polls events until our balances equal Increase's and the expected figures, or times out. */
async function converge(label: string, expected: Expected, timeoutMs = 120_000) {
  const started = Date.now();
  let polls = 0;
  for (;;) {
    const result = await pollEvents(deps);
    polls += 1;
    for (const [k, v] of Object.entries(result.outcomes)) run.pollOutcomes[k as IngestOutcome] += v;

    const ours = await getBalances(db, businessAccountId);
    const b = await inc.accounts.balance(run.ids.account);
    const bank = { current: b.current_balance, available: b.available_balance };
    const matchesBank = ours.ledgerCents === bank.current && ours.availableCents === bank.available;
    const matchesExpected =
      ours.ledgerCents === expected.ledger &&
      ours.availableCents === expected.available &&
      (expected.pendingIncoming === undefined || ours.pendingIncomingCents === expected.pendingIncoming);
    const ok = matchesBank && matchesExpected;

    if (ok || Date.now() - started > timeoutMs) {
      const row: Row = { label, expected, ours, bank, ok, polls, waitedMs: Date.now() - started };
      run.rows.push(row);
      printRow(row);
      if (!ok) throw new Error(`${label}: did not converge within ${timeoutMs / 1000} s`);
      return;
    }
    await sleep(POLL_INTERVAL_MS);
  }
}

/**
 * Records a simulation_intents row before calling the simulation, then stores the IDs Increase
 * returned. For a refund this row is the only link to the settlement: Increase keeps none.
 */
async function simulate<T>(
  action: string,
  params: Record<string, unknown>,
  call: () => Promise<T>,
  responseIds: (response: T) => Record<string, string | null | undefined>,
): Promise<T> {
  const [intent] = await db.insert(simulationIntents).values({ action, params }).returning({ id: simulationIntents.id });
  const response = await call();
  await db
    .update(simulationIntents)
    .set({ increaseResponseIds: responseIds(response) })
    .where(eq(simulationIntents.id, intent.id));
  return response;
}

async function journalCount(): Promise<number> {
  const [row] = await db.execute<{ n: string }>(
    sql`select count(*) as n from journal_entries where business_account_id = ${businessAccountId}`,
  );
  return toSafeInteger(row.n);
}

type JournalRow = {
  id: number;
  kind: string;
  idempotency_key: string;
  source: string;
  related_journal_id: number | null;
  link_method: string | null;
  effective_at: string;
  customer_cents: number;
};

async function loadJournals(): Promise<JournalRow[]> {
  const rows = await db.execute<Record<string, unknown>>(sql`
    select j.id, j.kind, j.idempotency_key, j.source, j.related_journal_id, j.link_method,
           j.effective_at,
           coalesce(sum(l.amount_cents) filter (where l.ledger_account_code in ('cust_posted', 'cust_holds')), 0)
             as customer_cents
      from journal_entries j
      join ledger_lines l on l.journal_id = j.id
     where j.business_account_id = ${businessAccountId}
     group by j.id
     order by j.id`);
  return rows.map((r) => ({
    id: toSafeInteger(r.id),
    kind: String(r.kind),
    idempotency_key: String(r.idempotency_key),
    source: String(r.source),
    related_journal_id: r.related_journal_id == null ? null : toSafeInteger(r.related_journal_id),
    link_method: r.link_method == null ? null : String(r.link_method),
    effective_at: new Date(String(r.effective_at)).toISOString(),
    customer_cents: toSafeInteger(r.customer_cents),
  }));
}

async function assertMigrated() {
  const [row] = await db.execute<{ t: string | null }>(sql`select to_regclass('journal_entries')::text as t`);
  if (!row?.t) {
    const how = target === "local" ? "pnpm db:migrate:test" : "pnpm db:migrate";
    throw new Error(`The ledger tables are missing in the ${target} database. Run \`${how}\` first.`);
  }
}

// ---------- steps ----------

async function openAccount() {
  console.log("\n0  Open a new Increase account, account number and card");
  const account = await inc.accounts.create({ name: `Corgi M1 ${new Date().toISOString().slice(0, 16)}` });
  const accountNumber = await inc.accountNumbers.create({ account_id: account.id, name: "M1 primary" });
  const card = await inc.cards.create({ account_id: account.id, description: "M1 card" });
  run.ids.account = account.id;
  run.ids.accountNumber = accountNumber.id;
  run.ids.card = card.id;
  console.log(`   account ${account.id}, card ${card.id}`);

  const [ba] = await db
    .insert(businessAccounts)
    .values({
      name: account.name,
      increaseAccountId: account.id,
      increaseAccountNumberId: accountNumber.id,
      routingNumber: accountNumber.routing_number,
      accountNumberLast4: accountNumber.account_number.slice(-4),
      openedAt: new Date(account.created_at),
    })
    .returning({ id: businessAccounts.id });
  businessAccountId = ba.id;
  run.ids.businessAccount = ba.id;
  await db.insert(cards).values({
    businessAccountId: ba.id,
    increaseCardId: card.id,
    last4: card.last4,
    expMonth: card.expiration_month,
    expYear: card.expiration_year,
    status: card.status,
  });
  await converge("0 opened", { ledger: 0, available: 0 });
}

async function fund() {
  console.log("\na  Inbound ACH credit of $500 (simulated), resolving in about 30 s");
  const resolveAt = new Date(Date.now() + 30_000).toISOString();
  const params = {
    account_number_id: run.ids.accountNumber,
    amount: 50000,
    resolve_at: resolveAt,
    company_name: "ACME PAYROLL",
    company_entry_description: "PAYROLL",
  };
  const transfer = await simulate(
    "inbound_ach_transfer",
    params,
    () => inc.simulations.inboundACHTransfers.create(params),
    (r) => ({ inbound_ach_transfer_id: r.id }),
  );
  run.ids.inboundAch = transfer.id;
  await converge("a pending incoming", { ledger: 0, available: 0, pendingIncoming: 50000 }, 60_000);
  // The sandbox accepts about 40 s after resolve_at (SPIKE Q4).
  await converge("a accepted", { ledger: 50000, available: 50000, pendingIncoming: 0 }, 240_000);
}

async function authorize() {
  console.log("\nb  Card authorization of $80 (simulated)");
  const params = { card_id: run.ids.card, amount: 8000, merchant_descriptor: "CORGI COFFEE ROASTERS" };
  const res = await simulate(
    "card_authorization",
    params,
    () => inc.simulations.cardAuthorizations.create(params),
    (r) => ({
      pending_transaction_id: r.pending_transaction?.id,
      declined_transaction_id: r.declined_transaction?.id,
      card_payment_id: r.pending_transaction?.source.card_authorization?.card_payment_id,
    }),
  );
  const pending = res.pending_transaction;
  const cardPaymentId = pending?.source.card_authorization?.card_payment_id;
  if (!pending || !cardPaymentId) throw new Error("The authorization was declined or has no card payment");
  run.ids.authPending = pending.id;
  run.ids.cardPayment = cardPaymentId;
  await converge("b authorized", { ledger: 50000, available: 42000 });
}

async function settle() {
  console.log("\nc  Settle $65 against the $80 authorization (simulated)");
  const params = { card_id: run.ids.card, pending_transaction_id: run.ids.authPending, amount: 6500 };
  const txn = await simulate(
    "card_settlement",
    params,
    () => inc.simulations.cardSettlements.create(params),
    (r) => ({ transaction_id: r.id }),
  );
  run.ids.settlementTxn = txn.id;
  await converge("c settled", { ledger: 43500, available: 42000 });
}

async function reverse() {
  console.log("\nd  Reverse the remaining $15 of the hold (simulated)");
  const params = { card_payment_id: run.ids.cardPayment };
  await simulate(
    "card_reversal",
    params,
    () => inc.simulations.cardReversals.create(params),
    (r: Increase.CardPayment) => ({ card_payment_id: r.id }),
  );
  await converge("d reversed", { ledger: 43500, available: 43500 });
}

async function duplicates() {
  console.log("\ne  Duplicates: replay a stored event, then forge a new event ID for the same transaction");
  const before = await journalCount();

  // Layer 1: the same event ID again (as ops replay would send it).
  const [stored] = await db
    .select({ rawBody: webhookEvents.rawBody, id: webhookEvents.increaseEventId })
    .from(webhookEvents)
    .where(
      and(eq(webhookEvents.associatedObjectId, run.ids.settlementTxn), eq(webhookEvents.category, "transaction.created")),
    );
  if (!stored) throw new Error("No stored transaction.created event for the settlement");
  const replay = await ingestEvent(deps, {
    event: parseIncreaseEventBody(stored.rawBody),
    rawBody: stored.rawBody,
    source: "ops_replay",
  });
  check("replayed event is ignored (layer 1: event ID)", replay.outcome === "duplicate_ignored", replay);

  // Layer 2: a new event ID for an object we've already posted. Ingestion fetches the transaction
  // again and hits the `txn:{id}` key.
  const forged = {
    id: `event_m1_forged_${randomUUID().slice(0, 8)}`,
    category: "transaction.created",
    associated_object_type: "transaction",
    associated_object_id: run.ids.settlementTxn,
    created_at: new Date().toISOString(),
  };
  const forgedResult = await ingestEvent(deps, { event: forged, source: "demo_forged" });
  check(
    "forged event applies with no new journal (layer 2: txn key)",
    forgedResult.outcome === "applied" && forgedResult.journalIds.length === 0,
    forgedResult,
  );
  check("journal count unchanged", (await journalCount()) === before, { before, after: await journalCount() });
  await converge("e after duplicates", { ledger: 43500, available: 43500 }, 30_000);
}

async function refund() {
  console.log("\nf  Refund the $65 settlement (simulated)");
  const params = { transaction_id: run.ids.settlementTxn };
  const txn = await simulate(
    "card_refund",
    params,
    () => inc.simulations.cardRefunds.create(params),
    (r) => ({ transaction_id: r.id }),
  );
  run.ids.refundTxn = txn.id;
  await converge("f refunded", { ledger: 50000, available: 50000 });
}

async function finalChecks() {
  console.log("\nChecks");
  const journals = await loadJournals();
  run.journals = journals;

  const kinds = journals.map((j) => j.kind);
  const amounts = journals.map((j) => j.customer_cents);
  const expectedKinds = ["inbound_ach_credit", "hold_placed", "hold_changed", "card_settlement", "hold_released", "card_refund"];
  check("journal kinds J1..J6", JSON.stringify(kinds) === JSON.stringify(expectedKinds), kinds);
  check(
    "customer-side amounts J1..J6",
    JSON.stringify(amounts) === JSON.stringify([50000, -8000, 6500, -6500, 1500, 6500]),
    amounts,
  );

  const [j1, j2, , j4, j5, j6] = journals;
  if (j1 && j2 && j4 && j5 && j6) {
    check("J1 key is txn:{id}", j1.idempotency_key.startsWith("txn:"), j1.idempotency_key);
    check("J2 key is hold:{pending}:1", j2.idempotency_key === `hold:${run.ids.authPending}:1`, j2.idempotency_key);
    check("J4 key is the settlement", j4.idempotency_key === `txn:${run.ids.settlementTxn}`, j4.idempotency_key);
    check("J5 (release) relates to J2 (placed)", j5.related_journal_id === j2.id, j5.related_journal_id);
    check(
      "J6 (refund) relates to J4 (settlement) via simulation_intent",
      j6.related_journal_id === j4.id && j6.link_method === "simulation_intent",
      { related: j6.related_journal_id, method: j6.link_method },
    );
    check(
      "effective_at never goes backwards",
      journals.every((j, i) => i === 0 || j.effective_at >= journals[i - 1].effective_at),
      journals.map((j) => j.effective_at),
    );
  }

  const [mirror] = await db
    .select({ status: externalObjects.status, held: externalObjects.heldAmountCents })
    .from(externalObjects)
    .where(eq(externalObjects.externalId, run.ids.authPending));
  check("authorization mirror is complete with nothing held", mirror?.status === "complete" && mirror.held === 0, mirror);

  const [sum] = await db.execute<{ total: string }>(sql`select coalesce(sum(amount_cents), 0) as total from ledger_lines`);
  check("all ledger lines sum to zero", toSafeInteger(sum.total) === 0, sum.total);

  const events = await db.execute<Record<string, unknown>>(sql`
    select status, coalesce(skip_reason, '') as skip_reason, count(*)::int as n
      from webhook_events
     where first_received_at >= ${run.startedAt}::timestamptz
     group by 1, 2 order by 1, 2`);
  run.events = events;
  check("no failed events", !events.some((e) => e.status === "failed"), events);

  run.deliveries = await db.execute<Record<string, unknown>>(sql`
    select source, outcome, count(*)::int as n
      from webhook_deliveries
     where received_at >= ${run.startedAt}::timestamptz
     group by 1, 2 order by 1, 2`);
}

function writeEvidence() {
  run.finishedAt = new Date().toISOString();
  fs.mkdirSync(path.dirname(EVIDENCE_FILE), { recursive: true });
  fs.writeFileSync(EVIDENCE_FILE, JSON.stringify(run, null, 2) + "\n");
  console.log(`\nWrote ${path.relative(process.cwd(), EVIDENCE_FILE)}`);
}

async function main() {
  console.log(`B2 sandbox run against the ${target} database`);
  await assertMigrated();
  await openAccount();
  await fund();
  await authorize();
  await settle();
  await reverse();
  await duplicates();
  await refund();
  await finalChecks();
  console.log("\nIngestion outcomes from the poller:", run.pollOutcomes);
  console.log("Deliveries by source:", run.deliveries);
}

async function runAndReport(): Promise<number> {
  let exitCode = 0;
  try {
    await main();
    if (run.checks.some((c) => !c.ok)) exitCode = 1;
  } catch (e) {
    run.error = describeError(e);
    console.error("\nStopped:", JSON.stringify(run.error));
    exitCode = 1;
  } finally {
    writeEvidence();
    await closeDb();
  }
  console.log(exitCode === 0 ? "\nM1 sandbox run passed." : "\nM1 sandbox run FAILED.");
  return exitCode;
}

void runAndReport().then((code) => process.exit(code));
