import type { Session } from "@/lib/auth/session";
import type { Executor } from "@/lib/db/client";
import { auditLog } from "@/lib/db/schema";

/**
 * Every ops action writes one audit_log row, with the state before and after. Pass the transaction
 * of the change being recorded (when there is one), so the change and its audit row commit together.
 *
 * Rows written before this helper existed (the drawer's `sandbox.*` and the payments rows) keep
 * their own action names; the audit page shows everything.
 */

export type AuditAction =
  | "ops.event.replay"
  | "ops.event.retry"
  | "ops.event.sync"
  | "ops.recon.run"
  | "ops.discrepancy.assign"
  | "ops.discrepancy.explain"
  | "ops.discrepancy.resync"
  | "ops.adjustment.propose"
  | "ops.adjustment.approve"
  | "ops.adjustment.reject"
  | "ops.fault.arm_drop"
  | "ops.fault.arm_offset"
  | "ops.fault.disarm";

export interface AuditEntry {
  /** null for the system (for example a scheduled reconciliation run). */
  actor: Pick<Session, "userId" | "role"> | null;
  action: AuditAction;
  /** 'webhook_event' | 'reconciliation_run' | 'discrepancy' | 'adjustment' | 'fault' | 'journal' | … */
  targetType: string;
  targetId: string | null;
  /** JSON-serialisable. Never secrets or tokens. */
  before?: unknown;
  after?: unknown;
}

export async function recordAudit(exec: Executor, entry: AuditEntry): Promise<void> {
  await exec.insert(auditLog).values({
    actorId: entry.actor?.userId ?? null,
    actorRole: entry.actor?.role ?? null,
    action: entry.action,
    targetType: entry.targetType,
    targetId: entry.targetId,
    before: entry.before ?? null,
    after: entry.after ?? null,
  });
}
