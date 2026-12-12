import { config } from "dotenv";
import { defineConfig } from "drizzle-kit";

config({ path: ".env.local", quiet: true });

// `pnpm db:migrate` targets Supabase via the session pooler (DIRECT_URL, port 5432).
// `pnpm db:migrate:test` sets MIGRATE_TARGET=test and targets Docker (TEST_DATABASE_URL).
const target = process.env.MIGRATE_TARGET === "test" ? "TEST_DATABASE_URL" : "DIRECT_URL";
const url = process.env[target];
if (!url) throw new Error(`Missing or invalid environment variables: ${target}`);

export default defineConfig({
  dialect: "postgresql",
  schema: "./src/lib/db/schema.ts",
  out: "./db/migrations",
  dbCredentials: { url },
  strict: true,
  verbose: true,
});
