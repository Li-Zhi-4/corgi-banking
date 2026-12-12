import { eq } from "drizzle-orm";
import type { Executor } from "@/lib/db/client";
import {
  LEDGER_ACCOUNT_CODES,
  type JournalKind,
  type JournalSource,
  type LedgerAccountCode,
  journalEntries,
  ledgerLines,
} from "@/lib/db/schema";

/**
 * The only way money enters the ledger (CLAUDE.md money rule 3).
 *
 * - Lines are integer cents, signed from the customer's point of view, and must sum to zero.
 *   This is checked here, before the database, and again by a deferred trigger at commit.
 * - Every journal has an idempotency key. The insert is `ON CONFLICT (idempotency_key) DO NOTHING`,
 *   so posting the same money movement twice returns the first journal and writes nothing.
 * - Journals and lines are append-only (DB triggers). Corrections are new journals that set
 *   `correctsJournalId`.
 */

export interface JournalLineInput {
  account: LedgerAccountCode;
  amountCents: number;
}

export interface PostJournalInput {
  businessAccountId: string;
  kind: JournalKind;
  idempotencyKey: string;
  source: JournalSource;
  /** The Increase object's timestamp. `recorded_at` is set by the database. */
  effectiveAt: Date | string;
  lines: JournalLineInput[];
  externalObjectType?: string | null;
  externalObjectId?: string | null;
  increaseEventId?: string | null;
  description?: string | null;
  relatedJournalId?: number | null;
  linkMethod?: "simulation_intent" | "heuristic" | null;
  correctsJournalId?: number | null;
  adjustmentId?: string | null;
  faultInjected?: boolean;
}

export interface PostJournalResult {
  journalId: number;
  /** False when a journal with this idempotency key already existed; nothing was written. */
  created: boolean;
}

export class InvalidJournalError extends Error {
  override name = "InvalidJournalError";
}

const ACCOUNT_CODES: ReadonlySet<string> = new Set(LEDGER_ACCOUNT_CODES);

/** Throws unless there are at least two non-zero integer-cent lines on known accounts summing to zero. */
export function assertBalancedLines(lines: readonly JournalLineInput[]): void {
  if (lines.length < 2) {
    throw new InvalidJournalError(`A journal needs at least two lines, got ${lines.length}`);
  }
  let total = BigInt(0);
  for (const line of lines) {
    if (!ACCOUNT_CODES.has(line.account)) {
      throw new InvalidJournalError(`Unknown ledger account: ${String(line.account)}`);
    }
    if (!Number.isSafeInteger(line.amountCents) || line.amountCents === 0) {
      throw new InvalidJournalError(`Line amounts must be non-zero integer cents, got ${line.amountCents}`);
    }
    total += BigInt(line.amountCents);
  }
  if (total !== BigInt(0)) {
    throw new InvalidJournalError(`Journal lines must sum to zero, got ${total} cents`);
  }
}

function toDate(value: Date | string): Date {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) throw new InvalidJournalError(`Invalid effective_at: ${String(value)}`);
  return date;
}

export async function postJournal(exec: Executor, input: PostJournalInput): Promise<PostJournalResult> {
  const idempotencyKey = input.idempotencyKey?.trim();
  if (!idempotencyKey) throw new InvalidJournalError("postJournal requires an idempotency key");
  assertBalancedLines(input.lines);
  const effectiveAt = toDate(input.effectiveAt);

  // A savepoint when called inside a transaction, so the journal and its lines are all-or-nothing
  // and the deferred zero-sum check runs at the caller's commit.
  return exec.transaction(async (tx) => {
    const inserted = await tx
      .insert(journalEntries)
      .values({
        businessAccountId: input.businessAccountId,
        kind: input.kind,
        idempotencyKey,
        source: input.source,
        effectiveAt,
        externalObjectType: input.externalObjectType ?? null,
        externalObjectId: input.externalObjectId ?? null,
        increaseEventId: input.increaseEventId ?? null,
        description: input.description ?? null,
        relatedJournalId: input.relatedJournalId ?? null,
        linkMethod: input.linkMethod ?? null,
        correctsJournalId: input.correctsJournalId ?? null,
        adjustmentId: input.adjustmentId ?? null,
        faultInjected: input.faultInjected ?? false,
      })
      .onConflictDoNothing({ target: journalEntries.idempotencyKey })
      .returning({ id: journalEntries.id });

    if (inserted.length === 0) {
      // Same money movement already posted (possibly by a concurrent transaction that has since
      // committed: Postgres made our insert wait for it). Nothing to write.
      const [existing] = await tx
        .select({ id: journalEntries.id })
        .from(journalEntries)
        .where(eq(journalEntries.idempotencyKey, idempotencyKey));
      if (!existing) throw new Error(`Journal ${idempotencyKey} conflicted but could not be read back`);
      return { journalId: existing.id, created: false };
    }

    const journalId = inserted[0].id;
    await tx.insert(ledgerLines).values(
      input.lines.map((line) => ({
        journalId,
        ledgerAccountCode: line.account,
        amountCents: line.amountCents,
        currency: "USD",
      })),
    );
    return { journalId, created: true };
  });
}
