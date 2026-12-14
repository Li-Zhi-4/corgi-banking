import Link from "next/link";
import type { HistoryKind, HistoryRow } from "@/lib/activity/history";
import { getRowJournals, type RowJournal } from "@/lib/activity/row-journals";
import type { Db } from "@/lib/db/client";
import { RowAmount, RowDetail } from "./history-table";
import { LocalTime } from "./local-time";
import { Money } from "./money";
import { Sheet, SheetSection } from "./sheet";
import { StatusChip } from "./status-chip";
import { Timeline, TimelineItem } from "./timeline";

const KIND_LABEL: Record<HistoryKind, string> = {
  card: "Card purchase",
  refund: "Card refund",
  inbound_ach: "ACH deposit",
  ach_out: "ACH payment",
  declined: "Declined card authorization",
  other: "Other ledger entry",
};

/** Plain-words names for journal kinds, as the owner sees them. */
const STEP_LABEL: Record<string, string> = {
  hold_placed: "Hold placed",
  hold_changed: "Hold changed",
  hold_released: "Hold released",
  card_settlement: "Charge settled",
  card_refund: "Refund posted",
  card_dispute: "Dispute",
  inbound_ach_credit: "Deposit posted",
  inbound_ach_returned: "Deposit returned",
  ach_out_posted: "Payment posted",
  ach_out_returned: "Payment returned",
  unmapped: "Posted to suspense",
  adjustment: "Adjustment by ops",
};

const STEP_TEXT: Record<string, string> = {
  inbound_ach_credit: "The bank accepted the deposit, so it's in the ledger and spendable.",
  inbound_ach_returned: "The deposit was sent back.",
  unmapped: "Increase posted something we have no category for. Ops will review it.",
  adjustment: "A correction approved by two ops reviewers.",
};

/** One sentence per step, with the step's own amount, so the steps add up to what the row shows. */
function stepText(j: RowJournal, settled: boolean): React.ReactNode {
  const hold = <Money cents={Math.abs(j.holdCents)} />;
  const posted = <Money cents={Math.abs(j.postedCents)} />;
  switch (j.kind) {
    case "hold_placed":
      return <>Reserved {hold} from your available balance. The ledger balance doesn&apos;t change yet.</>;
    case "hold_changed":
      return j.holdCents > 0 ? (
        <>{hold} came off the hold: the merchant settled or cancelled part of it.</>
      ) : (
        <>The merchant raised the hold by {hold}.</>
      );
    case "hold_released":
      return settled ? (
        <>The rest of the hold, {hold}, is free to spend again.</>
      ) : (
        <>The hold ended with no charge (cancelled or expired): {hold} is free to spend again.</>
      );
    case "card_settlement":
      return <>The merchant settled the charge: {posted} left your ledger balance.</>;
    case "card_refund":
      return <>The merchant sent {posted} back to your account.</>;
    default:
      return STEP_TEXT[j.kind] ?? null;
  }
}

/**
 * The sheet for one History row (`?row=<row key>`): what it is, its status and amount, then each
 * ledger entry behind it, oldest first. Outbound payments have their own, richer `PaymentSheet`.
 */
export async function RowSheet({
  db,
  businessAccountId,
  row,
  refunds = [],
  sheetBase,
  closeHref,
  cardLast4,
}: {
  db: Db;
  businessAccountId: string;
  row: HistoryRow;
  /** Refund rows linked to this purchase: their steps end its timeline. */
  refunds?: HistoryRow[];
  sheetBase: string;
  closeHref: string;
  cardLast4: string | null;
}) {
  const refundKeyByJournal = new Map(refunds.flatMap((r) => r.journalIds.map((id) => [id, r.key] as const)));
  const journals = await getRowJournals(db, businessAccountId, [...row.journalIds, ...refundKeyByJournal.keys()]);
  const settled = journals.some((j) => j.kind === "card_settlement");
  const onCard = (row.kind === "card" || row.kind === "refund" || row.kind === "declined") && cardLast4;
  const kind = `${KIND_LABEL[row.kind]}${onCard ? ` · card ••${cardLast4}` : ""}`;
  const href = (key: string) => `${sheetBase}${sheetBase.includes("?") ? "&" : "?"}row=${encodeURIComponent(key)}`;

  const steps: {
    key: string;
    title: string;
    text: React.ReactNode;
    at: string | null;
    dateOnly?: boolean;
    amounts?: React.ReactNode;
    upcoming?: boolean;
    fallback?: boolean;
    failed?: boolean;
  }[] =
    journals.map((j) => ({
      key: `j${j.id}`,
      title: STEP_LABEL[j.kind] ?? j.kind,
      text: refundKeyByJournal.has(j.id) ? (
        <>
          {stepText(j, settled)}{" "}
          <Link className="underline underline-offset-2" href={href(refundKeyByJournal.get(j.id)!)}>
            Open the refund
          </Link>
        </>
      ) : (
        stepText(j, settled)
      ),
      at: j.effectiveAt,
      amounts: (
        <>
          {j.postedCents ? (
            <>
              Ledger <Money cents={j.postedCents} signed />
            </>
          ) : null}
          {j.postedCents && j.holdCents ? " · " : null}
          {j.holdCents ? (
            <>
              Holds <Money cents={j.holdCents} signed />
            </>
          ) : null}
        </>
      ),
    }));
  if (row.status === "Declined") {
    steps.push({ key: "declined", title: "Declined by the bank", text: "Increase refused the authorization, so no money was reserved or moved.", at: row.startedAt, failed: true });
  }
  if (row.status === "Incoming") {
    steps.push({ key: "incoming", title: "Deposit on its way", text: "Increase has it but hasn't accepted it yet, so it isn't spendable.", at: row.startedAt });
    steps.push({ key: "expected", title: "Expected to arrive", text: "It joins the ledger and becomes available then.", at: row.expectedAt, upcoming: true });
  }
  // A card hold that hasn't settled: what happens next is up to the merchant, so we don't guess
  // which. The one thing we do know is the fallback: if nothing happens, the hold expires.
  if (row.kind === "card" && row.status === "Hold") {
    steps.push({
      key: "waiting",
      title: "Waiting for the merchant",
      text: "They'll settle it (the final amount can differ, e.g. with a tip) or cancel it.",
      at: null,
      upcoming: true,
    });
    if (row.holdExpiresAt) {
      steps.push({
        key: "expires",
        title: "Expires if nothing happens",
        text: "Increase releases the hold and the money is available again.",
        at: row.holdExpiresAt,
        dateOnly: true,
        amounts: (
          <>
            <Money cents={-row.heldCents} /> back to available
          </>
        ),
        fallback: true,
      });
    }
  }
  const latest = steps.findLastIndex((step) => !step.upcoming && !step.fallback);

  return (
    <Sheet kind={kind} title={row.description} closeHref={closeHref}>
      <SheetSection className="grid gap-2">
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-[32px] font-medium leading-tight tracking-tight tabular-nums">
            <RowAmount row={row} />
          </span>
          <span className="flex flex-wrap gap-1">
            {row.chips.map((chip) => (
              <StatusChip key={chip} chip={chip} />
            ))}
          </span>
        </div>
        <p className="text-sm">
          <RowDetail row={row} href={href} />
        </p>
      </SheetSection>

      <SheetSection className="grid gap-4">
        <h3 className="text-sm font-medium text-[#30313d]">What happened</h3>
        <Timeline>
          {steps.map((step, i) => (
            <TimelineItem
              key={step.key}
              state={step.fallback ? "fallback" : step.upcoming ? "upcoming" : step.failed ? "failed" : i === latest ? "latest" : "done"}
              title={step.title}
              at={step.at ? <LocalTime iso={step.at} dateOnly={step.dateOnly} /> : null}
              last={i === steps.length - 1}
            >
              {step.text ? <span className="text-[13px] text-[#4e4e4e]">{step.text}</span> : null}
              {step.amounts ? <span className="text-xs text-muted-foreground tabular-nums">{step.amounts}</span> : null}
            </TimelineItem>
          ))}
        </Timeline>
      </SheetSection>

      <SheetSection className="grid gap-2">
        <h3 className="text-sm font-medium text-[#30313d]">At the bank</h3>
        <p className="text-xs text-muted-foreground">Increase&apos;s object IDs for this, the source of truth for every amount above.</p>
        <ul className="grid gap-1">
          {row.increaseObjectIds.map((id) => (
            <li key={id}>
              <code className="break-all font-mono text-xs text-muted-foreground">{id}</code>
            </li>
          ))}
        </ul>
      </SheetSection>
    </Sheet>
  );
}

/** The `?row=` sheet, if `rowKey` is one of these History rows (rows are this account's only). */
export function HistoryRowSheet({
  db,
  businessAccountId,
  rows,
  rowKey,
  base,
  cardLast4,
}: {
  db: Db;
  businessAccountId: string;
  rows: HistoryRow[];
  rowKey: string;
  base: string;
  cardLast4: string | null;
}) {
  const row = rows.find((r) => r.key === rowKey);
  if (!row) return null;
  const refunds = rows.filter((r) => row.refundedBy.includes(r.key));
  return <RowSheet db={db} businessAccountId={businessAccountId} row={row} refunds={refunds} sheetBase={base} closeHref={base} cardLast4={cardLast4} />;
}
