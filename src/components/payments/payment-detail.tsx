import { LocalTime } from "@/components/owner/local-time";
import { Money } from "@/components/owner/money";
import { Sheet, SheetSection } from "@/components/owner/sheet";
import { PaymentStatusBadge } from "@/components/payments/payment-status";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { Db } from "@/lib/db/client";
import { linkedLabel } from "@/lib/payments/link-bank";
import { type PaymentJournal, type PaymentRow, type TimelineState, getPaymentByTransferId, getPaymentJournals, paymentTimeline } from "@/lib/payments/read";
import { type DotState, Timeline, TimelineItem } from "@/components/owner/timeline";


const KIND_LABEL: Record<string, string> = {
  hold_placed: "Hold placed",
  hold_changed: "Hold changed",
  hold_released: "Hold released",
  ach_out_posted: "Payment posted",
  ach_out_returned: "Payment returned",
};

/** A payment's steps at the bank: pending → submitted → completed (or returned). */
export function PaymentTimeline({ payment }: { payment: PaymentRow }) {
  const steps = paymentTimeline(payment);
  const latest = steps.findLastIndex((step) => step.state !== "upcoming");
  const dot = (state: TimelineState, i: number): DotState =>
    state === "failed" ? "failed" : state === "upcoming" ? "upcoming" : i === latest ? "latest" : "done";
  return (
    <Timeline>
      {steps.map((step, i) => (
        <TimelineItem
          key={step.label}
          state={dot(step.state, i)}
          title={step.label}
          at={step.at ? <LocalTime iso={step.at.toISOString()} withSeconds /> : null}
          last={i === steps.length - 1}
        >
          {step.detail ? <span className="text-[13px] text-[#4e4e4e]">{step.detail}</span> : null}
        </TimelineItem>
      ))}
    </Timeline>
  );
}

/** The ledger entries a payment made: its hold, the posting, any return. `compact` stacks them for a sheet. */
export function PaymentEffectTable({ journals, compact = false }: { journals: PaymentJournal[]; compact?: boolean }) {
  if (journals.length === 0) return <p className="text-sm text-muted-foreground">Nothing in the ledger yet.</p>;
  if (compact) {
    return (
      <ul className="grid divide-y divide-[#f0f1f3]">
        {journals.map((j) => (
          <li key={j.id} className="grid gap-0.5 py-2.5 first:pt-0 last:pb-0">
            <div className="flex items-baseline gap-3 text-sm">
              <span className="font-medium">{KIND_LABEL[j.kind] ?? j.kind}</span>
              <span className="ml-auto tabular-nums">
                {j.holdCents ? (
                  <>
                    Holds <Money cents={j.holdCents} signed />
                  </>
                ) : (
                  <>
                    Ledger <Money cents={j.postedCents} signed />
                  </>
                )}
              </span>
            </div>
            <span className="text-xs text-muted-foreground">
              <LocalTime iso={j.effectiveAt} withSeconds />
            </span>
          </li>
        ))}
      </ul>
    );
  }
  return (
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
            <TableCell className="whitespace-normal">
              <LocalTime iso={j.effectiveAt} withSeconds />
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

/**
 * The sheet for one outbound payment, opened from a History or Recent activity row
 * (`?payment=<Increase ACH transfer ID>`). Renders nothing if the ID isn't one of this account's.
 */
export async function PaymentSheet({ db, businessAccountId, transferId, closeHref }: { db: Db; businessAccountId: string; transferId: string; closeHref: string }) {
  const payment = await getPaymentByTransferId(db, businessAccountId, transferId);
  if (!payment) return null;
  const journals = await getPaymentJournals(db, businessAccountId, transferId);

  return (
    <Sheet kind={`ACH payment · to ${linkedLabel(payment.payee)}`} title={payment.memo ? `“${payment.memo}”` : "Outbound payment"} closeHref={closeHref}>
      <SheetSection className="grid gap-2">
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-[32px] font-medium leading-tight tracking-tight tabular-nums">
            <Money cents={-payment.amountCents} />
          </span>
          <PaymentStatusBadge status={payment.status} submitted={payment.submittedAt !== null} />
        </div>
        <code className="break-all font-mono text-xs text-muted-foreground">{transferId}</code>
      </SheetSection>
      <SheetSection className="grid gap-4">
        <h3 className="text-sm font-medium text-[#30313d]">What happened</h3>
        <PaymentTimeline payment={payment} />
      </SheetSection>
      <SheetSection className="grid gap-3">
        <h3 className="text-sm font-medium text-[#30313d]">Effect on your balances</h3>
        <PaymentEffectTable journals={journals} compact />
      </SheetSection>
    </Sheet>
  );
}
