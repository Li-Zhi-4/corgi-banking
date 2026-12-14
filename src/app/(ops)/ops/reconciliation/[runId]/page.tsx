import { CircleAlert, CircleCheck } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { CaseStatusBadge } from "@/components/ops/cases/badges";
import { CopyId } from "@/components/ops/copy-id";
import { EmptyState } from "@/components/ops/empty-state";
import { IdsHeader } from "@/components/ops/ids-header";
import { InfoAccordion } from "@/components/ops/info-accordion";
import { PageHeader } from "@/components/ops/page-header";
import { StatusPill } from "@/components/ops/pill";
import { RESULT_LABELS, ResultBadge, RunStatusBadge } from "@/components/ops/recon/badges";
import { Section } from "@/components/ops/section";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ops/table";
import { LocalTime } from "@/components/owner/local-time";
import { Money } from "@/components/owner/money";
import { loadOps } from "@/lib/ops/load";
import { describeReconItems } from "@/lib/ops/recon-items";
import { getRun, getRunItems, parseResultFilter } from "@/lib/recon/runs";
import { IN_FLIGHT_SECONDS, RECON_RESULTS, type ReconResult } from "@/lib/recon/types";
import { cn } from "@/lib/utils";

export const dynamic = "force-dynamic";

const PROBLEMS: ReconResult[] = ["missing_in_ledger", "missing_at_bank", "amount_mismatch", "status_mismatch"];

/** A hold's status in words: Increase's pending/complete, our active/complete. */
function holdState(status: string | null): string | null {
  if (!status) return null;
  if (status === "pending" || status === "active") return "open";
  if (status === "complete") return "closed";
  return status.replace(/_/g, " ");
}

export default async function ReconciliationRunPage({ params, searchParams }: PageProps<"/ops/reconciliation/[runId]">) {
  const { db, scope } = await loadOps();
  const { runId: raw } = await params;
  const runId = Number(raw);
  if (!Number.isSafeInteger(runId) || runId <= 0) notFound();
  const run = await getRun(db, runId);
  if (!run) notFound();
  const filter = parseResultFilter((await searchParams).result);
  const allItems = await getRunItems(db, runId);
  const items = filter ? allItems.filter((i) => i.result === filter) : allItems;
  const info = await describeReconItems(db, allItems.flatMap((i) => (i.externalId ? [i.externalId] : [])));
  const counts = new Map(RECON_RESULTS.map((r) => [r, allItems.filter((i) => i.result === r).length]));
  // When a too-recent item can be judged: anything Increase had by the time this run started is
  // inside the next run's cutoff once the same grace has passed. A "Right now" run (no grace) can
  // only call an item too recent because its event is still being processed, so wait that window out.
  const graceMs = run.startedAt.getTime() - run.cutoffAt.getTime();
  const rerunAfter = new Date(run.startedAt.getTime() + (graceMs > 1000 ? graceMs : IN_FLIGHT_SECONDS * 1000)).toISOString();
  const customerName = (run.businessAccountId && scope.customers.find((c) => c.id === run.businessAccountId)?.name) ?? "Archived account";

  const problems = PROBLEMS.reduce((n, r) => n + (counts.get(r) ?? 0), 0);
  const timing = counts.get("timing") ?? 0;
  const balanceOk = run.summary ? run.summary.balance.ledgerOk && run.summary.balance.availableOk : true;
  const allGood = run.status === "completed" && problems === 0 && balanceOk;
  // What the run found stays as found; its cases may have been closed since.
  const openProblems = allItems.filter((i) => PROBLEMS.includes(i.result) && i.discrepancyStatus !== "resolved").length;
  const resolvedSince = !allGood && run.cases > 0 && run.openCases === 0;
  const someResolved = !allGood && !resolvedSince && run.cases > run.openCases;
  // No item differs, but some are too recent: the engine opens no balance case then (the items will
  // explain the gap once they can be judged), so the balance gap is just those items.
  const gapIsTiming = !allGood && problems === 0 && !balanceOk && timing > 0 && run.cases === 0;

  return (
    <>
      <PageHeader
        back={
          <Link href="/ops/reconciliation" className="underline underline-offset-2">
            ← Reconciliation
          </Link>
        }
        title={`Run #${run.id} · ${customerName}`}
        description={
          <span className="inline-flex flex-wrap items-center gap-1.5">
            Checked everything up to <LocalTime iso={run.cutoffAt.toISOString()} withSeconds /> · run by {run.triggeredByName ?? "System"}{" "}
            <RunStatusBadge status={run.status} />
          </span>
        }
      />

      {run.error ? (
        <Section>
          <div role="alert" className="rounded-xl border border-[#fecdca] bg-[#fef3f2] p-4 text-sm text-[#b42318]">
            <div className="font-medium">This run failed, so nothing was recorded for it.</div>
            <p className="mt-1 font-mono text-xs break-all">{run.error}</p>
            <p className="mt-1">Run again from Reconciliation.</p>
          </div>
        </Section>
      ) : null}

      {run.summary ? (
        <Section className="gap-4">
          <div
            role="status"
            className={cn(
              "flex items-start gap-3 rounded-xl border p-4 text-sm",
              allGood
                ? "border-[#abefc6] bg-[#ecfdf3] text-[#067647]"
                : resolvedSince
                  ? "border-[#e4e4e7] bg-[#fafafa] text-foreground"
                  : "border-[#fecdca] bg-[#fef3f2] text-[#b42318]",
            )}
          >
            {allGood ? (
              <CircleCheck className="mt-0.5 size-4 shrink-0" aria-hidden />
            ) : resolvedSince ? (
              <CircleCheck className="mt-0.5 size-4 shrink-0 text-[#067647]" aria-hidden />
            ) : (
              <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
            )}
            <div>
              <div className="font-medium">
                {allGood
                  ? `All ${allItems.length - timing} items match the bank`
                  : resolvedSince
                    ? `${problems > 0 ? `${problems} item${problems === 1 ? "" : "s"} needed attention` : "A balance didn't match"} · all resolved since`
                    : problems > 0
                      ? `${openProblems || problems} item${(openProblems || problems) === 1 ? "" : "s"} ${(openProblems || problems) === 1 ? "needs" : "need"} attention${someResolved ? ` · ${run.cases - run.openCases} of ${run.cases} resolved since` : ""}`
                      : gapIsTiming
                        ? `The balance gap is the ${timing} too-recent item${timing === 1 ? "" : "s"}`
                        : "The items match, but a balance doesn't"}
              </div>
              <div className="opacity-90">
                {allGood
                  ? "Every transaction and hold Increase has for this customer agrees with our books, and so do the balances."
                  : resolvedSince
                    ? "This run still shows what it found at its cutoff; every case it opened has since been closed. Run reconciliation again to confirm everything matches now."
                    : problems > 0
                    ? "Each one has opened a case in Discrepancies. Open it from the Result column."
                    : gapIsTiming
                      ? `Increase has ${timing === 1 ? "something" : "things"} our books haven't caught up with yet, so the balances differ by ${timing === 1 ? "that item" : "those items"}. No case opens for this. Run again after `
                      : "See the balance check below; it opened its own case in Discrepancies."}
                {gapIsTiming ? (
                  <>
                    <LocalTime iso={rerunAfter} />: if it&apos;s still missing then, that run will flag it.
                  </>
                ) : timing > 0 ? (
                  <>
                    {" "}
                    {timing} too recent to judge: run again after <LocalTime iso={rerunAfter} />.
                  </>
                ) : null}
              </div>
            </div>
          </div>

          <InfoAccordion
            title="Balance check"
            description="Our balances against Increase's for this run."
            result={balanceOk ? <StatusPill label="Matches ✓" tone="done" /> : <StatusPill label="Different" tone="failed" />}
          >
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Figure</TableHead>
                  <TableHead className="text-right">Ours</TableHead>
                  <TableHead className="text-right">Increase</TableHead>
                  <TableHead className="w-40 text-right">Result</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                <BalanceRow
                  label="Ledger balance"
                  hint="at the cutoff"
                  ours={run.oursLedgerCents}
                  bank={run.bankCurrentCents}
                  ok={run.summary.balance.ledgerOk}
                />
                <BalanceRow
                  label="Available"
                  hint="when the run finished (Increase keeps no history of it)"
                  ours={run.oursAvailableCents}
                  bank={run.bankAvailableCents}
                  ok={run.summary.balance.availableOk}
                />
              </TableBody>
            </Table>
          </InfoAccordion>
        </Section>
      ) : null}

      {run.status === "completed" ? (
        <Section title="Items" description="Every transaction and hold Increase has for this customer, paired with our journals by its Increase ID.">
          <nav className="flex flex-wrap gap-2 text-sm" aria-label="Filter by result">
            <FilterLink href={`/ops/reconciliation/${run.id}`} active={!filter} label={`All (${allItems.length})`} />
            {RECON_RESULTS.filter((r) => (counts.get(r) ?? 0) > 0 || filter === r).map((r) => (
              <FilterLink key={r} href={`/ops/reconciliation/${run.id}?result=${r}`} active={filter === r} label={`${RESULT_LABELS[r]} (${counts.get(r) ?? 0})`} />
            ))}
          </nav>
          {items.length === 0 ? (
            <EmptyState title={filter ? "No items with this result" : "Nothing to compare"} hint={filter ? undefined : "Neither side has any transactions or holds."} />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>What</TableHead>
                  <TableHead className="text-right">Ours</TableHead>
                  <TableHead className="text-right">Increase</TableHead>
                  <TableHead>When</TableHead>
                  <TableHead className="w-44 text-right">Result</TableHead>
                  <TableHead>
                    <IdsHeader ids={["object"]} />
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.map((item) => {
                  const d = item.externalId ? info.get(item.externalId) : undefined;
                  const isHold = item.objectType === "pending_transaction";
                  return (
                    <TableRow key={item.id} className="align-top">
                      <TableCell className="min-w-56 whitespace-normal">
                        <div className="font-medium" title={item.objectType ?? undefined}>
                          {d?.title ??
                            (!item.externalId
                              ? "Journal with no Increase ID"
                              : isHold
                                ? "Hold we never received"
                                : "Transaction we never received")}
                          {isHold && holdState(item.bankStatus) ? <span className="font-normal text-muted-foreground"> · {holdState(item.bankStatus)}</span> : null}
                        </div>
                        {d?.counterparty ? <div className="text-xs text-muted-foreground">{d.counterparty}</div> : null}
                        <div className="text-xs text-muted-foreground">
                          {d && d.journalIds.length ? (
                            <>
                              {d.journalIds.length === 1 ? "Journal " : "Journals "}
                              {d.journalIds.map((id, i) => (
                                <span key={id}>
                                  {i > 0 ? ", " : null}
                                  <Link href={`/ops/ledger/${id}`} className="underline underline-offset-2">
                                    #{id}
                                  </Link>
                                </span>
                              ))}
                            </>
                          ) : (
                            "No journal of ours"
                          )}
                          {isHold && d?.firstHeldCents ? (
                            <>
                              {" "}
                              · first held <Money cents={d.firstHeldCents} />
                            </>
                          ) : null}
                        </div>
                      </TableCell>
                      <TableCell className="text-right">
                        {item.oursAmountCents === null ? <None label="nothing" /> : <Money cents={item.oursAmountCents} signed />}
                        {isHold ? <div className="text-xs text-muted-foreground">still held{holdState(item.oursStatus) ? `, ${holdState(item.oursStatus)}` : ""}</div> : null}
                      </TableCell>
                      <TableCell className="text-right">
                        {item.bankAmountCents === null ? <None label="nothing" /> : <Money cents={item.bankAmountCents} signed />}
                        {isHold ? <div className="text-xs text-muted-foreground">still held{holdState(item.bankStatus) ? `, ${holdState(item.bankStatus)}` : ""}</div> : null}
                      </TableCell>
                      <TableCell className="text-xs">{d?.at ? <LocalTime iso={d.at} withSeconds /> : "—"}</TableCell>
                      <TableCell className="text-right">
                        <ResultBadge result={item.result} />
                        {item.discrepancyId ? (
                          item.discrepancyStatus === "resolved" ? (
                            <div className="mt-1 text-xs">
                              <Link href={`/ops/discrepancies/${item.discrepancyId}`} className="text-[#067647] underline underline-offset-2">
                                ✓ Resolved since{item.discrepancyResolution ? ` · ${resolutionLabel(item.discrepancyResolution)}` : ""}
                              </Link>
                            </div>
                          ) : (
                            <div className="mt-1 flex items-center justify-end gap-1 text-xs">
                              <Link href={`/ops/discrepancies/${item.discrepancyId}`} className="underline underline-offset-2">
                                {item.discrepancyType === "unmapped" ? "Unmapped case" : "Open case"}
                              </Link>
                              {item.discrepancyStatus ? <CaseStatusBadge status={item.discrepancyStatus} /> : null}
                            </div>
                          )
                        ) : null}
                      </TableCell>
                      <TableCell>{item.externalId ? <CopyId id={item.externalId} label="Object" /> : <span className="text-muted-foreground">—</span>}</TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </Section>
      ) : null}
    </>
  );
}

function BalanceRow({ label, hint, ours, bank, ok }: { label: string; hint: string; ours: number | null; bank: number | null; ok: boolean }) {
  return (
    <TableRow>
      <TableCell>
        {label} <span className="text-xs text-muted-foreground">{hint}</span>
      </TableCell>
      <TableCell className="text-right">{ours === null ? "—" : <Money cents={ours} />}</TableCell>
      <TableCell className="text-right">{bank === null ? "—" : <Money cents={bank} />}</TableCell>
      <TableCell className="text-right">
        {ok ? (
          <StatusPill label="Match ✓" tone="done" />
        ) : (
          <span className="inline-flex items-center gap-2">
            {ours !== null && bank !== null ? (
              <span className="text-xs text-[#b42318]">
                off by <Money cents={ours - bank} signed />
              </span>
            ) : null}
            <StatusPill label="Different" tone="failed" />
          </span>
        )}
      </TableCell>
    </TableRow>
  );
}

function FilterLink({ href, active, label }: { href: string; active: boolean; label: string }) {
  return (
    <Link
      href={href}
      aria-current={active ? "page" : undefined}
      className={cn(
        "rounded-full border border-[#eceff2] px-2.5 py-0.5",
        active ? "border-[#d4d4d8] bg-[#f2f3f5] font-medium" : "text-muted-foreground hover:bg-[#f7f8f9] hover:text-foreground",
      )}
    >
      {label}
    </Link>
  );
}

function None({ label }: { label: string }) {
  return <span className="text-xs text-muted-foreground">{label}</span>;
}

/** How a case was closed, in words: "re-synced", "adjusted", "explained", "cleared". */
function resolutionLabel(resolution: string): string {
  return resolution === "resynced" ? "re-synced" : resolution.replace(/_/g, " ");
}
