"use client";

import { Tooltip } from "@base-ui/react/tooltip";
import { Info } from "lucide-react";
import { useActionState } from "react";
import { runReconciliationAction } from "@/app/actions/recon";
import { PRIMARY_ACTION } from "@/components/ops/page-header";
import { Button } from "@/components/ui/button";

/**
 * Run now, as one line for the page header: "Check up to [2 minutes ago ▾] ⓘ [Run now]". The default
 * waits out the 2-minute grace period; "now" is the demo shortcut (D-2), so something done a moment
 * ago is judged instead of shown as too recent.
 */
/** `customer`: the sidebar's choice, a business account ID or "all" (one run per customer). */
export function RunNowForm({ customer, scopeLabel }: { customer: string; scopeLabel: string }) {
  const [state, action, pending] = useActionState(runReconciliationAction, null);
  return (
    <form action={action} className="grid justify-items-end gap-1">
      <input type="hidden" name="customer" value={customer} />
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <label htmlFor="recon-cutoff" className="text-muted-foreground">
          Check up to
        </label>
        <select
          id="recon-cutoff"
          name="cutoff"
          defaultValue="default"
          disabled={pending}
          className="h-8 rounded-lg border border-input bg-white px-2 text-sm"
        >
          <option value="default">2 minutes ago (recommended)</option>
          <option value="now">Right now (demo)</option>
        </select>
        <Tooltip.Provider delay={100}>
          <Tooltip.Root>
            <Tooltip.Trigger type="button" aria-label="About these options" className="rounded-full text-muted-foreground hover:text-foreground">
              <Info className="size-4" aria-hidden />
            </Tooltip.Trigger>
            <Tooltip.Portal>
              <Tooltip.Positioner sideOffset={6} side="bottom" align="end" className="z-50">
                <Tooltip.Popup className="w-72 rounded-lg bg-[#191919] px-3 py-2.5 text-xs leading-relaxed text-white shadow-lg">
                  <dl className="grid gap-1.5">
                    <div>
                      <dt className="font-medium">2 minutes ago</dt>
                      <dd className="text-white/80">Leaves out the last 2 minutes, since their webhooks may still be on the way.</dd>
                    </div>
                    <div>
                      <dt className="font-medium">Right now</dt>
                      <dd className="text-white/80">Judges what you did a moment ago. Anything still being processed shows as too recent to judge.</dd>
                    </div>
                  </dl>
                  <p className="mt-2 text-white/60">Checks {scopeLabel}. It only reads: it never changes our books.</p>
                </Tooltip.Popup>
              </Tooltip.Positioner>
            </Tooltip.Portal>
          </Tooltip.Root>
        </Tooltip.Provider>
        <Button type="submit" disabled={pending} className={PRIMARY_ACTION}>
          {pending ? "Running…" : "Run now"}
        </Button>
      </div>
      {state && !state.ok ? (
        <p role="alert" className="text-sm text-destructive">
          {state.message}
        </p>
      ) : null}
    </form>
  );
}
