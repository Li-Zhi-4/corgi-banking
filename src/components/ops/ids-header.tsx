"use client";

import { Tooltip } from "@base-ui/react/tooltip";
import { Info } from "lucide-react";

/** What each kind of ID in an IDs column is for. */
const ID_HELP = {
  object: ["Object", "The Increase record this is about: a transaction, hold, transfer or card payment. Look it up in Increase's dashboard or API."],
  key: ["Key", "Our idempotency key for the ledger entry. If the same event arrives twice, this key stops the money being posted twice."],
  event: ["Event", "Increase's notification that something changed. Search it on the Events page, or look it up in Increase's dashboard."],
} as const;

/** The "IDs" column header, with an info icon whose tooltip explains the IDs listed in the column. */
export function IdsHeader({ ids }: { ids: readonly (keyof typeof ID_HELP)[] }) {
  return (
    <span className="inline-flex items-center gap-1">
      IDs
      <Tooltip.Provider delay={100}>
        <Tooltip.Root>
          <Tooltip.Trigger aria-label="What these IDs are for" className="rounded-full text-muted-foreground hover:text-foreground">
            <Info className="size-3.5" aria-hidden />
          </Tooltip.Trigger>
          <Tooltip.Portal>
            <Tooltip.Positioner sideOffset={6} side="bottom" align="end" className="z-50">
              <Tooltip.Popup className="w-72 rounded-lg bg-[#191919] px-3 py-2.5 text-xs leading-relaxed font-normal text-white shadow-lg">
                <dl className="grid gap-1.5">
                  {ids.map((id) => (
                    <div key={id}>
                      <dt className="font-medium">{ID_HELP[id][0]}</dt>
                      <dd className="text-white/80">{ID_HELP[id][1]}</dd>
                    </div>
                  ))}
                </dl>
                <p className="mt-2 text-white/60">Click the copy icon next to an ID to copy all of it.</p>
              </Tooltip.Popup>
            </Tooltip.Positioner>
          </Tooltip.Portal>
        </Tooltip.Root>
      </Tooltip.Provider>
    </span>
  );
}
