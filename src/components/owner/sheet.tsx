"use client";

import { X } from "lucide-react";
import { useRouter } from "next/navigation";
import { type ReactNode, useEffect, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";

const SLOT_ID = "owner-sheet-slot";

/**
 * The right-hand panel in the owner layout (Claude Design canvas, "Home-shell-sheet"). With no sheet
 * open it is a 68px rail that mirrors the collapsed sidebar (an empty column with the top bar's
 * line); when a page renders a `Sheet` into it, it widens to 400px and pushes the content inward
 * instead of covering it.
 */
export function SheetSlot() {
  return (
    <div
      id={SLOT_ID}
      className="group/slot sticky top-0 h-svh w-[68px] shrink-0 overflow-hidden border-l border-[#eceff2] bg-white transition-[width] duration-300 ease-[cubic-bezier(.2,.8,.2,1)] motion-reduce:transition-none has-[>aside]:w-[400px]"
    >
      <div aria-hidden className="h-[65px] border-b border-[#eceff2] group-has-[>aside]/slot:hidden" />
    </div>
  );
}

const noSubscribe = () => () => {};

/**
 * One sheet's content, rendered into the layout's `SheetSlot`. Pages open a sheet from the URL
 * (`?sheet=send`, `?payment=…`) and pass `closeHref`, the same page without that parameter.
 */
export function Sheet({ kind, title, closeHref, children }: { kind: string; title: ReactNode; closeHref: string; children: ReactNode }) {
  const router = useRouter();
  const slot = useSyncExternalStore(noSubscribe, () => document.getElementById(SLOT_ID), () => null);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") router.replace(closeHref, { scroll: false });
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [router, closeHref]);

  if (!slot) return null;
  return createPortal(
    <aside aria-labelledby="owner-sheet-title" className="flex h-full w-[399px] flex-col overflow-y-auto">
      <div className="flex h-[65px] shrink-0 items-center gap-3 border-b border-[#eceff2] pl-6 pr-3">
        <div className="min-w-0 flex-1">
          <div className="truncate text-xs text-muted-foreground">{kind}</div>
          <h2 id="owner-sheet-title" className="truncate text-xl font-medium leading-tight">
            {title}
          </h2>
        </div>
        <button
          type="button"
          onClick={() => router.replace(closeHref, { scroll: false })}
          aria-label="Close"
          title="Close"
          autoFocus
          className="flex size-11 shrink-0 items-center justify-center rounded-[10px] text-[#4e4e4e] hover:bg-[#f2f3f5]"
        >
          <X className="size-[18px]" aria-hidden />
        </button>
      </div>
      {children}
    </aside>,
    slot,
  );
}

/** A block inside a sheet, divided from the next by the canvas's dashed line. */
export function SheetSection({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <div className={`border-b border-dashed border-[#e4e4e7] p-6 last:border-b-0 ${className}`}>{children}</div>;
}
