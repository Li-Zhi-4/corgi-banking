"use client";

import { useActionState } from "react";
import {
  type CaseActionState,
  approveAdjustmentAction,
  assignToSelfAction,
  markExplainedAction,
  proposeAdjustmentAction,
  rejectAdjustmentAction,
  resyncDiscrepancyAction,
} from "@/app/actions/discrepancies";
import { PRIMARY_ACTION } from "@/components/ops/page-header";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import { ACCOUNT_LABELS } from "./badges";

/** The forms on the discrepancy and approvals pages. The server re-checks everything they send. */

type Action = (prev: CaseActionState, form: FormData) => Promise<CaseActionState>;

const textareaClass =
  "min-h-16 w-full rounded-lg border border-input bg-transparent px-2.5 py-1.5 text-sm outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50";
const selectClass =
  "h-8 w-full rounded-lg border border-input bg-transparent px-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50";

function Result({ state }: { state: CaseActionState }) {
  if (!state) return null;
  return (
    <p role="status" className={cn("text-sm", state.ok ? "text-muted-foreground" : "text-destructive")}>
      {state.message}
    </p>
  );
}

function useCaseAction(action: Action) {
  return useActionState<CaseActionState, FormData>(action, null);
}

export function AssignToSelfButton({ discrepancyId }: { discrepancyId: string }) {
  const [state, formAction, pending] = useCaseAction(assignToSelfAction);
  return (
    <form action={formAction} className="grid gap-2">
      <input type="hidden" name="discrepancyId" value={discrepancyId} />
      <Button type="submit" variant="outline" disabled={pending} className="justify-self-start">
        {pending ? "Assigning…" : "Assign to me"}
      </Button>
      <Result state={state} />
    </form>
  );
}

export function ResyncButton({ discrepancyId }: { discrepancyId: string }) {
  const [state, formAction, pending] = useCaseAction(resyncDiscrepancyAction);
  return (
    <form action={formAction} className="grid gap-2">
      <input type="hidden" name="discrepancyId" value={discrepancyId} />
      <Button type="submit" disabled={pending} className="justify-self-start">
        {pending ? "Re-syncing…" : "Re-sync from Increase"}
      </Button>
      <Result state={state} />
    </form>
  );
}

export function MarkExplainedForm({ discrepancyId }: { discrepancyId: string }) {
  const [state, formAction, pending] = useCaseAction(markExplainedAction);
  return (
    <form action={formAction} className="grid gap-2">
      <input type="hidden" name="discrepancyId" value={discrepancyId} />
      <Label htmlFor="explain-note">Note (required)</Label>
      <textarea id="explain-note" name="note" required maxLength={1000} className={textareaClass} placeholder="Why this difference is expected, e.g. it settled after the cutoff." />
      <Button type="submit" variant="outline" disabled={pending} className="justify-self-start">
        {pending ? "Saving…" : "Mark explained"}
      </Button>
      <Result state={state} />
    </form>
  );
}

export function ProposeAdjustmentForm({
  discrepancyId,
  ledgerAccountCode,
  suggestion,
}: {
  discrepancyId: string;
  /** Fixed by the object: cust_posted for a Transaction, cust_holds for a Pending Transaction. */
  ledgerAccountCode: "cust_posted" | "cust_holds";
  /** Positive dollars and a direction, from the latest recon item, when there is one. */
  suggestion: { direction: "reduce" | "increase"; amount: string } | null;
}) {
  const [state, formAction, pending] = useCaseAction(proposeAdjustmentAction);
  return (
    <form action={formAction} className="grid gap-3">
      <input type="hidden" name="discrepancyId" value={discrepancyId} />
      <input type="hidden" name="ledgerAccountCode" value={ledgerAccountCode} />
      <div className="grid gap-1">
        <Label htmlFor="adj-direction">Direction</Label>
        <select id="adj-direction" name="direction" defaultValue={suggestion?.direction ?? "reduce"} className={selectClass}>
          <option value="reduce">Reduce the customer&apos;s balance</option>
          <option value="increase">Increase the customer&apos;s balance</option>
        </select>
      </div>
      <div className="grid gap-1">
        <Label htmlFor="adj-amount">Amount (USD)</Label>
        <Input id="adj-amount" name="amount" inputMode="decimal" required placeholder="9.00" defaultValue={suggestion?.amount ?? ""} />
      </div>
      <div className="grid gap-1">
        <span className="text-sm font-medium">Ledger account</span>
        <span className="text-sm text-muted-foreground">
          {ACCOUNT_LABELS[ledgerAccountCode]} <code className="font-mono text-xs">{ledgerAccountCode}</code>, offset to{" "}
          <code className="font-mono text-xs">adjustments</code>
        </span>
      </div>
      <div className="grid gap-1">
        <Label htmlFor="adj-reason">Reason (required)</Label>
        <textarea id="adj-reason" name="reason" required maxLength={1000} className={textareaClass} placeholder="What's wrong and why this corrects it." />
      </div>
      <Button type="submit" disabled={pending} className={cn("justify-self-start", PRIMARY_ACTION)}>
        {pending ? "Proposing…" : "Propose adjustment"}
      </Button>
      <Result state={state} />
    </form>
  );
}

/** Approve (optional note) or reject (note required). Disabled for the proposer; the server enforces it anyway. */
export function DecideAdjustment({ adjustmentId, ownProposal }: { adjustmentId: string; ownProposal: boolean }) {
  const [approveState, approve, approving] = useCaseAction(approveAdjustmentAction);
  const [rejectState, reject, rejecting] = useCaseAction(rejectAdjustmentAction);
  const busy = approving || rejecting;
  if (ownProposal) {
    return (
      <div className="grid gap-1">
        <div className="flex gap-2">
          <Button size="sm" disabled className={PRIMARY_ACTION}>
            Approve
          </Button>
          <Button size="sm" variant="outline" disabled>
            Reject
          </Button>
        </div>
        <span className="text-xs text-muted-foreground">Needs a different ops user</span>
      </div>
    );
  }
  return (
    <div className="grid min-w-56 gap-2">
      <form action={approve} className="grid gap-1">
        <input type="hidden" name="adjustmentId" value={adjustmentId} />
        <Input name="note" aria-label="Approval note (optional)" placeholder="Note (optional)" maxLength={1000} />
        <Button type="submit" size="sm" disabled={busy} className={cn("justify-self-start", PRIMARY_ACTION)}>
          {approving ? "Approving…" : "Approve"}
        </Button>
        <Result state={approveState} />
      </form>
      <form action={reject} className="grid gap-1">
        <input type="hidden" name="adjustmentId" value={adjustmentId} />
        <Input name="note" aria-label="Rejection note (required)" placeholder="Why reject? (required)" required maxLength={1000} />
        <Button type="submit" size="sm" variant="outline" disabled={busy} className="justify-self-start">
          {rejecting ? "Rejecting…" : "Reject"}
        </Button>
        <Result state={rejectState} />
      </form>
    </div>
  );
}
