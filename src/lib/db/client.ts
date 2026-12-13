import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { getEnv } from "@/lib/env";
import * as schema from "./schema";

function connect(url: string, options: postgres.Options<Record<string, postgres.PostgresType>>) {
  const sql = postgres(url, options);
  return { sql, db: drizzle({ client: sql, schema }) };
}

export type DbHandle = ReturnType<typeof connect>;
export type Db = DbHandle["db"];
/** A transaction handle, as passed to `db.transaction(async (tx) => ...)`. */
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
/** Anything that can run queries: the pool or an open transaction. */
export type Executor = Db | Tx;

// Reuse one pool per server instance, and across hot reloads in `next dev`.
const globalForDb = globalThis as unknown as { appDb?: DbHandle };

/**
 * App runtime database: Supabase transaction pooler (port 6543).
 * The transaction pooler doesn't support prepared statements, so `prepare: false`.
 * Serverless functions each get their own pool, so keep it small.
 *
 * `max_pipeline: 1`: postgres.js normally sends several queries down one connection without
 * waiting (pipelining). Through the Supabase pooler that hangs until the statement timeout, so a
 * page that runs queries in parallel (Promise.all) never loaded. One query per connection at a
 * time; the rest wait for a free connection.
 */
export const APP_DB_OPTIONS = { prepare: false, max: 3, max_pipeline: 1 } as const;

export function getDb(): Db {
  globalForDb.appDb ??= connect(getEnv().DATABASE_URL, APP_DB_OPTIONS);
  return globalForDb.appDb.db;
}

/**
 * Test database (Docker Postgres). Callers own the handle and must `sql.end()` it.
 * `schema` points every pooled connection at a per-test schema (search_path), and names the
 * connections after it (application_name) so a test can find its own backends in pg_stat_activity.
 */
export function createTestDb(url = process.env.TEST_DATABASE_URL, options: { schema?: string; max?: number } = {}): DbHandle {
  if (!url) throw new Error("Missing or invalid environment variables: TEST_DATABASE_URL");
  return connect(url, {
    max: options.max ?? 5,
    onnotice: () => {},
    ...(options.schema ? { connection: { search_path: options.schema, application_name: options.schema } } : {}),
  });
}
