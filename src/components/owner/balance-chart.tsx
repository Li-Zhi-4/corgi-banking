"use client";

import { useId, useState, useSyncExternalStore } from "react";
import type { BalancePoint } from "@/lib/ledger/series";
import { formatCents } from "@/lib/money";

const W = 600;
const H = 180;
const TOP = 12;
const subscribe = () => () => {};

const DAY = 24 * 3600_000;

export type ChartRange = "today" | "7d" | "30d" | "365d";

const RANGES: { id: ChartRange; label: string; title: string }[] = [
  { id: "today", label: "Today", title: "Since midnight today" },
  { id: "7d", label: "7D", title: "Last 7 days" },
  { id: "30d", label: "30D", title: "Last 30 days" },
  { id: "365d", label: "1Y", title: "Last 365 days" },
];

/** Where a range starts. "Today" is the browser's own midnight, so it waits for the browser. */
function rangeStart(range: ChartRange, end: number, inBrowser: boolean): number {
  if (range === "today") {
    if (!inBrowser) return end - DAY;
    const midnight = new Date(end);
    midnight.setHours(0, 0, 0, 0);
    return midnight.getTime();
  }
  return end - { "7d": 7, "30d": 30, "365d": 365 }[range] * DAY;
}

/**
 * The ledger balance over time, as steps: a balance changes all at once when money posts, so the
 * line is flat between changes and jumps at each one (a smooth curve would show balances that never
 * existed). Pick a range (today, 7 days, 30 days, a year); hover to read the balance at any moment.
 * Before the account's first posting the balance is $0. Drawn as plain SVG, no chart library.
 */
export function BalanceChart({ points, endAt }: { points: BalancePoint[]; endAt: string }) {
  const gradientId = useId();
  const inBrowser = useSyncExternalStore(subscribe, () => true, () => false);
  const [hover, setHover] = useState<number | null>(null);
  const [range, setRange] = useState<ChartRange>("today");

  const t1 = new Date(endAt).getTime();
  const t0 = Math.min(rangeStart(range, t1, inBrowser), t1 - 60_000);

  const balanceAt = (t: number) => {
    let v = 0;
    for (const p of points) if (new Date(p.at).getTime() <= t) v = p.balanceCents;
    return v;
  };

  const startBalance = balanceAt(t0);
  const inRange = points.filter((p) => {
    const t = new Date(p.at).getTime();
    return t > t0 && t <= t1;
  });
  const values = [0, startBalance, ...inRange.map((p) => p.balanceCents)];
  const minV = Math.min(...values);
  const maxV = Math.max(...values);
  const span = maxV - minV || 100;
  const lo = minV;
  const hi = maxV + span * 0.15;

  const x = (t: number) => ((t - t0) / (t1 - t0)) * W;
  const y = (v: number) => TOP + (1 - (v - lo) / (hi - lo)) * (H - TOP);

  let line = `M0 ${y(startBalance).toFixed(2)}`;
  for (const p of inRange) line += ` H${x(new Date(p.at).getTime()).toFixed(2)} V${y(p.balanceCents).toFixed(2)}`;
  line += ` H${W}`;
  const area = `${line} V${H} H0 Z`;

  const ticks = Array.from({ length: 5 }, (_, i) => t0 + ((t1 - t0) * i) / 4);
  const tickFormat: Intl.DateTimeFormatOptions =
    range === "today" ? { hour: "numeric", minute: "2-digit" } : range === "365d" ? { month: "short", year: "numeric" } : { month: "short", day: "numeric" };
  const label = (t: number) => (inBrowser ? new Date(t).toLocaleString(undefined, tickFormat) : "");
  const rangeTitle = RANGES.find((r) => r.id === range)?.title ?? "";

  const hoverT = hover === null ? null : t0 + hover * (t1 - t0);

  return (
    <div className="grid gap-1.5">
      <div className="flex items-center justify-between gap-3">
        <span className="text-xs text-muted-foreground">{rangeTitle}</span>
        <div role="group" aria-label="Time range" className="inline-flex rounded-full bg-[#f0f1f3] p-0.5">
          {RANGES.map((r) => (
            <button
              key={r.id}
              type="button"
              title={r.title}
              aria-pressed={range === r.id}
              onClick={() => {
                setRange(r.id);
                setHover(null);
              }}
              className={
                range === r.id
                  ? "h-7 rounded-full bg-white px-3 text-xs font-medium text-[#191919] shadow-sm"
                  : "h-7 rounded-full px-3 text-xs font-medium text-[#4e4e4e] hover:text-[#191919]"
              }
            >
              {r.label}
            </button>
          ))}
        </div>
      </div>
      <div
        className="relative h-[180px] cursor-crosshair"
        onMouseMove={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setHover(Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)));
        }}
        onMouseLeave={() => setHover(null)}
      >
        <svg
          role="img"
          aria-label={`Ledger balance, ${rangeTitle.toLowerCase()}: from ${formatCents(startBalance)} to ${formatCents(balanceAt(t1))} now, changing ${inRange.length} times.`}
          viewBox={`0 0 ${W} ${H}`}
          preserveAspectRatio="none"
          className="block size-full"
        >
          <defs>
            <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#ff5c00" stopOpacity="0.14" />
              <stop offset="100%" stopColor="#ff5c00" stopOpacity="0.01" />
            </linearGradient>
          </defs>
          <line x1="0" y1={y(0)} x2={W} y2={y(0)} stroke="#e6e8eb" strokeWidth="1" vectorEffect="non-scaling-stroke" />
          <path d={area} fill={`url(#${gradientId})`} />
          <path d={line} fill="none" stroke="#ff5c00" strokeWidth="2" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
          {hover !== null ? (
            <line x1={hover * W} y1="0" x2={hover * W} y2={H} stroke="#9ca0a6" strokeWidth="1" strokeDasharray="3 3" vectorEffect="non-scaling-stroke" />
          ) : null}
        </svg>
        {hoverT !== null ? (
          <div
            className="pointer-events-none absolute top-0 -translate-x-1/2 whitespace-nowrap rounded-lg bg-[#191919] px-2.5 py-1.5 text-xs text-white shadow-md"
            style={{ left: `${Math.min(88, Math.max(12, (hover ?? 0) * 100))}%` }}
          >
            <div className="font-medium tabular-nums">{formatCents(balanceAt(hoverT))}</div>
            <div className="text-white/70">{inBrowser ? new Date(hoverT).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : null}</div>
          </div>
        ) : null}
      </div>
      <div className="flex justify-between text-[11px] text-muted-foreground tabular-nums" aria-hidden>
        {ticks.map((t, i) => (
          <span key={i}>{i === ticks.length - 1 ? "Now" : label(t)}</span>
        ))}
      </div>
    </div>
  );
}
