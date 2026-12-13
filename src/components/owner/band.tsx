import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * A full-width page section with the canvas's dividing line: a dashed rule along its bottom edge,
 * and a small diamond at each end, where that rule meets the sidebar's edge and the right rail's. The content inside keeps the usual
 * centred width.
 */
export function Band({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className="relative border-b border-dashed border-[#e4e4e7]">
      <span
        aria-hidden
        className="absolute -bottom-[5px] -left-[5px] z-[15] size-[9px] rotate-45 border border-[#d4d4d8] bg-white"
      />
      <span
        aria-hidden
        className="absolute -bottom-[5px] -right-[5px] z-[15] size-[9px] rotate-45 border border-[#d4d4d8] bg-white"
      />
      <div className={cn("mx-auto w-full max-w-6xl px-6", className)}>{children}</div>
    </div>
  );
}
