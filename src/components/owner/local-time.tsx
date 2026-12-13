"use client";

import { useSyncExternalStore } from "react";

/**
 * Times are stored in UTC and shown in the browser's own time zone (PLAN E9). The server renders
 * UTC; once the page is running in the browser it switches to local time.
 */
const subscribe = () => () => {};

export function LocalTime({ iso, withSeconds = false, dateOnly = false }: { iso: string | null; withSeconds?: boolean; dateOnly?: boolean }) {
  const inBrowser = useSyncExternalStore(subscribe, () => true, () => false);
  if (!iso) return <span className="text-muted-foreground">—</span>;
  const date = new Date(iso);
  const options: Intl.DateTimeFormatOptions = dateOnly
    ? { year: "numeric", month: "short", day: "numeric" }
    : { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", ...(withSeconds ? { second: "2-digit" } : {}) };
  const text = inBrowser
    ? date.toLocaleString(undefined, options)
    : `${date.toLocaleString("en-US", { ...options, timeZone: "UTC" })} UTC`;
  return (
    <time dateTime={iso} title={iso} className="whitespace-nowrap">
      {text}
    </time>
  );
}
