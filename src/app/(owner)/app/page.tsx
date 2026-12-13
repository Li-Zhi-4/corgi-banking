import { Send } from "lucide-react";
import Link from "next/link";
import { BalanceChart } from "@/components/owner/balance-chart";
import { Band } from "@/components/owner/band";
import { BankCheckLine } from "@/components/owner/bank-check-line";
import { DebitCard } from "@/components/owner/debit-card";
import { FigureCard } from "@/components/owner/figure-card";
import { HistoryTable } from "@/components/owner/history-table";
import { SendSheet } from "@/components/owner/send-sheet";
import { PaymentSheet } from "@/components/payments/payment-detail";
import { HistoryRowSheet } from "@/components/owner/row-sheet";
import { SEND_SHEET_PARAM, SEND_SHEET_VALUE } from "@/components/owner/send-sheet-url";
import { OpenAccountForm } from "@/components/sandbox/sandbox-drawer";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { checkAgainstBank } from "@/lib/accounts/bank-check";
import { getHistory } from "@/lib/activity/history";
import { getIncrease } from "@/lib/increase/client";
import { getBalances } from "@/lib/ledger/balances";
import { getLedgerBalanceSeries } from "@/lib/ledger/series";
import { FIGURES, figureCents } from "@/lib/ledger/breakdown";
import { loadOwner } from "@/lib/owner/load";
import { getLinkedAccounts, linkedLabel } from "@/lib/payments/link-bank";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export default async function OverviewPage({ searchParams }: PageProps<"/app">) {
  const query = await searchParams;
  const paymentParam = typeof query.payment === "string" ? query.payment : null;
  const rowParam = typeof query.row === "string" ? query.row : null;
  const sendOpen = query[SEND_SHEET_PARAM] === SEND_SHEET_VALUE;
  // The page sheets link from and close back to.
  const base = "/app";
  const { db, account } = await loadOwner();

  if (!account) {
    return (
      <Band className="py-8">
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
      </Band>
    );
  }

  const balances = await getBalances(db, account.id);
  const [check, history, linked, series] = await Promise.all([
    checkAgainstBank(getIncrease(), account.increaseAccountId, balances),
    getHistory(db, account.id),
    sendOpen ? getLinkedAccounts(db, account.id) : Promise.resolve([]),
    getLedgerBalanceSeries(db, account.id),
  ]);

  return (
    <>
      <Band className="flex flex-wrap items-center justify-between gap-6 py-7">
        <div className="grid gap-1">
          <h1 className="text-xl font-semibold">{account.name}</h1>
          <p className="text-sm text-muted-foreground">
            Checking ••{account.accountNumberLast4 ?? "????"}
            {account.routingNumber ? ` · routing ${account.routingNumber}` : null}
            {account.card?.last4 ? ` · card ••${account.card.last4}` : null}
          </p>
          <div className="mt-4 flex flex-wrap gap-2">
            <Link
              href={`${base}?${SEND_SHEET_PARAM}=${SEND_SHEET_VALUE}`}
              scroll={false}
              className="inline-flex h-9 items-center gap-2 rounded-full bg-[#cc4a00] px-4 text-sm font-medium text-white hover:bg-[#b34100]"
            >
              <Send className="size-4" aria-hidden />
              Send transfer
            </Link>
          </div>
        </div>
        {account.card ? (
          <DebitCard
            last4={account.card.last4}
            expMonth={account.card.expMonth}
            expYear={account.card.expYear}
            status={account.card.status}
          />
        ) : null}
      </Band>

      <Band className="grid gap-4 py-8">
        <BankCheckLine check={check} ours={balances} />
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {FIGURES.map((figure) => (
            <FigureCard key={figure} figure={figure} cents={figureCents(figure, balances)} />
          ))}
        </div>
        <div className="grid gap-1 pt-2">
          <h2 className="text-sm font-medium text-[#30313d]">Ledger balance over time</h2>
          <BalanceChart points={series} endAt={new Date().toISOString()} />
        </div>
      </Band>

      <Band className="grid gap-3 py-8">
        <div className="flex items-baseline justify-between">
          <h2 className="text-base font-medium">Recent activity</h2>
          <Link href="/app/history" className="text-sm underline underline-offset-2">
            All transactions
          </Link>
        </div>
        <HistoryTable rows={history.slice(0, 6)} linkBase="/app/history" sheetBase={base} />
      </Band>
      {sendOpen ? (
        <SendSheet payees={linked.map((a) => ({ id: a.id, label: linkedLabel(a) }))} availableCents={balances.availableCents} closeHref={base} />
      ) : null}
      {paymentParam ? <PaymentSheet db={db} businessAccountId={account.id} paymentRef={paymentParam} closeHref={base} /> : null}
      {rowParam ? <HistoryRowSheet db={db} businessAccountId={account.id} rows={history} rowKey={rowParam} base={base} cardLast4={account.card?.last4 ?? null} /> : null}
    </>
  );
}


