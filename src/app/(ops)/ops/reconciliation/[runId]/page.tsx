import { IdText } from "@/components/ops/id-text";
import { PageHeader } from "@/components/ops/page-header";
import { loadOps } from "@/lib/ops/load";

export const dynamic = "force-dynamic";

/** Placeholder: P3 replaces this page. */
export default async function ReconciliationRunPage({ params }: PageProps<"/ops/reconciliation/[runId]">) {
  await loadOps();
  const { runId } = await params;
  return (
    <PageHeader
      title="Reconciliation run"
      description={
        <>
          Coming in P3. The run&apos;s summary, item results and balance check: <IdText id={runId} />
        </>
      }
    />
  );
}
