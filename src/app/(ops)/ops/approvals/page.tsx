import { PageHeader } from "@/components/ops/page-header";
import { loadOps } from "@/lib/ops/load";

export const dynamic = "force-dynamic";

/** Placeholder: P5 replaces this page. */
export default async function ApprovalsPage() {
  await loadOps();
  return <PageHeader title="Approvals" description="Coming in P5. Proposed adjustments waiting for a second ops user." />;
}
