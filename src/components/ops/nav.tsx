"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";

/**
 * The ops sections, in order, in two groups. Activity is what happened: what Increase told us, what
 * we recorded, what people did. Checks is the loop that proves the books right and fixes them.
 */
export const OPS_NAV_LINKS = [
  { href: "/ops/events", label: "Events", group: "Activity" },
  { href: "/ops/ledger", label: "Ledger", group: "Activity" },
  { href: "/ops/audit", label: "Audit log", group: "Activity" },
  { href: "/ops/balances", label: "Balances", group: "Checks" },
  { href: "/ops/reconciliation", label: "Reconciliation", group: "Checks" },
  { href: "/ops/discrepancies", label: "Discrepancies", group: "Checks" },
  { href: "/ops/approvals", label: "Approvals", group: "Checks" },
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
