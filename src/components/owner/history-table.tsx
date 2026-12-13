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
function Amount({ row }: { row: HistoryRow }) {
  if (row.status === "Incoming" && row.notInLedgerCents !== null) {
    return <Money cents={row.notInLedgerCents} signed className="text-muted-foreground" />;
  }
  if (row.notInLedgerCents !== null) {
    return <Money cents={row.notInLedgerCents} signed className="text-muted-foreground line-through decoration-1" />;
  }
  if (row.kind === "card" && row.status === "Hold") return <Money cents={row.heldCents} />;
  if (row.status === "Released") return <span className="text-muted-foreground">—</span>;
  return <Money cents={row.postedCents} signed />;
}

function Detail({ row, href }: { row: HistoryRow; href: (key: string) => string }) {
  const parts: React.ReactNode[] = [];
  if (row.status === "Declined") parts.push("Declined by the bank · no balance effect");
  if (row.status === "Incoming")
    parts.push(
      <>
        Pending · expected <LocalTime iso={row.expectedAt} /> · not available yet
      </>,
    );
  if (row.kind === "card" && row.status === "Hold") {
    parts.push(
      <>
        Pending{row.holdExpiresAt ? <> · expires <LocalTime iso={row.holdExpiresAt} dateOnly /></> : null}
      </>,
    );
  }
  if (row.kind === "card" && row.status === "Posted") {
    if (row.heldCents < 0) parts.push(<><Money cents={-row.heldCents} /> still held</>);
    else if (row.holdPlacedCents < 0) parts.push(<>hold of <Money cents={-row.holdPlacedCents} /> released</>);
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

export function HistoryTable({ rows, linkBase = "" }: { rows: HistoryRow[]; linkBase?: string }) {
  const href = (key: string) => `${linkBase}#${rowAnchor(key)}`;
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
        {rows.map((row) => (
          <TableRow key={row.key} id={rowAnchor(row.key)} className={cn("scroll-mt-24 target:bg-muted", row.greyed && "opacity-50")}>
            <TableCell>
              <LocalTime iso={row.startedAt} />
            </TableCell>
            <TableCell className="font-medium">{row.kind === "refund" ? `Refund · ${row.description}` : row.description}</TableCell>
            <TableCell>
              <span className="flex flex-wrap gap-1">
                {row.chips.map((chip) => (
                  <StatusChip key={chip} chip={chip} />
                ))}
              </span>
            </TableCell>
            <TableCell className="text-right">
              <Amount row={row} />
            </TableCell>
            <TableCell className="whitespace-normal">
              <Detail row={row} href={href} />
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
