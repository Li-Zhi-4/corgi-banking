import { PageHeader } from "@/components/ops/page-header";
import { loadOps } from "@/lib/ops/load";

export const dynamic = "force-dynamic";

/** Placeholder: P3 replaces this page. */
export default async function ReconciliationPage() {
  await loadOps();
  return <PageHeader title="Reconciliation" description="Coming in P3. Run reconciliation against Increase and see past runs." />;
}
