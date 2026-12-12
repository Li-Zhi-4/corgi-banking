/**
 * B1 sandbox spike: drives the real Increase and Plaid sandboxes through the PLAN §B scenario
 * and records what really happens as fixtures (fixtures/increase, fixtures/plaid).
 *
 *   pnpm spike                 fresh run (refuses if fixtures or state already exist)
 *   pnpm spike --fresh         delete previous spike fixtures and state, then run
 *   pnpm spike --resume        continue after the last completed step (IDs in scripts/.spike-state.json)
 *   pnpm spike --until=d       stop after step d
 *
 * Sandbox only. Account numbers are masked to the last 4 digits and tokens are stripped before
 * anything is written. Errors are printed as status + body only (never raw SDK errors, which can
 * carry request headers).
 */
import { config } from "dotenv";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { APIError } from "increase";
import type Increase from "increase";
import { PlaidError } from "plaid";
import { getEnv } from "../src/lib/env";
import { createIncreaseClient } from "../src/lib/increase/client";
import { formatCents } from "../src/lib/money";
import { createPlaidClient } from "../src/lib/plaid/client";

config({ path: ".env.local", quiet: true });

const ROOT = process.cwd();
const INCREASE_DIR = path.join(ROOT, "fixtures/increase");
const PLAID_DIR = path.join(ROOT, "fixtures/plaid");
const STATE_FILE = path.join(ROOT, "scripts/.spike-state.json");

// ---------- state ----------

type BalanceRow = { step: string; current: number; available: number; expected?: [number, number] };
type State = {
  startedAt: string;
  seq: number;
  done: string[];
  ids: Record<string, string>;
  times: Record<string, string>;
  balances: BalanceRow[];
  observations: string[];
};

const args = process.argv.slice(2);
const flag = (name: string) => args.includes(`--${name}`);
const until = args.find((a) => a.startsWith("--until="))?.split("=")[1];

let state: State;
const persist = () => fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2) + "\n");

function isSpikeFixture(name: string) {
  return /^\d{2,}-.+\.json$/.test(name) || name === "events.json";
}

function initState() {
  fs.mkdirSync(INCREASE_DIR, { recursive: true });
  fs.mkdirSync(PLAID_DIR, { recursive: true });
  const existing = [INCREASE_DIR, PLAID_DIR].flatMap((d) => fs.readdirSync(d).filter(isSpikeFixture).map((f) => path.join(d, f)));
  if (flag("resume")) {
    if (!fs.existsSync(STATE_FILE)) throw new Error("--resume: no scripts/.spike-state.json");
    state = JSON.parse(fs.readFileSync(STATE_FILE, "utf8"));
    console.log(`Resuming. Done: ${state.done.join(", ") || "(nothing)"}`);
    return;
  }
  if (existing.length || fs.existsSync(STATE_FILE)) {
    if (!flag("fresh")) throw new Error("Previous spike output exists. Pass --resume to continue or --fresh to start over.");
    for (const f of existing) fs.unlinkSync(f);
    if (fs.existsSync(STATE_FILE)) fs.unlinkSync(STATE_FILE);
  }
  state = { startedAt: new Date().toISOString(), seq: 0, done: [], ids: {}, times: {}, balances: [], observations: [] };
  persist();
}

// ---------- redaction ----------

const MASK_KEYS = new Set(["account_number", "account", "primary_account_number", "pan", "card_number"]);
const STRIP_KEYS = new Set(["access_token", "public_token", "link_token", "processor_token", "secret", "shared_secret", "api_key"]);
const sensitiveValues = new Set<string>();

function mask(value: string): string {
  const digits = value.replace(/\D/g, "");
  return digits.length <= 4 ? value : `****${digits.slice(-4)}`;
}

function redact(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (STRIP_KEYS.has(k)) out[k] = v == null ? v : "[stripped]";
      else if (MASK_KEYS.has(k) && typeof v === "string") out[k] = mask(v);
      else out[k] = redact(v);
    }
    return out;
  }
  return value;
}

function serialize(data: unknown): string {
  let json = JSON.stringify(redact(data), null, 2) + "\n";
  for (const s of sensitiveValues) if (s.length >= 6) json = json.split(s).join(mask(s));
  for (const s of sensitiveValues) if (s.length >= 6 && json.includes(s)) throw new Error("Refusing to write a fixture containing a sensitive value");
  return json;
}

function save(step: string, object: string, data: unknown, dir = INCREASE_DIR): string {
  state.seq += 1;
  const name = `${String(state.seq).padStart(2, "0")}-${step}-${object}.json`;
  fs.writeFileSync(path.join(dir, name), serialize(data));
  persist();
  console.log(`    saved ${path.relative(ROOT, path.join(dir, name))}`);
  return name;
}

function describeError(e: unknown) {
  if (e instanceof APIError) return { provider: "increase", status: e.status, body: e.error };
  if (e instanceof PlaidError) return { provider: "plaid", status: e.statusCode, body: e.body };
  return { message: e instanceof Error ? e.message : String(e) };
}

function observe(text: string) {
  state.observations.push(text);
  persist();
  console.log(`  ! ${text}`);
}

// ---------- helpers ----------

const env = getEnv();
const inc = createIncreaseClient({ apiKey: env.INCREASE_API_KEY, baseURL: env.INCREASE_BASE_URL });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const settle = () => sleep(2000);

async function all<T>(iter: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const item of iter) out.push(item);
  return out;
}

const accountId = () => state.ids.account;
const listPending = () =>
  all(inc.pendingTransactions.list({ account_id: accountId(), status: { in: ["pending", "complete"] } }));
const listTransactions = () => all(inc.transactions.list({ account_id: accountId() }));

const EXPECTED: Record<string, [number, number]> = {
  "0": [0, 0],
  a: [50000, 50000],
  b: [50000, 42000],
  c: [43500, 43500],
  d: [50000, 50000],
};

function printBalances() {
  const pad = (s: string, n: number) => s.padEnd(n);
  console.log(`\n  ${pad("step", 22)} ${pad("current", 12)} ${pad("available", 12)} expected (PLAN §B)`);
  for (const r of state.balances) {
    const exp = r.expected ? `${formatCents(r.expected[0])} / ${formatCents(r.expected[1])}` : "";
    const ok = r.expected ? (r.expected[0] === r.current && r.expected[1] === r.available ? "  ✓" : "  ✗ MISMATCH") : "";
    console.log(`  ${pad(r.step, 22)} ${pad(formatCents(r.current), 12)} ${pad(formatCents(r.available), 12)} ${exp}${ok}`);
  }
  console.log("");
}

async function balance(step: string, label = step) {
  const b = await inc.accounts.balance(accountId());
  save(step, "balance", b);
  state.balances.push({ step: label, current: b.current_balance, available: b.available_balance, expected: EXPECTED[label] });
  persist();
  printBalances();
  return b;
}

async function authorize(step: string, amount: number, descriptor: string) {
  const res = await inc.simulations.cardAuthorizations.create({
    amount,
    card_id: state.ids.card,
    merchant_descriptor: descriptor,
  });
  save(step, "card_authorization-response", res);
  if (!res.pending_transaction) {
    throw new Error(`Authorization of ${amount} was declined: ${res.declined_transaction?.id ?? "no pending transaction"}`);
  }
  const pt = res.pending_transaction;
  const cardPaymentId = pt.source.card_authorization?.card_payment_id;
  if (!cardPaymentId) throw new Error("No card_payment_id on the authorization's pending transaction");
  return { pendingId: pt.id, cardPaymentId };
}

async function createAch(step: string, amount: number, idempotencyKey: string = randomUUID()) {
  const transfer = await inc.achTransfers.create(
    {
      account_id: accountId(),
      amount,
      external_account_id: state.ids.externalAccount,
      company_name: "SPIKE CO",
      individual_name: "PLAID CHECKING",
    },
    { idempotencyKey },
  );
  save(step, `ach_transfer-${amount}-created`, transfer);
  return transfer;
}

// ---------- steps ----------

type Step = { key: string; title: string; run: () => Promise<void> };

const steps: Step[] = [
  {
    key: "0",
    title: "Create account, account number and card",
    run: async () => {
      const name = `Spike Co ${new Date().toISOString().slice(0, 16)}`;
      let account: Increase.Account;
      try {
        account = await inc.accounts.create({ name });
      } catch (e) {
        observe(`accounts.create with only a name failed: ${JSON.stringify(describeError(e))}`);
        const programs = await all(inc.programs.list());
        const entities = await all(inc.entities.list());
        save("0", "programs", programs);
        save("0", "entities", entities);
        if (!programs[0]) throw new Error("No programs available to create an account");
        account = await inc.accounts.create({ name, program_id: programs[0].id, entity_id: entities[0]?.id });
        observe(`Account created with program ${programs[0].id}${entities[0] ? ` and entity ${entities[0].id}` : ""}`);
      }
      state.ids.account = account.id;
      save("0", "account", account);

      const accountNumber = await inc.accountNumbers.create({ account_id: account.id, name: "Spike primary" });
      sensitiveValues.add(accountNumber.account_number);
      state.ids.accountNumber = accountNumber.id;
      save("0", "account_number", accountNumber);

      const card = await inc.cards.create({ account_id: account.id, description: "Spike card" });
      state.ids.card = card.id;
      save("0", "card", card);
      await settle();
      await balance("0");
    },
  },
  {
    key: "a",
    title: "Inbound ACH credit of 50000 with resolve_at = now + 90 s",
    run: async () => {
      const resolveAt = new Date(Date.now() + 90_000).toISOString();
      const created = await inc.simulations.inboundACHTransfers.create({
        account_number_id: state.ids.accountNumber,
        amount: 50000,
        resolve_at: resolveAt,
        company_name: "ACME PAYROLL",
        company_entry_description: "PAYROLL",
      });
      state.ids.inboundAch = created.id;
      state.times.inboundResolveAt = resolveAt;
      save("a", "inbound_ach_transfer-created", created);
      console.log(`    status after create: ${created.status}`);
      await settle();
      save("a", "pending_transactions-after-create", await listPending());
      save("a", "transactions-after-create", await listTransactions());
      await balance("a", "a (before resolve)");

      const deadline = Date.now() + 180_000;
      let current = created;
      while (current.status === "pending" && Date.now() < deadline) {
        await sleep(5000);
        current = await inc.inboundACHTransfers.retrieve(created.id);
        process.stdout.write(`    ${new Date().toISOString().slice(11, 19)} status=${current.status}\n`);
      }
      state.times.inboundResolvedSeenAt = new Date().toISOString();
      save("a", "inbound_ach_transfer-resolved", current);
      if (current.status === "pending") observe("Inbound ACH still pending 3 minutes after create (resolve_at did not fire in time)");
      await settle();
      save("a", "pending_transactions-after-resolve", await listPending());
      save("a", "transactions-after-resolve", await listTransactions());
      await balance("a");
    },
  },
  {
    key: "b",
    title: "Card authorization of 8000 at Blue Bottle Coffee",
    run: async () => {
      const { pendingId, cardPaymentId } = await authorize("b", 8000, "BLUE BOTTLE COFFEE");
      state.ids.authPending = pendingId;
      state.ids.cardPayment = cardPaymentId;
      await settle();
      save("b", "pending_transaction", await inc.pendingTransactions.retrieve(pendingId));
      save("b", "card_payment", await inc.cardPayments.retrieve(cardPaymentId));
      await balance("b");
      state.times.afterB = new Date().toISOString();
    },
  },
  {
    key: "c",
    title: "Settle 6500 against the 8000 authorization",
    run: async () => {
      await sleep(1500); // keep afterB strictly before the settlement
      const txn = await inc.simulations.cardSettlements.create({
        card_id: state.ids.card,
        pending_transaction_id: state.ids.authPending,
        amount: 6500,
      });
      state.ids.settlementTxn = txn.id;
      save("c", "card_settlement-response", txn);
      await settle();
      save("c", "pending_transaction-after-settle", await inc.pendingTransactions.retrieve(state.ids.authPending));
      save("c", "settlement_transaction", await inc.transactions.retrieve(txn.id));
      save("c", "card_payment", await inc.cardPayments.retrieve(state.ids.cardPayment));
      await balance("c");
    },
  },
  {
    key: "d",
    title: "Refund the settled charge",
    run: async () => {
      const refund = await inc.simulations.cardRefunds.create({ transaction_id: state.ids.settlementTxn });
      state.ids.refundTxn = refund.id;
      save("d", "card_refund-response", refund);
      console.log(`    refund returned a ${refund.type} with source.category=${refund.source.category}`);
      await settle();
      save("d", "pending_transactions-after-refund", await listPending());
      save("d", "transactions-after-refund", await listTransactions());
      const refundCardPaymentId = refund.source.card_refund?.card_payment_id;
      if (refundCardPaymentId) {
        state.ids.refundCardPayment = refundCardPaymentId;
        observe(
          refundCardPaymentId === state.ids.cardPayment
            ? "Refund's card_payment_id is the ORIGINAL card payment"
            : `Refund's card_payment_id is a NEW card payment (${refundCardPaymentId}), not the original (${state.ids.cardPayment})`,
        );
        save("d", "card_payment-refund", await inc.cardPayments.retrieve(refundCardPaymentId));
      }
      save("d", "card_payment-original", await inc.cardPayments.retrieve(state.ids.cardPayment));
      save("d", "card_payments-for-card", await all(inc.cardPayments.list({ card_id: state.ids.card })));
      await balance("d");
    },
  },
  {
    key: "d2",
    title: "Probe: reverse the hold left over from b's partial settlement",
    run: async () => {
      // Added after the first run showed that settling 6500 of 8000 leaves the pending
      // transaction at -1500 (still pending) rather than completing it.
      save("d2", "pending_transaction-before", await inc.pendingTransactions.retrieve(state.ids.authPending));
      const reversed = await inc.simulations.cardReversals.create({ card_payment_id: state.ids.cardPayment });
      save("d2", "card_reversal-card_payment", reversed);
      await settle();
      const after = await inc.pendingTransactions.retrieve(state.ids.authPending);
      save("d2", "pending_transaction-after", after);
      observe(`Reversing the remainder after a partial settlement left the pending transaction ${after.status} at ${after.amount}`);
      await balance("d2");
    },
  },
  {
    key: "e",
    title: "Authorize 4000 then reverse in full; authorize 3000 then expire",
    run: async () => {
      const rev = await authorize("e", 4000, "REVERSAL MERCHANT");
      await settle();
      const reversed = await inc.simulations.cardReversals.create({ card_payment_id: rev.cardPaymentId });
      save("e", "card_reversal-card_payment", reversed);
      await settle();
      save("e", "pending_transaction-after-reversal", await inc.pendingTransactions.retrieve(rev.pendingId));
      await balance("e", "e (after reversal)");

      const exp = await authorize("e", 3000, "EXPIRY MERCHANT");
      await settle();
      save("e", "pending_transaction-before-expiry", await inc.pendingTransactions.retrieve(exp.pendingId));
      const expired = await inc.simulations.cardAuthorizationExpirations.create({ card_payment_id: exp.cardPaymentId });
      save("e", "card_expiration-card_payment", expired);
      await settle();
      save("e", "pending_transaction-after-expiry", await inc.pendingTransactions.retrieve(exp.pendingId));
      await balance("e", "e (after expiry)");
    },
  },
  {
    key: "f",
    title: "Authorize 5000 then settle 6000 (over-settlement)",
    run: async () => {
      const auth = await authorize("f", 5000, "TIP MERCHANT");
      await settle();
      const txn = await inc.simulations.cardSettlements.create({
        card_id: state.ids.card,
        pending_transaction_id: auth.pendingId,
        amount: 6000,
      });
      save("f", "card_settlement-response", txn);
      await settle();
      save("f", "pending_transaction-after-settle", await inc.pendingTransactions.retrieve(auth.pendingId));
      save("f", "card_payment", await inc.cardPayments.retrieve(auth.cardPaymentId));
      await balance("f");
    },
  },
  {
    key: "g",
    title: "Plaid sandbox: public token, exchange, /auth/get, Increase External Account",
    run: async () => {
      const plaid = createPlaidClient();
      const created = await plaid.sandbox.createPublicToken({ institution_id: "ins_109508", initial_products: ["auth"] });
      save("g", "plaid-sandbox_public_token_create", created, PLAID_DIR);
      const exchanged = await plaid.item.exchangePublicToken({ public_token: created.public_token });
      save("g", "plaid-item_public_token_exchange", exchanged, PLAID_DIR);
      const auth = await plaid.auth.get({ access_token: exchanged.access_token });
      for (const n of auth.numbers.ach) if (n.account) sensitiveValues.add(n.account);
      save("g", "plaid-auth_get", auth, PLAID_DIR);

      const checking = auth.accounts.find((a) => a.subtype === "checking") ?? auth.accounts[0];
      const ach = auth.numbers.ach.find((n) => n.account_id === checking.account_id);
      if (!ach?.account) throw new Error("Plaid /auth/get returned no ACH account number for the checking account");
      state.times.plaidAccount = `${checking.name} ••${checking.mask} (routing ${ach.routing})`;
      console.log(`    Plaid account: ${state.times.plaidAccount}`);

      if (!ach.routing) throw new Error("Plaid /auth/get returned no routing number for the checking account");
      const routing = ach.routing;
      const params = {
        account_number: ach.account,
        description: `Plaid ${checking.name} ${checking.mask ?? ""}`.trim(),
        account_holder: "business" as const,
        funding: "checking" as const,
      };
      let external: Increase.ExternalAccount;
      try {
        external = await inc.externalAccounts.create({ ...params, routing_number: routing });
        observe(`Increase accepted Plaid's sandbox routing number ${ach.routing} for an External Account`);
      } catch (e) {
        const err = describeError(e);
        save("g", "external_account-error-plaid_routing", err);
        observe(`Increase rejected Plaid's routing number ${ach.routing}: ${JSON.stringify(err)}. Retrying with 101050001`);
        external = await inc.externalAccounts.create({ ...params, routing_number: "101050001" });
      }
      state.ids.externalAccount = external.id;
      save("g", "external_account", external);
      await balance("g");
    },
  },
  {
    key: "h",
    title: "Outbound ACH of 12000 (Idempotency-Key) -> submit -> settle",
    run: async () => {
      const key = randomUUID();
      state.ids.achIdempotencyKey = key;
      const t = await createAch("h", 12000, key);
      state.ids.ach12000 = t.id;
      console.log(`    status after create: ${t.status}`);
      await settle();
      save("h", "pending_transactions-after-create", await listPending());
      await balance("h", "h (created)");

      save("h", "ach_transfer-after-submit", await inc.simulations.achTransfers.submit(t.id));
      await settle();
      await balance("h", "h (submitted)");

      save("h", "ach_transfer-after-settle", await inc.simulations.achTransfers.settle(t.id, {}));
      await settle();
      save("h", "pending_transactions-after-settle", await listPending());
      save("h", "transactions-after-settle", await listTransactions());
      await balance("h", "h (settled)");
    },
  },
  {
    key: "i",
    title: "ACH returns: before submit (probe), before settlement, after settlement",
    run: async () => {
      // Probe: does /return need /submit first?
      const probe = await createAch("i", 1000);
      await settle();
      try {
        const returned = await inc.simulations.achTransfers.return(probe.id, { reason: "insufficient_fund" });
        save("i", "ach_transfer-1000-returned-without-submit", returned);
        observe(`Return WITHOUT submit succeeded (status ${returned.status})`);
      } catch (e) {
        const err = describeError(e);
        save("i", "ach_transfer-1000-return-without-submit-error", err);
        observe(`Return without submit was refused: ${JSON.stringify(err)}`);
      }
      await settle();
      save("i", "ach_transfer-1000-final", await inc.achTransfers.retrieve(probe.id));
      await balance("i", "i (1000 probe)");

      // 5000: submit -> return before settlement
      const early = await createAch("i", 5000);
      await settle();
      save("i", "ach_transfer-5000-after-submit", await inc.simulations.achTransfers.submit(early.id));
      await settle();
      await balance("i", "i (5000 submitted)");
      save("i", "ach_transfer-5000-after-return", await inc.simulations.achTransfers.return(early.id, { reason: "insufficient_fund" }));
      await settle();
      save("i", "pending_transactions-after-5000-return", await listPending());
      save("i", "transactions-after-5000-return", await listTransactions());
      await balance("i", "i (5000 returned)");

      // 2500: submit -> settle -> return
      const late = await createAch("i", 2500);
      await settle();
      await inc.simulations.achTransfers.submit(late.id);
      await settle();
      save("i", "ach_transfer-2500-after-settle", await inc.simulations.achTransfers.settle(late.id, {}));
      await settle();
      await balance("i", "i (2500 settled)");
      save("i", "ach_transfer-2500-after-return", await inc.simulations.achTransfers.return(late.id, { reason: "insufficient_fund" }));
      await settle();
      save("i", "transactions-after-2500-return", await listTransactions());
      await balance("i", "i (2500 returned)");
    },
  },
  {
    key: "j",
    title: "Repeat the step-h create with the same Idempotency-Key",
    run: async () => {
      const before = await all(inc.achTransfers.list({ account_id: accountId() }));
      try {
        const again = await createAch("j", 12000, state.ids.achIdempotencyKey);
        observe(
          again.id === state.ids.ach12000
            ? `Same Idempotency-Key returned the ORIGINAL transfer ${again.id} (status ${again.status})`
            : `Same Idempotency-Key created a NEW transfer ${again.id}`,
        );
      } catch (e) {
        const err = describeError(e);
        save("j", "ach_transfer-repeat-error", err);
        observe(`Same Idempotency-Key was refused: ${JSON.stringify(err)}`);
      }
      const after = await all(inc.achTransfers.list({ account_id: accountId() }));
      observe(`ACH transfers on the account: ${before.length} before the repeat, ${after.length} after`);
      save("j", "ach_transfers-list", after);
      await balance("j");
    },
  },
  {
    key: "k",
    title: "Balance at_time between steps b and c",
    run: async () => {
      const atTime = state.times.afterB;
      const b = await inc.accounts.balance(accountId(), { at_time: atTime });
      save("k", "balance-at_time-after-b", { at_time: atTime, response: b });
      observe(
        `GET /accounts/{id}/balance?at_time=<after b> -> current ${formatCents(b.current_balance)}, available ${formatCents(b.available_balance)} (expected $500.00 / $420.00)`,
      );
    },
  },
  {
    key: "l",
    title: "Pull every event since the spike started",
    run: async () => {
      const events = await all(
        inc.events.list({
          created_at: { on_or_after: state.startedAt },
          order_by: { field: "created_at", direction: "ascending" },
        }),
      );
      fs.writeFileSync(path.join(INCREASE_DIR, "events.json"), serialize(events));
      console.log(`    saved fixtures/increase/events.json (${events.length} events)`);
      const counts = new Map<string, number>();
      for (const e of events) counts.set(e.category, (counts.get(e.category) ?? 0) + 1);
      for (const [category, n] of [...counts].sort()) console.log(`    ${String(n).padStart(3)}  ${category}`);
    },
  },
];

async function main() {
  initState();
  for (const step of steps) {
    if (state.done.includes(step.key)) continue;
    console.log(`\n=== Step ${step.key}: ${step.title}`);
    await step.run();
    state.done.push(step.key);
    persist();
    if (until && step.key === until) {
      console.log(`\nStopped after step ${until} (--until). Continue with: pnpm spike --resume`);
      return;
    }
  }
  console.log("\nSpike complete.");
  if (state.observations.length) {
    console.log("\nObservations:");
    for (const o of state.observations) console.log(`  - ${o}`);
  }
}

main().catch((e) => {
  console.error("\nSpike failed:", JSON.stringify(describeError(e), null, 2));
  process.exit(1);
});
