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

/** The Send transfer sheet, opened from Overview and Transfers (`?sheet=send`). */
export function SendSheet({
  payees,
  availableCents,
  closeHref,
  defaultPayeeId,
}: {
  payees: Payee[];
  availableCents: number;
  closeHref: string;
  defaultPayeeId?: string;
}) {
  // One key per opening of the sheet: submitting twice sends one payment; reopening starts a new one.
  const [idempotencyKey] = useState(() => crypto.randomUUID());

  return (
    <Sheet kind="ACH transfer" title="Send transfer" closeHref={closeHref}>
      <SheetSection className="grid gap-1">
        <div className="text-xs text-muted-foreground">Available to send</div>
        <div className="text-[32px] font-medium leading-tight tracking-tight tabular-nums">
          <Money cents={availableCents} />
        </div>
        <p className="text-sm text-[#4e4e4e]">Sent by ACH to one of your recipients. It&apos;s held from available until it settles.</p>
      </SheetSection>
      <SheetSection>
        {payees.length > 0 ? (
          <SendPaymentForm payees={payees} availableCents={availableCents} idempotencyKey={idempotencyKey} defaultPayeeId={defaultPayeeId} returnTo={closeHref} />
        ) : (
          <div className="grid gap-3">
            <p className="text-sm text-[#4e4e4e]">No recipients yet. Link your own bank account, or add someone else&apos;s from Transfers → Recipients.</p>
            <LinkBankButton label="Link your bank account" />
          </div>
        )}
      </SheetSection>
    </Sheet>
  );
}
