import { randomUUID } from "node:crypto";
import Link from "next/link";
import { redirect } from "next/navigation";
import { LocalTime } from "@/components/owner/local-time";
import { Money } from "@/components/owner/money";
import { LinkBankButton } from "@/components/payments/link-bank-button";
import { PaymentStatusBadge } from "@/components/payments/payment-status";
import { SendPaymentForm } from "@/components/payments/send-payment-form";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { getBalances } from "@/lib/ledger/balances";
import { getLinkedAccounts, linkedLabel } from "@/lib/payments/link-bank";
import { listPayments, returnReasonLabel } from "@/lib/payments/read";
import { loadOwner } from "@/lib/owner/load";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export default async function PaymentsPage() {
  const { db, account } = await loadOwner();
  if (!account) redirect("/app");
  const [linked, balances, payments] = await Promise.all([
    getLinkedAccounts(db, account.id),
    getBalances(db, account.id),
    listPayments(db, account.id),
  ]);

  return (
    <section className="grid gap-6">
      <div className="grid gap-1">
        <h1 className="text-xl font-semibold">Payments</h1>
        <p className="text-sm text-muted-foreground">Pay out by ACH to a bank account you&apos;ve linked through Plaid.</p>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Linked bank</CardTitle>
            <CardDescription>The account ACH payments go to. Linked through Plaid (sandbox).</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4">
            {linked.length > 0 ? (
              <ul className="grid gap-1 text-sm">
                {linked.map((a) => (
                  <li key={a.id} className="flex items-center gap-2">
                    <Badge variant="secondary">Linked</Badge> {linkedLabel(a)}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-muted-foreground">No bank linked yet.</p>
            )}
            <LinkBankButton label={linked.length > 0 ? "Link another bank" : "Link bank with Plaid"} />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Send ACH payment</CardTitle>
            <CardDescription>You&apos;ll see your available balance after the payment before you confirm.</CardDescription>
          </CardHeader>
          <CardContent>
            {linked.length > 0 ? (
              <SendPaymentForm
                payees={linked.map((a) => ({ id: a.id, label: linkedLabel(a) }))}
                availableCents={balances.availableCents}
                idempotencyKey={randomUUID()}
              />
            ) : (
              <p className="text-sm text-muted-foreground">Link a bank first.</p>
            )}
          </CardContent>
        </Card>
      </div>

      <div className="grid gap-3">
        <h2 className="text-base font-semibold">Outbound payments</h2>
        {payments.length === 0 ? (
          <p className="text-sm text-muted-foreground">No payments yet.</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>To</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Amount</TableHead>
                <TableHead>Memo</TableHead>
                <TableHead>Created</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {payments.map((p) => (
                <TableRow key={p.id}>
                  <TableCell className="font-medium">
                    <Link href={`/app/payments/${p.id}`} className="underline-offset-4 hover:underline">
                      {linkedLabel(p.payee)}
                    </Link>
                  </TableCell>
                  <TableCell>
                    <span className="flex items-center gap-2">
                      <PaymentStatusBadge status={p.status} submitted={p.submittedAt !== null} />
                      {p.status === "returned" ? <span className="text-xs text-muted-foreground">{returnReasonLabel(p.returnReasonCode)}</span> : null}
                    </span>
                  </TableCell>
                  <TableCell className="text-right">
                    <Money cents={-p.amountCents} />
                  </TableCell>
                  <TableCell className="text-muted-foreground">{p.memo ?? "—"}</TableCell>
                  <TableCell>
                    <LocalTime iso={p.createdAt.toISOString()} withSeconds />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </div>
    </section>
  );
}
