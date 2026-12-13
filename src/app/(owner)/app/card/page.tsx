import { redirect } from "next/navigation";
import { CardTimeline } from "@/components/owner/card-timeline";
import { StatusPill } from "@/components/owner/status-pill";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { getCardTimelines } from "@/lib/activity/card-timeline";
import { loadOwner } from "@/lib/owner/load";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export default async function CardPage() {
  const { db, account } = await loadOwner();
  if (!account) redirect("/app");
  const timelines = await getCardTimelines(db, account.id);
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
            Each payment from authorization to settlement, with any hold released and any refund. Every amount is from the
            ledger.
          </p>
        </div>
        {timelines.length === 0 ? (
          <p className="text-sm text-muted-foreground">No card payments yet.</p>
        ) : (
          timelines.map((t) => <CardTimeline key={t.key} timeline={t} />)
        )}
      </section>
    </>
  );
}
