import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Money } from "@/components/owner/money";
import { PaymentStatusBadge } from "@/components/payments/payment-status";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { PaymentEffectTable, PaymentTimeline } from "@/components/payments/payment-detail";
import { getBalances } from "@/lib/ledger/balances";
import { linkedLabel } from "@/lib/payments/link-bank";
import { getPayment, getPaymentJournals } from "@/lib/payments/read";
import { loadOwner } from "@/lib/owner/load";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export default async function PaymentPage({ params }: PageProps<"/app/payments/[id]">) {
  const { id } = await params;
  const { db, account } = await loadOwner();
  if (!account) redirect("/app");
  const payment = await getPayment(db, account.id, id);
  if (!payment) notFound();
  const [journals, balances] = await Promise.all([
    payment.increaseAchTransferId ? getPaymentJournals(db, account.id, payment.increaseAchTransferId) : Promise.resolve([]),
    getBalances(db, account.id),
  ]);

  return (
    <section className="grid gap-6">
      <div className="grid gap-1">
        <Link href="/app/payments" className="text-sm text-muted-foreground hover:underline">
          ← Payments
        </Link>
        <h1 className="flex items-center gap-3 text-xl font-semibold">
          <Money cents={-payment.amountCents} /> to {linkedLabel(payment.payee)}
          <PaymentStatusBadge status={payment.status} submitted={payment.submittedAt !== null} />
        </h1>
        <p className="text-sm text-muted-foreground">
          {payment.memo ? `“${payment.memo}” · ` : ""}
          {payment.increaseAchTransferId ? <code className="font-mono text-xs">{payment.increaseAchTransferId}</code> : "Not at the bank yet"}
        </p>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Status</CardTitle>
            <CardDescription>From Increase&apos;s ACH transfer. Use Sandbox controls → ACH network to move it along.</CardDescription>
          </CardHeader>
          <CardContent>
            <PaymentTimeline payment={payment} />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Effect on your balances</CardTitle>
            <CardDescription>
              Ledger <Money cents={balances.ledgerCents} /> · Available <Money cents={balances.availableCents} /> ·{" "}
              <Link href="/app/explain/available" className="underline-offset-4 hover:underline">
                How was this calculated?
              </Link>
            </CardDescription>
          </CardHeader>
          <CardContent>
            <PaymentEffectTable journals={journals} />
          </CardContent>
        </Card>
      </div>
    </section>
  );
}
