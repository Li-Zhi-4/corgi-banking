import { cn } from "@/lib/utils";
import { formatCents } from "@/lib/money";

/**
 * Every amount on screen goes through here: integer cents formatted by `formatCents`, with a
 * typographic minus. `signed` adds a + to money coming in.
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
  return <span className={cn("tabular-nums whitespace-nowrap", className)}>{text}</span>;
}
