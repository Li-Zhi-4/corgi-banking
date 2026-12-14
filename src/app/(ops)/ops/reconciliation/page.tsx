import Link from "next/link";
import { EmptyState } from "@/components/ops/empty-state";
import { PageHeader } from "@/components/ops/page-header";
import { Section } from "@/components/ops/section";
import { StatusPill } from "@/components/ops/pill";
import { RunStatusBadge } from "@/components/ops/recon/badges";
import { RunNowForm } from "@/components/ops/recon/run-now-form";
import { LocalTime } from "@/components/owner/local-time";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ops/table";
import { loadOps } from "@/lib/ops/load";
import { listRuns } from "@/lib/recon/runs";

export const dynamic = "force-dynamic";

const PROBLEM_KEYS = ["missing_in_ledger", "missing_at_bank", "amount_mismatch", "status_mismatch", "unmapped"] as const;

export default async function ReconciliationPage() {
  const { db, scope } = await loadOps();
  const runs = await listRuns(db, scope.customer?.id ?? null);
  const names = new Map(scope.customers.map((c) => [c.id, c.name]));
  const all = scope.customer === null;

  return (
    <>
      <PageHeader
        title="Reconciliation"
        description="Proves our books against the bank, item by item: every transaction and hold Increase has for a customer is paired with our journals by its Increase ID, and the balances are compared. Anything that doesn't agree opens a case in Discrepancies."
        actions={
          scope.customers.length > 0 ? (
            <RunNowForm
              customer={scope.customer?.id ?? "all"}
              scopeLabel={all ? `all ${scope.customers.length} customers, one run each` : scope.customer!.name}
            />
          ) : null
        }
      />

      {scope.customers.length === 0 ? (
        <Section>
          <EmptyState title="No active account" hint="Open one from Sandbox controls, then run reconciliation." />
        </Section>
      ) : (
        <>
          <Section title="Runs">
            {runs.length === 0 ? (
              <EmptyState title="No runs yet" hint="Run now to compare our ledger with Increase." />
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Run</TableHead>
                    {all ? <TableHead>Customer</TableHead> : null}
                    <TableHead>Checked up to</TableHead>
                    <TableHead className="text-right">Items</TableHead>
                    <TableHead className="text-right">Balances</TableHead>
                    <TableHead className="w-48 text-right">Result</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {runs.map((run) => {
                    const s = run.summary;
                    const problems = s ? PROBLEM_KEYS.reduce((n, k) => n + (s[k] ?? 0), 0) : 0;
                    const balanceOk = s ? s.balance.ledgerOk && s.balance.availableOk : null;
                    const total = s ? s.matched + s.timing + problems : 0;
                    return (
                      <TableRow key={run.id}>
                        <TableCell>
                          <Link href={`/ops/reconciliation/${run.id}`} className="font-medium hover:text-[#cc4a00]">
                            #{run.id}
                          </Link>
                        </TableCell>
                        {all ? <TableCell className="text-xs">{(run.businessAccountId && names.get(run.businessAccountId)) ?? "Archived account"}</TableCell> : null}
                        <TableCell className="text-xs">
                          <LocalTime iso={run.cutoffAt.toISOString()} withSeconds />
                          <div className="text-muted-foreground">by {run.triggeredByName ?? "System"}</div>
                        </TableCell>
                        <TableCell className="text-right text-xs">
                          {s ? (
                            <>
                              <div>
                                {s.matched} of {total} matched
                              </div>
                              {s.timing ? <div className="text-muted-foreground">{s.timing} too recent</div> : null}
                            </>
                          ) : (
                            "—"
                          )}
                        </TableCell>
                        <TableCell className="text-right">
                          {balanceOk === null ? (
                            <span className="text-muted-foreground">—</span>
                          ) : balanceOk ? (
                            <StatusPill label="Match ✓" tone="done" />
                          ) : (
                            <StatusPill label="Different" tone="failed" />
                          )}
                        </TableCell>
                        <TableCell className="text-right">
                          {run.status !== "completed" ? (
                            <RunStatusBadge status={run.status} />
                          ) : problems === 0 && balanceOk ? (
                            <StatusPill label="All match ✓" tone="done" />
                          ) : problems === 0 && run.cases === 0 && s && s.timing > 0 ? (
                            // Only too-recent items and the balance gap they cause: nothing to fix yet.
                            <Link href={`/ops/reconciliation/${run.id}`} title="The balance gap is the too-recent items; no case opened">
                              <StatusPill label="Too recent to judge" tone="neutral" />
                            </Link>
                          ) : run.cases > 0 && run.openCases === 0 ? (
                            <Link href={`/ops/reconciliation/${run.id}`} title="What this run found has since been fixed">
                              <StatusPill label={`${problems || run.cases} found · resolved since`} tone="neutral" />
                            </Link>
                          ) : (
                            <Link href={`/ops/reconciliation/${run.id}`}>
                              <StatusPill
                                label={
                                  problems
                                    ? `${run.cases > 0 ? run.openCases : problems} need${(run.cases > 0 ? run.openCases : problems) === 1 ? "s" : ""} attention`
                                    : "Balance differs"
                                }
                                tone="failed"
                              />
                              {run.cases > run.openCases ? (
                                <div className="mt-1 text-xs text-muted-foreground">{run.cases - run.openCases} resolved since</div>
                              ) : null}
                            </Link>
                          )}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            )}
          </Section>
        </>
      )}
    </>
  );
}
