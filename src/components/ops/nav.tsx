"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";

/** The ops sections, in order. Each route's page belongs to one ops packet; links work before the page is built. */
export const OPS_NAV_LINKS = [
  { href: "/ops/events", label: "Events" },
  { href: "/ops/ledger", label: "Ledger" },
  { href: "/ops/balances", label: "Balances" },
  { href: "/ops/reconciliation", label: "Reconciliation" },
  { href: "/ops/discrepancies", label: "Discrepancies" },
  { href: "/ops/approvals", label: "Approvals" },
  { href: "/ops/audit", label: "Audit log" },
] as const;

export function OpsNav() {
  const pathname = usePathname();
  return (
    <nav className="flex flex-wrap gap-1 text-sm" aria-label="Ops">
      {OPS_NAV_LINKS.map((link) => {
        const active = pathname === link.href || pathname.startsWith(`${link.href}/`);
        return (
          <Link
            key={link.href}
            href={link.href}
            aria-current={active ? "page" : undefined}
            className={cn(
              "rounded-md px-3 py-1.5 text-muted-foreground hover:bg-muted hover:text-foreground",
              active && "bg-muted font-medium text-foreground",
            )}
          >
            {link.label}
          </Link>
        );
      })}
    </nav>
  );
}
