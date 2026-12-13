import { HistoryTable } from "@/components/owner/history-table";
import { PaymentSheet } from "@/components/payments/payment-detail";
import { HistoryRowSheet } from "@/components/owner/row-sheet";
import { getHistory } from "@/lib/activity/history";
import { loadOwner } from "@/lib/owner/load";
import { redirect } from "next/navigation";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export default async function HistoryPage({ searchParams }: PageProps<"/app/history">) {
  const query = await searchParams;
  const paymentParam = typeof query.payment === "string" ? query.payment : null;
  const rowParam = typeof query.row === "string" ? query.row : null;
  const { db, account } = await loadOwner();
  if (!account) redirect("/app");
  const rows = await getHistory(db, account.id);
  return (
    <section className="grid gap-3">
      <div className="grid gap-1">
        <h1 className="text-xl font-semibold">Transactions</h1>
        <p className="text-sm text-muted-foreground">
          Everything in and out of this account, newest first: card purchases, transfers and incoming funds. A card payment stays one row from hold to settlement; a refund is a row
          of its own, linked to the charge it refunds. Greyed rows were declined and never touched the balance.
        </p>
      </div>
      <HistoryTable rows={rows} sheetBase="/app/history" />
      {paymentParam ? <PaymentSheet db={db} businessAccountId={account.id} paymentRef={paymentParam} closeHref="/app/history" /> : null}
      {rowParam ? <HistoryRowSheet db={db} businessAccountId={account.id} rows={rows} rowKey={rowParam} base="/app/history" cardLast4={account.card?.last4 ?? null} /> : null}
    </section>
  );
}

