import { Search } from "lucide-react";
import Link from "next/link";
import { EmptyState } from "@/components/ops/empty-state";
import { EventsTable } from "@/components/ops/events/events-table";
import { OutcomeBadge } from "@/components/ops/events/badges";
import { RetryAllFailedButton } from "@/components/ops/events/event-actions";
import { CopyId } from "@/components/ops/copy-id";
import { FilterPopover } from "@/components/ops/filter-popover";
import { LiveListBar } from "@/components/ops/live-list-bar";
import { PageHeader } from "@/components/ops/page-header";
import { Section } from "@/components/ops/section";
import { LocalTime } from "@/components/owner/local-time";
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
  // The filters in the popover that are on, and every current param for the search form to keep.
  const activeFilters = [filters.status, filters.outcome, filters.source, filters.category, filters.objectId, filters.duplicates || undefined].filter(
    Boolean,
  ).length;
  const keep = [...new URLSearchParams(eventFilterQuery(filters).slice(1)).entries()];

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
        <div className="flex flex-wrap items-center gap-2">
          <form method="get" role="search" className="relative min-w-64 flex-1 sm:max-w-md">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
            <Input
              name="q"
              defaultValue={filters.q ?? ""}
              placeholder="Search what happened, customer, amount or ID"
              aria-label="Search events"
              className="h-9 rounded-full pl-9"
            />
            {keep.filter(([k]) => k !== "q").map(([k, v]) => (
              <input key={k} type="hidden" name={k} value={v} />
            ))}
          </form>
          {filters.q ? (
            <Link href={`/ops/events${eventFilterQuery({ ...filters, q: undefined })}`} className="text-sm text-muted-foreground underline underline-offset-2">
              Clear search
            </Link>
          ) : null}
          <div className="ml-auto">
            <FilterPopover activeCount={activeFilters}>
              <form method="get" className="grid gap-3 text-sm" aria-label="Filter events">
                {filters.q ? <input type="hidden" name="q" value={filters.q} /> : null}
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
                  <Input name="category" defaultValue={filters.category ?? ""} placeholder="card_payment." className="h-8" />
                </label>
                <label className="flex items-center gap-2">
                  <input type="checkbox" name="duplicates" value="1" defaultChecked={filters.duplicates} />
                  <span>Duplicates only</span>
                </label>
                <div className="flex items-center gap-2 pt-1">
                  <button type="submit" className={buttonVariants({ size: "sm" })}>
                    Apply
                  </button>
                  {activeFilters ? (
                    <Link href={filters.q ? `/ops/events?q=${encodeURIComponent(filters.q)}` : "/ops/events"} className={buttonVariants({ variant: "ghost", size: "sm" })}>
                      Clear filters
                    </Link>
                  ) : null}
                </div>
              </form>
            </FilterPopover>
          </div>
        </div>

        <LiveListBar
          list="events"
          query={Object.fromEntries(new URLSearchParams(eventFilterQuery(filters).replace(/^\?/, "")))}
          topKey={list.rows[0]?.eventId ?? null}
          page={list.page}
          noun={["event", "events"]}
          newestHref={`/ops/events${eventFilterQuery(filters)}`}
        />

        {list.rows.length === 0 ? (
          <EmptyState
            title={filters.q ? `No events match “${filters.q}”.` : filtered ? "No events match these filters." : "No events yet."}
            hint={filtered ? undefined : "Use Sync from Increase, or run something from Sandbox controls."}
          />
        ) : (
          <EventsTable rows={list.rows} showCustomer={!scope.customer} />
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
