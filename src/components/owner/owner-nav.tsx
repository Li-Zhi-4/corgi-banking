"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";

const LINKS = [
  { href: "/app", label: "Overview" },
  { href: "/app/history", label: "History" },
  { href: "/app/card", label: "Card" },
  { href: "/app/incoming", label: "Incoming funds" },
  { href: "/app/payments", label: "Payments" },
] as const;

export function OwnerNav() {
  const pathname = usePathname();
  return (
    <nav className="flex gap-1 text-sm" aria-label="Owner">
      {LINKS.map((link) => {
        const active = link.href === "/app" ? pathname === "/app" || pathname.startsWith("/app/explain") : pathname.startsWith(link.href);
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
