import Link from "next/link";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { HistoryRow } from "@/lib/activity/history";
import { cn } from "@/lib/utils";
import { LocalTime } from "./local-time";
import { Money } from "./money";
import { StatusChip } from "./status-chip";

/** Anchor for a history row, so original and refund rows can link to each other. */
export const rowAnchor = (key: string) => `row-${key.replace(/[^a-zA-Z0-9_-]/g, "-")}`;

/** The Amount column shows only money that moved; a hold released with no charge shows a dash. */
export function RowAmount({ row }: { row: HistoryRow }) {
  if (row.status === "Incoming" && row.notInLedgerCents !== null) {
    return <Money cents={row.notInLedgerCents} signed className="text-muted-foreground" />;
  }
  if (row.notInLedgerCents !== null) {
    return <Money cents={row.notInLedgerCents} signed className="text-muted-foreground line-through decoration-1" />;
  }
  // Held money hasn't left the ledger yet, so show what's held: a card authorization, or a payment
  // that hasn't been sent (Increase holds it from available until it posts).
  if (row.status === "Hold") return <Money cents={row.heldCents} />;
  if (row.status === "Released") return <span className="text-muted-foreground">—</span>;
  return <Money cents={row.postedCents} signed />;
}

export function RowDetail({ row, href }: { row: HistoryRow; href: (key: string) => string }) {
  const parts: React.ReactNode[] = [];
  if (row.status === "Declined") parts.push("Declined by the bank · no balance effect");
  if (row.status === "Incoming")
    parts.push(
      <>
        Pending · expected <LocalTime iso={row.expectedAt} /> · not available yet
      </>,
    );
  if (row.kind === "ach_out" && row.status === "Hold") parts.push("Pending · held from available until it settles");
  if (row.kind === "card" && row.status === "Hold") {
    parts.push(
      <>
        Pending{row.holdExpiresAt ? <> · expires <LocalTime iso={row.holdExpiresAt} dateOnly /></> : null}
      </>,
    );
  }
  if (row.kind === "card" && row.status === "Posted") {
    if (row.heldCents < 0) parts.push(<><Money cents={-row.heldCents} /> still held</>);
    else if (row.holdPlacedCents < 0) parts.push(<>Held <Money cents={-row.holdPlacedCents} /> until it settled</>);
  }
  if (row.status === "Released") parts.push(<>Hold of <Money cents={-row.holdPlacedCents} /> released · no charge</>);
  if (row.refundOf) {
    parts.push(
      <>
        Refund of{" "}
        <Link className="underline underline-offset-2" href={href(row.refundOf.key)}>
          {row.refundOf.description ?? "the original charge"}
        </Link>
      </>,
    );
  }
  if (row.refundedCents > 0) {
    parts.push(
      <>
        <Money cents={row.refundedCents} /> refunded:{" "}
        {row.refundedBy.map((key, i) => (
          <Link key={key} className="underline underline-offset-2" href={href(key)}>
            {i > 0 ? ", " : ""}see refund
          </Link>
        ))}
      </>,
    );
  }
  if (row.unmapped) parts.push("Unmapped category: posted to suspense for ops to review");
  return (
    <span className="text-muted-foreground">
      {parts.map((p, i) => (
        <span key={i}>
          {i > 0 ? " · " : null}
          {p}
        </span>
      ))}
    </span>
  );
}

/**
 * Where a row's sheet opens: an outbound payment by its Increase ACH transfer (`?payment=`, the
 * richer payment sheet), anything else by its row key (`?row=`).
 */
function sheetHref(sheetBase: string, row: HistoryRow): string {
  if (row.kind === "ach_out" && row.key.startsWith("ach:")) return `${sheetBase}${sheetBase.includes("?") ? "&" : "?"}payment=${encodeURIComponent(row.key.slice("ach:".length))}`;
  return `${sheetBase}${sheetBase.includes("?") ? "&" : "?"}row=${encodeURIComponent(row.key)}`;
}

/**
 * Money movements, newest first. With `sheetBase`, every row opens its details in the right-hand
 * sheet: the whole row is clickable.
 */
export function HistoryTable({ rows, linkBase = "", sheetBase }: { rows: HistoryRow[]; linkBase?: string; sheetBase?: string }) {
  // With a sheet, a linked row (a refund, the purchase it refunds) opens in the sheet; otherwise jump to it.
  const href = (key: string) =>
    sheetBase ? `${sheetBase}${sheetBase.includes("?") ? "&" : "?"}row=${encodeURIComponent(key)}` : `${linkBase}#${rowAnchor(key)}`;
  if (rows.length === 0) return <p className="text-sm text-muted-foreground">No money has moved yet.</p>;
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Date</TableHead>
          <TableHead>Description</TableHead>
          <TableHead>Status</TableHead>
          <TableHead className="text-right">Amount</TableHead>
          <TableHead>Detail</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((row) => {
          const rowHref = sheetBase ? sheetHref(sheetBase, row) : null;
          const description = row.kind === "refund" ? `Refund · ${row.description}` : row.description;
          return (
          <TableRow
            key={row.key}
            id={rowAnchor(row.key)}
            className={cn("scroll-mt-24 target:bg-muted", row.greyed && "opacity-50", rowHref && "relative cursor-pointer")}
          >
            <TableCell>
              <LocalTime iso={row.startedAt} />
            </TableCell>
            <TableCell className="font-medium">
              {rowHref ? (
                <Link
                  href={rowHref}
                  scroll={false}
                  className="after:absolute after:inset-0 hover:text-[#cc4a00] focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:outline-[#cc4a00]"
                >
                  {description}
                </Link>
              ) : (
                description
              )}
              {row.secondary ? <div className="text-xs font-normal text-muted-foreground">{row.secondary}</div> : null}
            </TableCell>
            <TableCell>
              <span className="flex flex-wrap gap-1">
                {row.chips.map((chip) => (
                  <StatusChip key={chip} chip={chip} />
                ))}
              </span>
            </TableCell>
            <TableCell className="text-right">
              <RowAmount row={row} />
            </TableCell>
            <TableCell className="whitespace-normal">
              <RowDetail row={row} href={href} />
            </TableCell>
          </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}
