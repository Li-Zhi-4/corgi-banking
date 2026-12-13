"use client";

import { FlaskConical } from "lucide-react";
import { useState } from "react";
import {
  achReturnAction,
  achSettleAction,
  achSubmitAction,
  authorizeAction,
  expireAction,
  fundAction,
  incrementAction,
  injectDuplicateAction,
  openAccountAction,
  refundAction,
  replayAction,
  resetDemoAction,
  reverseAction,
  settleAction,
} from "@/app/actions/sandbox";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { centsToInputValue, formatCents } from "@/lib/money";
import { ACH_RETURN_REASONS } from "@/lib/sandbox/ach-reasons";
import type { DrawerOptions, OpenHold, OutboundPaymentOption, ReplayableEvent } from "@/lib/sandbox/options";
import { FaultSection } from "./fault-section";
import { ActionForm, LatestResultProvider, SelectField, TextField } from "./form-parts";
import { SyncButton } from "./sync-button";

/**
 * The Sandbox controls drawer: one shared component, titled "Simulated outside world". Everything in
 * it pretends to be someone outside the bank (a payroll company, a merchant) or, for the idempotency
 * demos, Increase's webhook delivery. It only offers actions that are valid right now.
 */

export interface DrawerAccount {
  name: string;
  cardLast4: string | null;
}

export function SandboxDrawer({
  account,
  options,
  role = "owner",
}: {
  account: DrawerAccount | null;
  options: DrawerOptions | null;
  /** Who the drawer is mounted for. Ops gets the fault tools as well (PLAN §A: fault tools are ops-only). */
  role?: "owner" | "ops";
}) {
  return (
    <Sheet>
      <SheetTrigger
        render={
          <button
            type="button"
            className="inline-flex h-11 items-center gap-2 rounded-full border border-dashed border-[#cc4a00] bg-white px-4 text-sm font-medium text-[#30313d] hover:bg-[#fff7ed] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#cc4a00]"
          />
        }
      >
        <FlaskConical className="size-[18px] text-[#cc4a00]" strokeWidth={1.75} aria-hidden />
        Sandbox controls
        <span className="rounded-full bg-[#ffedd5] px-2 py-0.5 text-[11px] font-medium text-[#7e2a0c]">Simulated</span>
      </SheetTrigger>
      <SheetContent className="w-full overflow-y-auto sm:max-w-lg data-[side=right]:sm:max-w-lg">
        <SheetHeader>
          <SheetTitle>Simulated outside world</SheetTitle>
          <SheetDescription>
            Nothing here is something the business does. Each action makes the Increase sandbox act like the outside world
            (a payroll company, a merchant, a webhook delivery), then syncs from Increase so the result shows.
          </SheetDescription>
        </SheetHeader>
        <LatestResultProvider>
          <div className="grid gap-6 px-4 pb-8">
            <AccountSection account={account} />
            {account && options ? (
              <>
                <Separator />
                <FundSection />
                <Separator />
                <MerchantSection options={options} cardLast4={account.cardLast4} />
                <Separator />
                <AchNetworkSection payments={options.outboundPayments} />
                <Separator />
                <IdempotencySection events={options.events} />
                <Separator />
                {role === "ops" ? (
                  <>
                    <FaultSection />
                    <Separator />
                  </>
                ) : null}
                <Section title="Sync from Increase" note="Pulls any events we haven't seen. Webhooks don't reach a local server.">
                  <SyncButton />
                </Section>
              </>
            ) : null}
          </div>
        </LatestResultProvider>
      </SheetContent>
    </Sheet>
  );
}

function Section({ title, note, children }: { title: string; note?: string; children: React.ReactNode }) {
  return (
    <section className="grid gap-3">
      <div className="grid gap-1">
        <h3 className="flex items-center gap-2 text-sm font-medium">
          {title} <Badge variant="outline">Simulated</Badge>
        </h3>
        {note ? <p className="text-xs text-muted-foreground">{note}</p> : null}
      </div>
      {children}
    </section>
  );
}

function SubSection({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="grid gap-2 rounded-lg border p-3">
      <h4 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{title}</h4>
      {children}
    </div>
  );
}

export function OpenAccountForm() {
  return (
    <ActionForm action={openAccountAction} submitLabel="Open account" pendingLabel="Opening at Increase…">
      <TextField label="Business name" name="name" defaultValue="Corgi Coffee Co" maxLength={60} required />
    </ActionForm>
  );
}

function AccountSection({ account }: { account: DrawerAccount | null }) {
  if (!account) {
    return (
      <Section title="Open account" note="Creates an Increase account, an account number and a card.">
        <OpenAccountForm />
      </Section>
    );
  }
  return (
    <Section
      title="Reset demo"
      note={`Archives ${account.name} (its ledger is kept: nothing is deleted), opens a fresh Increase account with a card, and funds it $500.00 from ACME PAYROLL, available at once.`}
    >
      <ActionForm action={resetDemoAction} submitLabel="Reset demo" pendingLabel="Opening a new account…" variant="outline" />
    </Section>
  );
}

function FundSection() {
  return (
    <Section title="Fund: inbound ACH credit" note="Someone sends the business money by ACH. Increase accepts it at once, or about 40 s after the time you set.">
      <ActionForm action={fundAction} submitLabel="Send ACH credit" pendingLabel="Sending…">
        <div className="grid grid-cols-2 gap-3">
          <TextField label="Amount ($)" name="amount" defaultValue="500.00" inputMode="decimal" required />
          <TextField label="Sender" name="sender" defaultValue="ACME PAYROLL" maxLength={16} required />
        </div>
        <TextField
          label="Available in (minutes)"
          name="availableInMinutes"
          defaultValue="2"
          inputMode="numeric"
          hint="Sets resolve_at. Leave blank or 0 to accept at once."
        />
      </ActionForm>
    </Section>
  );
}

const holdLabel = (h: OpenHold) => `${h.merchant ?? "Card hold"} · ${formatCents(-h.heldCents)} held`;

function MerchantSection({ options, cardLast4 }: { options: DrawerOptions; cardLast4: string | null }) {
  const { openHolds, settledCharges } = options;
  const [holdId, setHoldId] = useState(openHolds[0]?.pendingTransactionId ?? "");
  const selected = openHolds.find((h) => h.pendingTransactionId === holdId) ?? openHolds[0];
  const holdOptions = openHolds.map((h) => ({ value: h.pendingTransactionId, label: holdLabel(h) }));
  const selectedId = selected?.pendingTransactionId ?? "";
  const [chargeId, setChargeId] = useState(settledCharges[0]?.transactionId ?? "");
  const charge = settledCharges.find((c) => c.transactionId === chargeId) ?? settledCharges[0];

  return (
    <Section title={`Merchant: card ••${cardLast4 ?? "????"}`} note="A merchant charges, settles or refunds the business's card.">
      <SubSection title="Authorize">
        <ActionForm action={authorizeAction} submitLabel="Authorize" pendingLabel="Authorizing…">
          <div className="grid grid-cols-2 gap-3">
            <TextField label="Amount ($)" name="amount" defaultValue="80.00" inputMode="decimal" required />
            <TextField label="Merchant" name="merchant" defaultValue="BLUE BOTTLE COFFEE" maxLength={22} required />
          </div>
        </ActionForm>
      </SubSection>

      {selected ? (
        <SubSection title="Open hold">
          <SelectField label="Hold" name="hold" value={selectedId} onChange={setHoldId} options={holdOptions} />
          <div className="grid gap-4">
            <div className="grid gap-2">
              <p className="text-sm font-medium">Settle (final)</p>
              <p className="text-xs text-muted-foreground">
                Settles this amount, then releases whatever wasn&apos;t settled: two sandbox calls, a settlement then a reversal
                of the remainder.
              </p>
              <ActionForm action={settleAction} submitLabel="Settle" pendingLabel="Settling, then releasing the rest…">
                <input type="hidden" name="pendingTransactionId" value={selectedId} />
                <TextField key={selectedId} label="Amount ($)" name="amount" defaultValue={centsToInputValue(-selected.heldCents)} inputMode="decimal" required />
              </ActionForm>
            </div>
            <div className="grid gap-2">
              <p className="text-sm font-medium">Reverse the authorization</p>
              <ActionForm action={reverseAction} submitLabel="Reverse" pendingLabel="Reversing…" variant="outline">
                <input type="hidden" name="pendingTransactionId" value={selectedId} />
                <TextField key={selectedId} label="Amount ($)" name="amount" inputMode="decimal" hint="Leave blank to reverse all of it." />
              </ActionForm>
            </div>
            <div className="grid gap-2">
              <p className="text-sm font-medium">Increment</p>
              <ActionForm action={incrementAction} submitLabel="Increment" pendingLabel="Incrementing…" variant="outline">
                <input type="hidden" name="pendingTransactionId" value={selectedId} />
                <TextField key={selectedId} label="Increase the hold by ($)" name="amount" defaultValue="10.00" inputMode="decimal" required />
              </ActionForm>
            </div>
            <div className="grid gap-2">
              <p className="text-sm font-medium">Expire</p>
              <p className="text-xs text-muted-foreground">
                The authorization lapses without settling
                {selected.expiresAt ? ` (Increase would expire it on ${new Date(selected.expiresAt).toLocaleDateString()})` : ""}.
              </p>
              <ActionForm action={expireAction} submitLabel="Expire now" pendingLabel="Expiring…" variant="outline">
                <input type="hidden" name="pendingTransactionId" value={selectedId} />
              </ActionForm>
            </div>
          </div>
        </SubSection>
      ) : (
        <p className="text-xs text-muted-foreground">No open holds. Authorize first to settle, reverse, increment or expire.</p>
      )}

      {charge ? (
        <SubSection title="Refund a settled charge">
          <ActionForm action={refundAction} submitLabel="Refund" pendingLabel="Refunding…" variant="outline">
            <SelectField
              label="Charge"
              name="transactionId"
              value={charge.transactionId}
              onChange={setChargeId}
              options={settledCharges.map((c) => ({
                value: c.transactionId,
                label: `${c.merchant ?? "Card charge"} · ${formatCents(-c.postedCents)}${c.refundedCents ? ` (${formatCents(c.refundedCents)} refunded)` : ""}`,
              }))}
              hint="The merchant returns the money as a new transaction. The original charge is never edited."
            />
          </ActionForm>
        </SubSection>
      ) : null}
    </Section>
  );
}

const paymentLabel = (p: OutboundPaymentOption) =>
  `${formatCents(p.amountCents)} to ${p.payee} · ${p.settled ? "settled" : (p.increaseStatus ?? "pending").replaceAll("_", " ")}`;

function AchNetworkSection({ payments }: { payments: OutboundPaymentOption[] }) {
  const [paymentId, setPaymentId] = useState(payments[0]?.paymentId ?? "");
  const selected = payments.find((p) => p.paymentId === paymentId) ?? payments[0];
  const [reason, setReason] = useState<string>(ACH_RETURN_REASONS[0].reason);
  if (!selected) {
    return (
      <Section title="ACH network" note="The ACH network submits, settles or returns the business's outbound payments.">
        <p className="text-xs text-muted-foreground">No outbound payments yet. Send one from Payments.</p>
      </Section>
    );
  }
  const id = selected.paymentId;
  const canSubmit = selected.increaseStatus === "pending_submission";
  const submitted = selected.increaseStatus === "submitted";
  return (
    <Section title="ACH network" note="The ACH network submits, settles or returns the business's outbound payments.">
      <SelectField
        label="Payment"
        name="payment"
        value={id}
        onChange={setPaymentId}
        options={payments.map((p) => ({ value: p.paymentId, label: paymentLabel(p) }))}
      />
      <div className="grid gap-4">
        <div className="grid gap-2">
          <p className="text-sm font-medium">Submit</p>
          <p className="text-xs text-muted-foreground">Increase sends the transfer to the network. Balances don&apos;t change.</p>
          <ActionForm action={achSubmitAction} submitLabel="Submit" pendingLabel="Submitting…" variant="outline" disabled={!canSubmit}>
            <input type="hidden" name="paymentId" value={id} />
          </ActionForm>
        </div>
        <div className="grid gap-2">
          <p className="text-sm font-medium">Settle</p>
          <p className="text-xs text-muted-foreground">The hold becomes a posted debit. Needs Submit first.</p>
          <ActionForm action={achSettleAction} submitLabel="Settle" pendingLabel="Settling…" variant="outline" disabled={!submitted || selected.settled}>
            <input type="hidden" name="paymentId" value={id} />
          </ActionForm>
        </div>
        <div className="grid gap-2">
          <p className="text-sm font-medium">Return</p>
          <p className="text-xs text-muted-foreground">
            The receiving bank sends it back. Increase only returns a submitted transfer; before settlement it posts −X and +X at
            the same moment.
          </p>
          <ActionForm action={achReturnAction} submitLabel="Return" pendingLabel="Returning…" variant="outline" disabled={!submitted}>
            <input type="hidden" name="paymentId" value={id} />
            <SelectField
              label="Reason"
              name="reason"
              value={reason}
              onChange={setReason}
              options={ACH_RETURN_REASONS.map((r) => ({ value: r.reason, label: `${r.code} · ${r.label}` }))}
            />
          </ActionForm>
        </div>
      </div>
    </Section>
  );
}

const eventLabel = (e: ReplayableEvent) =>
  `${e.category}${e.sourceCategory ? ` (${e.sourceCategory})` : ""}${e.description ? ` · ${e.description}` : ""}`;

function defaultEvent(events: ReplayableEvent[]): string {
  const settlement = events.find((e) => e.category === "transaction.created" && e.sourceCategory === "card_settlement");
  return (settlement ?? events[0])?.eventId ?? "";
}

function IdempotencySection({ events }: { events: ReplayableEvent[] }) {
  const [eventId, setEventId] = useState(() => defaultEvent(events));
  const selected = events.find((e) => e.eventId === eventId)?.eventId ?? defaultEvent(events);
  return (
    <Section
      title="Idempotency demos"
      note="Deliver an event to our own webhook endpoint again, signed with our secret, to show it can't move money twice."
    >
      {events.length === 0 ? (
        <p className="text-xs text-muted-foreground">No stored events yet. Fund or authorize first.</p>
      ) : (
        <>
          <SelectField
            label="Stored event"
            name="event"
            value={selected}
            onChange={setEventId}
            options={events.map((e) => ({ value: e.eventId, label: eventLabel(e) }))}
          />
          <div className="grid gap-4">
            <div className="grid gap-2">
              <p className="text-sm font-medium">Replay event (same event ID)</p>
              <p className="text-xs text-muted-foreground">Re-posts the stored body with the same ID and a fresh signature. Expect duplicate_ignored.</p>
              <ActionForm action={replayAction} submitLabel="Replay event" pendingLabel="Delivering…" variant="outline">
                <input type="hidden" name="eventId" value={selected} />
              </ActionForm>
            </div>
            <div className="grid gap-2">
              <p className="text-sm font-medium">Inject duplicate with a new event ID</p>
              <p className="text-xs text-muted-foreground">
                A forged event, labelled demo_forged_event_…, pointing at the same Increase object. Expect applied, with no new journal.
              </p>
              <ActionForm action={injectDuplicateAction} submitLabel="Inject duplicate" pendingLabel="Delivering…" variant="outline">
                <input type="hidden" name="eventId" value={selected} />
              </ActionForm>
            </div>
          </div>
        </>
      )}
    </Section>
  );
}
