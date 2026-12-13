"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { syncAction } from "@/app/actions/sandbox";
import { Button } from "@/components/ui/button";
import type { SandboxResult } from "@/lib/sandbox/actions";
import { useResultSlot } from "./form-parts";

/** "Sync from Increase": one run of the events poller, then the page refreshes. */
export function SyncButton({ size = "default" }: { size?: "default" | "sm" }) {
  const [pending, startTransition] = useTransition();
  const [result, setResult] = useState<SandboxResult | null>(null);
  const slot = useResultSlot("Sync from Increase");
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        variant="outline"
        size={size}
        disabled={pending}
        onClick={() => {
          slot.start();
          startTransition(async () => {
            const synced = await syncAction();
            slot.finish(synced);
            setResult(synced);
          });
        }}
      >
        {pending ? "Syncing…" : "Sync from Increase"}
      </Button>
      {result && !slot.inPanel && !pending ? <span className="text-xs text-muted-foreground">{result.message}</span> : null}
    </div>
  );
}

/**
 * While something is still pending (an inbound ACH waiting for Increase to accept it, or our figures
 * not yet matching the bank's), sync every few seconds, for at most ten minutes. Sandbox accepts an
 * inbound ACH about 40 s after its resolve_at, and no webhook reaches a local server.
 */
export function AutoSync({ active, everyMs = 5000 }: { active: boolean; everyMs?: number }) {
  const [, startTransition] = useTransition();
  const startedAt = useRef<number | null>(null);
  useEffect(() => {
    if (!active) {
      startedAt.current = null;
      return;
    }
    startedAt.current ??= Date.now();
    const timer = setInterval(() => {
      if (startedAt.current !== null && Date.now() - startedAt.current > 10 * 60_000) return;
      startTransition(async () => {
        await syncAction();
      });
    }, everyMs);
    return () => clearInterval(timer);
  }, [active, everyMs]);
  return null;
}
