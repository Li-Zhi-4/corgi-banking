import { PageHeader } from "@/components/ops/page-header";
import { loadOps } from "@/lib/ops/load";

export const dynamic = "force-dynamic";

/** Placeholder: P2 replaces this page. */
export default async function BalancesPage() {
  await loadOps();
  return <PageHeader title="Balances" description="Coming in P2. The balance breakdown as of any time, and every system ledger account." />;
}
