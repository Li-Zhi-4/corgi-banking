import Link from "next/link";
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { Breakdown, BreakdownLine, PendingIncomingItem } from "@/lib/ledger/breakdown";
import { cn } from "@/lib/utils";
import { LocalTime } from "./local-time";
import { Money } from "./money";

const ACCOUNT_LABEL: Record<string, string> = { cust_posted: "posted", cust_holds: "hold" };

function Mono({ children }: { children: React.ReactNode }) {
  return <span className="font-mono text-xs break-all">{children}</span>;
}

/** Lines one event wrote are one step: no rule between them, and the total shows once, after the step. */
function LineRow({ line, journalHref }: { line: BreakdownLine; journalHref?: (journalId: number) => string }) {
  return (
    <TableRow id={`journal-${line.journalId}`} className={cn("target:bg-muted", !line.lastInStep && "border-b-0")}>
      <TableCell>
        <div className="font-medium">{line.description ?? line.kind}</div>
        <div className="text-xs text-muted-foreground">
          {line.kind.replaceAll("_", " ")} · {ACCOUNT_LABEL[line.account] ?? line.account} line ·{" "}
          {journalHref ? (
            <Link className="underline underline-offset-2" href={journalHref(line.journalId)}>
              journal {line.journalId}
            </Link>
          ) : (
            <>journal {line.journalId}</>
          )}
          {line.relatedJournalId ? (
            <>
              {" "}
              · linked to{" "}
              <Link className="underline underline-offset-2" href={`#journal-${line.relatedJournalId}`}>
                journal {line.relatedJournalId}
              </Link>
            </>
          ) : null}
        </div>
      </TableCell>
      <TableCell className="text-right">
        <Money cents={line.amountCents} signed />
      </TableCell>
      <TableCell className="text-right font-medium">
        {line.lastInStep ? <Money cents={line.runningCents} /> : null}
      </TableCell>
      <TableCell className="max-w-56 whitespace-normal">
        {line.increaseObjectId ? (
          <>
            <div className="text-xs text-muted-foreground">{line.increaseObjectType}</div>
            <Mono>{line.increaseObjectId}</Mono>
          </>
        ) : (
          <span className="text-muted-foreground">—</span>
        )}
      </TableCell>
      <TableCell className="max-w-56 whitespace-normal">
        {line.increaseEventId ? (
          <>
            <div className="text-xs text-muted-foreground">{line.eventCategory ?? "event"}</div>
            <Mono>{line.increaseEventId}</Mono>
          </>
        ) : (
          <span className="text-xs text-muted-foreground">{line.source}</span>
        )}
      </TableCell>
      <TableCell>
        <LocalTime iso={line.effectiveAt} withSeconds />
      </TableCell>
      <TableCell>
        <LocalTime iso={line.recordedAt} withSeconds />
      </TableCell>
    </TableRow>
  );
}

function ItemRow({ item }: { item: PendingIncomingItem }) {
  return (
    <TableRow>
      <TableCell className="font-medium">{item.description ?? item.increaseObjectType}</TableCell>
      <TableCell className="text-right">
        <Money cents={item.amountCents} signed />
      </TableCell>
      <TableCell className="text-right font-medium">
        <Money cents={item.runningCents} />
      </TableCell>
      <TableCell className="max-w-56 whitespace-normal">
        <div className="text-xs text-muted-foreground">
          {item.increaseObjectType} · {item.status ?? "pending"}
        </div>
        <Mono>{item.increaseObjectId}</Mono>
      </TableCell>
      <TableCell>
        <LocalTime iso={item.createdAt} withSeconds />
      </TableCell>
      <TableCell>
        <LocalTime iso={item.expectedAt} withSeconds />
      </TableCell>
    </TableRow>
  );
}

/**
 * `comparedTo` and `journalHref` are for the ops Balances page (optional; the owner page passes neither):
 * where the figure being matched is shown, and where a journal number links.
 */
export function BreakdownTable({
  breakdown,
  label,
  comparedTo = "on the Overview",
  journalHref,
}: {
  breakdown: Breakdown;
  label: string;
  comparedTo?: string;
  journalHref?: (journalId: number) => string;
}) {
  const total = (
    <TableFooter>
      <TableRow>
        <TableCell className="font-medium">Total</TableCell>
        <TableCell />
        <TableCell className="text-right font-semibold">
          <Money cents={breakdown.totalCents} />
        </TableCell>
        <TableCell colSpan={breakdown.figure === "pending-incoming" ? 3 : 4} className="text-muted-foreground">
          {breakdown.matches ? (
            <>
              = {label} {comparedTo} ✓
            </>
          ) : (
            <>
              ≠ {label} {comparedTo} (<Money cents={breakdown.figureCents} />)
            </>
          )}
        </TableCell>
      </TableRow>
    </TableFooter>
  );

  if (breakdown.figure === "pending-incoming") {
    return (
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>What</TableHead>
            <TableHead className="text-right">Amount</TableHead>
            <TableHead className="text-right">Running total</TableHead>
            <TableHead>Increase object</TableHead>
            <TableHead>Received</TableHead>
            <TableHead>Expected</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {breakdown.items.length === 0 ? (
            <TableRow>
              <TableCell colSpan={6} className="text-muted-foreground">
                Nothing pending.
              </TableCell>
            </TableRow>
          ) : (
            breakdown.items.map((item) => <ItemRow key={item.increaseObjectId} item={item} />)
          )}
        </TableBody>
        {total}
      </Table>
    );
  }

  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Ledger line</TableHead>
          <TableHead className="text-right">Amount</TableHead>
          <TableHead className="text-right">Total after the event</TableHead>
          <TableHead>Increase object</TableHead>
          <TableHead>Caused by event</TableHead>
          <TableHead>effective_at</TableHead>
          <TableHead>recorded_at</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {breakdown.lines.length === 0 ? (
          <TableRow>
            <TableCell colSpan={7} className="text-muted-foreground">
              No ledger lines yet.
            </TableCell>
          </TableRow>
        ) : (
          breakdown.lines.map((line) => <LineRow key={line.lineId} line={line} journalHref={journalHref} />)
        )}
      </TableBody>
      {total}
    </Table>
  );
}
