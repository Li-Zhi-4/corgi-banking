import { cn } from "@/lib/utils";
import { formatCents } from "@/lib/money";

/**
 * Every amount on screen goes through here: integer cents formatted by `formatCents`, with a
 * typographic minus. `signed` adds a + to money coming in. Inside a table cell, amounts use the
 * mono font (globals.css, `td [data-money]`) so the column's digits line up.
 */
export function Money({
  cents,
  signed = false,
  className,
}: {
  cents: number;
  signed?: boolean;
  className?: string;
}) {
  const text = signed && cents > 0 ? `+${formatCents(cents)}` : formatCents(cents);
  return (
    <span data-money="" className={cn("tabular-nums whitespace-nowrap", className)}>
      {text}
    </span>
  );
}
