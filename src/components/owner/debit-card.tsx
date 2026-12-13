"use client";

import { useEffect, useState, useTransition } from "react";
import { type CardDetailsResult, revealCardDetailsAction } from "@/app/actions/card";
import { cn } from "@/lib/utils";

const HIDE_AFTER_MS = 60_000;

type Revealed = Extract<CardDetailsResult, { ok: true }>;
type Field = "number" | "expiry" | "cvc";

/**
 * A picture of the business's debit card. Click the number to reveal the full details (fetched from
 * Increase, never stored); click a revealed value to copy it. The details hide again after a minute.
 */
export function DebitCard({
  last4,
  expMonth,
  expYear,
  status,
  className,
}: {
  last4: string | null;
  expMonth: number | null;
  expYear: number | null;
  status: string | null;
  className?: string;
}) {
  const [details, setDetails] = useState<Revealed | null>(null);
  const [copied, setCopied] = useState<Field | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  useEffect(() => {
    if (!details) return;
    const timer = window.setTimeout(() => setDetails(null), HIDE_AFTER_MS);
    return () => window.clearTimeout(timer);
  }, [details]);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(null), 1500);
    return () => window.clearTimeout(timer);
  }, [copied]);

  function reveal() {
    setMessage(null);
    startTransition(async () => {
      const result = await revealCardDetailsAction();
      if (result.ok) setDetails(result);
      else setMessage(result.message);
    });
  }

  async function copy(field: Field) {
    if (!details) return;
    const value = field === "number" ? details.number.replace(/\s/g, "") : details[field];
    try {
      await navigator.clipboard.writeText(value);
      setCopied(field);
    } catch {
      setMessage("Couldn't copy. Select the text instead.");
    }
  }

  function onClick(field: Field) {
    if (details) void copy(field);
    else reveal();
  }

  const active = status === "active";
  const storedExpiry = expMonth && expYear ? `${String(expMonth).padStart(2, "0")}/${String(expYear).slice(-2)}` : "••/••";
  const number = details ? groupDigits(details.number) : `•••• •••• •••• ${last4 ?? "••••"}`;
  const hint = (field: Field) => (details ? (copied === field ? "Copied" : "Click to copy") : "Click to reveal");
  const fieldButton = "cursor-pointer rounded px-1 -mx-1 text-left hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-white/70 disabled:cursor-wait";

  return (
    <div className={cn("grid w-[248px] gap-1.5", className)}>
      <div className="relative pt-3">
        {/* The lighter card peeking out behind, as in a wallet. */}
        <div aria-hidden className="absolute inset-x-3 top-0 h-10 rounded-xl border border-[#e4e4e7] bg-[#f0f1f5]" />
        <div className="relative flex aspect-[1.586] flex-col justify-between overflow-hidden rounded-xl bg-[linear-gradient(135deg,#3b3a4f_0%,#25243a_55%,#1c1b2e_100%)] p-4 text-white shadow-[0_6px_16px_rgba(25,25,40,0.25)]">
          <div aria-hidden className="pointer-events-none absolute -right-10 -top-12 size-44 rounded-full border border-white/10" />
          <div aria-hidden className="pointer-events-none absolute -right-4 -top-6 size-32 rounded-full border border-white/10" />
          <div className="flex items-start justify-between">
            <span className={cn("text-xs font-medium", active ? "text-white" : "text-white/60")}>{active ? "Active" : (status ?? "Unknown")}</span>
            <span className="text-sm font-semibold tracking-wide">Corgi</span>
          </div>
          <span aria-hidden className="h-7 w-9 rounded-md bg-[linear-gradient(135deg,#e9e9ee,#b9b9c4)]" />
          <div className="grid gap-1">
            <button
              type="button"
              onClick={() => onClick("number")}
              disabled={pending}
              title={hint("number")}
              aria-label={details ? `Card number ${number}. ${hint("number")}` : `Card ending ${last4 ?? "unknown"}. Click to reveal the full details`}
              className={cn(fieldButton, "justify-self-start font-mono text-[13px] tracking-[0.12em] tabular-nums")}
            >
              {pending ? "Revealing…" : copied === "number" ? "Copied ✓" : number}
            </button>
            <div className="flex items-end justify-between text-[11px] text-white/70">
              <span className="flex gap-3">
                <button type="button" onClick={() => onClick("expiry")} disabled={pending} title={hint("expiry")} aria-label={`Expiry ${details?.expiry ?? storedExpiry}. ${hint("expiry")}`} className={fieldButton}>
                  Exp <span className="text-white/90 tabular-nums">{copied === "expiry" ? "Copied ✓" : (details?.expiry ?? storedExpiry)}</span>
                </button>
                <button type="button" onClick={() => onClick("cvc")} disabled={pending} title={hint("cvc")} aria-label={details ? `CVC ${details.cvc}. ${hint("cvc")}` : "CVC hidden. Click to reveal"} className={fieldButton}>
                  CVC <span className="text-white/90 tabular-nums">{copied === "cvc" ? "Copied ✓" : (details?.cvc ?? "•••")}</span>
                </button>
              </span>
              <span className="text-[10px] font-semibold uppercase tracking-[0.18em] text-white/90">Debit</span>
            </div>
          </div>
        </div>
      </div>
      <p role="status" className="min-h-4 text-xs text-muted-foreground">
        {message ?? (details ? "Click a detail to copy it. Hides again in a minute." : "Click the number to reveal the card details.")}
      </p>
    </div>
  );
}

function groupDigits(pan: string): string {
  return pan.replace(/\s/g, "").replace(/(.{4})(?=.)/g, "$1 ");
}
