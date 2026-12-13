import { IdText } from "@/components/ops/id-text";
import { PageHeader } from "@/components/ops/page-header";
import { loadOps } from "@/lib/ops/load";

export const dynamic = "force-dynamic";

/** Placeholder: P2 replaces this page. */
export default async function JournalPage({ params }: PageProps<"/ops/ledger/[journalId]">) {
  await loadOps();
  const { journalId } = await params;
  return (
    <PageHeader
      title="Journal"
      description={
        <>
          Coming in P2. The journal&apos;s lines, key, triggering event and corrections: <IdText id={journalId} />
        </>
      }
    />
  );
}
