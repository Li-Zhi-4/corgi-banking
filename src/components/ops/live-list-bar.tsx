"use client";

import { ArrowUp } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { countNewRowsAction } from "@/app/actions/ops-live";
import { LIVE_REFRESH_SECONDS } from "@/components/ops/live-status";
import type { LiveList, NewRows } from "@/lib/ops/new-rows";

function ago(seconds: number): string {
  if (seconds < 5) return "just now";
  if (seconds < 60) return `${seconds}s ago`;
  return `${Math.floor(seconds / 60)} min ago`;
}

/**
 * The live line above an ops list. On page 1 it checks every LIVE_REFRESH_SECONDS (while the tab is
 * visible) for rows that arrived above the top one, and offers "3 new events · Show" instead of
 * moving rows under the reader. On later pages it pauses, since new rows would shift every page.
 */
export function LiveListBar({
  list,
  query,
  topKey,
  page,
  noun,
  newestHref,
}: {
  list: LiveList;
  /** The page's search and filters, so the count matches what Show will draw. */
  query: Record<string, string>;
  topKey: string | null;
  page: number;
  /** Singular and plural, e.g. ["event", "events"]. */
  noun: [string, string];
  newestHref: string;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [fresh, setFresh] = useState<NewRows>({ count: 0, more: false });
  const [checkedAt, setCheckedAt] = useState<number | null>(null);
  const [now, setNow] = useState<number | null>(null);
  const live = page <= 1;
  const queryKey = JSON.stringify(query);

  useEffect(() => {
    // A new draw (Show, a search, a filter) starts from zero.
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reset when the page is redrawn
    setFresh({ count: 0, more: false });
    setCheckedAt(Date.now());
    if (!live) return;
    let stopped = false;
    const check = async () => {
      if (document.visibilityState !== "visible") return;
      try {
        const result = await countNewRowsAction(list, JSON.parse(queryKey) as Record<string, string>, topKey);
        if (!stopped) {
          setFresh(result);
          setCheckedAt(Date.now());
        }
      } catch {
        // A failed check just waits for the next one.
      }
    };
    const timer = setInterval(check, LIVE_REFRESH_SECONDS * 1000);
    const onVisible = () => void check();
    document.addEventListener("visibilitychange", onVisible);
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      stopped = true;
      clearInterval(timer);
      clearInterval(tick);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [list, queryKey, topKey, live]);

  const seconds = now === null || checkedAt === null ? 0 : Math.max(0, Math.round((now - checkedAt) / 1000));
  const show = () =>
    startTransition(() => {
      router.refresh();
    });
  const label = `${fresh.more ? `${fresh.count}+` : fresh.count} new ${fresh.count === 1 && !fresh.more ? noun[0] : noun[1]}`;

  return (
    <div className="grid gap-2">
      {live ? (
        <div className="flex items-center gap-2 text-sm" role="status" aria-live="polite">
          <span className="relative flex size-2">
            <span className="absolute inline-flex size-full animate-ping rounded-full bg-[#17b26a] opacity-60" />
            <span className="relative inline-flex size-2 rounded-full bg-[#17b26a]" />
          </span>
          <span className="font-medium">Live</span>
          <span className="text-muted-foreground" title={`Checks for new ${noun[1]} every ${LIVE_REFRESH_SECONDS} seconds while this tab is open`}>
            · {pending ? "updating…" : `checked ${ago(seconds)}`}
          </span>
        </div>
      ) : (
        <div className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
          <span className="inline-flex size-2 rounded-full bg-[#c4c7cc]" aria-hidden />
          <span>Paused on page {page}, so rows don&apos;t shift while you read.</span>
          <Link href={newestHref} className="underline underline-offset-2">
            Go to newest
          </Link>
        </div>
      )}
      {live && fresh.count > 0 ? (
        <button
          type="button"
          onClick={show}
          disabled={pending}
          className="flex items-center justify-center gap-2 rounded-lg border border-[#fed7aa] bg-[#fff7ed] px-3 py-2 text-sm font-medium text-[#9a3412] hover:bg-[#ffedd5] disabled:opacity-60"
        >
          <ArrowUp className="size-4" aria-hidden />
          {label} · Show
        </button>
      ) : null}
    </div>
  );
}
