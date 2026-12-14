"use client";

import { useActionState, useId, useState } from "react";
import { sendPaymentAction } from "@/app/actions/payments";
import { Money } from "@/components/owner/money";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { parseDollarsToCents } from "@/lib/money";

interface Payee {
  id: string;
  label: string;
}

/**
 * Send ACH payment: amount, payee and memo, then a confirmation step that shows the available
 * balance after the payment. `idempotencyKey` was made on the server when the page rendered and
 * travels in a hidden field, so submitting this form twice sends one payment.
 */
export function SendPaymentForm({
  payees,
  availableCents,
  idempotencyKey,
  defaultPayeeId,
  returnTo,
}: {
  payees: Payee[];
  availableCents: number;
  idempotencyKey: string;
  /** Pre-selects Pay to, e.g. when opened from a row in the Recipients table. */
  defaultPayeeId?: string;
  /** The page to land on after sending, where the new transfer's sheet opens. */
  returnTo?: string;
}) {
  const ids = { amount: useId(), payee: useId(), memo: useId() };
  const [amount, setAmount] = useState("120.00");
  const [payeeId, setPayeeId] = useState(payees.find((p) => p.id === defaultPayeeId)?.id ?? payees[0]?.id ?? "");
  const [memo, setMemo] = useState("");
  const [reviewing, setReviewing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [state, action, pending] = useActionState(sendPaymentAction, null);

  const cents = parseDollarsToCents(amount);
  const payee = payees.find((p) => p.id === payeeId);

  function review(event: React.FormEvent) {
    event.preventDefault();
    if (!cents) return setError("Enter an amount in dollars, like 120 or 120.00.");
    if (!payee) return setError("Pick a linked bank account to pay.");
    if (cents > availableCents) return setError("That's more than your available balance.");
    setError(null);
    setReviewing(true);
  }

  if (reviewing && cents && payee) {
    return (
      <form action={action} className="grid gap-4">
        <input type="hidden" name="idempotencyKey" value={idempotencyKey} />
        {returnTo ? <input type="hidden" name="returnTo" value={returnTo} /> : null}
        <input type="hidden" name="amount" value={amount} />
        <input type="hidden" name="externalAccountId" value={payee.id} />
        <input type="hidden" name="memo" value={memo} />
        <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 text-sm">
          <dt className="text-muted-foreground">Pay</dt>
          <dd>{payee.label}</dd>
          <dt className="text-muted-foreground">Amount</dt>
          <dd>
            <Money cents={cents} />
          </dd>
          <dt className="text-muted-foreground">Memo</dt>
          <dd>{memo || "—"}</dd>
          <dt className="text-muted-foreground">Available now</dt>
          <dd>
            <Money cents={availableCents} />
          </dd>
          <dt className="font-medium">Available after</dt>
          <dd className="font-medium">
            <Money cents={availableCents - cents} />
          </dd>
        </dl>
        <p className="text-xs text-muted-foreground">
          The amount is held from your available balance straight away, and leaves the ledger when the transfer settles.
        </p>
        {state && !state.ok ? (
          <p role="alert" className="text-sm text-destructive">
            {state.message}
          </p>
        ) : null}
        <div className="flex gap-2">
          <Button type="submit" disabled={pending}>
            {pending ? "Sending…" : "Confirm and send"}
          </Button>
          <Button type="button" variant="outline" disabled={pending} onClick={() => setReviewing(false)}>
            Back
          </Button>
        </div>
        {/* sendPayment waits until the hold is in our books, so Available is right when the sheet closes. */}
        {pending ? (
          <p role="status" className="text-xs text-muted-foreground">
            Sent to Increase. Waiting for it to place the hold, which can take up to 30 seconds…
          </p>
        ) : null}
      </form>
    );
  }

  return (
    <form onSubmit={review} className="grid max-w-md gap-4">
      <div className="grid gap-1.5">
        <Label htmlFor={ids.payee}>Pay to</Label>
        <select
          id={ids.payee}
          value={payeeId}
          onChange={(e) => setPayeeId(e.target.value)}
          className="h-8 rounded-lg border border-input bg-transparent px-2.5 text-sm"
        >
          {payees.map((p) => (
            <option key={p.id} value={p.id}>
              {p.label}
            </option>
          ))}
        </select>
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor={ids.amount}>Amount ($)</Label>
        <Input id={ids.amount} value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" required />
        <p className="text-xs text-muted-foreground">
          Available: <Money cents={availableCents} />
        </p>
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor={ids.memo}>Memo (optional)</Label>
        <Input id={ids.memo} value={memo} onChange={(e) => setMemo(e.target.value)} maxLength={80} />
      </div>
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      <div>
        <Button type="submit">Review transfer</Button>
      </div>
    </form>
  );
}
