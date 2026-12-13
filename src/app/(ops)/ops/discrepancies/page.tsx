import { PageHeader } from "@/components/ops/page-header";
import { loadOps } from "@/lib/ops/load";

export const dynamic = "force-dynamic";

/** Placeholder: P5 replaces this page. */
export default async function DiscrepanciesPage() {
  await loadOps();
  return <PageHeader title="Discrepancies" description="Coming in P5. Open, investigating and resolved discrepancy cases." />;
}
