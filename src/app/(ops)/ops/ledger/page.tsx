import { PageHeader } from "@/components/ops/page-header";
import { loadOps } from "@/lib/ops/load";

export const dynamic = "force-dynamic";

/** Placeholder: P2 replaces this page. */
export default async function LedgerPage() {
  await loadOps();
  return <PageHeader title="Ledger" description="Coming in P2. Journals and their lines, filterable by external ID, kind or date." />;
}
