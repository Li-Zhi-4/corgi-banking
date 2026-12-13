import Link from "next/link";
import { notFound } from "next/navigation";
import { EmptyState } from "@/components/ops/empty-state";
import { IdText } from "@/components/ops/id-text";
import { PageHeader } from "@/components/ops/page-header";
import { CheckMark, RESULT_LABELS, ResultBadge, RunStatusBadge } from "@/components/ops/recon/badges";
import { LocalTime } from "@/components/owner/local-time";
import { Money } from "@/components/owner/money";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { loadOps } from "@/lib/ops/load";
import { getRun, getRunItems, parseResultFilter } from "@/lib/recon/runs";
import { IN_FLIGHT_SECONDS, RECON_RESULTS } from "@/lib/recon/types";
import { cn } from "@/lib/utils";

export const dynamic = "force-dynamic";

const TILES = [
  ["matched", "Matched"],
  ["missing_in_ledger", "Missing"],
  ["amount_mismatch", "Mismatched"],
  ["timing", "Timing"],
  ["missing_at_bank", "Phantom"],
  ["status_mismatch", "Status"],
  ["unmapped", "Unmapped"],
] as const;

const OBJECT_LABELS: Record<string, string> = { transaction: "Transaction", pending_transaction: "Pending Transaction" };

export default async function ReconciliationRunPage({ params, searchParams }: PageProps<"/ops/reconciliation/[runId]">) {
  const { db } = await loadOps();
  const { runId: raw } = await params;
  const runId = Number(raw);
  if (!Number.isSafeInteger(runId) || runId <= 0) notFound();
  const run = await getRun(db, runId);
  if (!run) notFound();
  const filter = parseResultFilter((await searchParams).result);
  const allItems = await getRunItems(db, runId);
  const items = filter ? allItems.filter((i) => i.result === filter) : allItems;
  const counts = new Map(RECON_RESULTS.map((r) => [r, allItems.filter((i) => i.result === r).length]));
  const rerunAfter = new Date(run.startedAt.getTime() + IN_FLIGHT_SECONDS * 1000).toISOString();

  return (
    <div className="grid gap-6">
      <PageHeader
        title={`Reconciliation run #${run.id}`}
        description={
          <>
            <RunStatusBadge status={run.status} /> · started <LocalTime iso={run.startedAt.toISOString()} withSeconds /> by{" "}
            {run.triggeredByName ?? "System"} · cutoff <LocalTime iso={run.cutoffAt.toISOString()} withSeconds />
          </>
        }
        actions={
          <Link href="/ops/reconciliation" className="text-sm underline underline-offset-2">
            All runs
          </Link>
        }
      />

      {run.error ? (
        <Card className="border-destructive">
          <CardHeader>
            <CardTitle>This run failed</CardTitle>
            <CardDescription className="font-mono text-xs break-all">{run.error}</CardDescription>
          </CardHeader>
          <CardContent className="text-sm text-muted-foreground">Nothing was recorded for it. Run again from Reconciliation.</CardContent>
        </Card>
      ) : null}

      {run.summary ? (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-7">
          {TILES.map(([key, label]) => (
            <Card key={key} size="sm">
              <CardHeader>
                <CardDescription>{label}</CardDescription>
                <CardTitle className={cn("text-2xl tabular-nums", key !== "matched" && key !== "timing" && run.summary![key] > 0 && "text-destructive")}>
                  {run.summary![key]}
                </CardTitle>
              </CardHeader>
            </Card>
          ))}
        </div>
      ) : null}

      {run.summary ? (
        <section className="grid gap-2">
          <h2 className="text-sm font-medium">Balance check</h2>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Figure</TableHead>
                <TableHead className="text-right">Ours</TableHead>
                <TableHead className="text-right">Increase</TableHead>
                <TableHead>Agrees</TableHead>
                <TableHead className="text-right">Difference (ours − Increase)</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              <BalanceRow
                label="Ledger balance at the cutoff"
                hint="vs Increase current_balance at the cutoff"
                ours={run.oursLedgerCents}
                bank={run.bankCurrentCents}
                ok={run.summary.balance.ledgerOk}
              />
              <BalanceRow
                label="Available balance now"
                hint="vs Increase available_balance now (a past available isn't historical)"
                ours={run.oursAvailableCents}
                bank={run.bankAvailableCents}
                ok={run.summary.balance.availableOk}
              />
            </TableBody>
          </Table>
          {!(run.summary.balance.ledgerOk && run.summary.balance.availableOk) ? (
            <p className="text-xs text-muted-foreground">
              A balance difference opens its own case only when every item matched; otherwise the items above explain it.
            </p>
          ) : null}
        </section>
      ) : null}

      {run.status === "completed" ? (
        <section className="grid gap-2">
          <h2 className="text-sm font-medium">Items</h2>
          {(counts.get("timing") ?? 0) > 0 ? (
            <p className="text-sm text-muted-foreground">
              Timing items are too recent to judge (created after the cutoff, or an event for them is still being processed); run again
              after <LocalTime iso={rerunAfter} />.
            </p>
          ) : null}
          <nav className="flex flex-wrap gap-2 text-sm" aria-label="Filter by result">
            <FilterLink href={`/ops/reconciliation/${run.id}`} active={!filter} label={`All (${allItems.length})`} />
            {RECON_RESULTS.map((r) => (
              <FilterLink key={r} href={`/ops/reconciliation/${run.id}?result=${r}`} active={filter === r} label={`${RESULT_LABELS[r]} (${counts.get(r) ?? 0})`} />
            ))}
          </nav>
          {items.length === 0 ? (
            <EmptyState title={filter ? "No items with this result" : "Nothing to compare"} hint={filter ? undefined : "Neither side has any Transactions or Pending Transactions."} />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Object</TableHead>
                  <TableHead>ID</TableHead>
                  <TableHead className="text-right">Ours</TableHead>
                  <TableHead className="text-right">Increase</TableHead>
                  <TableHead>Our status</TableHead>
                  <TableHead>Increase status</TableHead>
                  <TableHead>Result</TableHead>
                  <TableHead>Case</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.map((item) => (
                  <TableRow key={item.id}>
                    <TableCell>{item.objectType ? (OBJECT_LABELS[item.objectType] ?? item.objectType) : "Journal (no Increase ID)"}</TableCell>
                    <TableCell>{item.externalId ? <IdText id={item.externalId} /> : "—"}</TableCell>
                    <TableCell className="text-right">{item.oursAmountCents === null ? <None label="no journal" /> : <Money cents={item.oursAmountCents} />}</TableCell>
                    <TableCell className="text-right">{item.bankAmountCents === null ? <None label="not at Increase" /> : <Money cents={item.bankAmountCents} />}</TableCell>
                    <TableCell>{item.oursStatus ?? "—"}</TableCell>
                    <TableCell>{item.bankStatus ?? "—"}</TableCell>
                    <TableCell>
                      <ResultBadge result={item.result} />
                    </TableCell>
                    <TableCell>
                      {item.discrepancyId ? (
                        <Link href={`/ops/discrepancies/${item.discrepancyId}`} className="inline-flex items-center gap-1 underline underline-offset-2">
                          {item.discrepancyType === "unmapped" ? "Unmapped" : "Open case"}
                          {item.discrepancyStatus ? <Badge variant="outline">{item.discrepancyStatus}</Badge> : null}
                        </Link>
                      ) : (
                        "—"
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </section>
      ) : null}
    </div>
  );
}

function BalanceRow({ label, hint, ours, bank, ok }: { label: string; hint: string; ours: number | null; bank: number | null; ok: boolean }) {
  return (
    <TableRow>
      <TableCell>
        <div>{label}</div>
        <div className="text-xs text-muted-foreground">{hint}</div>
      </TableCell>
      <TableCell className="text-right">{ours === null ? "—" : <Money cents={ours} />}</TableCell>
      <TableCell className="text-right">{bank === null ? "—" : <Money cents={bank} />}</TableCell>
      <TableCell>
        <CheckMark ok={ok} />
      </TableCell>
      <TableCell className="text-right">{ours === null || bank === null || ok ? "—" : <Money cents={ours - bank} signed />}</TableCell>
    </TableRow>
  );
}

function FilterLink({ href, active, label }: { href: string; active: boolean; label: string }) {
  return (
    <Link
      href={href}
      aria-current={active ? "page" : undefined}
      className={cn("rounded-md border px-2 py-0.5", active ? "bg-muted font-medium" : "text-muted-foreground hover:text-foreground")}
    >
      {label}
    </Link>
  );
}

function None({ label }: { label: string }) {
  return <span className="text-xs text-muted-foreground">{label}</span>;
}
