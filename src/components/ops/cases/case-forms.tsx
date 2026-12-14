"use client";

import { useActionState, useState } from "react";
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
  const [direction, setDirection] = useState<"reduce" | "increase">(suggestion?.direction ?? "reduce");
  const [amount, setAmount] = useState(suggestion?.amount ?? "");
  // Warn (don't block) when the correction isn't the gap the case found: the reviewer would only send it back.
  const entered = Number(amount);
  const offGap =
    suggestion !== null && amount.trim() !== "" && Number.isFinite(entered) && (direction !== suggestion.direction || Math.round(entered * 100) !== Math.round(Number(suggestion.amount) * 100));
  return (
    <form action={formAction} className="grid gap-3">
      <input type="hidden" name="discrepancyId" value={discrepancyId} />
      <input type="hidden" name="ledgerAccountCode" value={ledgerAccountCode} />
      <div className="grid gap-1">
        <Label htmlFor="adj-direction">Direction</Label>
        <select
          id="adj-direction"
          name="direction"
          value={direction}
          onChange={(e) => setDirection(e.target.value as "reduce" | "increase")}
          className={selectClass}
        >
          <option value="reduce">Reduce the customer&apos;s balance</option>
          <option value="increase">Increase the customer&apos;s balance</option>
        </select>
      </div>
      <div className="grid gap-1">
        <Label htmlFor="adj-amount">Amount (USD)</Label>
        <Input id="adj-amount" name="amount" inputMode="decimal" required placeholder="9.00" value={amount} onChange={(e) => setAmount(e.target.value)} />
        {offGap ? (
          <p className="text-xs text-[#b42318]">
            The gap on this case is to {suggestion.direction} the balance by ${suggestion.amount}. This amount won&apos;t make our books match Increase.
          </p>
        ) : null}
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

/**
 * One decision on a proposed correction: Approve or Reject, and one note explaining why (required to
 * reject). Each choice goes to its own server action, which re-checks that the decider isn't the proposer.
 */
export function DecideAdjustment({ adjustmentId, fixes = null }: { adjustmentId: string; fixes?: boolean | null }) {
  // A correction that would leave our books off Increase gets no default: the reviewer has to choose.
  const [decision, setDecision] = useState<"approve" | "reject" | null>(fixes === false ? null : "approve");
  const [state, formAction, pending] = useCaseAction(async (prev, form) =>
    form.get("decision") === "reject" ? rejectAdjustmentAction(prev, form) : approveAdjustmentAction(prev, form),
  );
  const reject = decision === "reject";
  return (
    <form action={formAction} className="grid gap-3">
      <input type="hidden" name="adjustmentId" value={adjustmentId} />
      <fieldset className="grid gap-2">
        <legend className="sr-only">Decision</legend>
        {(
          [
            { value: "approve", label: "Approve", hint: "Post the correction and close the case." },
            { value: "reject", label: "Reject", hint: "Don't post it. The case stays open." },
          ] as const
        ).map((option) => (
          <label
            key={option.value}
            className={cn(
              "flex cursor-pointer items-start gap-2 rounded-lg border px-3 py-2 text-sm",
              decision === option.value ? "border-[#cc4a00] bg-[#fff7ed]" : "border-[#e4e4e7]",
            )}
          >
            <input
              type="radio"
              name="decision"
              value={option.value}
              checked={decision === option.value}
              onChange={() => setDecision(option.value)}
              className="mt-0.5 accent-[#cc4a00]"
            />
            <span className="grid">
              <span className="font-medium">{option.label}</span>
              <span className="text-xs text-muted-foreground">{option.hint}</span>
            </span>
          </label>
        ))}
      </fieldset>
      <div className="grid gap-1">
        <Label htmlFor="decision-note">{reject ? "Why (required)" : "Why (optional)"}</Label>
        <textarea
          id="decision-note"
          name="note"
          required={reject}
          maxLength={1000}
          className={textareaClass}
          placeholder={reject ? "What's wrong with this correction?" : "e.g. Checked Increase: it settled −$20.00."}
        />
      </div>
      <Button
        type="submit"
        disabled={pending || decision === null}
        variant={reject || decision === null ? "outline" : "default"}
        className={cn("justify-self-start", decision === "approve" && PRIMARY_ACTION)}
      >
        {decision === null ? "Choose Approve or Reject" : pending ? (reject ? "Rejecting…" : "Approving…") : reject ? "Reject correction" : "Approve correction"}
      </Button>
      <Result state={state} />
    </form>
  );
}
