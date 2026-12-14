import Link from "next/link";
import { CopyId } from "@/components/ops/copy-id";
import { IdsHeader } from "@/components/ops/ids-header";
import { RecordedWhen } from "@/components/ops/recorded-when";
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ops/table";
import { LocalTime } from "@/components/owner/local-time";
import { Money } from "@/components/owner/money";
import type { Breakdown } from "@/lib/ledger/breakdown";
import { journalTitle } from "@/lib/ops/journal-labels";
import { cn } from "@/lib/utils";

const SIDE: Record<string, string> = { cust_posted: "posted", cust_holds: "hold" };

/**
 * The ops Balances breakdown, laid out like the Ledger table: what happened in words, the amount and
 * the running total, one When column, and one IDs column. Lines one event wrote form one step, so the
 * running total shows once, on the step's last line.
 */
export function OpsBreakdownTable({
  breakdown,
  label,
  comparedTo,
  payees,
}: {
  breakdown: Breakdown;
  label: string;
  comparedTo: string;
  /** Transfer recipients by journal ID. */
  payees: Map<number, string>;
}) {
  const pending = breakdown.figure === "pending-incoming";
  const total = (
    <TableFooter>
      <TableRow>
        <TableCell className="font-medium">Total</TableCell>
        <TableCell />
        <TableCell className="text-right font-semibold">
          <Money cents={breakdown.totalCents} />
        </TableCell>
        <TableCell colSpan={2} className="text-xs text-muted-foreground">
          {breakdown.matches ? (
            <>
              = {label} {comparedTo} ✓
            </>
          ) : (
            <span className="text-[#b42318]">
              ≠ {label} {comparedTo} (<Money cents={breakdown.figureCents} />)
            </span>
          )}
        </TableCell>
      </TableRow>
    </TableFooter>
  );
  const header = (
    <TableHeader>
      <TableRow>
        <TableHead>What happened</TableHead>
        <TableHead className="text-right">Amount</TableHead>
        <TableHead className="text-right">Running total</TableHead>
        <TableHead>When</TableHead>
        <TableHead>
          <IdsHeader ids={pending ? ["object"] : ["object", "key", "event"]} />
        </TableHead>
      </TableRow>
    </TableHeader>
  );

  if (breakdown.figure === "pending-incoming") {
    return (
      <Table>
        {header}
        <TableBody>
          {breakdown.items.length === 0 ? (
            <TableRow>
              <TableCell colSpan={5} className="text-muted-foreground">
                Nothing on its way in.
              </TableCell>
            </TableRow>
          ) : (
            breakdown.items.map((item) => (
              <TableRow key={item.increaseObjectId}>
                <TableCell className="min-w-48 whitespace-normal">
                  <div className="font-medium">Incoming ACH, {item.status ?? "pending"}</div>
                  <div className="text-xs text-muted-foreground">{item.description ?? "—"}</div>
                </TableCell>
                <TableCell className="text-right">
                  <Money cents={item.amountCents} signed />
                </TableCell>
                <TableCell className="text-right font-medium">
                  <Money cents={item.runningCents} />
                </TableCell>
                <TableCell className="text-xs">
                  {item.createdAt ? <LocalTime iso={item.createdAt} withSeconds /> : "—"}
                  {item.expectedAt ? (
                    <div className="text-muted-foreground">
                      expected <LocalTime iso={item.expectedAt} />
                    </div>
                  ) : null}
                </TableCell>
                <TableCell>
                  <CopyId id={item.increaseObjectId} label="Object" />
                </TableCell>
              </TableRow>
            ))
          )}
        </TableBody>
        {total}
      </Table>
    );
  }

  return (
    <Table>
      {header}
      <TableBody>
        {breakdown.lines.length === 0 ? (
          <TableRow>
            <TableCell colSpan={5} className="text-muted-foreground">
              No ledger lines yet.
            </TableCell>
          </TableRow>
        ) : (
          breakdown.lines.map((line) => (
            <TableRow
              key={line.lineId}
              id={`journal-${line.journalId}`}
              className={cn("align-top target:bg-[#fff7ed]", !line.lastInStep && "border-b-0")}
            >
              <TableCell className="min-w-56 whitespace-normal">
                <div className="font-medium" title={line.kind}>
                  {journalTitle(line.kind)}
                </div>
                <div className="text-xs text-muted-foreground">{payees.get(line.journalId) ?? line.description ?? "—"}</div>
                <div className="text-xs text-muted-foreground">
                  <Link href={`/ops/ledger/${line.journalId}`} className="underline underline-offset-2">
                    #{line.journalId}
                  </Link>{" "}
                  · {SIDE[line.account] ?? line.account} line
                  {line.relatedJournalId ? (
                    <>
                      {" "}
                      · linked to{" "}
                      <Link href={`#journal-${line.relatedJournalId}`} className="underline underline-offset-2">
                        #{line.relatedJournalId}
                      </Link>
                    </>
                  ) : null}
                </div>
              </TableCell>
              <TableCell className="text-right">
                <Money cents={line.amountCents} signed />
              </TableCell>
              <TableCell className="text-right font-medium">{line.lastInStep ? <Money cents={line.runningCents} /> : null}</TableCell>
              <TableCell>
                <RecordedWhen effectiveAt={line.effectiveAt} recordedAt={line.recordedAt} source={line.source} />
              </TableCell>
              <TableCell>
                <div className="grid gap-0.5">
                  {line.increaseObjectId ? <CopyId id={line.increaseObjectId} label="Object" /> : null}
                  <CopyId id={line.idempotencyKey} label="Key" />
                  {line.increaseEventId ? (
                    <CopyId id={line.increaseEventId} label="Event" href={`/ops/events/${encodeURIComponent(line.increaseEventId)}`} />
                  ) : null}
                </div>
              </TableCell>
            </TableRow>
          ))
        )}
      </TableBody>
      {total}
    </Table>
  );
}
