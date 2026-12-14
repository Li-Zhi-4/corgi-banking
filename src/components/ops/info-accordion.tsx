import { ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * A collapsible panel drawn like the ops tables: a light #eceff2 border, a header row with the title
 * on the left and a one-glance result on the right, and the table inside once opened. A native
 * <details>, so it works without JavaScript and server pages can open one with `open`.
 */
export function InfoAccordion({
  id,
  title,
  description,
  result,
  open,
  children,
}: {
  id?: string;
  title: React.ReactNode;
  description?: React.ReactNode;
  /** Shown on the right of the header: a pill or an amount. */
  result?: React.ReactNode;
  open?: boolean;
  children: React.ReactNode;
}) {
  return (
    <details id={id} open={open} className="group scroll-mt-24 overflow-hidden rounded-xl border border-[#eceff2] bg-white">
      <summary className="flex cursor-pointer list-none items-center gap-3 px-4 py-3 select-none hover:bg-[#f7f8f9] [&::-webkit-details-marker]:hidden">
        <ChevronRight className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-90" aria-hidden />
        <div className="min-w-0 flex-1">
          <div className="text-sm font-medium">{title}</div>
          {description ? <div className="text-xs text-muted-foreground">{description}</div> : null}
        </div>
        {result ? <div className="shrink-0 text-sm tabular-nums">{result}</div> : null}
      </summary>
      <div className={cn("border-t border-[#eceff2] px-2 pb-1")}>{children}</div>
    </details>
  );
}
