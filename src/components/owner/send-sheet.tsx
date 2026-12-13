"use client";

import { useState } from "react";
import { Money } from "@/components/owner/money";
import { LinkBankButton } from "@/components/payments/link-bank-button";
import { SendPaymentForm } from "@/components/payments/send-payment-form";
import { Sheet, SheetSection } from "./sheet";

interface Payee {
  id: string;
  label: string;
}

/** The Send payment sheet: the same ACH payment form as the Payments page. */
export function SendSheet({ payees, availableCents, closeHref }: { payees: Payee[]; availableCents: number; closeHref: string }) {
  // One key per opening of the sheet: submitting twice sends one payment; reopening starts a new one.
  const [idempotencyKey] = useState(() => crypto.randomUUID());

  return (
    <Sheet kind="ACH payment" title="Send payment" closeHref={closeHref}>
      <SheetSection className="grid gap-1">
        <div className="text-xs text-muted-foreground">Available to send</div>
        <div className="text-[32px] font-medium leading-tight tracking-tight tabular-nums">
          <Money cents={availableCents} />
        </div>
        <p className="text-sm text-[#4e4e4e]">Paid by ACH to a bank account linked through Plaid.</p>
      </SheetSection>
      <SheetSection>
        {payees.length > 0 ? (
          <SendPaymentForm payees={payees} availableCents={availableCents} idempotencyKey={idempotencyKey} />
        ) : (
          <div className="grid gap-3">
            <p className="text-sm text-[#4e4e4e]">No bank linked yet. Link one to send ACH payments.</p>
            <LinkBankButton />
          </div>
        )}
      </SheetSection>
    </Sheet>
  );
}
