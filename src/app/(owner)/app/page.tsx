import Link from "next/link";
import { BankBadge } from "@/components/owner/bank-badge";
import { FigureCard } from "@/components/owner/figure-card";
import { HistoryTable } from "@/components/owner/history-table";
import { OpenAccountForm } from "@/components/sandbox/sandbox-drawer";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { checkAgainstBank } from "@/lib/accounts/bank-check";
import { getHistory } from "@/lib/activity/history";
import { getIncrease } from "@/lib/increase/client";
import { getBalances } from "@/lib/ledger/balances";
import { FIGURES, figureCents } from "@/lib/ledger/breakdown";
import { loadOwner } from "@/lib/owner/load";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export default async function OverviewPage() {
  const { db, account } = await loadOwner();

  if (!account) {
    return (
      <Card className="max-w-lg">
        <CardHeader>
          <CardTitle>No business account yet</CardTitle>
          <CardDescription>
            Open one in the Increase sandbox: an account, an account number and a card. You can also do this from Sandbox
            controls.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-3">
          <Badge variant="outline">Simulated</Badge>
          <OpenAccountForm />
        </CardContent>
      </Card>
    );
  }

  const balances = await getBalances(db, account.id);
  const [check, history] = await Promise.all([
    checkAgainstBank(getIncrease(), account.increaseAccountId, balances),
    getHistory(db, account.id),
  ]);

  return (
    <>
      <section className="flex flex-wrap items-start justify-between gap-4">
        <div className="grid gap-1">
          <h1 className="text-xl font-semibold">{account.name}</h1>
          <p className="text-sm text-muted-foreground">
            Checking ••{account.accountNumberLast4 ?? "????"}
            {account.routingNumber ? ` · routing ${account.routingNumber}` : null}
            {account.card?.last4 ? ` · card ••${account.card.last4}` : null}
          </p>
        </div>
        <BankBadge check={check} ours={balances} />
      </section>

      <section className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {FIGURES.map((figure) => (
          <FigureCard key={figure} figure={figure} cents={figureCents(figure, balances)} />
        ))}
      </section>

      <section className="grid gap-3">
        <div className="flex items-baseline justify-between">
          <h2 className="text-base font-medium">Recent activity</h2>
          <Link href="/app/history" className="text-sm underline underline-offset-2">
            All history
          </Link>
        </div>
        <HistoryTable rows={history.slice(0, 6)} linkBase="/app/history" />
      </section>
    </>
  );
}
