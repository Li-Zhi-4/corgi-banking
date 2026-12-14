"use client";

import { Popover } from "@base-ui/react/popover";
import { ListFilter } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * A filter icon that opens the page's filters in a popover, so the toolbar only shows the search
 * bar. The count says how many filters are on. The children are the page's own GET form.
 */
export function FilterPopover({ activeCount, children }: { activeCount: number; children: React.ReactNode }) {
  const label = activeCount ? `Filters, ${activeCount} on` : "Filters";
  return (
    <Popover.Root>
      <Popover.Trigger
        aria-label={label}
        title={label}
        className={cn(
          "inline-flex h-9 items-center gap-1.5 rounded-full border border-[#e4e4e7] bg-white px-3 text-sm font-medium hover:bg-[#f7f7f8] data-[popup-open]:bg-[#f7f7f8]",
          activeCount && "border-[#cc4a00] text-[#7e2a0c]",
        )}
      >
        <ListFilter className="size-4" aria-hidden />
        {activeCount ? (
          <span className="flex size-5 items-center justify-center rounded-full bg-[#ff5c00] text-[11px] text-white">{activeCount}</span>
        ) : null}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner sideOffset={6} align="end" className="z-50">
          <Popover.Popup className="w-80 rounded-xl border border-[#eceff2] bg-white p-4 shadow-lg outline-none">{children}</Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
