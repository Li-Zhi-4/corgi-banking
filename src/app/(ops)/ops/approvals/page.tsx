import Link from "next/link";
import { AdjustmentStatusBadge, typeLabel } from "@/components/ops/cases/badges";
import { DecideAdjustment } from "@/components/ops/cases/case-forms";
import { EmptyState } from "@/components/ops/empty-state";
import { IdText } from "@/components/ops/id-text";
import { PageHeader } from "@/components/ops/page-header";
import { Section } from "@/components/ops/section";
import { LocalTime } from "@/components/owner/local-time";
import { Money } from "@/components/owner/money";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ops/table";
import { loadOps } from "@/lib/ops/load";
import { listApprovals } from "@/lib/recon/adjustments";

export const dynamic = "force-dynamic";

export default async function ApprovalsPage() {
  const { db, session, scope } = await loadOps();
  const rows = await listApprovals(db, { businessAccountId: scope.customer?.id ?? null });
  const waiting = rows.filter((r) => r.status === "proposed").length;

  return (
    <>
      <PageHeader
        title="Approvals"
        description={`Adjustments need a second ops user: whoever proposed one can't approve or reject it. ${waiting} waiting.`}
      />
      <Section>
        {rows.length === 0 ? (
          <EmptyState title="No adjustments yet" hint="Propose one from a discrepancy's page; it appears here for another ops user to decide." />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Discrepancy</TableHead>
                <TableHead>Account</TableHead>
                <TableHead className="text-right">Amount</TableHead>
                <TableHead>Reason</TableHead>
                <TableHead>Proposed by</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Decision</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => (
                <TableRow key={row.id} className="align-top">
                  <TableCell className="grid max-w-56 gap-0.5">
                    <Link href={`/ops/discrepancies/${row.discrepancyId}`} className="underline underline-offset-2">
                      {typeLabel(row.discrepancyType)}
                    </Link>
                    {row.externalId ? <IdText id={row.externalId} /> : null}
                    {row.accountName ? <span className="text-xs text-muted-foreground">{row.accountName}</span> : null}
                  </TableCell>
                  <TableCell>
                    <code className="font-mono text-xs">{row.ledgerAccountCode}</code>
                  </TableCell>
                  <TableCell className="text-right">
                    <Money cents={row.amountCents} signed />
                  </TableCell>
                  <TableCell className="max-w-64 text-sm whitespace-normal">{row.reason}</TableCell>
                  <TableCell className="text-sm">
                    {row.proposedByEmail ?? row.proposedBy}
                    <div className="text-xs text-muted-foreground">
                      <LocalTime iso={row.proposedAt} />
                    </div>
                  </TableCell>
                  <TableCell>
                    <AdjustmentStatusBadge status={row.status} />
                  </TableCell>
                  <TableCell className="text-sm">
                    {row.status === "proposed" ? (
                      <DecideAdjustment adjustmentId={row.id} ownProposal={row.proposedBy === session.userId} />
                    ) : (
                      <div className="grid gap-0.5">
                        <span>
                          {row.status} by {row.decidedByEmail ?? row.decidedBy}
                        </span>
                        <span className="text-xs text-muted-foreground">
                          <LocalTime iso={row.decidedAt} />
                        </span>
                        {row.decisionNote ? <span className="text-xs whitespace-normal">{row.decisionNote}</span> : null}
                        {row.journalId ? (
                          <Link href={`/ops/ledger/${row.journalId}`} className="text-xs underline underline-offset-2">
                            Journal #{row.journalId}
                          </Link>
                        ) : null}
                      </div>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Section>
    </>
  );
}
