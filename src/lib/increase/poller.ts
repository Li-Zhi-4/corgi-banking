import { and, asc, eq, lt, sql } from "drizzle-orm";
import type { Db } from "@/lib/db/client";
import { appState, businessAccounts, webhookEvents } from "@/lib/db/schema";
import { type IngestDeps, type IngestOutcome, ingestEvent } from "./ingest";
import { parseIncreaseEventBody } from "./types";

/**
 * The events poller: the backstop for missed webhooks (sandbox webhooks are never retried). It runs
 * the same ingestion function as the webhook, so an event seen by both is applied once.
 *
 *  1. Retries events stored as `failed`, oldest first.
 *  2. Lists `GET /events` ascending from a stored watermark (minus a lookback, for events that
 *     become visible late) and ingests any event we haven't applied or skipped.
 *  3. Moves the watermark to the newest event seen.
 *
 * The watermark is `app_state['events_cursor']`. Increase's page cursor is tied to one query and is
 * null on the last page, so it can't carry over between runs; a timestamp can.
 */

export const EVENTS_CURSOR_KEY = "events_cursor";

export interface PollOptions {
  /** Most new events to look at in one run. */
  maxEvents?: number;
  /** How far before the watermark to look again. */
  lookbackSeconds?: number;
  /** Most failed events to retry in one run. */
  maxRetries?: number;
  /** A failed event is retried until it has this many attempts. */
  retryAttemptLimit?: number;
}

export interface PollResult {
  since: string | null;
  watermark: string | null;
  listed: number;
  alreadyKnown: number;
  retried: number;
  outcomes: Record<IngestOutcome, number>;
}

interface EventsCursor {
  watermark: string;
  polledAt: string;
}

export async function pollEvents(deps: IngestDeps, options: PollOptions = {}): Promise<PollResult> {
  const { db, increase } = deps;
  const maxEvents = options.maxEvents ?? 500;
  const lookbackMs = (options.lookbackSeconds ?? 120) * 1000;
  const outcomes: Record<IngestOutcome, number> = { applied: 0, skipped: 0, duplicate_ignored: 0, failed: 0 };

  // 1. Retry failures.
  const failed = await db
    .select({ rawBody: webhookEvents.rawBody })
    .from(webhookEvents)
    .where(and(eq(webhookEvents.status, "failed"), lt(webhookEvents.attempts, options.retryAttemptLimit ?? 5)))
    .orderBy(asc(webhookEvents.eventCreatedAt), asc(webhookEvents.id))
    .limit(options.maxRetries ?? 20);
  let retried = 0;
  for (const row of failed) {
    const parsed = parseIncreaseEventBodySafe(row.rawBody);
    if (!parsed) continue;
    const result = await ingestEvent(deps, { event: parsed, rawBody: row.rawBody, source: "poller" });
    outcomes[result.outcome] += 1;
    retried += 1;
  }

  // 2. New events.
  const cursor = await readCursor(db);
  const since = cursor ? new Date(Date.parse(cursor.watermark) - lookbackMs) : await defaultStart(db);
  if (!since) return { since: null, watermark: null, listed: 0, alreadyKnown: 0, retried, outcomes };

  let watermark = cursor?.watermark ?? null;
  let listed = 0;
  let alreadyKnown = 0;
  const events = increase.events.list({
    created_at: { on_or_after: since.toISOString() },
    order_by: { field: "created_at", direction: "ascending" },
    limit: 100,
  });
  for await (const item of events) {
    if (listed >= maxEvents) break;
    listed += 1;
    const event = parseIncreaseEventBody(item);
    const [known] = await db
      .select({ status: webhookEvents.status })
      .from(webhookEvents)
      .where(eq(webhookEvents.increaseEventId, event.id));
    if (known && (known.status === "applied" || known.status === "skipped")) {
      alreadyKnown += 1;
    } else {
      const result = await ingestEvent(deps, { event, rawBody: item, source: "poller" });
      outcomes[result.outcome] += 1;
    }
    if (!watermark || Date.parse(event.created_at) > Date.parse(watermark)) watermark = event.created_at;
  }

  // 3. Move the watermark. A failed event doesn't hold it back: step 1 retries failures.
  if (watermark) await writeCursor(db, { watermark, polledAt: new Date().toISOString() });
  return { since: since.toISOString(), watermark, listed, alreadyKnown, retried, outcomes };
}

function parseIncreaseEventBodySafe(value: unknown) {
  try {
    return parseIncreaseEventBody(value);
  } catch {
    return null;
  }
}

async function readCursor(db: Db): Promise<EventsCursor | null> {
  const [row] = await db.select({ value: appState.value }).from(appState).where(eq(appState.key, EVENTS_CURSOR_KEY));
  const value = row?.value as Partial<EventsCursor> | undefined;
  return value?.watermark && !Number.isNaN(Date.parse(value.watermark))
    ? { watermark: value.watermark, polledAt: value.polledAt ?? "" }
    : null;
}

async function writeCursor(db: Db, cursor: EventsCursor): Promise<void> {
  await db
    .insert(appState)
    .values({ key: EVENTS_CURSOR_KEY, value: cursor })
    .onConflictDoUpdate({ target: appState.key, set: { value: cursor, updatedAt: new Date() } });
}

/** With no watermark yet, start when our first business account was opened. No accounts: nothing to poll. */
async function defaultStart(db: Db): Promise<Date | null> {
  const [row] = await db.select({ openedAt: sql<Date | null>`min(${businessAccounts.openedAt})` }).from(businessAccounts);
  return row?.openedAt ? new Date(row.openedAt) : null;
}
