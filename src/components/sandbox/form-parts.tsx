"use client";

import { createContext, useActionState, useContext, useId, useMemo, useState } from "react";
import type { SandboxActionState } from "@/app/actions/sandbox";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Money } from "@/components/owner/money";
import type { SandboxResult } from "@/lib/sandbox/actions";
import { cn } from "@/lib/utils";

/** Plain building blocks for the drawer's forms. Styling is shadcn defaults, to be restyled later. */

export type FormAction = (prev: SandboxActionState, form: FormData) => Promise<SandboxResult>;

/**
 * Inside the drawer only the latest action's result is shown, in one panel pinned to the bottom of
 * the drawer: an older result carries figures that later actions have changed, and a form can
 * disappear once its hold or charge is gone. Starting an action replaces whatever was there.
 */
interface ResultSlot {
  id: string;
  label: string;
  result: SandboxResult | null;
}

interface ResultSlotApi {
  slot: ResultSlot | null;
  start: (id: string, label: string) => void;
  finish: (id: string, result: SandboxResult) => void;
  clear: () => void;
}

const LatestResult = createContext<ResultSlotApi | null>(null);

export function LatestResultProvider({ children }: { children: React.ReactNode }) {
  const [slot, setSlot] = useState<ResultSlot | null>(null);
  const api = useMemo<ResultSlotApi>(
    () => ({
      slot,
      start: (id, label) => setSlot({ id, label, result: null }),
      // Ignore a result if another action has started since.
      finish: (id, result) => setSlot((current) => (current?.id === id ? { ...current, result } : current)),
      clear: () => setSlot(null),
    }),
    [slot],
  );
  return (
    <LatestResult.Provider value={api}>
      {children}
      <LatestResultPanel />
    </LatestResult.Provider>
  );
}

function LatestResultPanel() {
  const api = useContext(LatestResult);
  const slot = api?.slot;
  if (!api || !slot) return null;
  return (
    <div className="sticky bottom-0 z-10 mx-4 mb-4 grid max-h-[50vh] shrink-0 gap-2 overflow-y-auto rounded-lg border bg-background p-3 shadow-lg">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs font-medium">{slot.result ? `Latest result: ${slot.label}` : `${slot.label}: working…`}</p>
        {slot.result ? (
          <Button type="button" variant="ghost" size="xs" onClick={api.clear}>
            Dismiss
          </Button>
        ) : null}
      </div>
      {slot.result ? <ResultNote result={slot.result} /> : null}
    </div>
  );
}

/**
 * One action's link to the drawer's result panel. Outside the drawer (`inPanel` false), the caller
 * shows its own result.
 */
export function useResultSlot(label: string): { inPanel: boolean; start: () => void; finish: (result: SandboxResult) => void } {
  const id = useId();
  const api = useContext(LatestResult);
  return {
    inPanel: api !== null,
    start: () => api?.start(id, label),
    finish: (result) => api?.finish(id, result),
  };
}

export function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: (id: string) => React.ReactNode;
}) {
  const id = useId();
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children(id)}
      {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
    </div>
  );
}

export function TextField(props: {
  label: string;
  name: string;
  hint?: string;
  defaultValue?: string;
  placeholder?: string;
  inputMode?: "decimal" | "numeric" | "text";
  required?: boolean;
  maxLength?: number;
}) {
  const { label, hint, ...input } = props;
  return <Field label={label} hint={hint}>{(id) => <Input id={id} {...input} />}</Field>;
}

export function SelectField({
  label,
  name,
  value,
  onChange,
  options,
  hint,
}: {
  label: string;
  name: string;
  value: string;
  onChange: (value: string) => void;
  options: { value: string; label: string }[];
  hint?: string;
}) {
  return (
    <Field label={label} hint={hint}>
      {(id) => (
        <select
          id={id}
          name={name}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className="h-8 w-full min-w-0 rounded-lg border border-input bg-transparent px-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30"
        >
          {options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      )}
    </Field>
  );
}

/** A form bound to one server action, with its pending state and its last result underneath. */
export function ActionForm({
  action,
  submitLabel,
  pendingLabel = "Working…",
  children,
  variant = "default",
  disabled = false,
}: {
  action: FormAction;
  submitLabel: string;
  pendingLabel?: string;
  children?: React.ReactNode;
  variant?: "default" | "outline" | "secondary";
  disabled?: boolean;
}) {
  const slot = useResultSlot(submitLabel);
  const [state, formAction, pending] = useActionState(async (prev: SandboxActionState, form: FormData) => {
    const result = await action(prev, form);
    slot.finish(result);
    return result;
  }, null);
  return (
    <form action={formAction} onSubmit={slot.start} className="grid gap-3">
      {children}
      <div>
        <Button type="submit" variant={variant} disabled={pending || disabled}>
          {pending ? pendingLabel : submitLabel}
        </Button>
      </div>
      {!slot.inPanel && !pending ? <ResultNote result={state} /> : null}
    </form>
  );
}

export function ResultNote({ result }: { result: SandboxResult | null }) {
  if (!result) return null;
  return (
    <div
      role="status"
      className={cn(
        "grid gap-2 rounded-lg border p-3 text-xs",
        result.ok ? "border-border bg-muted/40" : "border-destructive/40 bg-destructive/5 text-destructive",
      )}
    >
      <p>{result.message}</p>
      {result.sync?.ours ? (
        <p className="text-muted-foreground">
          After sync: ledger <Money cents={result.sync.ours.ledgerCents} />, available{" "}
          <Money cents={result.sync.ours.availableCents} />
          {result.sync.matchesBank === true ? " · matches the bank ✓" : null}
          {result.sync.matchesBank === false
            ? result.sync.faultExplains
              ? " · differs from Increase because of a simulated fault (ops fixes it with Re-sync or an adjustment)"
              : " · still catching up with the bank (it will sync shortly)"
            : null}
        </p>
      ) : null}
      {result.duplicate ? <DuplicateOutcomePanel outcome={result.duplicate} /> : null}
    </div>
  );
}

function DuplicateOutcomePanel({ outcome }: { outcome: NonNullable<SandboxResult["duplicate"]> }) {
  const rows: [string, React.ReactNode, React.ReactNode][] = [
    ["Journals", outcome.journalsBefore, outcome.journalsAfter],
    ["Ledger balance", <Money key="b" cents={outcome.balancesBefore.ledgerCents} />, <Money key="a" cents={outcome.balancesAfter.ledgerCents} />],
    ["Available", <Money key="b" cents={outcome.balancesBefore.availableCents} />, <Money key="a" cents={outcome.balancesAfter.availableCents} />],
    ["Holds", <Money key="b" cents={outcome.balancesBefore.holdsCents} />, <Money key="a" cents={outcome.balancesAfter.holdsCents} />],
  ];
  return (
    <div className="grid gap-2 text-foreground">
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
        <dt className="text-muted-foreground">Event sent</dt>
        <dd className="font-mono break-all">{outcome.eventId}</dd>
        {outcome.mode === "forged" ? (
          <>
            <dt className="text-muted-foreground">Copy of</dt>
            <dd className="font-mono break-all">{outcome.originalEventId}</dd>
          </>
        ) : null}
        <dt className="text-muted-foreground">Points at</dt>
        <dd className="font-mono break-all">{outcome.associatedObjectId}</dd>
        <dt className="text-muted-foreground">Delivery</dt>
        <dd>
          <span className="font-medium">{outcome.deliveryOutcome ?? outcome.outcome ?? "unknown"}</span> · HTTP {outcome.httpStatus} ·
          source {outcome.deliverySource ?? "—"}
        </dd>
      </dl>
      <table className="w-full text-left">
        <thead className="text-muted-foreground">
          <tr>
            <th className="font-normal" />
            <th className="font-normal">Before</th>
            <th className="font-normal">After</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([label, before, after]) => (
            <tr key={label}>
              <td className="text-muted-foreground">{label}</td>
              <td className="tabular-nums">{before}</td>
              <td className="tabular-nums">{after}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
