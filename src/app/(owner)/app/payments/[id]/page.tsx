import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { LocalTime } from "@/components/owner/local-time";
import { Money } from "@/components/owner/money";
import { PaymentStatusBadge } from "@/components/payments/payment-status";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { getBalances } from "@/lib/ledger/balances";
import { linkedLabel } from "@/lib/payments/link-bank";
import { type TimelineState, getPayment, getPaymentJournals, paymentTimeline } from "@/lib/payments/read";
import { loadOwner } from "@/lib/owner/load";
import { cn } from "@/lib/utils";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const DOT: Record<TimelineState, string> = {
  done: "bg-foreground",
  current: "bg-foreground animate-pulse",
  upcoming: "border border-muted-foreground bg-transparent",
  failed: "bg-destructive",
};

const KIND_LABEL: Record<string, string> = {
  hold_placed: "Hold placed",
  hold_changed: "Hold changed",
  hold_released: "Hold released",
  ach_out_posted: "Payment posted",
  ach_out_returned: "Payment returned",
};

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
  const steps = paymentTimeline(payment);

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
            <ol className="grid gap-4">
              {steps.map((step) => (
                <li key={step.label} className="grid grid-cols-[auto_1fr] gap-3">
                  <span className={cn("mt-1.5 size-2.5 rounded-full", DOT[step.state])} />
                  <div className="grid gap-0.5">
                    <span className={cn("text-sm font-medium", step.state === "upcoming" && "text-muted-foreground", step.state === "failed" && "text-destructive")}>
                      {step.label}
                    </span>
                    {step.detail ? <span className="text-xs text-muted-foreground">{step.detail}</span> : null}
                    {step.at ? (
                      <span className="text-xs text-muted-foreground">
                        <LocalTime iso={step.at.toISOString()} withSeconds />
                      </span>
                    ) : null}
                  </div>
                </li>
              ))}
            </ol>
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
            {journals.length === 0 ? (
              <p className="text-sm text-muted-foreground">Nothing in the ledger yet.</p>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Entry</TableHead>
                    <TableHead className="text-right">Holds</TableHead>
                    <TableHead className="text-right">Ledger</TableHead>
                    <TableHead>When</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {journals.map((j) => (
                    <TableRow key={j.id}>
                      <TableCell>{KIND_LABEL[j.kind] ?? j.kind}</TableCell>
                      <TableCell className="text-right">{j.holdCents ? <Money cents={j.holdCents} signed /> : "—"}</TableCell>
                      <TableCell className="text-right">{j.postedCents ? <Money cents={j.postedCents} signed /> : "—"}</TableCell>
                      <TableCell>
                        <LocalTime iso={j.effectiveAt} withSeconds />
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>
      </div>
    </section>
  );
}
