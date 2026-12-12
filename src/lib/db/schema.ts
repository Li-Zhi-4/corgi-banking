import { jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";

/**
 * B0 only proves the migration pipeline with this one table. The full PLAN §D1
 * schema (ledger, events, mirrors, recon) arrives in B2.
 *
 * app_state holds small pieces of app-wide state: the events poller cursor and
 * the demo flags (drop_next_webhook, corrupt_next_settlement_cents).
 */
export const appState = pgTable("app_state", {
  key: text("key").primaryKey(),
  value: jsonb("value").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});
