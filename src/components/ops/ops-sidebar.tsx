"use client";

import { Activity, BookOpen, CheckCheck, GitCompareArrows, type LucideIcon, Scale, ScrollText, TriangleAlert } from "lucide-react";
import { AppSidebar, type SidebarLink } from "@/components/shell/app-sidebar";
import { OPS_NAV_LINKS } from "./nav";

const ICONS: Record<(typeof OPS_NAV_LINKS)[number]["href"], LucideIcon> = {
  "/ops/events": Activity,
  "/ops/ledger": BookOpen,
  "/ops/balances": Scale,
  "/ops/reconciliation": GitCompareArrows,
  "/ops/discrepancies": TriangleAlert,
  "/ops/approvals": CheckCheck,
  "/ops/audit": ScrollText,
};

// No "Ops home" link: /ops only redirects to Events.
const LINKS: SidebarLink[] = OPS_NAV_LINKS.map((link) => ({ ...link, icon: ICONS[link.href] }));

/** The ops left sidebar: the shared `AppSidebar` with the ops sections. Ops always has its links, account or not. */
export function OpsSidebar({ businessName, displayName, email }: { businessName: string | null; displayName: string; email: string }) {
  return (
    <AppSidebar
      context={businessName ?? "No account open"}
      roleLabel="Ops"
      links={LINKS}
      footerTitle={displayName}
      footerSubtitle={email}
    />
  );
}
