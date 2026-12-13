import { Landmark, Send, UserRound } from "lucide-react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { LocalTime } from "@/components/owner/local-time";
import { Money } from "@/components/owner/money";
import { PaymentSheet } from "@/components/payments/payment-detail";
import { PaymentStatusBadge } from "@/components/payments/payment-status";
import { AddRecipientMenu } from "@/components/owner/add-recipient-menu";
import { AddRecipientSheet } from "@/components/owner/add-recipient-sheet";
import { SendSheet } from "@/components/owner/send-sheet";
import { SEND_SHEET_PARAM, SEND_SHEET_VALUE } from "@/components/owner/send-sheet-url";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { getBalances } from "@/lib/ledger/balances";
import { getLinkedAccounts, linkedLabel } from "@/lib/payments/link-bank";
import { listPayments, returnReasonLabel } from "@/lib/payments/read";
import { loadOwner } from "@/lib/owner/load";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export default async function PaymentsPage({ searchParams }: PageProps<"/app/payments">) {
  const query = await searchParams;
  const sendOpen = query[SEND_SHEET_PARAM] === SEND_SHEET_VALUE;
  const addOpen = query[SEND_SHEET_PARAM] === "recipient";
  const tab: "sent" | "recipients" = query.tab === "recipients" ? "recipients" : "sent";
  const toParam = typeof query.to === "string" ? query.to : undefined;
  const paymentParam = typeof query.payment === "string" ? query.payment : null;
  // The page as it is now, which the Send transfer sheet opens from and closes back to.
  const base = tab === "recipients" ? "/app/payments?tab=recipients" : "/app/payments";
  const withParams = (params: string) => `${base}${base.includes("?") ? "&" : "?"}${params}`;
  const { db, account } = await loadOwner();
  if (!account) redirect("/app");
  const [linked, balances, payments] = await Promise.all([
    getLinkedAccounts(db, account.id),
    getBalances(db, account.id),
    listPayments(db, account.id),
  ]);

  return (
    <section className="grid gap-8">
      <div className="grid gap-4">
        <div className="grid gap-1">
          <h1 className="text-xl font-semibold">Transfers</h1>
          <p className="text-sm text-muted-foreground">
            Money you send from this account by bank transfer (ACH). Card purchases are on the Card page; everything is in
            Transactions.
          </p>
        </div>
        <div className="flex flex-wrap items-start gap-2">
          <Link
            href={withParams(`${SEND_SHEET_PARAM}=${SEND_SHEET_VALUE}`)}
            scroll={false}
            className="inline-flex h-9 items-center gap-2 rounded-full bg-[#cc4a00] px-4 text-sm font-medium text-white hover:bg-[#b34100]"
          >
            <Send className="size-4" aria-hidden />
            Send transfer
          </Link>
          <AddRecipientMenu manualHref={withParams(`${SEND_SHEET_PARAM}=recipient`)} />
          <nav aria-label="Transfers view" className="ml-auto inline-flex rounded-full bg-[#f0f1f3] p-1">
            {(
              [
                ["sent", "Sent transfers", "/app/payments", payments.length],
                ["recipients", "Recipients", "/app/payments?tab=recipients", linked.length],
              ] as const
            ).map(([id, label, href, count]) => (
              <Link
                key={id}
                href={href}
                scroll={false}
                aria-current={tab === id ? "page" : undefined}
                className={
                  tab === id
                    ? "inline-flex h-8 items-center gap-1.5 rounded-full bg-white px-3 text-sm font-medium text-[#191919] shadow-sm"
                    : "inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-sm font-medium text-[#4e4e4e] hover:text-[#191919]"
                }
              >
                {label}
                <span className="text-xs text-muted-foreground tabular-nums">{count}</span>
              </Link>
            ))}
          </nav>
        </div>
      </div>

      <div className="grid gap-4">
        {tab === "sent" ? (
          <>
        {payments.length === 0 ? (
              <p className="text-sm text-muted-foreground">No transfers yet.</p>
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
                    <TableRow key={p.id} className="relative cursor-pointer">
                      <TableCell className="font-medium">
                        <Link
                          href={withParams(`payment=${p.id}`)}
                          scroll={false}
                          className="after:absolute after:inset-0 hover:text-[#cc4a00] focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:outline-[#cc4a00]"
                        >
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
          </>
        ) : (
          <RecipientsTable linked={linked} payments={payments} sendHref={(id) => withParams(`${SEND_SHEET_PARAM}=${SEND_SHEET_VALUE}&to=${encodeURIComponent(id)}`)} />
        )}
      </div>
      {addOpen ? <AddRecipientSheet closeHref={base} /> : null}
      {paymentParam ? <PaymentSheet db={db} businessAccountId={account.id} paymentRef={paymentParam} closeHref={base} /> : null}
      {sendOpen ? (
        <SendSheet
          key={toParam ?? "send"}
          payees={linked.map((a) => ({ id: a.id, label: linkedLabel(a) }))}
          availableCents={balances.availableCents}
          closeHref={base}
          defaultPayeeId={toParam}
        />
      ) : null}
    </section>
  );
}

/**
 * Who transfers can go to. Each is the owner's own account at another bank, linked through Plaid.
 * Clicking a row opens Send transfer with that recipient already in Pay to.
 */
function RecipientsTable({
  linked,
  payments,
  sendHref,
}: {
  linked: Awaited<ReturnType<typeof getLinkedAccounts>>;
  payments: Awaited<ReturnType<typeof listPayments>>;
  sendHref: (id: string) => string;
}) {
  if (linked.length === 0) {
    return <p className="text-sm text-muted-foreground">No recipients yet. Use Add recipient to add one.</p>;
  }
  return (
    <div className="grid gap-2">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Recipient</TableHead>
            <TableHead>Account holder</TableHead>
            <TableHead>Type</TableHead>
            <TableHead className="text-right">Transfers</TableHead>
            <TableHead className="text-right">Total sent</TableHead>
            <TableHead>Added</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {linked.map((a) => {
            const sent = payments.filter((p) => p.payee.id === a.id && p.status !== "failed" && p.status !== "returned");
            const total = sent.reduce((sum, p) => sum + p.amountCents, 0);
            return (
              <TableRow key={a.id} className="relative cursor-pointer">
                <TableCell className="font-medium">
                  <Link
                    href={sendHref(a.id)}
                    scroll={false}
                    aria-label={`Send a transfer to ${linkedLabel(a)}`}
                    className="flex items-center gap-2 after:absolute after:inset-0 hover:text-[#cc4a00] focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:outline-[#cc4a00]"
                  >
                    <span aria-hidden className="grid size-7 place-items-center rounded-full bg-[#fff1e8] text-[#cc4a00]">
                      {a.source === "plaid" ? <Landmark className="size-3.5" /> : <UserRound className="size-3.5" />}
                    </span>
                    {linkedLabel(a)}
                  </Link>
                </TableCell>
                <TableCell>{a.holderName ?? "—"}</TableCell>
                <TableCell className="text-muted-foreground">{a.source === "plaid" ? "Your account · Plaid" : "Added by account number"}</TableCell>
                <TableCell className="text-right tabular-nums">{sent.length}</TableCell>
                <TableCell className="text-right">
                  <Money cents={-total} />
                </TableCell>
                <TableCell>
                  <LocalTime iso={a.createdAt.toISOString()} />
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}
