import { formatCents } from "@/lib/money";

/** Each audit action in words, for the ops Audit log. The raw action stays on hover and in the filters. */
export const AUDIT_ACTION_TITLES: Record<string, string> = {
  "payments.send": "Sent a transfer",
  "payments.add_recipient": "Added a recipient",
  "payments.link_bank": "Linked a bank account",
  "ops.event.sync": "Synced from Increase",
  "ops.event.replay": "Replayed an event",
  "ops.event.retry": "Retried a failed event",
  "ops.recon.run": "Ran reconciliation",
  "ops.discrepancy.assign": "Assigned a discrepancy",
  "ops.discrepancy.explain": "Explained a discrepancy",
  "ops.discrepancy.resync": "Re-synced a discrepancy",
  "ops.adjustment.propose": "Proposed an adjustment",
  "ops.adjustment.approve": "Approved an adjustment",
  "ops.adjustment.reject": "Rejected an adjustment",
  "ops.fault.arm_drop": "Armed fault: drop next webhook",
  "ops.fault.arm_offset": "Armed fault: settlement offset",
  "ops.fault.disarm": "Disarmed faults",
  "sandbox.open_account": "Opened the demo account",
  "sandbox.open_other_customer": "Opened a customer account",
  "sandbox.reset_demo": "Reset the demo",
  "sandbox.sync": "Synced from Increase",
  "sandbox.fund": "Funded the account",
  "sandbox.inbound_ach_transfer": "Incoming ACH",
  "sandbox.card_authorization": "Card purchase authorized",
  "sandbox.card_increment": "Card hold increased",
  "sandbox.card_reversal": "Card hold reversed",
  "sandbox.card_authorization_expiration": "Card hold expired",
  "sandbox.card_settlement": "Card purchase settled",
  "sandbox.card_refund": "Card refund",
  "sandbox.ach_transfer_submit": "Transfer submitted",
  "sandbox.ach_transfer_settle": "Transfer settled",
  "sandbox.ach_transfer_return": "Transfer returned",
  "sandbox.replay_event": "Replayed an event",
  "sandbox.inject_duplicate": "Injected a duplicate event",
};

export function auditTitle(action: string): string {
  const known = AUDIT_ACTION_TITLES[action];
  if (known) return known;
  const last = action.split(".").pop() ?? action;
  return last.charAt(0).toUpperCase() + last.slice(1).replace(/_/g, " ");
}

/** Sandbox drawer actions and fault arming simulate the outside world. */
export function isSimulatedAction(action: string): boolean {
  return action.startsWith("sandbox.") || action.startsWith("ops.fault.");
}

/** The actions whose title contains the search text, so "approved" finds `ops.adjustment.approve`. */
export function actionsMatching(search: string): string[] {
  const q = search.trim().toLowerCase();
  if (!q) return [];
  return Object.entries(AUDIT_ACTION_TITLES)
    .filter(([, title]) => title.toLowerCase().includes(q))
    .map(([action]) => action);
}

type Json = Record<string, unknown>;
const obj = (v: unknown): Json | null => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Json) : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);

export interface AuditSummary {
  title: string;
  /** One short line: the amount, the recipient, the reason or the balance change. */
  detail: string | null;
  /** The action failed; `detail` holds the error. */
  failed: boolean;
  simulated: boolean;
}

/** A row in words, worked out from its action and its before/after snapshots. */
export function summarizeAudit(action: string, before: unknown, after: unknown): AuditSummary {
  const a = obj(after) ?? {};
  const b = obj(before) ?? {};
  const base = { title: auditTitle(action), simulated: isSimulatedAction(action) };
  const error = str(a.error);
  if (error) return { ...base, failed: true, detail: error.length > 140 ? `${error.slice(0, 137)}…` : error };

  let detail: string | null = null;
  const named = (name: string | null, mask: string | null) => (name ? `${name}${mask ? ` ••${mask}` : ""}` : null);
  switch (action) {
    case "payments.send": {
      const cents = num(a.amount_cents);
      detail = cents !== null ? formatCents(cents) : null;
      break;
    }
    case "payments.add_recipient":
      detail = named(str(a.name), str(a.mask));
      break;
    case "payments.link_bank":
      detail = named(str(a.institution_name), str(a.mask));
      break;
    case "ops.adjustment.propose":
    case "ops.adjustment.approve":
    case "ops.adjustment.reject":
      detail = str(obj(a.adjustment)?.reason);
      break;
    case "ops.recon.run": {
      const s = obj(a.summary);
      const matched = num(s?.matched);
      detail = matched !== null ? `${matched} matched` : null;
      break;
    }
    case "ops.discrepancy.resync":
      detail = str(a.result)?.replace(/_/g, " ") ?? null;
      break;
    case "ops.event.sync": {
      const events = num(a.events);
      detail = events !== null ? `${events} events checked` : null;
      break;
    }
    case "ops.fault.arm_offset": {
      const cents = num(a.settlement_offset_cents);
      detail = cents !== null ? `next settlement off by ${formatCents(cents)}` : null;
      break;
    }
    default: {
      const was = num(obj(b.balances)?.availableCents);
      const now = num(obj(a.balances)?.availableCents);
      if (was !== null && now !== null && was !== now) detail = `Available ${formatCents(was)} → ${formatCents(now)}`;
      else if (now !== null) detail = `Available ${formatCents(now)}, unchanged`;
      else detail = str(a.outcome)?.replace(/_/g, " ") ?? str(a.message);
    }
  }
  return { ...base, failed: false, detail };
}
