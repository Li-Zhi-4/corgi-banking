import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { sql } from "drizzle-orm";
import { expect } from "vitest";
import { type Db, type DbHandle, createTestDb } from "@/lib/db/client";
import { businessAccounts } from "@/lib/db/schema";
import { toSafeInteger } from "@/lib/ledger/balances";

/**
 * Each test gets a fresh Postgres schema in the Docker database, built by running the real
 * migration files (with drizzle-kit's `"public".` references pointed at the test schema).
 * Connections are named after the schema (application_name), so a test can see its own lock waits.
 */

export const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? "postgresql://postgres:postgres@localhost:54329/corgi_test";

const MIGRATIONS_DIR = fileURLToPath(new URL("../../db/migrations/", import.meta.url));

let migrationFiles: string[] | undefined;
function loadMigrations(): string[] {
  if (!migrationFiles) {
    const journal = JSON.parse(readFileSync(`${MIGRATIONS_DIR}meta/_journal.json`, "utf8")) as {
      entries: { idx: number; tag: string }[];
    };
    migrationFiles = [...journal.entries]
      .sort((a, b) => a.idx - b.idx)
      .map((entry) => readFileSync(`${MIGRATIONS_DIR}${entry.tag}.sql`, "utf8"));
  }
  return migrationFiles;
}

export interface TestDb extends DbHandle {
  schema: string;
  drop(): Promise<void>;
}

export async function createTestSchema(): Promise<TestDb> {
  const schema = `t_${randomBytes(6).toString("hex")}`;
  const handle = createTestDb(TEST_DATABASE_URL, { schema, max: 8 });
  await handle.sql.unsafe(`create schema "${schema}"`);
  for (const file of loadMigrations()) {
    const text = file.replaceAll('"public".', `"${schema}".`);
    for (const statement of text.split("--> statement-breakpoint")) {
      if (statement.trim()) await handle.sql.unsafe(statement);
    }
  }
  return {
    ...handle,
    schema,
    async drop() {
      await handle.sql.unsafe(`drop schema "${schema}" cascade`);
      await handle.sql.end();
    },
  };
}

/** T16: checked after every test. */
export async function assertLedgerInvariants(db: Db): Promise<void> {
  const [total] = await db.execute<{ total: string | null }>(sql`select sum(amount_cents) as total from ledger_lines`);
  expect(toSafeInteger(total?.total), "Σ of all ledger lines").toBe(0);

  const unbalanced = await db.execute(sql`
    select j.id, j.idempotency_key, count(l.id) as lines, coalesce(sum(l.amount_cents), 0) as total
      from journal_entries j
      left join ledger_lines l on l.journal_id = j.id
     group by j.id
    having count(l.id) < 2 or coalesce(sum(l.amount_cents), 0) <> 0
  `);
  expect(Array.from(unbalanced), "journals that don't sum to zero").toEqual([]);

  const positiveHolds = await db.execute(sql`
    select j.business_account_id, j.external_object_id, sum(l.amount_cents) as hold
      from ledger_lines l
      join journal_entries j on j.id = l.journal_id
     where l.ledger_account_code = 'cust_holds'
     group by rollup (j.business_account_id, j.external_object_id)
    having sum(l.amount_cents) > 0
  `);
  expect(Array.from(positiveHolds), "holds must never be positive (available <= ledger)").toEqual([]);
}

export async function seedBusinessAccount(db: Db, increaseAccountId: string, name = "Test Co"): Promise<string> {
  const [row] = await db
    .insert(businessAccounts)
    .values({ name, increaseAccountId, openedAt: new Date("2026-12-12T18:41:00Z") })
    .returning({ id: businessAccounts.id });
  return row.id;
}

/**
 * Test-only probe: a BEFORE INSERT trigger that records every *attempted* journal insert, including
 * ones `ON CONFLICT DO NOTHING` then discards. It shows which idempotency layer stopped a duplicate.
 */
export async function installJournalInsertProbe(handle: TestDb): Promise<void> {
  await handle.sql.unsafe(`create table journal_insert_attempts (id bigserial primary key, idempotency_key text not null)`);
  await handle.sql.unsafe(`
    create function probe_journal_insert() returns trigger language plpgsql as $$
    begin
      insert into journal_insert_attempts (idempotency_key) values (new.idempotency_key);
      return new;
    end;
    $$`);
  await handle.sql.unsafe(
    `create trigger journal_insert_probe before insert on journal_entries for each row execute function probe_journal_insert()`,
  );
}

export async function journalInsertAttempts(handle: TestDb, idempotencyKey: string): Promise<number> {
  const [row] = await handle.sql<{ n: number }[]>`
    select count(*)::int as n from journal_insert_attempts where idempotency_key = ${idempotencyKey}`;
  return row.n;
}

/** Resolves once one of this test's connections is waiting on a lock. */
export async function waitForLockWait(handle: TestDb, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const [row] = await handle.sql<{ n: number }[]>`
      select count(*)::int as n from pg_stat_activity
       where application_name = ${handle.schema} and wait_event_type = 'Lock'`;
    if (row.n > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("Timed out waiting for a connection to block on a lock");
}
