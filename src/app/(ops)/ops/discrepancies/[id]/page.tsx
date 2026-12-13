import { IdText } from "@/components/ops/id-text";
import { PageHeader } from "@/components/ops/page-header";
import { loadOps } from "@/lib/ops/load";

export const dynamic = "force-dynamic";

/** Placeholder: P5 replaces this page. */
export default async function DiscrepancyPage({ params }: PageProps<"/ops/discrepancies/[id]">) {
  await loadOps();
  const { id } = await params;
  return (
    <PageHeader
      title="Discrepancy"
      description={
        <>
          Coming in P5. Increase&apos;s object and our journals side by side: <IdText id={id} />
        </>
      }
    />
  );
}
