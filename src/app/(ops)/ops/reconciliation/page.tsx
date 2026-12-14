import Link from "next/link";
import { EmptyState } from "@/components/ops/empty-state";
import { PageHeader } from "@/components/ops/page-header";
import { Section } from "@/components/ops/section";
import { CheckMark, RunStatusBadge } from "@/components/ops/recon/badges";
import { RunNowForm } from "@/components/ops/recon/run-now-form";
import { LocalTime } from "@/components/owner/local-time";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ops/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ops/table";
import { loadOps } from "@/lib/ops/load";
import { listRuns } from "@/lib/recon/runs";

export const dynamic = "force-dynamic";

const COUNT_COLUMNS = [
  ["matched", "Matched"],
  ["missing_in_ledger", "Missing"],
  ["missing_at_bank", "Phantom"],
  ["amount_mismatch", "Amount"],
  ["status_mismatch", "Status"],
  ["timing", "Timing"],
  ["unmapped", "Unmapped"],
] as const;

export default async function ReconciliationPage() {
  const { db, scope } = await loadOps();
  const runs = await listRuns(db, scope.customer?.id ?? null);
  const names = new Map(scope.customers.map((c) => [c.id, c.name]));
  const all = scope.customer === null;

  return (
    <>
      <PageHeader
        title="Reconciliation"
        description="Compare our ledger with Increase for each customer: every Transaction and Pending Transaction, plus the balances."
      />

      {scope.customers.length === 0 ? (
        <Section>
          <EmptyState title="No active account" hint="Open one from Sandbox controls, then run reconciliation." />
        </Section>
      ) : (
        <>
          <Section>
            <Card>
              <CardHeader>
                <CardTitle>Run now</CardTitle>
                <CardDescription>
                  {all ? `All ${scope.customers.length} customers, one run each` : scope.customer!.name} · reads Increase and our
                  ledger; never posts to the ledger. Problems open discrepancy cases.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <RunNowForm customer={scope.customer?.id ?? "all"} />
              </CardContent>
            </Card>
          </Section>

          <Section title="Runs">
            {runs.length === 0 ? (
              <EmptyState title="No runs yet" hint="Run now to compare our ledger with Increase." />
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Run</TableHead>
                    {all ? <TableHead>Customer</TableHead> : null}
                    <TableHead>Started</TableHead>
                    <TableHead>Cutoff</TableHead>
                    <TableHead>By</TableHead>
                    <TableHead>Status</TableHead>
                    {COUNT_COLUMNS.map(([key, label]) => (
                      <TableHead key={key} className="text-right">
                        {label}
                      </TableHead>
                    ))}
                    <TableHead>Ledger at cutoff</TableHead>
                    <TableHead>Available now</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {runs.map((run) => (
                    <TableRow key={run.id}>
                      <TableCell>
                        <Link href={`/ops/reconciliation/${run.id}`} className="underline underline-offset-2">
                          #{run.id}
                        </Link>
                      </TableCell>
                      {all ? <TableCell className="text-xs">{(run.businessAccountId && names.get(run.businessAccountId)) ?? "Archived account"}</TableCell> : null}
                      <TableCell>
                        <LocalTime iso={run.startedAt.toISOString()} withSeconds />
                      </TableCell>
                      <TableCell>
                        <LocalTime iso={run.cutoffAt.toISOString()} withSeconds />
                      </TableCell>
                      <TableCell>{run.triggeredByName ?? "System"}</TableCell>
                      <TableCell>
                        <RunStatusBadge status={run.status} />
                      </TableCell>
                      {COUNT_COLUMNS.map(([key]) => (
                        <TableCell key={key} className="text-right tabular-nums">
                          {run.summary ? run.summary[key] : "—"}
                        </TableCell>
                      ))}
                      <TableCell>
                        <CheckMark ok={run.summary?.balance.ledgerOk ?? null} />
                      </TableCell>
                      <TableCell>
                        <CheckMark ok={run.summary?.balance.availableOk ?? null} />
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </Section>
        </>
      )}
    </>
  );
}
