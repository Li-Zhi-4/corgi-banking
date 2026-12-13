import { HistoryTable } from "@/components/owner/history-table";
import { getHistory } from "@/lib/activity/history";
import { loadOwner } from "@/lib/owner/load";
import { redirect } from "next/navigation";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export default async function HistoryPage() {
  const { db, account } = await loadOwner();
  if (!account) redirect("/app");
  const rows = await getHistory(db, account.id);
  return (
    <section className="grid gap-3">
      <div className="grid gap-1">
        <h1 className="text-xl font-semibold">History</h1>
        <p className="text-sm text-muted-foreground">
          One row per money movement, newest first. A card payment stays one row from hold to settlement; a refund is a row
          of its own, linked to the charge it refunds. Greyed rows were declined and never touched the balance.
        </p>
      </div>
      <HistoryTable rows={rows} />
    </section>
  );
}
