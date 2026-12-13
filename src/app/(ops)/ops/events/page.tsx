import { PageHeader } from "@/components/ops/page-header";
import { loadOps } from "@/lib/ops/load";

export const dynamic = "force-dynamic";

/** Placeholder: P1 replaces this page. */
export default async function EventsPage() {
  await loadOps();
  return <PageHeader title="Events" description="Coming in P1. Every webhook delivery and its outcome, with Replay and Retry failed." />;
}
