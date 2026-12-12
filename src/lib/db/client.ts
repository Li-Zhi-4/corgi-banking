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

// Reuse one pool per server instance, and across hot reloads in `next dev`.
const globalForDb = globalThis as unknown as { appDb?: DbHandle };

/**
 * App runtime database: Supabase transaction pooler (port 6543).
 * The transaction pooler doesn't support prepared statements, so `prepare: false`.
 * Serverless functions each get their own pool, so keep it small.
 */
export function getDb(): Db {
  globalForDb.appDb ??= connect(getEnv().DATABASE_URL, { prepare: false, max: 3 });
  return globalForDb.appDb.db;
}

/** Test database (Docker Postgres). Callers own the handle and must `sql.end()` it. */
export function createTestDb(url = process.env.TEST_DATABASE_URL): DbHandle {
  if (!url) throw new Error("Missing or invalid environment variables: TEST_DATABASE_URL");
  return connect(url, { max: 5, onnotice: () => {} });
}
