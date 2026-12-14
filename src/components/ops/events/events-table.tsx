import Link from "next/link";
import { CopyId } from "@/components/ops/copy-id";
import { DeliveryExceptions, StatusBadge } from "@/components/ops/events/badges";
import { IdsHeader } from "@/components/ops/ids-header";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ops/table";
import { LocalTime } from "@/components/owner/local-time";
import { Money } from "@/components/owner/money";
import type { EventListRow } from "@/lib/ops/events";

/**
 * The ops events table: what happened in plain English, its effect on available, and only the
 * delivery problems worth noticing. Used by the Events page and a case's delivery history.
 */
export function EventsTable({ rows, showCustomer = true }: { rows: readonly EventListRow[]; showCustomer?: boolean }) {
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>What happened</TableHead>
          {showCustomer ? <TableHead>Customer</TableHead> : null}
          <TableHead className="text-right whitespace-normal">
            <span title="What this event did to the customer's available balance, from the journals it wrote">Effect on available</span>
          </TableHead>
          <TableHead>Event time</TableHead>
          <TableHead>Status</TableHead>
          <TableHead className="text-right">Deliveries</TableHead>
          <TableHead className="text-right">Journals</TableHead>
          <TableHead>
            <IdsHeader ids={["event", "object"]} />
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((row) => (
          <TableRow key={row.eventId}>
            <TableCell className="min-w-52">
              <div className="grid gap-0.5">
                <div className="flex flex-wrap items-center gap-2">
                  <Link
                    href={`/ops/events/${encodeURIComponent(row.eventId)}`}
                    title={row.category}
                    className={
                      row.summary.amountCents === null
                        ? "text-muted-foreground hover:text-[#cc4a00]"
                        : "font-medium hover:text-[#cc4a00]"
                    }
                  >
                    {row.summary.title}
                  </Link>
                  <DeliveryExceptions outcomes={row.outcomes} forged={row.forged} redelivered={row.redelivered} />
                </div>
                <span className="text-xs text-muted-foreground">{row.summary.counterparty ?? "—"}</span>
                {row.summary.note && row.summary.amountCents === null ? (
                  <span className="block text-xs text-muted-foreground italic">{row.summary.note}</span>
                ) : null}
              </div>
            </TableCell>
            {showCustomer ? <TableCell className="text-xs">{row.businessAccountName ?? "—"}</TableCell> : null}
            <TableCell className="text-right align-top">
              {row.summary.amountCents === null ? (
                <span className="text-muted-foreground" title="This event wrote no journal, so no money moved">
                  —
                </span>
              ) : (
                <>
                  <Money cents={row.summary.amountCents} signed />
                  {row.summary.note ? <div className="ml-auto max-w-40 text-xs whitespace-normal text-muted-foreground">{row.summary.note}</div> : null}
                </>
              )}
            </TableCell>
            <TableCell className="text-xs">
              <LocalTime iso={row.eventCreatedAt} withSeconds />
            </TableCell>
            <TableCell>
              <StatusBadge status={row.status} />
            </TableCell>
            <TableCell
              className="text-right tabular-nums"
              title={`What happened to each delivery: ${row.outcomes.join(", ")}${row.forged ? " (one was forged)" : ""}`}
            >
              {row.deliveryCount}
            </TableCell>
            <TableCell className="text-right tabular-nums">{row.journalCount}</TableCell>
            <TableCell>
              <div className="grid gap-0.5">
                <CopyId id={row.eventId} label="Event" href={`/ops/events/${encodeURIComponent(row.eventId)}`} />
                {row.associatedObjectId ? <CopyId id={row.associatedObjectId} label="Object" /> : null}
              </div>
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>  );
}
