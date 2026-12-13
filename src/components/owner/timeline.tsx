import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * How a step's dot looks (Claude Design canvas, the sheet's "What happened"):
 *  - latest:   filled Corgi orange, the most recent thing that happened
 *  - done:     white with a grey ring, earlier steps
 *  - upcoming: white with an orange ring, still to come
 *  - failed:   filled red
 *  - fallback: a dashed orange ring, what happens only if nothing else does (a hold's expiry)
 */
export type DotState = "latest" | "done" | "upcoming" | "failed" | "fallback";

const DOT: Record<DotState, string> = {
  latest: "border-[#cc4a00] bg-[#cc4a00]",
  done: "border-[#9ca0a6] bg-white",
  upcoming: "border-[#cc4a00] bg-white",
  failed: "border-[#b91c1c] bg-[#b91c1c]",
  fallback: "border-dashed border-[#cc4a00] bg-white",
};

/** A vertical timeline: dots joined by a thin grey line. */
export function Timeline({ children }: { children: ReactNode }) {
  return <ol className="flex flex-col">{children}</ol>;
}

export function TimelineItem({
  state,
  title,
  at,
  last = false,
  children,
}: {
  state: DotState;
  title: ReactNode;
  /** Shown on the right of the title: a time, already formatted. */
  at?: ReactNode;
  /** The last step has no line below its dot. */
  last?: boolean;
  children?: ReactNode;
}) {
  return (
    <li className="flex gap-3">
      <div aria-hidden className="flex w-3 shrink-0 flex-col items-center">
        <span className={cn("mt-[5px] size-2.5 shrink-0 rounded-full border-2", DOT[state])} />
        {last ? null : <span className="mt-1 w-px flex-1 bg-[#e3e5e8]" />}
      </div>
      <div className={cn("grid min-w-0 flex-1 gap-0.5", last ? "" : "pb-4")}>
        <div className="flex items-baseline gap-2">
          <span className={cn("text-sm font-medium", (state === "upcoming" || state === "fallback") && "text-[#4e4e4e]", state === "failed" && "text-[#b91c1c]")}>
            {title}
          </span>
          {at ? <span className="ml-auto whitespace-nowrap text-xs text-muted-foreground tabular-nums">{at}</span> : null}
        </div>
        {children}
      </div>
    </li>
  );
}
