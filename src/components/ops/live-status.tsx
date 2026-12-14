"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";

/** How often a live page reloads its data. */
export const LIVE_REFRESH_SECONDS = 15;

function ago(seconds: number): string {
  if (seconds < 5) return "just now";
  if (seconds < 60) return `${seconds}s ago`;
  return `${Math.floor(seconds / 60)} min ago`;
}

/**
 * "● Live · updated 5s ago": re-renders the server page every LIVE_REFRESH_SECONDS while the tab is
 * visible, so the figures follow what the owner and the bank do. `renderedAt` is when the server
 * built the page; each refresh brings a new one.
 */
export function LiveStatus({ renderedAt }: { renderedAt: string }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [now, setNow] = useState<number | null>(null);

  useEffect(() => {
    const tick = setInterval(() => setNow(Date.now()), 1000);
    const refresh = setInterval(() => {
      if (document.visibilityState === "visible") startTransition(() => router.refresh());
    }, LIVE_REFRESH_SECONDS * 1000);
    const onVisible = () => {
      if (document.visibilityState === "visible") startTransition(() => router.refresh());
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(tick);
      clearInterval(refresh);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [router]);

  const seconds = now === null ? 0 : Math.max(0, Math.round((now - Date.parse(renderedAt)) / 1000));
  return (
    <div className="flex items-center gap-2 text-sm" role="status" aria-live="polite">
      <span className="relative flex size-2">
        <span className="absolute inline-flex size-full animate-ping rounded-full bg-[#17b26a] opacity-60" />
        <span className="relative inline-flex size-2 rounded-full bg-[#17b26a]" />
      </span>
      <span className="font-medium">Live</span>
      <span className="text-muted-foreground" title={`Refreshes every ${LIVE_REFRESH_SECONDS} seconds while this tab is open`}>
        · {pending ? "updating…" : `updated ${ago(seconds)}`}
      </span>
    </div>
  );
}
