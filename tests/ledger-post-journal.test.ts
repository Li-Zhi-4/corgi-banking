import { eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { journalEntries, ledgerLines } from "@/lib/db/schema";
import { getBalances } from "@/lib/ledger/balances";
import { InvalidJournalError, assertBalancedLines, postJournal } from "@/lib/ledger/post-journal";
import { type TestDb, assertLedgerInvariants, createTestSchema, seedBusinessAccount } from "./helpers/db";

const at = "2026-12-12T18:44:16Z";

describe("assertBalancedLines (before the database)", () => {
  it("accepts two non-zero lines that sum to zero", () => {
    expect(() =>
      assertBalancedLines([
        { account: "cust_posted", amountCents: -6500 },
        { account: "card_network", amountCents: 6500 },
      ]),
    ).not.toThrow();
  });

  it.each([
    ["fewer than two lines", [{ account: "cust_posted", amountCents: 0 }]],
    [
      "lines that don't sum to zero",
      [
        { account: "cust_posted", amountCents: -6500 },
        { account: "card_network", amountCents: 6400 },
      ],
    ],
    [
      "a fractional amount",
      [
        { account: "cust_posted", amountCents: -65.5 },
        { account: "card_network", amountCents: 65.5 },
      ],
    ],
    [
      "a zero line",
      [
        { account: "cust_posted", amountCents: 0 },
        { account: "card_network", amountCents: 0 },
      ],
    ],
    [
      "an unknown account",
      [
        { account: "cust_posted", amountCents: -1 },
        { account: "petty_cash", amountCents: 1 },
      ],
    ],
  ] as const)("rejects %s", (_label, lines) => {
    expect(() => assertBalancedLines(lines as never)).toThrow(InvalidJournalError);
  });
});

describe("ledger in Postgres", () => {
  let db: TestDb;
  let businessAccountId: string;

  beforeEach(async () => {
    db = await createTestSchema();
    businessAccountId = await seedBusinessAccount(db.db, "sandbox_account_test");
  });
  afterEach(async () => {
    try {
      await assertLedgerInvariants(db.db); // T16
    } finally {
      await db.drop();
    }
  });

  const settlement = () => ({
    businessAccountId,
    kind: "card_settlement" as const,
    idempotencyKey: "txn:sandbox_transaction_1",
    source: "webhook" as const,
    effectiveAt: at,
    externalObjectType: "transaction",
    externalObjectId: "sandbox_transaction_1",
    lines: [
      { account: "cust_posted" as const, amountCents: -6500 },
      { account: "card_network" as const, amountCents: 6500 },
    ],
  });

  it("seeds the seven ledger accounts", async () => {
    const rows = await db.db.execute<{ code: string }>(sql`select code from ledger_accounts order by code`);
    expect(rows.map((r) => r.code)).toEqual([
      "ach_network",
      "adjustments",
      "card_network",
      "cust_holds",
      "cust_posted",
      "hold_contra",
      "suspense",
    ]);
  });

  it("posts a journal and its lines, and derives balances from them", async () => {
    const result = await postJournal(db.db, settlement());
    expect(result.created).toBe(true);
    const lines = await db.db.select().from(ledgerLines).where(eq(ledgerLines.journalId, result.journalId));
    expect(lines.map((l) => [l.ledgerAccountCode, l.amountCents, l.currency])).toEqual([
      ["cust_posted", -6500, "USD"],
      ["card_network", 6500, "USD"],
    ]);
    const balances = await getBalances(db.db, businessAccountId);
    expect(balances).toEqual({ ledgerCents: -6500, holdsCents: 0, availableCents: -6500, pendingIncomingCents: 0 });
  });

  it("is idempotent: the same key returns the first journal and writes nothing", async () => {
    const first = await postJournal(db.db, settlement());
    const second = await postJournal(db.db, { ...settlement(), lines: [
      { account: "cust_posted", amountCents: -9999 },
      { account: "card_network", amountCents: 9999 },
    ] });
    expect(second).toEqual({ journalId: first.journalId, created: false });
    const [{ n }] = await db.sql<{ n: number }[]>`select count(*)::int as n from ledger_lines`;
    expect(n).toBe(2);
  });

  it("requires an idempotency key", async () => {
    await expect(postJournal(db.db, { ...settlement(), idempotencyKey: "  " })).rejects.toThrow(/idempotency key/);
  });

  it("filters balances by effective_at for 'as of' queries", async () => {
    await postJournal(db.db, settlement());
    const before = await getBalances(db.db, businessAccountId, { asOf: new Date("2026-12-12T18:44:15Z") });
    const after = await getBalances(db.db, businessAccountId, { asOf: new Date(at) });
    expect(before.ledgerCents).toBe(0);
    expect(after.ledgerCents).toBe(-6500);
  });

  describe("T14: append-only, enforced by the database", () => {
    it.each([
      ["UPDATE ledger_lines", "update ledger_lines set amount_cents = 1"],
      ["DELETE ledger_lines", "delete from ledger_lines"],
      ["TRUNCATE ledger_lines", "truncate ledger_lines"],
      ["UPDATE journal_entries", "update journal_entries set description = 'edited'"],
      ["DELETE journal_entries", "delete from journal_entries"],
      ["TRUNCATE journal_entries", "truncate journal_entries cascade"],
    ])("%s raises", async (_label, statement) => {
      await postJournal(db.db, settlement());
      await expect(db.sql.unsafe(statement)).rejects.toThrow(/append-only/);
      const [{ n }] = await db.sql<{ n: number }[]>`select count(*)::int as n from ledger_lines`;
      expect(n).toBe(2);
    });

    it("UPDATE and DELETE on audit_log raise", async () => {
      await db.sql`insert into audit_log (action) values ('test')`;
      await expect(db.sql`update audit_log set action = 'edited'`).rejects.toThrow(/append-only/);
      await expect(db.sql`delete from audit_log`).rejects.toThrow(/append-only/);
    });
  });

  describe("zero-sum, enforced by the database at commit", () => {
    async function insertJournal(tx: typeof db.sql, key: string): Promise<number> {
      const [row] = await tx<{ id: number }[]>`
        insert into journal_entries (business_account_id, kind, idempotency_key, source, effective_at)
        values (${businessAccountId}, 'adjustment', ${key}, 'adjustment', now()) returning id`;
      return Number(row.id);
    }

    it("rejects a journal whose lines don't sum to zero", async () => {
      await expect(
        db.sql.begin(async (tx) => {
          const id = await insertJournal(tx as unknown as typeof db.sql, "raw:unbalanced");
          await tx`insert into ledger_lines (journal_id, ledger_account_code, amount_cents) values
                   (${id}, 'cust_posted', 100), (${id}, 'adjustments', -99)`;
        }),
      ).rejects.toThrow(/unbalanced/);
    });

    it("rejects a journal with no lines", async () => {
      await expect(
        db.sql.begin(async (tx) => {
          await insertJournal(tx as unknown as typeof db.sql, "raw:empty");
        }),
      ).rejects.toThrow(/unbalanced/);
    });

    it("rejects lines added to an existing journal", async () => {
      const { journalId } = await postJournal(db.db, settlement());
      await expect(
        db.sql`insert into ledger_lines (journal_id, ledger_account_code, amount_cents) values (${journalId}, 'cust_posted', 5)`,
      ).rejects.toThrow(/unbalanced/);
    });

    it("allows a balanced journal inserted over several statements in one transaction", async () => {
      await db.sql.begin(async (tx) => {
        const id = await insertJournal(tx as unknown as typeof db.sql, "raw:balanced");
        await tx`insert into ledger_lines (journal_id, ledger_account_code, amount_cents) values (${id}, 'cust_posted', 100)`;
        await tx`insert into ledger_lines (journal_id, ledger_account_code, amount_cents) values (${id}, 'adjustments', -100)`;
      });
      const rows = await db.db.select().from(journalEntries).where(eq(journalEntries.idempotencyKey, "raw:balanced"));
      expect(rows).toHaveLength(1);
    });

    it("rejects a non-USD line", async () => {
      await expect(
        db.sql.begin(async (tx) => {
          const id = await insertJournal(tx as unknown as typeof db.sql, "raw:eur");
          await tx`insert into ledger_lines (journal_id, ledger_account_code, amount_cents, currency) values
                   (${id}, 'cust_posted', 100, 'EUR'), (${id}, 'adjustments', -100, 'EUR')`;
        }),
      ).rejects.toThrow(/currency/);
    });
  });

  it("enforces maker-checker on adjustments", async () => {
    const maker = "00000000-0000-4000-8000-000000000001";
    await db.sql`insert into profiles (id, email, role) values (${maker}, 'ops@example.com', 'ops')`;
    const [d] = await db.sql<{ id: string }[]>`
      insert into discrepancies (business_account_id, type, external_id) values (${businessAccountId}, 'amount_mismatch', 'x') returning id`;
    const [a] = await db.sql<{ id: string }[]>`
      insert into adjustments (discrepancy_id, ledger_account_code, amount_cents, reason, proposed_by)
      values (${d.id}, 'cust_posted', -900, 'fix', ${maker}) returning id`;
    await expect(db.sql`update adjustments set status = 'approved', decided_by = ${maker} where id = ${a.id}`).rejects.toThrow(
      /adjustments_maker_checker_check/,
    );
  });
});
