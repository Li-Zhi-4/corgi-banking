"use client";

import { useActionState, useId } from "react";
import { runReconciliationAction } from "@/app/actions/recon";
import { PRIMARY_ACTION } from "@/components/ops/page-header";
import { Button } from "@/components/ui/button";

/**
 * Run now, with the cutoff choice. The default waits out the 2-minute grace period; "now" is the
 * demo shortcut (D-2), so something done a moment ago is judged instead of shown as timing.
 */
/** `customer`: the sidebar's choice, a business account ID or "all" (one run per customer). */
export function RunNowForm({ customer }: { customer: string }) {
  const [state, action, pending] = useActionState(runReconciliationAction, null);
  const name = useId();
  return (
    <form action={action} className="grid gap-3">
      <input type="hidden" name="customer" value={customer} />
      <fieldset className="grid gap-2 text-sm" disabled={pending}>
        <legend className="mb-1 font-medium">Cutoff</legend>
        <label className="flex items-start gap-2">
          <input type="radio" name="cutoff" value="default" defaultChecked className="mt-1 accent-[#cc4a00]" aria-describedby={`${name}-default`} />
          <span>
            Now − 2 min <span className="text-muted-foreground">(default)</span>
            <span id={`${name}-default`} className="block text-xs text-muted-foreground">
              Anything from the last 2 minutes is shown as timing, not judged.
            </span>
          </span>
        </label>
        <label className="flex items-start gap-2">
          <input type="radio" name="cutoff" value="now" className="mt-1 accent-[#cc4a00]" aria-describedby={`${name}-now`} />
          <span>
            Cutoff: now (demo)
            <span id={`${name}-now`} className="block text-xs text-muted-foreground">
              A demo shortcut: judges everything up to this moment. Events still being processed are still timing.
            </span>
          </span>
        </label>
      </fieldset>
      <div className="flex items-center gap-3">
        <Button type="submit" disabled={pending} className={PRIMARY_ACTION}>
          {pending ? "Running…" : "Run now"}
        </Button>
        {state && !state.ok ? (
          <p role="alert" className="text-sm text-destructive">
            {state.message}
          </p>
        ) : null}
      </div>
    </form>
  );
}
