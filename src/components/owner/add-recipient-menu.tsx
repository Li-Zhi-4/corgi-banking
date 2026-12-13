"use client";

import { Menu } from "@base-ui/react/menu";
import { ChevronDown, Landmark, UserPlus } from "lucide-react";
import { useRouter } from "next/navigation";
import { useLinkBank } from "@/components/payments/link-bank-button";

const ITEM =
  "flex cursor-pointer gap-3 rounded-lg px-3 py-2.5 text-left outline-none data-[highlighted]:bg-[#f7f7f8] data-[disabled]:cursor-default data-[disabled]:opacity-60";

/**
 * "Add recipient ▾": the two ways to add somewhere transfers can go. Someone else's account is typed
 * in by routing and account number (a sheet); your own account at another bank is linked by
 * signing into it through Plaid (Plaid's own window).
 */
export function AddRecipientMenu({ manualHref }: { manualHref: string }) {
  const router = useRouter();
  const { start, busy, message } = useLinkBank();

  return (
    <div className="grid justify-items-start gap-1">
      <Menu.Root>
        <Menu.Trigger
          disabled={busy}
          className="inline-flex h-9 items-center gap-2 rounded-full border border-[#e4e4e7] bg-white px-4 text-sm font-medium text-[#191919] hover:bg-[#f7f7f8] disabled:opacity-60 data-[popup-open]:bg-[#f7f7f8]"
        >
          <UserPlus className="size-4" aria-hidden />
          {busy ? "Linking…" : "Add recipient"}
          <ChevronDown className="size-4 text-muted-foreground" aria-hidden />
        </Menu.Trigger>
        <Menu.Portal>
          <Menu.Positioner sideOffset={6} align="start" className="z-50">
            <Menu.Popup className="w-72 rounded-xl border border-[#eceff2] bg-white p-1.5 shadow-lg outline-none">
              <Menu.Item className={ITEM} onClick={() => router.push(manualHref, { scroll: false })}>
                <UserPlus className="mt-0.5 size-4 shrink-0 text-[#cc4a00]" aria-hidden />
                <span className="grid gap-0.5">
                  <span className="text-sm font-medium">Someone else</span>
                  <span className="text-xs text-muted-foreground">A person or business, by routing and account number</span>
                </span>
              </Menu.Item>
              <Menu.Item className={ITEM} onClick={() => void start()}>
                <Landmark className="mt-0.5 size-4 shrink-0 text-[#cc4a00]" aria-hidden />
                <span className="grid gap-0.5">
                  <span className="text-sm font-medium">Your own bank account</span>
                  <span className="text-xs text-muted-foreground">Link an account you can sign into, with Plaid</span>
                </span>
              </Menu.Item>
            </Menu.Popup>
          </Menu.Positioner>
        </Menu.Portal>
      </Menu.Root>
      {message ? (
        <p role="status" className={message.ok ? "text-xs" : "text-xs text-destructive"}>
          {message.text}
        </p>
      ) : null}
    </div>
  );
}
