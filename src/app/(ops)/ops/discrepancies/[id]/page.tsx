import Link from "next/link";
import { notFound } from "next/navigation";
import { AdjustmentStatusBadge, CaseStatusBadge, ResolutionBadge, TypeBadge, typeLabel } from "@/components/ops/cases/badges";
import { AssignToSelfButton, MarkExplainedForm, ProposeAdjustmentForm, ResyncButton } from "@/components/ops/cases/case-forms";
import { EmptyState } from "@/components/ops/empty-state";
import { IdText } from "@/components/ops/id-text";
import { JsonView } from "@/components/ops/json-view";
import { PageHeader } from "@/components/ops/page-header";
import { SimulatedPill, StatusPill, type StatusTone } from "@/components/ops/pill";
import { Section } from "@/components/ops/section";
import { LocalTime } from "@/components/owner/local-time";
import { Money } from "@/components/owner/money";
import { Timeline, TimelineItem } from "@/components/owner/timeline";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ops/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ops/table";
import { getIncrease } from "@/lib/increase/client";
import { centsToInputValue } from "@/lib/money";
import { loadOps } from "@/lib/ops/load";
import { adjustmentAccountFor, getDeliveryHistory, getDiscrepancyDetail, unitIdOf } from "@/lib/recon/cases";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// The same tones as the events pages' pills; the labels here stay the raw values.
const EVENT_TONE: Record<string, StatusTone> = { received: "progress", applied: "done", failed: "failed", skipped: "neutral" };
const OUTCOME_TONE: Record<string, StatusTone> = { applied: "done", failed: "failed", invalid_signature: "failed" };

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
  // transfer the object belongs to, so its events join the delivery history.
  let events = detail.events;
  const liveUnit = live?.ok ? unitIdOf(detail.objectType, live.object) : null;
  if (liveUnit && !detail.historyObjectIds.includes(liveUnit.id)) {
    events = await getDeliveryHistory(db, [...detail.historyObjectIds, liveUnit.id]);
  }
  const unitRef = detail.unit ? { type: detail.unit.objectType, id: detail.unit.externalId } : liveUnit && liveUnit.id !== detail.externalId ? liveUnit : null;

  const isOpen = detail.status === "open" || detail.status === "investigating";
  const account = adjustmentAccountFor(detail.objectType);
  const waiting = detail.adjustments.find((a) => a.status === "proposed");
  const suggestion = detail.suggestion
    ? { direction: detail.suggestion.amountCents < 0 ? ("reduce" as const) : ("increase" as const), amount: centsToInputValue(Math.abs(detail.suggestion.amountCents)) }
    : null;
  const oursCents = account ? detail.oursByAccount[account] : null;
  const latest = detail.items[0] ?? null;

  return (
    <>
      <PageHeader
        title={`${typeLabel(detail.type)}`}
        description={
          <>
            {detail.externalId ? <IdText id={detail.externalId} /> : "No object"}
            {detail.objectType ? ` · ${detail.objectType.replace("_", " ")}` : ""}
            {detail.accountName ? ` · ${detail.accountName}` : ""}
          </>
        }
        actions={
          <div className="flex flex-wrap gap-1">
            <TypeBadge type={detail.type} />
            <CaseStatusBadge status={detail.status} />
            <ResolutionBadge resolution={detail.resolution} />
          </div>
        }
      />

      <Section>
        <Card>
          <CardContent className="grid gap-x-8 gap-y-2 text-sm sm:grid-cols-2 lg:grid-cols-4">
            <Fact label="Opened">
              <LocalTime iso={detail.openedAt} />
            </Fact>
            <Fact label="Assignee">{detail.assigneeEmail ?? "—"}</Fact>
            <Fact label="Resolved">
              {detail.resolvedAt ? (
                <>
                  <LocalTime iso={detail.resolvedAt} /> by {detail.resolvedByEmail ?? "the system"}
                </>
              ) : (
                "—"
              )}
            </Fact>
            <Fact label="Latest run">
              {latest ? (
                <Link href={`/ops/reconciliation/${latest.runId}`} className="underline underline-offset-2">
                  #{latest.runId}: ours {latest.oursCents === null ? "—" : <Money cents={latest.oursCents} />}, bank{" "}
                  {latest.bankCents === null ? "—" : <Money cents={latest.bankCents} />}
                </Link>
              ) : (
                "—"
              )}
            </Fact>
            {detail.note ? (
              <div className="sm:col-span-2 lg:col-span-4">
                <Fact label="Note">{detail.note}</Fact>
              </div>
            ) : null}
          </CardContent>
        </Card>
      </Section>

      <Section>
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
              {isOpen && live !== null ? (
                <div className="grid gap-2 border-t border-[#eceff2] pt-3">
                  <p className="text-xs text-muted-foreground">
                    Re-sync fetches this object from Increase and posts whatever our ledger is missing, then rechecks it. If it then
                    matches, the case resolves as re-synced.
                  </p>
                  <ResyncButton discrepancyId={detail.id} />
                </div>
              ) : null}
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
                          <Link href={`/ops/ledger/${j.id}`} className="underline underline-offset-2">
                            #{j.id} {j.kind}
                          </Link>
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
            <CardTitle>Delivery history</CardTitle>
            <CardDescription>Every webhook event about this object{unitRef ? " and the purchase or transfer it belongs to" : ""}, with each delivery.</CardDescription>
          </CardHeader>
          <CardContent>
            {events.length === 0 ? (
              <EmptyState title="No events recorded for this object" hint="Its webhooks never reached us, or it arrived another way." />
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Event</TableHead>
                    <TableHead>Object</TableHead>
                    <TableHead>Event status</TableHead>
                    <TableHead>Deliveries</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {events.map((ev) => (
                    <TableRow key={ev.increaseEventId} className="align-top">
                      <TableCell className="grid gap-0.5">
                        <span>{ev.category}</span>
                        <IdText id={ev.increaseEventId} href={`/ops/events/${ev.increaseEventId}`} />
                        <span className="text-xs text-muted-foreground">
                          <LocalTime iso={ev.eventCreatedAt} withSeconds />
                        </span>
                      </TableCell>
                      <TableCell>{ev.associatedObjectId ? <IdText id={ev.associatedObjectId} /> : "—"}</TableCell>
                      <TableCell>
                        <StatusPill label={ev.status} tone={EVENT_TONE[ev.status] ?? "neutral"} />
                        {ev.lastError ? <div className="text-xs text-muted-foreground">{ev.lastError}</div> : null}
                      </TableCell>
                      <TableCell>
                        <ul className="grid gap-0.5 text-xs">
                          {ev.deliveries.map((d) => (
                            <li key={d.id} className="flex flex-wrap gap-2">
                              <LocalTime iso={d.receivedAt} withSeconds />
                              <span className="text-muted-foreground">{d.source}</span>
                              {d.outcome === "dropped_by_demo" ? (
                                <SimulatedPill label={d.outcome} />
                              ) : (
                                <StatusPill label={d.outcome ?? "processing"} tone={d.outcome ? (OUTCOME_TONE[d.outcome] ?? "neutral") : "progress"} />
                              )}
                            </li>
                          ))}
                        </ul>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>
      </Section>

      <Section>
        <Card>
          <CardHeader>
            <CardTitle>Adjustments</CardTitle>
            <CardDescription>Proposed by one ops user, approved or rejected by another.</CardDescription>
          </CardHeader>
          <CardContent>
            {detail.adjustments.length === 0 ? (
              <p className="text-sm text-muted-foreground">None.</p>
            ) : (
              <div className="grid divide-y divide-dashed divide-[#e4e4e7]">
                {detail.adjustments.map((a) => (
                  <div key={a.id} className="grid gap-3 py-4 first:pt-0 last:pb-0">
                    <AdjustmentStatusBadge status={a.status} />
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
            )}
          </CardContent>
        </Card>
      </Section>

      {isOpen ? (
        <Section>
          <div className="grid gap-6 lg:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle>Work this case</CardTitle>
                <CardDescription>
                  {detail.status === "open" ? "Take it on, or resolve it with a note." : `Being investigated by ${detail.assigneeEmail ?? "someone"}.`}
                </CardDescription>
              </CardHeader>
              <CardContent className="grid gap-6">
                {detail.status === "open" ? <AssignToSelfButton discrepancyId={detail.id} /> : null}
                <MarkExplainedForm discrepancyId={detail.id} />
              </CardContent>
            </Card>

            <Card className="lg:col-span-2">
              <CardHeader>
                <CardTitle>Propose adjustment</CardTitle>
                <CardDescription>
                  Posts a correcting journal once a different ops user approves it. It references this object and corrects its newest journal.
                  {suggestion ? " Prefilled from the latest run: bank − ours." : ""}
                </CardDescription>
              </CardHeader>
              <CardContent>
                {!account ? (
                  <p className="text-sm text-muted-foreground">Adjustments apply to one Increase Transaction or Pending Transaction. Explain this case instead.</p>
                ) : waiting ? (
                  <p className="text-sm">
                    An adjustment of <Money cents={waiting.amountCents} signed /> is waiting for approval
                    {waiting.proposedBy === session.userId ? " (you proposed it, so a different ops user must decide)" : ""}.{" "}
                    <Link href="/ops/approvals" className="underline underline-offset-2">
                      Go to Approvals
                    </Link>
                  </p>
                ) : (
                  <ProposeAdjustmentForm discrepancyId={detail.id} ledgerAccountCode={account} suggestion={suggestion} />
                )}
              </CardContent>
            </Card>
          </div>
        </Section>
      ) : null}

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
