"use client";

import { ArrowDownToLine, ArrowLeftRight, ChevronLeft, CreditCard, House, Landmark, LogOut, Send } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useSyncExternalStore } from "react";
import { signOutAction } from "@/app/actions/auth";
import { cn } from "@/lib/utils";

const LINKS = [
  { href: "/app", label: "Overview", icon: House },
  { href: "/app/history", label: "History", icon: ArrowLeftRight },
  { href: "/app/card", label: "Card", icon: CreditCard },
  { href: "/app/incoming", label: "Incoming funds", icon: ArrowDownToLine },
  { href: "/app/payments", label: "Payments", icon: Send },
] as const;

const STORAGE_KEY = "owner-sidebar-collapsed";

// The collapsed choice lives in localStorage; this tiny store lets React read it without a flash.
const listeners = new Set<() => void>();
function subscribe(notify: () => void) {
  listeners.add(notify);
  window.addEventListener("storage", notify);
  return () => {
    listeners.delete(notify);
    window.removeEventListener("storage", notify);
  };
}
function readCollapsed(): boolean {
  return window.localStorage.getItem(STORAGE_KEY) === "1";
}

function isActive(pathname: string, href: string): boolean {
  return href === "/app" ? pathname === "/app" || pathname.startsWith("/app/explain") : pathname.startsWith(href);
}

/**
 * The owner's left sidebar (Claude Design canvas, "Home-shell"): 240px wide, or 68px of icons when
 * collapsed with the round button on its edge. The choice is remembered in this browser.
 */
export function OwnerSidebar({ businessName, email }: { businessName: string | null; email: string | null }) {
  const pathname = usePathname();
  const collapsed = useSyncExternalStore(subscribe, readCollapsed, () => false);

  function toggle() {
    window.localStorage.setItem(STORAGE_KEY, collapsed ? "0" : "1");
    listeners.forEach((notify) => notify());
  }

  const toggleLabel = collapsed ? "Expand sidebar" : "Collapse sidebar";
  const initial = (email ?? "?").charAt(0).toUpperCase();

  return (
    <nav
      aria-label="Main"
      className={cn(
        "sticky top-0 z-10 flex h-svh shrink-0 flex-col border-r border-[#eceff2] bg-white transition-[width] duration-200 ease-out motion-reduce:transition-none",
        collapsed ? "w-[68px]" : "w-60",
      )}
    >
      <div
        className={cn(
          "flex h-[65px] shrink-0 items-center gap-2.5 border-b border-[#eceff2]",
          collapsed ? "justify-center" : "px-5",
        )}
      >
        <span className="flex size-[30px] shrink-0 items-center justify-center rounded-lg bg-[#ff5c00] text-white" title="Corgi Banking">
          <Landmark className="size-[18px]" aria-hidden />
        </span>
        {collapsed ? <span className="sr-only">Corgi Banking</span> : <span className="truncate text-[15px] font-semibold">Corgi Banking</span>}
      </div>

      <div className={cn("flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto py-5", collapsed ? "items-center" : "px-3")}>
        {collapsed ? null : (
          <div className="px-2">
            <div className="truncate text-sm font-medium">{businessName ?? "No account open"}</div>
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              Owner
              <span className="rounded-full bg-[#ffedd5] px-2 py-px text-[11px] font-medium text-[#7e2a0c]">Sandbox</span>
            </div>
          </div>
        )}

        {businessName ? (
          <ul className="flex flex-col gap-0.5">
            {LINKS.map(({ href, label, icon: Icon }) => {
              const active = isActive(pathname, href);
              return (
                <li key={href}>
                  <Link
                    href={href}
                    aria-current={active ? "page" : undefined}
                    aria-label={collapsed ? label : undefined}
                    title={collapsed ? label : undefined}
                    className={cn(
                      "flex items-center rounded-lg text-sm text-[#30313d] hover:bg-[#f2f3f5] hover:text-[#191919]",
                      collapsed ? "size-11 justify-center" : "gap-3 px-3 py-2.5",
                      active && "bg-[#f2f3f5] font-medium text-[#191919]",
                    )}
                  >
                    <Icon className={cn("size-[18px] shrink-0", active && "text-[#cc4a00]")} strokeWidth={1.75} aria-hidden />
                    {collapsed ? null : <span className="truncate">{label}</span>}
                  </Link>
                </li>
              );
            })}
          </ul>
        ) : null}

        <form action={signOutAction} className={cn("mt-auto border-t border-[#eceff2] pt-3", collapsed ? "w-full" : "")}>
          <div className={cn("flex items-center gap-2.5", collapsed ? "flex-col" : "px-2")}>
            <span
              className="flex size-8 shrink-0 items-center justify-center rounded-full bg-[#ffedd5] text-[13px] font-semibold text-[#7e2a0c]"
              title={collapsed ? (email ?? undefined) : undefined}
              aria-hidden
            >
              {initial}
            </span>
            {collapsed ? null : (
              <div className="min-w-0 flex-1">
                <div className="truncate text-[13px] font-medium">{email}</div>
                <div className="text-xs text-muted-foreground">Signed in as owner</div>
              </div>
            )}
            <button
              type="submit"
              aria-label="Sign out"
              title="Sign out"
              className="flex size-9 shrink-0 items-center justify-center rounded-lg text-[#4e4e4e] hover:bg-[#f2f3f5] hover:text-[#191919]"
            >
              <LogOut className="size-4" aria-hidden />
            </button>
          </div>
        </form>
      </div>

      <button
        type="button"
        onClick={toggle}
        aria-label={toggleLabel}
        aria-expanded={!collapsed}
        title={toggleLabel}
        className="absolute -right-[22px] top-[42px] z-20 flex size-11 items-center justify-center"
      >
        <span className="flex size-[26px] items-center justify-center rounded-full border border-[#d4d4d8] bg-white text-[#4e4e4e] shadow-[0_1px_2px_rgba(25,25,25,0.08)]">
          <ChevronLeft
            className={cn("size-3.5 transition-transform duration-200 motion-reduce:transition-none", collapsed && "rotate-180")}
            strokeWidth={2.25}
            aria-hidden
          />
        </span>
      </button>
    </nav>
  );
}
