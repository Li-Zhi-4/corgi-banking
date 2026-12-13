"use client";

import { useActionState } from "react";
import { ResultNote } from "@/components/sandbox/form-parts";
import { Button } from "@/components/ui/button";
import {
  type OpsEventActionState,
  replayEventAction,
  retryAllFailedAction,
  retryEventAction,
  syncEventsAction,
} from "@/app/actions/ops-events";

/** The event log's buttons: each a small form posting to its server action, with the result under it. */

function Result({ state }: { state: OpsEventActionState }) {
  if (!state) return null;
  return (
    <div className="grid gap-1">
      <ResultNote result={state} />
      {state.before && state.after ? (
        <p className="text-xs text-muted-foreground">
          This event: {state.before.status ?? "—"} → {state.after.status ?? "—"} · journals {state.before.journals} →{" "}
          {state.after.journals}
        </p>
      ) : null}
    </div>
  );
}

export function SyncButton() {
  const [state, action, pending] = useActionState(syncEventsAction, null);
  return (
    <form action={action} className="grid gap-2">
      <Button type="submit" variant="outline" size="sm" disabled={pending}>
        {pending ? "Syncing…" : "Sync from Increase"}
      </Button>
      <Result state={state} />
    </form>
  );
}

export function RetryAllFailedButton({ failedCount }: { failedCount: number }) {
  const [state, action, pending] = useActionState(retryAllFailedAction, null);
  return (
    <form action={action} className="grid gap-2">
      <Button type="submit" variant="outline" size="sm" disabled={pending || failedCount === 0}>
        {pending ? "Retrying…" : `Retry all failed (${failedCount})`}
      </Button>
      <Result state={state} />
    </form>
  );
}

export function EventActions({ eventId, canRetry }: { eventId: string; canRetry: boolean }) {
  const [replayState, replay, replaying] = useActionState(replayEventAction, null);
  const [retryState, retry, retrying] = useActionState(retryEventAction, null);
  const pending = replaying || retrying;
  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap gap-2">
        <form action={replay}>
          <input type="hidden" name="eventId" value={eventId} />
          <Button type="submit" variant="outline" size="sm" disabled={pending}>
            {replaying ? "Replaying…" : "Replay (same event ID)"}
          </Button>
        </form>
        {canRetry ? (
          <form action={retry}>
            <input type="hidden" name="eventId" value={eventId} />
            <Button type="submit" size="sm" disabled={pending}>
              {retrying ? "Retrying…" : "Retry"}
            </Button>
          </form>
        ) : null}
      </div>
      <Result state={retryState ?? replayState} />
    </div>
  );
}
