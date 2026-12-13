import { redirect } from "next/navigation";
import { HistoryTable } from "@/components/owner/history-table";
import { HistoryRowSheet } from "@/components/owner/row-sheet";
import { StatusPill } from "@/components/owner/status-pill";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { getHistory, type HistoryKind } from "@/lib/activity/history";
import { loadOwner } from "@/lib/owner/load";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** The History rows that are the card's: purchases, their refunds, and declined authorizations. */
const CARD_KINDS: HistoryKind[] = ["card", "refund", "declined"];

export default async function CardPage({ searchParams }: PageProps<"/app/card">) {
  const query = await searchParams;
  const rowParam = typeof query.row === "string" ? query.row : null;
  const { db, account } = await loadOwner();
  if (!account) redirect("/app");
  const rows = (await getHistory(db, account.id)).filter((r) => CARD_KINDS.includes(r.kind));
  const card = account.card;
  return (
    <>
      <Card className="max-w-sm">
        <CardHeader>
          <CardDescription>Business debit card</CardDescription>
          <CardTitle className="text-xl tracking-widest">•••• •••• •••• {card?.last4 ?? "????"}</CardTitle>
          <CardDescription className="flex items-center gap-2">
            {card?.expMonth && card.expYear ? `Expires ${String(card.expMonth).padStart(2, "0")}/${String(card.expYear).slice(-2)}` : null}
            {card?.status ? <StatusPill label={card.status === "active" ? "Active" : card.status} /> : null}
          </CardDescription>
        </CardHeader>
      </Card>
      <section className="grid gap-3">
        <div className="grid gap-1">
          <h1 className="text-xl font-semibold">Card payments</h1>
          <p className="text-sm text-muted-foreground">
            One row per card payment, from authorization to settlement, with any hold released and any refund. Click a row
            for each step. Every amount is from the ledger.
          </p>
        </div>
        {rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">No card payments yet.</p>
        ) : (
          <HistoryTable rows={rows} sheetBase="/app/card" />
        )}
      </section>
      {rowParam ? (
        <HistoryRowSheet db={db} businessAccountId={account.id} rows={rows} rowKey={rowParam} base="/app/card" cardLast4={card?.last4 ?? null} />
      ) : null}
    </>
  );
}
