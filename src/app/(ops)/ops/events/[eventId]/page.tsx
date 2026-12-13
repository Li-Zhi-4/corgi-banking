import Link from "next/link";
import { EmptyState } from "@/components/ops/empty-state";
import { OutcomeBadge, StatusBadge } from "@/components/ops/events/badges";
import { EventActions } from "@/components/ops/events/event-actions";
import { IdText } from "@/components/ops/id-text";
import { JsonView } from "@/components/ops/json-view";
import { PageHeader } from "@/components/ops/page-header";
import { LocalTime } from "@/components/owner/local-time";
import { Money } from "@/components/owner/money";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { getEventDetail } from "@/lib/ops/events";
import { loadOps } from "@/lib/ops/load";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

function Section({ title, description, children }: { title: string; description?: string; children: React.ReactNode }) {
  return (
    <section className="grid gap-3">
      <div className="grid gap-1">
        <h2 className="text-base font-semibold">{title}</h2>
        {description ? <p className="text-sm text-muted-foreground">{description}</p> : null}
      </div>
      {children}
    </section>
  );
}

/** One event: the deliveries first (the evidence), then what we fetched, the journals, and the raw body. */
export default async function EventPage({ params }: PageProps<"/ops/events/[eventId]">) {
  const { db } = await loadOps();
  const { eventId } = await params;
  const event = await getEventDetail(db, eventId);

  if (!event) {
    return (
      <>
        <PageHeader title="Event" description={<IdText id={eventId} />} />
        <EmptyState title="We have no event with this ID." hint={<Link href="/ops/events" className="underline">Back to events</Link>} />
      </>
    );
  }

  const forged = event.deliveries.some((d) => d.source === "demo_forged");

  return (
    <>
      <PageHeader
        title={event.category}
        description={
          <>
            <IdText id={event.eventId} /> · <Link href="/ops/events" className="underline underline-offset-2">All events</Link>
          </>
        }
        actions={<EventActions eventId={event.eventId} canRetry={event.status === "failed"} />}
      />

      <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 text-sm sm:grid-cols-[auto_1fr_auto_1fr]">
        <dt className="text-muted-foreground">Status</dt>
        <dd className="flex items-center gap-2">
          <StatusBadge status={event.status} />
          {forged ? <Badge variant="outline" className="border-dashed">forged (simulated)</Badge> : null}
        </dd>
        <dt className="text-muted-foreground">Account</dt>
        <dd>{event.businessAccountName ?? "—"}</dd>
        <dt className="text-muted-foreground">Associated object</dt>
        <dd>
          {event.associatedObjectId ? (
            <>
              <span className="text-xs text-muted-foreground">{event.associatedObjectType} </span>
              <IdText id={event.associatedObjectId} href={`/ops/events?objectId=${encodeURIComponent(event.associatedObjectId)}`} />
            </>
          ) : (
            "—"
          )}
        </dd>
        <dt className="text-muted-foreground">Event time (Increase)</dt>
        <dd><LocalTime iso={event.eventCreatedAt} withSeconds /></dd>
        <dt className="text-muted-foreground">First received</dt>
        <dd><LocalTime iso={event.firstReceivedAt} withSeconds /></dd>
        <dt className="text-muted-foreground">Applied</dt>
        <dd><LocalTime iso={event.appliedAt} withSeconds /></dd>
        <dt className="text-muted-foreground">Processing attempts</dt>
        <dd className="tabular-nums">{event.attempts}</dd>
        {event.skipReason ? (
          <>
            <dt className="text-muted-foreground">Skipped because</dt>
            <dd>{event.skipReason}</dd>
          </>
        ) : null}
        {event.lastError ? (
          <>
            <dt className="text-muted-foreground">Last error</dt>
            <dd className="text-destructive sm:col-span-3">{event.lastError}</dd>
          </>
        ) : null}
      </dl>

      <Section title="Deliveries" description="Every time this event ID reached us, oldest first. A duplicate is logged here and changes nothing.">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Received</TableHead>
              <TableHead>Source</TableHead>
              <TableHead>Signature</TableHead>
              <TableHead>Outcome</TableHead>
              <TableHead>HTTP</TableHead>
              <TableHead>Error</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {event.deliveries.map((d) => (
              <TableRow key={d.id}>
                <TableCell className="text-xs"><LocalTime iso={d.receivedAt} withSeconds /></TableCell>
                <TableCell className="font-mono text-xs">{d.source}</TableCell>
                <TableCell className="text-xs">{d.signatureValid === null ? "not checked" : d.signatureValid ? "valid" : "invalid"}</TableCell>
                <TableCell><OutcomeBadge outcome={d.outcome} /></TableCell>
                <TableCell className="tabular-nums">{d.httpStatus ?? "—"}</TableCell>
                <TableCell className="text-xs text-muted-foreground">{d.error ?? "—"}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Section>

      <Section
        title="Fetched object"
        description="Our mirror's latest copy from Increase: the associated object, then the money unit it belongs to when that's a different object. Amounts come from here, never from the event."
      >
        {event.fetched.length === 0 ? (
          <EmptyState title="Nothing mirrored for this object." hint="A skipped or failed event may never have been fetched." />
        ) : (
          event.fetched.map((m) => (
            <div key={m.externalId} className="grid gap-2">
              <p className="text-sm">
                <span className="text-muted-foreground">{m.objectType}</span> <IdText id={m.externalId} />
                {m.status ? <> · {m.status}</> : null}
                {m.amountCents !== null ? <> · amount <Money cents={m.amountCents} /></> : null}
                {m.heldAmountCents !== null ? <> · held <Money cents={m.heldAmountCents} /></> : null}
                <span className="text-muted-foreground"> · synced <LocalTime iso={m.lastSyncedAt} withSeconds /></span>
              </p>
              <JsonView value={m.payload} collapsed />
            </div>
          ))
        )}
      </Section>

      <Section
        title="Journals produced"
        description="Journals posted while processing this event. An event converges its whole money unit, so this can include a hold change alongside a charge."
      >
        {event.journals.length === 0 ? (
          <EmptyState title="No journals." hint="A duplicate, a skipped event, or a convergence with nothing new to post." />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Journal</TableHead>
                <TableHead>Kind</TableHead>
                <TableHead>Idempotency key</TableHead>
                <TableHead>Effective</TableHead>
                <TableHead>Lines</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {event.journals.map((j) => (
                <TableRow key={j.id} className="align-top">
                  <TableCell><IdText id={String(j.id)} href={`/ops/ledger/${j.id}`} /></TableCell>
                  <TableCell className="text-xs">{j.kind}</TableCell>
                  <TableCell className="max-w-64"><IdText id={j.idempotencyKey} /></TableCell>
                  <TableCell className="text-xs"><LocalTime iso={j.effectiveAt} withSeconds /></TableCell>
                  <TableCell>
                    <ul className="grid gap-0.5 text-xs">
                      {j.lines.map((l, i) => (
                        <li key={i} className="flex justify-between gap-4">
                          <span className="font-mono">{l.ledgerAccountCode}</span>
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
      </Section>

      {event.related.length > 0 ? (
        <Section title="Other events about this object">
          <ul className="grid gap-1 text-sm">
            {event.related.map((r) => (
              <li key={r.eventId} className="flex flex-wrap items-center gap-2">
                <IdText id={r.eventId} href={`/ops/events/${encodeURIComponent(r.eventId)}`} />
                <span className="font-mono text-xs">{r.category}</span>
                <StatusBadge status={r.status} />
                <span className="text-xs text-muted-foreground"><LocalTime iso={r.eventCreatedAt} withSeconds /></span>
              </li>
            ))}
          </ul>
        </Section>
      ) : null}

      <Section title="Raw body" description="The event as Increase sent it: IDs only.">
        <JsonView value={event.rawBody} collapsed />
      </Section>
    </>
  );
}
