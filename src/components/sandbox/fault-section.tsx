"use client";

import Link from "next/link";
import { useCallback, useEffect, useState, useTransition } from "react";
import {
  armSettlementOffsetAction,
  disarmFaultsAction,
  faultStateAction,
  fundWithLostWebhooksAction,
} from "@/app/actions/faults";
import type { SandboxActionState } from "@/app/actions/sandbox";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { FaultState } from "@/lib/faults/state";
import { centsToInputValue, formatCents } from "@/lib/money";
import type { SandboxResult } from "@/lib/sandbox/actions";
import { ActionForm, type FormAction, TextField, useResultSlot } from "./form-parts";

/**
 * The drawer's ops-only "Fault injection" section (PLAN §A, D-1): two simulated faults that give
 * reconciliation something real to find. Lost webhooks leave a *missing* item (fixed by Re-sync);
 * the settlement offset leaves a *mismatched* one (fixed only by an adjustment). Nothing here is a
 * real failure: every label says it's simulated.
 */

const LOST_DEFAULT_CENTS = 20000;
const LOST_DEFAULT_SENDER = "LOST WEBHOOK CO";
const OFFSET_DEFAULT_CENTS = 900;

export function FaultSection() {
  const [state, setState] = useState<FaultState | null>(null);
  const [, startTransition] = useTransition();
  const reload = useCallback(() => {
    startTransition(async () => setState(await faultStateAction()));
  }, []);
  useEffect(reload, [reload]);

  // Every action here refreshes the state shown below once it's done.
  const andReload = (action: FormAction): FormAction => async (prev: SandboxActionState, form: FormData) => {
    const result = await action(prev, form);
    reload();
    return result;
  };

  return (
    <section className="grid gap-3">
      <div className="grid gap-1">
        <h3 className="flex items-center gap-2 text-sm font-medium">
          Fault injection (ops only) <Badge variant="destructive">Simulated fault</Badge>
        </h3>
        <p className="text-xs text-muted-foreground">
          Simulated faults for the reconciliation demo. They make our ledger disagree with Increase on purpose, so
          reconciliation has a missing item and a mismatched one to find.
        </p>
      </div>

      <div className="grid gap-2 rounded-lg border p-3">
        <h4 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">Lost webhooks (simulated)</h4>
        <p className="text-xs text-muted-foreground">
          Sends an inbound ACH credit and loses every webhook of that transfer: push, poller and replay all record it as
          dropped_by_demo and apply nothing. Increase has the money; our ledger doesn&apos;t, until ops re-syncs it.
        </p>
        <ActionForm action={andReload(fundWithLostWebhooksAction)} submitLabel="Fund with its webhooks lost" pendingLabel="Sending, then losing its webhooks…">
          <div className="grid grid-cols-2 gap-3">
            <TextField label="Amount ($)" name="amount" defaultValue={centsToInputValue(LOST_DEFAULT_CENTS)} inputMode="decimal" required />
            <TextField label="Sender" name="sender" defaultValue={LOST_DEFAULT_SENDER} maxLength={16} required />
          </div>
        </ActionForm>
      </div>

      <div className="grid gap-2 rounded-lg border p-3">
        <h4 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">Settlement posted off (simulated)</h4>
        <p className="text-xs text-muted-foreground">
          The next card settlement we post is off by this much, and its journal is flagged fault_injected. Re-sync
          can&apos;t fix it (that money movement is already posted): it takes an ops adjustment.
        </p>
        {state?.settlementOffsetCents ? (
          <p className="text-xs font-medium">
            Armed: {formatCents(state.settlementOffsetCents)} off. Now Authorize and Settle in Merchant above.
          </p>
        ) : null}
        <ActionForm action={andReload(armSettlementOffsetAction)} submitLabel="Post the next card settlement off" pendingLabel="Arming…" variant="outline">
          <TextField label="Off by ($)" name="amount" defaultValue={centsToInputValue(OFFSET_DEFAULT_CENTS)} inputMode="decimal" required />
        </ActionForm>
      </div>

      <FaultStatus state={state} onDisarmed={reload} />
    </section>
  );
}

function FaultStatus({ state, onDisarmed }: { state: FaultState | null; onDisarmed: () => void }) {
  const slot = useResultSlot("Disarm faults");
  const [pending, startTransition] = useTransition();
  const [result, setResult] = useState<SandboxResult | null>(null);
  if (!state) return <p className="text-xs text-muted-foreground">Loading fault state…</p>;
  const armed = state.dropNext !== null || state.settlementOffsetCents !== null;
  return (
    <div className="grid gap-2 rounded-lg border p-3 text-xs">
      <h4 className="font-medium tracking-wide text-muted-foreground uppercase">Current state</h4>
      <ul className="grid gap-1">
        <li>
          Lose the next inbound ACH credit&apos;s webhooks:{" "}
          {state.dropNext ? <Badge variant="destructive">Armed</Badge> : <Badge variant="outline">Off</Badge>}
        </li>
        <li>
          Next card settlement off:{" "}
          {state.settlementOffsetCents ? (
            <Badge variant="destructive">Armed · {formatCents(state.settlementOffsetCents)}</Badge>
          ) : (
            <Badge variant="outline">Off</Badge>
          )}
        </li>
      </ul>
      {state.droppedUnits.length > 0 ? (
        <div className="grid gap-1">
          <p>Transfers whose webhooks are lost (no ledger entry until re-synced):</p>
          <ul className="grid gap-1">
            {state.droppedUnits.map((id) => (
              <li key={id} className="flex flex-wrap items-center gap-2">
                <code className="font-mono break-all">{id}</code>
                <Link href="/ops/discrepancies" className="underline underline-offset-2">
                  Re-sync from its discrepancy
                </Link>
              </li>
            ))}
          </ul>
          <p className="text-muted-foreground">Run reconciliation first: it opens a missing-in-ledger discrepancy for each.</p>
        </div>
      ) : (
        <p className="text-muted-foreground">No transfers have lost webhooks.</p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={!armed || pending}
          onClick={() => {
            slot.start();
            startTransition(async () => {
              const disarmed = await disarmFaultsAction();
              slot.finish(disarmed);
              setResult(disarmed);
              onDisarmed();
            });
          }}
        >
          {pending ? "Disarming…" : "Disarm"}
        </Button>
        {result && !slot.inPanel && !pending ? <span className="text-muted-foreground">{result.message}</span> : null}
      </div>
    </div>
  );
}
