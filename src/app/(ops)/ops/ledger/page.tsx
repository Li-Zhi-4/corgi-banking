import { Search } from "lucide-react";
import Link from "next/link";
import { parseIsoParam, stringParam } from "@/components/ops/ledger/account-options";
import { JournalBadges } from "@/components/ops/ledger/journal-badges";
import { LocalDateTimeInput } from "@/components/ops/ledger/local-datetime-input";
import { NativeSelect } from "@/components/ops/ledger/native-select";
import { EmptyState } from "@/components/ops/empty-state";
import { FilterPopover } from "@/components/ops/filter-popover";
import { LiveListBar } from "@/components/ops/live-list-bar";
import { CopyId } from "@/components/ops/copy-id";
import { IdsHeader } from "@/components/ops/ids-header";
import { PageHeader } from "@/components/ops/page-header";
import { RecordedWhen } from "@/components/ops/recorded-when";
import { Section } from "@/components/ops/section";
import { Money } from "@/components/owner/money";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ops/table";
import { JOURNAL_KINDS, JOURNAL_SOURCES } from "@/lib/db/schema";
import { journalTitle } from "@/lib/ops/journal-labels";
import { listJournals, parseJournalFilters } from "@/lib/ops/ledger";
import { loadOps } from "@/lib/ops/load";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export default async function LedgerPage({ searchParams }: PageProps<"/ops/ledger">) {
  const { db, scope } = await loadOps();
  const params = await searchParams;
  // The customer comes from the sidebar switcher; "all" when none is chosen.
  const businessAccountId = scope.customer?.id ?? "all";
  const fault = stringParam(params.fault);
  const from = parseIsoParam(params.from);
  const to = parseIsoParam(params.to);
  const filters = parseJournalFilters(params, businessAccountId);
  const list = await listJournals(db, filters);
  const pages = Math.max(1, Math.ceil(list.total / list.pageSize));

  const FILTER_PARAMS = ["kind", "source", "externalId", "key", "fault", "from", "to"];
  const activeFilters = FILTER_PARAMS.filter((k) => stringParam(params[k])).length;
  /** The current params minus `page` and `drop`, for links and the forms' hidden fields. */
  const kept = (...drop: string[]) =>
    Object.entries(params)
      .map(([k, v]) => [k, stringParam(v)] as const)
      .filter((e): e is readonly [string, string] => !!e[1] && e[0] !== "page" && !drop.includes(e[0]));
  const hrefWithout = (drop: string[]) => {
    const q = new URLSearchParams(kept(...drop).map(([k, v]) => [k, v]));
    return q.size ? `/ops/ledger?${q.toString()}` : "/ops/ledger";
  };

  const pageHref = (page: number) => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      const s = stringParam(v);
      if (s && k !== "page") q.set(k, s);
    }
    q.set("page", String(page));
    return `/ops/ledger?${q.toString()}`;
  };

  return (
    <>
      <PageHeader
        title="Ledger"
        description="Every entry we wrote in our books, newest first. Amount is what it did to the customer's available balance (the sum of its posted and hold lines); open one to see all its lines."
      />

      <Section className="gap-6">
        <div className="flex flex-wrap items-center gap-2">
          <form method="get" role="search" className="relative min-w-64 flex-1 sm:max-w-md">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
            <Input
              name="q"
              defaultValue={filters.q ?? ""}
              placeholder="Search journal #, description, customer, amount or ID"
              aria-label="Search journals"
              className="h-9 rounded-full pl-9"
            />
            {kept("q").map(([k, v]) => (
              <input key={k} type="hidden" name={k} value={v} />
            ))}
          </form>
          {filters.q ? (
            <Link href={hrefWithout(["q"])} className="text-sm text-muted-foreground underline underline-offset-2">
              Clear search
            </Link>
          ) : null}
          <div className="ml-auto">
            <FilterPopover activeCount={activeFilters}>
              <form method="get" className="grid gap-3 text-sm" aria-label="Filter journals">
                {filters.q ? <input type="hidden" name="q" value={filters.q} /> : null}
                <div className="grid gap-1">
                  <Label htmlFor="f-kind">Kind</Label>
                  <NativeSelect
                    id="f-kind"
                    name="kind"
                    defaultValue={filters.kind ?? ""}
                    options={[{ value: "", label: "Any" }, ...JOURNAL_KINDS.map((k) => ({ value: k, label: k }))]}
                  />
                </div>
                <div className="grid gap-1">
                  <Label htmlFor="f-source">Source</Label>
                  <NativeSelect
                    id="f-source"
                    name="source"
                    defaultValue={filters.source ?? ""}
                    options={[{ value: "", label: "Any" }, ...JOURNAL_SOURCES.map((s) => ({ value: s, label: s }))]}
                  />
                </div>
                <div className="grid gap-1">
                  <Label htmlFor="f-external">External ID (exact or prefix)</Label>
                  <Input id="f-external" name="externalId" defaultValue={filters.externalId ?? ""} placeholder="transaction_" className="font-mono" />
                </div>
                <div className="grid gap-1">
                  <Label htmlFor="f-key">Idempotency key prefix</Label>
                  <Input id="f-key" name="key" defaultValue={filters.idempotencyKeyPrefix ?? ""} placeholder="hold:" className="font-mono" />
                </div>
                <div className="grid gap-1">
                  <Label htmlFor="f-fault">Fault injected</Label>
                  <NativeSelect
                    id="f-fault"
                    name="fault"
                    defaultValue={fault ?? ""}
                    options={[
                      { value: "", label: "Any" },
                      { value: "yes", label: "Yes" },
                      { value: "no", label: "No" },
                    ]}
                  />
                </div>
                <div className="grid gap-1">
                  <Label htmlFor="f-from">effective_at from</Label>
                  <LocalDateTimeInput id="f-from" name="from" defaultIso={from?.toISOString() ?? null} />
                </div>
                <div className="grid gap-1">
                  <Label htmlFor="f-to">effective_at to</Label>
                  <LocalDateTimeInput id="f-to" name="to" defaultIso={to?.toISOString() ?? null} />
                </div>
                <div className="flex items-center gap-2 pt-1">
                  <Button type="submit" size="sm">
                    Apply
                  </Button>
                  {activeFilters ? (
                    <Link href={filters.q ? `/ops/ledger?q=${encodeURIComponent(filters.q)}` : "/ops/ledger"} className="text-sm underline underline-offset-2">
                      Clear filters
                    </Link>
                  ) : null}
                </div>
              </form>
            </FilterPopover>
          </div>
        </div>

        <LiveListBar
          list="ledger"
          query={Object.fromEntries(kept())}
          topKey={list.rows[0] ? String(list.rows[0].id) : null}
          page={list.page}
          noun={["journal", "journals"]}
          newestHref={hrefWithout([])}
        />

        {list.rows.length === 0 ? (
          <EmptyState
            title={filters.q ? `No journals match “${filters.q}”.` : "No journals match"}
            hint="Try another customer, or clear the search and filters."
          />
        ) : (
          <>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Journal</TableHead>
                  <TableHead>What happened</TableHead>
                  {scope.customer ? null : <TableHead>Customer</TableHead>}
                  <TableHead className="text-right">Amount</TableHead>
                  <TableHead>When</TableHead>
                  <TableHead>
                  <IdsHeader ids={["object", "key", "event"]} />
                </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {list.rows.map((r) => (
                  <TableRow key={r.id}>
                    <TableCell className="whitespace-normal">
                      <Link href={`/ops/ledger/${r.id}`} className="font-medium hover:text-[#cc4a00]">
                        #{r.id}
                      </Link>
                      {r.badges.length ? (
                        <div className="mt-1">
                          <JournalBadges badges={r.badges} />
                        </div>
                      ) : null}
                    </TableCell>
                    <TableCell className="min-w-48 whitespace-normal">
                      <div className="font-medium" title={r.kind}>
                        {journalTitle(r.kind)}
                      </div>
                      <div className="text-xs text-muted-foreground">{r.payee ?? r.description ?? "—"}</div>
                    </TableCell>
                    {scope.customer ? null : <TableCell className="text-xs">{r.businessAccountName}</TableCell>}
                    <TableCell className="text-right">
                      <Money cents={r.customerCents} signed />
                    </TableCell>
                    <TableCell>
                      <RecordedWhen effectiveAt={r.effectiveAt} recordedAt={r.recordedAt} source={r.source} />
                    </TableCell>
                    <TableCell>
                      <div className="grid gap-0.5">
                        {r.externalObjectId ? <CopyId id={r.externalObjectId} label="Object" /> : null}
                        <CopyId id={r.idempotencyKey} label="Key" />
                        {r.increaseEventId ? (
                          <CopyId id={r.increaseEventId} label="Event" href={`/ops/events/${encodeURIComponent(r.increaseEventId)}`} />
                        ) : null}
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            <div className="flex items-center justify-between text-sm text-muted-foreground">
              <span>
                {list.total} journal{list.total === 1 ? "" : "s"} · page {list.page} of {pages}
              </span>
              <span className="flex gap-3">
                {list.page > 1 ? (
                  <Link href={pageHref(list.page - 1)} className="underline underline-offset-2">
                    ← Newer
                  </Link>
                ) : null}
                {list.page < pages ? (
                  <Link href={pageHref(list.page + 1)} className="underline underline-offset-2">
                    Older →
                  </Link>
                ) : null}
              </span>
            </div>
          </>
        )}
      </Section>
    </>
  );
}
