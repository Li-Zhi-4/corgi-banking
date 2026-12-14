import Link from "next/link";
import { notFound } from "next/navigation";
import { AdjustmentStatusBadge, CaseStatusBadge, ResolutionBadge, typeLabel } from "@/components/ops/cases/badges";
import { AssignToSelfButton, MarkExplainedForm, ProposeAdjustmentForm, ResyncButton } from "@/components/ops/cases/case-forms";
import { CopyId } from "@/components/ops/copy-id";
import { EmptyState } from "@/components/ops/empty-state";
import { EventsTable } from "@/components/ops/events/events-table";
import { IdText } from "@/components/ops/id-text";
import { JsonView } from "@/components/ops/json-view";
import { PageHeader } from "@/components/ops/page-header";
import { SimulatedPill, StatusPill } from "@/components/ops/pill";
import { Section } from "@/components/ops/section";
import { LocalTime } from "@/components/owner/local-time";
import { Money } from "@/components/owner/money";
import { Timeline, TimelineItem } from "@/components/owner/timeline";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ops/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ops/table";
import { getIncrease } from "@/lib/increase/client";
import { centsToInputValue } from "@/lib/money";
import { summarizeCase, titleFromSource } from "@/lib/ops/case-summary";
import { listEvents } from "@/lib/ops/events";
import { journalTitle } from "@/lib/ops/journal-labels";
import { describeReconItems } from "@/lib/ops/recon-items";
import { loadOps } from "@/lib/ops/load";
import { adjustmentAccountFor, getDiscrepancyDetail, unitIdOf } from "@/lib/recon/cases";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

type Live = { ok: true; object: Record<string, unknown> } | { ok: false; message: string };

/** Increase's side, fetched now: the source of truth, not our mirror. Errors are shown, not thrown. */
async function fetchLive(objectType: string | null, externalId: string | null): Promise<Live | null> {
  if (!externalId || (objectType !== "transaction" && objectType !== "pending_transaction")) return null;
  try {
    const increase = getIncrease();
    const object =
      objectType === "transaction" ? await increase.transactions.retrieve(externalId) : await increase.pendingTransactions.retrieve(externalId);
    return { ok: true, object: object as unknown as Record<string, unknown> };
  } catch (error) {
    const status = (error as { status?: number }).status;
    const text = error instanceof Error ? error.message : String(error);
    return { ok: false, message: `${status ? `HTTP ${status}: ` : ""}${text}`.slice(0, 300) };
  }
}

function num(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) ? value : null;
}

export default async function DiscrepancyPage({ params }: PageProps<"/ops/discrepancies/[id]">) {
  const { db, session } = await loadOps();
  const { id } = await params;
  const detail = await getDiscrepancyDetail(db, id);
  if (!detail) notFound();

  const live = await fetchLive(detail.objectType, detail.externalId);
  // Without a mirror (e.g. every event was dropped) the live copy still says which purchase or
  // transfer the object belongs to, so its events join the history.
  const liveUnit = live?.ok ? unitIdOf(detail.objectType, live.object) : null;
  const historyIds = liveUnit && !detail.historyObjectIds.includes(liveUnit.id) ? [...detail.historyObjectIds, liveUnit.id] : detail.historyObjectIds;
  const events = (await listEvents(db, { objectIds: historyIds })).rows;
  const unitRef = detail.unit ? { type: detail.unit.objectType, id: detail.unit.externalId } : liveUnit && liveUnit.id !== detail.externalId ? liveUnit : null;

  const isOpen = detail.status === "open" || detail.status === "investigating";
  const account = adjustmentAccountFor(detail.objectType);
  const waiting = detail.adjustments.find((a) => a.status === "proposed");
  const suggestion = detail.suggestion
    ? { direction: detail.suggestion.amountCents < 0 ? ("reduce" as const) : ("increase" as const), amount: centsToInputValue(Math.abs(detail.suggestion.amountCents)) }
    : null;
  const oursCents = account ? detail.oursByAccount[account] : null;
  const latest = detail.items[0] ?? null;
  const firstRun = detail.items.at(-1) ?? null;

  // The item in words: from our mirror and journals, else from Increase's live copy.
  const info = detail.externalId ? (await describeReconItems(db, [detail.externalId])).get(detail.externalId) : undefined;
  const liveSource = live?.ok ? (live.object.source as { category?: unknown } | undefined) : undefined;
  const itemTitle = info?.title ?? titleFromSource(typeof liveSource?.category === "string" ? liveSource.category : null);
  const counterparty = info?.counterparty ?? (live?.ok && typeof live.object.description === "string" ? live.object.description : null);
  const summary = summarizeCase({
    type: detail.type,
    objectType: detail.objectType,
    oursCents: latest?.oursCents ?? null,
    bankCents: latest?.bankCents ?? null,
    oursStatus: latest?.oursStatus ?? null,
    bankStatus: latest?.bankStatus ?? null,
    webhooksDropped: events.length > 0 && events.every((e) => e.outcomes.length > 0 && e.outcomes.every((o) => o === "dropped_by_demo")),
    noEvents: events.length === 0,
    faultJournalId: detail.journals.find((j) => j.faultInjected)?.id ?? null,
    adjustable: account !== null,
  });
  const fix = summary.fix;
  const fixTitle = fix === "resync" ? "Fix: re-sync from Increase" : fix === "adjust" ? "Fix: correct our books" : "Fix: close it with a note";
  const canResync = live !== null;
  const mine = detail.assigneeId === session.userId;
  // Non-adjustment journals posted after the case opened: what a re-sync (or a late webhook) wrote.
  const fixedBy = detail.journals.filter((j) => !j.isAdjustment && j.recordedAt >= detail.openedAt);

  return (
    <>
      <span id="top" />
      <PageHeader
        back={
          <Link href="/ops/discrepancies" className="underline underline-offset-2">
            ← Discrepancies
          </Link>
        }
        title={typeLabel(detail.type)}
        description={[itemTitle, counterparty, detail.accountName].filter(Boolean).join(" · ") || undefined}
        actions={
          <div className="flex flex-wrap gap-1">
            <CaseStatusBadge status={detail.status} />
            <ResolutionBadge resolution={detail.resolution} />
          </div>
        }
      />

      <Section>
      <div className={isOpen ? "rounded-lg border border-[#fecaca] bg-[#fef2f2] px-4 py-3" : "rounded-lg border border-[#bbf7d0] bg-[#f0fdf4] px-4 py-3"}>
        <p className={isOpen ? "text-sm font-medium text-[#b91c1c]" : "text-sm font-medium text-[#15803d]"}>
          {isOpen ? "What's wrong" : `Resolved${detail.resolution ? `: ${detail.resolution.replace("_", " ")}` : ""}`}
        </p>
        <p className="mt-1 text-sm">{summary.wrong}</p>
        {!isOpen ? (
          <p className="mt-2 text-xs text-muted-foreground">
            {detail.resolvedAt ? (
              <>
                Closed <LocalTime iso={detail.resolvedAt} /> by {detail.resolvedByEmail ?? "the system"}
              </>
            ) : null}
            {detail.note ? <span className="mt-1 block text-sm text-foreground">“{detail.note}”</span> : null}
          </p>
        ) : null}
          {isOpen ? (
            <a href="#resolve" className="mt-3 inline-flex items-center gap-1 text-sm font-medium text-[#cc4a00] underline underline-offset-2">
              {fixTitle} — at the bottom of this page ↓
            </a>
          ) : (
            <a href="#resolve" className="mt-3 inline-flex text-xs text-muted-foreground underline underline-offset-2">
              How it was resolved ↓
            </a>
          )}
        </div>
      </Section>


      <Section>
        <h2 className="mb-3 text-sm font-medium text-muted-foreground">Evidence</h2>
        <div className="grid gap-6 lg:grid-cols-2">
          <Card>
            <CardHeader>
              <CardTitle>Increase</CardTitle>
              <CardDescription>The object as Increase has it now (the source of truth).</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-3 text-sm">
              {live === null ? (
                <p className="text-muted-foreground">This case isn&apos;t about one Increase object.</p>
              ) : live.ok ? (
                <>
                  <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1">
                    {detail.objectType === "transaction" ? (
                      <Row label="Amount">{num(live.object.amount) === null ? "—" : <Money cents={num(live.object.amount)!} signed />}</Row>
                    ) : (
                      <>
                        <Row label="Held amount">{num(live.object.held_amount) === null ? "—" : <Money cents={num(live.object.held_amount)!} />}</Row>
                        <Row label="Amount">{num(live.object.amount) === null ? "—" : <Money cents={num(live.object.amount)!} />}</Row>
                        <Row label="Status">{String(live.object.status ?? "—")}</Row>
                      </>
                    )}
                    <Row label="Description">{String(live.object.description ?? "—")}</Row>
                    <Row label="Created">
                      <LocalTime iso={typeof live.object.created_at === "string" ? live.object.created_at : null} withSeconds />
                    </Row>
                    {unitRef ? (
                      <Row label="Part of">
                        {unitRef.type.replaceAll("_", " ")} <IdText id={unitRef.id} />
                      </Row>
                    ) : null}
                  </dl>
                  <JsonView value={live.object} collapsed />
                </>
              ) : (
                <p className="text-destructive">Couldn&apos;t fetch it from Increase: {live.message}</p>
              )}
              <p className="text-xs text-muted-foreground">
                Our mirror:{" "}
                {detail.mirror ? (
                  <>
                    last synced <LocalTime iso={detail.mirror.lastSyncedAt} withSeconds />
                  </>
                ) : (
                  "never seen (no mirror row)"
                )}
              </p>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Our ledger</CardTitle>
              <CardDescription>Every journal referencing this object, adjustments included.</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-3 text-sm">
              {detail.journals.length === 0 ? (
                <p className="text-muted-foreground">No journal. Nothing was posted for this object.</p>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Journal</TableHead>
                      <TableHead>Lines</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {detail.journals.map((j) => (
                      <TableRow key={j.id} className="align-top">
                        <TableCell className="grid gap-1">
                          <Link href={`/ops/ledger/${j.id}`} className="font-medium hover:text-[#cc4a00]">
                            {journalTitle(j.kind)}
                          </Link>
                          <span className="text-xs text-muted-foreground">Journal #{j.id}</span>
                          <span className="text-xs text-muted-foreground">
                            {j.source} · <LocalTime iso={j.effectiveAt} withSeconds />
                          </span>
                          <div className="flex flex-wrap gap-1">
                            {j.isAdjustment ? <StatusPill label="adjustment" tone="reversed" /> : null}
                            {j.faultInjected ? <SimulatedPill label="fault injected" /> : null}
                            {j.correctsJournalId ? <StatusPill label={`corrects #${j.correctsJournalId}`} tone="reversed" /> : null}
                          </div>
                        </TableCell>
                        <TableCell>
                          <ul className="grid gap-0.5">
                            {j.lines.map((l, i) => (
                              <li key={i} className="flex justify-between gap-3">
                                <code className="font-mono text-xs">{l.account}</code>
                                <Money cents={l.amountCents} signed />
                              </li>
                            ))}
                          </ul>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
              {account && oursCents !== null ? (
                <p className="flex justify-between border-t border-[#eceff2] pt-2 font-medium">
                  <span>
                    Total on <code className="font-mono text-xs">{account}</code> (ours)
                  </span>
                  <Money cents={oursCents} signed />
                </p>
              ) : null}
            </CardContent>
          </Card>
        </div>
      </Section>

      <Section>
        <Card>
          <CardHeader>
            <CardTitle>Events</CardTitle>
            <CardDescription>Every event Increase sent about this item{unitRef ? " and the purchase or transfer it belongs to" : ""}, newest first. Open one to see each delivery of it.</CardDescription>
          </CardHeader>
          <CardContent>
            {events.length === 0 ? (
              <EmptyState title="No events recorded for this object" hint="Its webhooks never reached us, or it arrived another way." />
            ) : (
              <EventsTable rows={events} showCustomer={false} />
            )}
          </CardContent>
        </Card>
      </Section>

      {detail.items.length > 0 ? (
        <Section>
          <Card>
            <CardHeader>
              <CardTitle>Reconciliation history</CardTitle>
              <CardDescription>Every run that reported this case, newest first.</CardDescription>
            </CardHeader>
            <CardContent>
              <Timeline>
                {detail.items.map((item, i) => (
                  <TimelineItem
                    key={item.id}
                    state={i === 0 ? "latest" : "done"}
                    last={i === detail.items.length - 1}
                    title={
                      <>
                        <Link href={`/ops/reconciliation/${item.runId}`} className="underline underline-offset-2">
                          Run #{item.runId}
                        </Link>{" "}
                        · {item.result.replaceAll("_", " ")}
                      </>
                    }
                    at={
                      <>
                        cutoff <LocalTime iso={item.runCutoffAt} withSeconds />
                      </>
                    }
                  >
                    <span className="text-sm text-muted-foreground">
                      Ours {item.oursCents === null ? "—" : <Money cents={item.oursCents} />} · Bank{" "}
                      {item.bankCents === null ? "—" : <Money cents={item.bankCents} />} · status {item.oursStatus ?? "—"} / {item.bankStatus ?? "—"}
                    </span>
                  </TimelineItem>
                ))}
              </Timeline>
            </CardContent>
          </Card>
        </Section>
      ) : null}
      <Section>
        <div id="resolve" className="flex scroll-mt-24 items-baseline justify-between gap-3">
          <h2 className="text-sm font-medium text-muted-foreground">Resolve this case</h2>
          <a href="#top" className="text-xs text-muted-foreground underline underline-offset-2">Back to top ↑</a>
        </div>
        <Card>
          <CardContent className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_260px]">
            <div className="grid content-start gap-5">
              {isOpen ? (
                <div className="grid gap-3">
                  <div>
                    <h2 className="text-base font-semibold">
                      {fixTitle}
                    </h2>
                    <p className="mt-1 text-sm text-muted-foreground">{summary.fixWhy}</p>
                  </div>
                  {fix === "resync" ? (
                    <ResyncButton discrepancyId={detail.id} />
                  ) : fix === "adjust" && account ? (
                    waiting ? (
                      <p className="rounded-lg border border-[#fed7aa] bg-[#fff7ed] px-3 py-2 text-sm">
                        A correction of <Money cents={waiting.amountCents} signed /> is waiting for approval
                        {waiting.proposedBy === session.userId ? " by a different ops person (you proposed it)" : ""}.{" "}
                        <Link href={`/ops/approvals?adjustment=${waiting.id}`} className="underline underline-offset-2">
                          Go to Approvals
                        </Link>
                      </p>
                    ) : (
                      <ProposeAdjustmentForm discrepancyId={detail.id} ledgerAccountCode={account} suggestion={suggestion} />
                    )
                  ) : (
                    <MarkExplainedForm discrepancyId={detail.id} />
                  )}

                  {(fix !== "resync" && canResync) || (fix !== "adjust" && account && !waiting) ? (
                    <details className="group rounded-lg border border-dashed border-[#e4e4e7] px-3 py-2">
                      <summary className="cursor-pointer text-sm text-muted-foreground">Other fixes</summary>
                      <div className="mt-3 grid gap-5">
                        {fix !== "resync" && canResync ? (
                          <div className="grid gap-2">
                            <p className="text-xs text-muted-foreground">
                              Re-sync from Increase: fetches it again and posts anything our books are missing. Only helps if we missed an update.
                            </p>
                            <ResyncButton discrepancyId={detail.id} />
                          </div>
                        ) : null}
                        {fix !== "adjust" && account && !waiting ? (
                          <div className="grid gap-2">
                            <p className="text-xs text-muted-foreground">
                              Correct our books: posts a correcting journal once a different ops person approves it.
                            </p>
                            <ProposeAdjustmentForm discrepancyId={detail.id} ledgerAccountCode={account} suggestion={suggestion} />
                          </div>
                        ) : null}
                      </div>
                    </details>
                  ) : null}
                </div>
              ) : (
                <div className="grid gap-3">
                  <div>
                    <h2 className="flex items-center gap-1.5 text-base font-semibold text-[#067647]">
                      <span aria-hidden>✓</span> Resolved{detail.resolution ? `: ${RESOLUTION_LABELS[detail.resolution] ?? detail.resolution}` : ""}
                    </h2>
                    <p className="mt-1 text-sm text-muted-foreground">
                      {detail.resolution ? (RESOLUTION_TEXT[detail.resolution] ?? "This case is closed.") : "This case is closed."}
                    </p>
                    <p className="mt-2 text-xs text-muted-foreground">
                      {detail.resolvedAt ? (
                        <>
                          Closed <LocalTime iso={detail.resolvedAt} withSeconds /> by {detail.resolvedByEmail ?? "the system"}
                        </>
                      ) : (
                        "Closed"
                      )}
                    </p>
                  </div>
                  {detail.note ? <p className="rounded-lg border border-[#e4e4e7] bg-[#fafafa] px-3 py-2 text-sm">“{detail.note}”</p> : null}
                  {fixedBy.length > 0 ? (
                    <div className="grid gap-1 text-sm">
                      <span className="text-xs text-muted-foreground">{detail.resolution === "resynced" ? "What re-sync posted" : "Posted since the case opened"}</span>
                      {fixedBy.map((j) => (
                        <div key={j.id} className="flex items-baseline justify-between gap-3">
                          <Link href={`/ops/ledger/${j.id}`} className="hover:text-[#cc4a00]">
                            {journalTitle(j.kind)} <span className="text-xs text-muted-foreground">· Journal #{j.id}</span>
                          </Link>
                          {j.lines.find((l) => l.account === "cust_posted" || l.account === "cust_holds") ? (
                            <Money cents={j.lines.find((l) => l.account === "cust_posted" || l.account === "cust_holds")!.amountCents} signed />
                          ) : null}
                        </div>
                      ))}
                    </div>
                  ) : null}
                  <p className="text-xs text-muted-foreground">
                    {detail.resolution === "explained" ? (
                      <>
                        Explaining a case doesn&apos;t change our books. If the difference is real, the next{" "}
                        <Link href="/ops/reconciliation" className="underline underline-offset-2">
                          reconciliation
                        </Link>{" "}
                        run finds it again and opens a new case.
                      </>
                    ) : (
                      <>
                        To double-check, run{" "}
                        <Link href="/ops/reconciliation" className="underline underline-offset-2">
                          reconciliation
                        </Link>{" "}
                        again: this item should come back matched.
                      </>
                    )}
                  </p>
                </div>
              )}

              {detail.adjustments.length > 0 ? (
                <div className="grid gap-3 border-t border-dashed border-[#e4e4e7] pt-4">
                  <h3 className="text-sm font-medium">Corrections</h3>
              <div className="grid divide-y divide-dashed divide-[#e4e4e7]">
                {detail.adjustments.map((a) => (
                  <div key={a.id} className="grid gap-3 py-4 first:pt-0 last:pb-0">
                    <span className="justify-self-start"><AdjustmentStatusBadge status={a.status} /></span>
                    <Timeline>
                      <TimelineItem
                        state={a.decidedAt ? "done" : "latest"}
                        title={
                          <>
                            Proposed <Money cents={a.amountCents} signed />{" "}
                            <span className="font-mono text-xs font-normal text-muted-foreground">{a.ledgerAccountCode}</span>
                          </>
                        }
                        at={<LocalTime iso={a.proposedAt} />}
                      >
                        <span className="text-sm">{a.proposedByEmail ?? a.proposedBy}</span>
                        <span className="text-sm whitespace-normal text-muted-foreground">{a.reason}</span>
                      </TimelineItem>
                      {a.decidedAt ? (
                        <TimelineItem
                          last
                          state={a.status === "rejected" ? "failed" : "latest"}
                          title={a.status}
                          at={<LocalTime iso={a.decidedAt} />}
                        >
                          <span className="text-sm">{a.decidedByEmail ?? a.decidedBy}</span>
                          {a.decisionNote ? <span className="text-xs whitespace-normal">{a.decisionNote}</span> : null}
                          {a.journalId ? (
                            <Link href={`/ops/ledger/${a.journalId}`} className="text-sm underline underline-offset-2">
                              Journal #{a.journalId}
                            </Link>
                          ) : null}
                        </TimelineItem>
                      ) : (
                        <TimelineItem
                          last
                          state="upcoming"
                          title={
                            <Link href="/ops/approvals" className="underline underline-offset-2">
                              Waiting on Approvals
                            </Link>
                          }
                        />
                      )}
                    </Timeline>
                  </div>
                ))}
              </div>
                </div>
              ) : null}
            </div>

            <aside className="grid content-start gap-4 border-t border-[#eceff2] pt-4 text-sm lg:border-t-0 lg:border-l lg:pt-0 lg:pl-6">
              <Fact label="Status">
                <CaseStatusBadge status={detail.status} />
              </Fact>
              <Fact label="Assignee">
                <span className="grid gap-2">
                  <span>{mine ? "You" : (detail.assigneeEmail ?? "Unassigned")}</span>
                  {isOpen && !mine ? <AssignToSelfButton discrepancyId={detail.id} /> : null}
                </span>
              </Fact>
              <Fact label="Customer">{detail.accountName ?? "—"}</Fact>
              <Fact label="Opened">
                <LocalTime iso={detail.openedAt} withSeconds />
              </Fact>
              <Fact label="Found by">
                {firstRun ? (
                  <Link href={`/ops/reconciliation/${firstRun.runId}`} className="underline underline-offset-2">
                    Run #{firstRun.runId}
                  </Link>
                ) : (
                  "—"
                )}
                {latest && firstRun && latest.runId !== firstRun.runId ? (
                  <span className="text-muted-foreground">
                    {" "}
                    · last seen in{" "}
                    <Link href={`/ops/reconciliation/${latest.runId}`} className="underline underline-offset-2">
                      run #{latest.runId}
                    </Link>
                  </span>
                ) : null}
              </Fact>
              {detail.externalId ? (
                <Fact label="Increase ID">
                  <CopyId id={detail.externalId} label="Object" />
                </Fact>
              ) : null}
              {isOpen && fix !== "explain" ? (
                <details className="border-t border-[#eceff2] pt-3">
                  <summary className="cursor-pointer text-sm text-muted-foreground">Close without a fix…</summary>
                  <div className="mt-3">
                    <MarkExplainedForm discrepancyId={detail.id} />
                  </div>
                </details>
              ) : null}
            </aside>
          </CardContent>
        </Card>
      </Section>
    </>
  );
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid gap-0.5">
      <span className="text-xs text-muted-foreground">{label}</span>
      <span>{children}</span>
    </div>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd>{children}</dd>
    </>
  );
}

const RESOLUTION_LABELS: Record<string, string> = {
  resynced: "re-synced",
  adjusted: "adjusted",
  explained: "explained",
  auto_cleared: "cleared by a later run",
};

const RESOLUTION_TEXT: Record<string, string> = {
  resynced: "Re-sync fetched it from Increase, posted what our books were missing and checked it again. It matched, so the case closed itself.",
  adjusted: "A second ops person approved a correction, which posted as a correcting journal. The original entry stays in the history.",
  explained: "Closed with a note: the difference is expected and needs no change to our books.",
  auto_cleared: "A later reconciliation run found it matching the bank, so the case closed itself.",
};
