import { redirect } from "next/navigation";
import { LocalTime } from "@/components/owner/local-time";
import { Money } from "@/components/owner/money";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { IncomingStatus } from "@/lib/activity/incoming";
import { getIncomingFunds } from "@/lib/activity/incoming";
import { loadOwner } from "@/lib/owner/load";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const STATUS: Record<IncomingStatus, { label: string; variant: "default" | "secondary" | "outline" | "destructive" }> = {
  pending: { label: "Pending", variant: "secondary" },
  available: { label: "Available", variant: "default" },
  declined: { label: "Declined", variant: "outline" },
  returned: { label: "Returned", variant: "destructive" },
};

export default async function IncomingPage() {
  const { db, account } = await loadOwner();
  if (!account) redirect("/app");
  const rows = await getIncomingFunds(db, account.id);
  return (
    <section className="grid gap-3">
      <div className="grid gap-1">
        <h1 className="text-xl font-semibold">Incoming funds</h1>
        <p className="text-sm text-muted-foreground">
          ACH credits sent to this account. Each is Pending until the bank accepts it, then Available. A pending amount is
          the bank&apos;s figure and isn&apos;t in the ledger yet; once accepted, the amount shown is the ledger&apos;s.
        </p>
      </div>
      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nothing incoming yet.</p>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>From</TableHead>
              <TableHead>Status</TableHead>
              <TableHead className="text-right">Amount</TableHead>
              <TableHead>Received</TableHead>
              <TableHead>Becomes available</TableHead>
              <TableHead>Accepted</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row) => (
              <TableRow key={row.inboundTransferId} className={row.status === "declined" ? "opacity-50" : undefined}>
                <TableCell className="font-medium">
                  {row.sender ?? "ACH credit"}
                  {row.entryDescription ? <span className="font-normal text-muted-foreground"> · {row.entryDescription}</span> : null}
                </TableCell>
                <TableCell>
                  <Badge variant={STATUS[row.status].variant}>{STATUS[row.status].label}</Badge>
                </TableCell>
                <TableCell className="text-right">
                  {row.postedCents !== null ? (
                    <Money cents={row.postedCents} signed />
                  ) : row.amountCents !== null ? (
                    <Money cents={row.amountCents} signed className="text-muted-foreground" />
                  ) : (
                    "—"
                  )}
                </TableCell>
                <TableCell>
                  <LocalTime iso={row.receivedAt} withSeconds />
                </TableCell>
                <TableCell>
                  {row.status === "pending" ? (
                    <span className="grid">
                      <LocalTime iso={row.expectedAt} withSeconds />
                      <span className="text-xs text-muted-foreground">automatically_resolves_at</span>
                    </span>
                  ) : (
                    <span className="text-muted-foreground">
                      <LocalTime iso={row.expectedAt} withSeconds />
                    </span>
                  )}
                </TableCell>
                <TableCell>
                  <LocalTime iso={row.acceptedAt} withSeconds />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </section>
  );
}
