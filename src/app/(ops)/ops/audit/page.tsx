import { Search } from "lucide-react";
import Link from "next/link";
import { CopyId } from "@/components/ops/copy-id";
import { EmptyState } from "@/components/ops/empty-state";
import { FilterPopover } from "@/components/ops/filter-popover";
import { NativeSelect } from "@/components/ops/ledger/native-select";
import { PageHeader } from "@/components/ops/page-header";
import { SimulatedTag, StatusPill } from "@/components/ops/pill";
import { Section } from "@/components/ops/section";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ops/table";
import { LocalTime } from "@/components/owner/local-time";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { AUDIT_ACTION_TITLES } from "@/lib/ops/audit-labels";
import { type AuditFilters, auditFilterQuery, auditTargetHref, listAuditLog, parseAuditFilters } from "@/lib/ops/audit-log";
import { loadOps } from "@/lib/ops/load";

export const dynamic = "force-dynamic";

const TARGET_TYPES = ["business_account", "outbound_payment", "external_account", "webhook_event", "reconciliation_run", "discrepancy", "adjustment", "fault"];

/** Who did what, when, and what changed. Newest first. */
export default async function AuditPage({ searchParams }: PageProps<"/ops/audit">) {
  const { db, scope } = await loadOps();
  const filters = parseAuditFilters(await searchParams);
  const list = await listAuditLog(db, { ...filters, businessAccountId: scope.customer?.id ?? null });
  const activeFilters = [filters.actor, filters.action, filters.targetType, filters.targetId].filter(Boolean).length;
  const withFilters = (f: AuditFilters) => `/ops/audit${auditFilterQuery(f)}`;

  return (
    <>
      <PageHeader
        title="Audit log"
        description="Everything a person did: transfers the owner sent, fixes ops made, and simulations run from Sandbox controls. Newest first; open a row to see what changed."
      />

      <Section className="gap-6">
        <div className="flex flex-wrap items-center gap-2">
          <form method="get" role="search" className="relative min-w-64 flex-1 sm:max-w-md">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
            <Input
              name="q"
              defaultValue={filters.q ?? ""}
              placeholder="Search who, what happened, customer or ID"
              aria-label="Search the audit log"
              className="h-9 rounded-full pl-9"
            />
            {filters.actor ? <input type="hidden" name="actor" value={filters.actor} /> : null}
            {filters.action ? <input type="hidden" name="action" value={filters.action} /> : null}
            {filters.targetType ? <input type="hidden" name="targetType" value={filters.targetType} /> : null}
            {filters.targetId ? <input type="hidden" name="targetId" value={filters.targetId} /> : null}
          </form>
          {filters.q ? (
            <Link href={withFilters({ ...filters, q: undefined, page: 1 })} className="text-sm text-muted-foreground underline underline-offset-2">
              Clear search
            </Link>
          ) : null}
          <div className="ml-auto">
            <FilterPopover activeCount={activeFilters}>
              <form method="get" className="grid gap-3 text-sm" aria-label="Filter the audit log">
                {filters.q ? <input type="hidden" name="q" value={filters.q} /> : null}
                <div className="grid gap-1">
                  <Label htmlFor="f-action">What happened</Label>
                  <NativeSelect
                    id="f-action"
                    name="action"
                    defaultValue={filters.action ?? ""}
                    options={[
                      { value: "", label: "Anything" },
                      { value: "payments.", label: "Owner: any payment action" },
                      { value: "ops.", label: "Ops: any action" },
                      { value: "sandbox.", label: "Sandbox: any simulation" },
                      ...Object.entries(AUDIT_ACTION_TITLES).map(([value, label]) => ({ value, label })),
                    ]}
                  />
                </div>
                <div className="grid gap-1">
                  <Label htmlFor="f-actor">Who (email)</Label>
                  <Input id="f-actor" name="actor" defaultValue={filters.actor ?? ""} placeholder="ops@example.com" />
                </div>
                <div className="grid gap-1">
                  <Label htmlFor="f-type">Target type</Label>
                  <NativeSelect
                    id="f-type"
                    name="targetType"
                    defaultValue={filters.targetType ?? ""}
                    options={[{ value: "", label: "Any" }, ...TARGET_TYPES.map((t) => ({ value: t, label: t.replace(/_/g, " ") }))]}
                  />
                </div>
                <div className="grid gap-1">
                  <Label htmlFor="f-target">Target ID (exact)</Label>
                  <Input id="f-target" name="targetId" defaultValue={filters.targetId ?? ""} className="font-mono" />
                </div>
                <div className="flex items-center gap-2 pt-1">
                  <Button type="submit" size="sm">
                    Apply
                  </Button>
                  {activeFilters ? (
                    <Link href={withFilters({ q: filters.q })} className="text-sm text-muted-foreground underline underline-offset-2">
                      Clear filters
                    </Link>
                  ) : null}
                </div>
              </form>
            </FilterPopover>
          </div>
        </div>

        {list.rows.length === 0 ? (
          <EmptyState
            title={filters.q ? `Nothing in the audit log matches “${filters.q}”.` : activeFilters ? "No audit rows match these filters." : "No audit rows yet."}
            hint="Try another customer, or clear the search and filters."
          />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>What happened</TableHead>
                <TableHead>Who</TableHead>
                {scope.customer ? null : <TableHead>Customer</TableHead>}
                <TableHead>When</TableHead>
                <TableHead>Target</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {list.rows.map((row) => {
                const href = auditTargetHref(row.targetType, row.targetId);
                const { summary } = row;
                return (
                  <TableRow key={row.id} className="align-top">
                    <TableCell className="min-w-56 whitespace-normal">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Link href={`/ops/audit/${row.id}`} className="font-medium hover:text-[#cc4a00]" title={row.action}>
                          {summary.title}
                        </Link>
                        {summary.simulated ? <SimulatedTag label="sandbox" /> : null}
                        {summary.failed ? <StatusPill label="failed" tone="failed" /> : null}
                      </div>
                      {summary.failed ? (
                        <Link href={`/ops/audit/${row.id}`} className="text-xs text-muted-foreground underline underline-offset-2">
                          See what went wrong
                        </Link>
                      ) : summary.detail ? (
                        <div className="text-xs text-muted-foreground">{summary.detail}</div>
                      ) : null}
                    </TableCell>
                    <TableCell className="text-xs">
                      <div>{row.actorEmail ?? "System"}</div>
                      {row.actorRole ? <div className="text-muted-foreground capitalize">{row.actorRole}</div> : null}
                    </TableCell>
                    {scope.customer ? null : (
                      <TableCell className="text-xs">{row.customerName ?? <span className="text-muted-foreground">—</span>}</TableCell>
                    )}
                    <TableCell className="text-xs">
                      <LocalTime iso={row.at} withSeconds />
                    </TableCell>
                    <TableCell className="text-xs">
                      {row.targetId ? (
                        <CopyId id={row.targetId} label={row.targetType?.replace(/_/g, " ") ?? undefined} href={href ?? undefined} />
                      ) : (
                        <span className="text-muted-foreground">{row.targetType?.replace(/_/g, " ") ?? "—"}</span>
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}

        {list.page > 1 || list.hasMore ? (
          <nav className="flex items-center gap-3 text-sm" aria-label="Pages">
            {list.page > 1 ? (
              <Link href={`/ops/audit${auditFilterQuery(filters, { page: list.page - 1 })}`} className="underline underline-offset-2">
                Newer
              </Link>
            ) : null}
            <span className="text-muted-foreground">Page {list.page}</span>
            {list.hasMore ? (
              <Link href={`/ops/audit${auditFilterQuery(filters, { page: list.page + 1 })}`} className="underline underline-offset-2">
                Older
              </Link>
            ) : null}
          </nav>
        ) : null}
      </Section>
    </>
  );
}
