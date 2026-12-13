"use client";

import { ArrowDownToLine, ArrowLeftRight, CreditCard, House, Send } from "lucide-react";
import { AppSidebar } from "@/components/shell/app-sidebar";

const LINKS = [
  { href: "/app", label: "Overview", icon: House },
  { href: "/app/history", label: "Transactions", icon: ArrowLeftRight },
  { href: "/app/card", label: "Card", icon: CreditCard },
  { href: "/app/incoming", label: "Incoming funds", icon: ArrowDownToLine },
  { href: "/app/payments", label: "Transfers", icon: Send },
] as const;

function isActive(pathname: string, href: string): boolean {
  return href === "/app" ? pathname === "/app" || pathname.startsWith("/app/explain") : pathname.startsWith(href);
}

/** The owner's left sidebar: the shared `AppSidebar` with the owner's links. No links until an account is open. */
export function OwnerSidebar({ businessName, email }: { businessName: string | null; email: string | null }) {
  return (
    <AppSidebar
      context={businessName ?? "No account open"}
      roleLabel="Owner"
      links={businessName ? LINKS : null}
      isActive={isActive}
      footerTitle={email}
      footerSubtitle="Signed in as owner"
    />
  );
}
