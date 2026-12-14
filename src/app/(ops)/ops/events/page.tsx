import Link from "next/link";
import { EmptyState } from "@/components/ops/empty-state";
import { DeliveryExceptions, OutcomeBadge, StatusBadge } from "@/components/ops/events/badges";
import { RetryAllFailedButton } from "@/components/ops/events/event-actions";
import { CopyId } from "@/components/ops/copy-id";
import { PageHeader } from "@/components/ops/page-header";
import { Section } from "@/components/ops/section";
import { LocalTime } from "@/components/owner/local-time";
import { Money } from "@/components/owner/money";
import { buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ops/table";
import { DELIVERY_OUTCOMES, DELIVERY_SOURCES, WEBHOOK_EVENT_STATUSES } from "@/lib/db/schema";
import { countFailedEvents, eventFilterQuery, listEvents, listInvalidSignatureDeliveries, parseEventFilters } from "@/lib/ops/events";
import { loadOps } from "@/lib/ops/load";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const selectClass = "h-8 rounded-lg border border-input bg-white px-2 text-sm";

/** Where ops lands: what Increase told us, every delivery of it, and what we did with it. */
export default async function EventsPage({ searchParams }: PageProps<"/ops/events">) {
  const { db, scope } = await loadOps();
  const filters = { ...parseEventFilters(await searchParams), businessAccountId: scope.customer?.id ?? null };
  const list = await listEvents(db, filters);
  const invalid = await listInvalidSignatureDeliveries(db);
  const failedCount = await countFailedEvents(db);
  const filtered = eventFilterQuery(filters) !== "";

  return (
    <>
      <PageHeader
        title="Events"
        description="Every Increase event we received, each delivery of it (duplicates included), and the journals it produced."
        actions={
          <>
            <RetryAllFailedButton failedCount={failedCount} />
            <a href={`/ops/events/export${eventFilterQuery(filters)}`} className={buttonVariants({ variant: "outline", size: "sm" })}>
              Export CSV
            </a>
          </>
        }
      />

      <Section className="gap-6">
        <form method="get" className="flex flex-wrap items-end gap-3 text-sm" aria-label="Filter events">
          <label className="grid gap-1">
            <span className="text-xs text-muted-foreground">Status</span>
            <select name="status" defaultValue={filters.status ?? ""} className={selectClass}>
              <option value="">Any</option>
              {WEBHOOK_EVENT_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          </label>
          <label className="grid gap-1">
            <span className="text-xs text-muted-foreground">Delivery outcome</span>
            <select name="outcome" defaultValue={filters.outcome ?? ""} className={selectClass}>
              <option value="">Any</option>
              {DELIVERY_OUTCOMES.filter((o) => o !== "invalid_signature").map((o) => (
                <option key={o} value={o}>
                  {o}
                </option>
              ))}
            </select>
          </label>
          <label className="grid gap-1">
            <span className="text-xs text-muted-foreground">Delivery source</span>
            <select name="source" defaultValue={filters.source ?? ""} className={selectClass}>
              <option value="">Any</option>
              {DELIVERY_SOURCES.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          </label>
          <label className="grid gap-1">
            <span className="text-xs text-muted-foreground">Category starts with</span>
            <Input name="category" defaultValue={filters.category ?? ""} placeholder="card_payment." className="h-8 w-44" />
          </label>
          <label className="grid gap-1">
            <span className="text-xs text-muted-foreground">Object ID</span>
            <Input name="objectId" defaultValue={filters.objectId ?? ""} placeholder="sandbox_transaction_…" className="h-8 w-56" />
          </label>
          <label className="flex h-8 items-center gap-2">
            <input type="checkbox" name="duplicates" value="1" defaultChecked={filters.duplicates} />
            <span>Duplicates only</span>
          </label>
          <button type="submit" className={buttonVariants({ size: "sm" })}>
            Filter
          </button>
          {filtered ? (
            <Link href="/ops/events" className={buttonVariants({ variant: "ghost", size: "sm" })}>
              Clear
            </Link>
          ) : null}
        </form>

        {list.rows.length === 0 ? (
          <EmptyState
            title={filtered ? "No events match these filters." : "No events yet."}
            hint={filtered ? undefined : "Use Sync from Increase, or run something from Sandbox controls."}
          />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>What happened</TableHead>
                <TableHead>Customer</TableHead>
                <TableHead className="text-right">Amount</TableHead>
                <TableHead>Event time</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Deliveries</TableHead>
                <TableHead className="text-right">Journals</TableHead>
                <TableHead>IDs</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {list.rows.map((row) => (
                <TableRow key={row.eventId}>
                  <TableCell className="min-w-52">
                    <div className="grid gap-0.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <Link
                          href={`/ops/events/${encodeURIComponent(row.eventId)}`}
                          title={row.category}
                          className="font-medium hover:text-[#cc4a00]"
                        >
                          {row.summary.title}
                        </Link>
                        <DeliveryExceptions outcomes={row.outcomes} forged={row.forged} />
                      </div>
                      <span className="text-xs text-muted-foreground">{row.summary.counterparty ?? "—"}</span>
                    </div>
                  </TableCell>
                  <TableCell className="text-xs">{row.businessAccountName ?? "—"}</TableCell>
                  <TableCell className="text-right">{row.summary.amountCents === null ? "—" : <Money cents={row.summary.amountCents} />}</TableCell>
                  <TableCell className="text-xs">
                    <LocalTime iso={row.eventCreatedAt} withSeconds />
                  </TableCell>
                  <TableCell>
                    <StatusBadge status={row.status} />
                  </TableCell>
                  <TableCell
                    className="text-right tabular-nums"
                    title={`What happened to each delivery: ${row.outcomes.join(", ")}${row.forged ? " (one was forged)" : ""}`}
                  >
                    {row.deliveryCount}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{row.journalCount}</TableCell>
                  <TableCell>
                    <div className="grid gap-0.5">
                      <CopyId id={row.eventId} label="Event" href={`/ops/events/${encodeURIComponent(row.eventId)}`} />
                      {row.associatedObjectId ? <CopyId id={row.associatedObjectId} label="Object" /> : null}
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}

        {list.page > 1 || list.hasMore ? (
          <nav className="flex items-center gap-3 text-sm" aria-label="Pages">
            {list.page > 1 ? (
              <Link href={`/ops/events${eventFilterQuery(filters, { page: list.page - 1 })}`} className="underline underline-offset-2">
                Newer
              </Link>
            ) : null}
            <span className="text-muted-foreground">Page {list.page}</span>
            {list.hasMore ? (
              <Link href={`/ops/events${eventFilterQuery(filters, { page: list.page + 1 })}`} className="underline underline-offset-2">
                Older
              </Link>
            ) : null}
          </nav>
        ) : null}
      </Section>

      <Section
        title="Invalid signatures"
        description={<>Deliveries we rejected at the door (HTTP 400). They have no event row: an unsigned body isn&apos;t trusted.</>}
      >
        {invalid.length === 0 ? (
          <EmptyState title="No rejected deliveries." />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Received</TableHead>
                <TableHead>Claimed event ID</TableHead>
                <TableHead>Source</TableHead>
                <TableHead>Outcome</TableHead>
                <TableHead>HTTP</TableHead>
                <TableHead>Reason</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {invalid.map((d) => (
                <TableRow key={d.id}>
                  <TableCell className="text-xs">
                    <LocalTime iso={d.receivedAt} withSeconds />
                  </TableCell>
                  <TableCell className="max-w-56">{d.increaseEventId ? <CopyId id={d.increaseEventId} /> : "—"}</TableCell>
                  <TableCell className="font-mono text-xs">{d.source}</TableCell>
                  <TableCell>
                    <OutcomeBadge outcome={d.outcome} />
                  </TableCell>
                  <TableCell className="tabular-nums">{d.httpStatus ?? "—"}</TableCell>
                  <TableCell className="text-xs text-muted-foreground">{d.error ?? "—"}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Section>
    </>
  );
}
