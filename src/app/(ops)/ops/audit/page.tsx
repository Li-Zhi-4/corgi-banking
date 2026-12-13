import { PageHeader } from "@/components/ops/page-header";
import { loadOps } from "@/lib/ops/load";

export const dynamic = "force-dynamic";

/** Placeholder: P1 replaces this page. */
export default async function AuditPage() {
  await loadOps();
  return <PageHeader title="Audit log" description="Coming in P1. Who did what, when, with the state before and after." />;
}
