import { ArrowUpRight, Info } from "lucide-react";
import Link from "next/link";
import type { Figure } from "@/lib/ledger/breakdown";
import { FIGURE_INFO } from "./figures";
import { Money } from "./money";

/**
 * One Overview figure: label and amount. The one-line explanation sits in a tooltip on the (i), and
 * a small arrow in the corner opens its breakdown ("How was this calculated?").
 */
/** `href`: where the corner arrow goes; the owner's explain page unless given. */
export function FigureCard({ figure, cents, href }: { figure: Figure; cents: number; href?: string }) {
  const info = FIGURE_INFO[figure];
  const tipId = `figure-tip-${figure}`;
  return (
    <div className="relative grid gap-3 rounded-xl border border-[#eceff2] bg-white p-4">
      <div className="flex items-center gap-1.5 pr-8 text-sm text-muted-foreground">
        {info.label}
        <span className="group relative inline-flex">
          <button
            type="button"
            aria-label={`What is ${info.label.toLowerCase()}?`}
            aria-describedby={tipId}
            className="flex size-5 items-center justify-center rounded-full text-[#9ca0a6] hover:text-[#30313d] focus-visible:text-[#30313d] focus-visible:outline-2 focus-visible:outline-[#cc4a00]"
          >
            <Info className="size-3.5" aria-hidden />
          </button>
          <span
            id={tipId}
            role="tooltip"
            className="pointer-events-none invisible absolute left-1/2 top-full z-30 mt-1.5 w-56 -translate-x-1/2 rounded-lg bg-[#191919] px-3 py-2 text-xs leading-snug text-white opacity-0 shadow-md transition-opacity group-hover:visible group-hover:opacity-100 group-focus-within:visible group-focus-within:opacity-100"
          >
            {info.explanation}
          </span>
        </span>
      </div>
      <div className="text-2xl font-medium tabular-nums">
        <Money cents={cents} />
      </div>
      <Link
        href={href ?? `/app/explain/${figure}`}
        aria-label={`How was ${info.label.toLowerCase()} calculated?`}
        title="How was this calculated?"
        className="absolute right-3 top-3 flex size-7 items-center justify-center rounded-md text-[#9ca0a6] hover:bg-[#f2f3f5] hover:text-[#30313d]"
      >
        <ArrowUpRight className="size-4" aria-hidden />
      </Link>
    </div>
  );
}
