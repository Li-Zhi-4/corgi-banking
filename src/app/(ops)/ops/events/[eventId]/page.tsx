import { IdText } from "@/components/ops/id-text";
import { PageHeader } from "@/components/ops/page-header";
import { loadOps } from "@/lib/ops/load";

export const dynamic = "force-dynamic";

/** Placeholder: P1 replaces this page. */
export default async function EventPage({ params }: PageProps<"/ops/events/[eventId]">) {
  await loadOps();
  const { eventId } = await params;
  return (
    <PageHeader
      title="Event"
      description={
        <>
          Coming in P1. The event, its deliveries, the fetched object and its journals: <IdText id={eventId} />
        </>
      }
    />
  );
}
