import Link from "next/link";
import { EmptyState } from "@/components/ops/empty-state";
import { IdText } from "@/components/ops/id-text";
import { JsonView } from "@/components/ops/json-view";
import { PageHeader } from "@/components/ops/page-header";
import { Section } from "@/components/ops/section";
import { LocalTime } from "@/components/owner/local-time";
import { buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ops/table";
import { auditFilterQuery, auditTargetHref, diffAudit, listAuditLog, parseAuditFilters } from "@/lib/ops/audit-log";
import { loadOps } from "@/lib/ops/load";

export const dynamic = "force-dynamic";

function short(value: unknown): string {
  if (value === undefined) return "—";
  const text = JSON.stringify(value);
  return text.length > 60 ? `${text.slice(0, 57)}…` : text;
}

/** Who did what, when, and what changed. Newest first. */
export default async function AuditPage({ searchParams }: PageProps<"/ops/audit">) {
  const { db, scope } = await loadOps();
  const filters = parseAuditFilters(await searchParams);
  const list = await listAuditLog(db, { ...filters, businessAccountId: scope.customer?.id ?? null });
  const filtered = auditFilterQuery(filters) !== "";

  return (
    <>
      <PageHeader title="Audit log" description="Who did what, when, with the state before and after. Every row, including the Sandbox drawer's." />

      <Section className="gap-6">
        <form method="get" className="flex flex-wrap items-end gap-3 text-sm" aria-label="Filter the audit log">
          <label className="grid gap-1">
            <span className="text-xs text-muted-foreground">Actor email</span>
            <Input name="actor" defaultValue={filters.actor ?? ""} placeholder="ops@example.com" className="h-8 w-48" />
          </label>
          <label className="grid gap-1">
            <span className="text-xs text-muted-foreground">Action starts with</span>
            <Input name="action" defaultValue={filters.action ?? ""} placeholder="ops." className="h-8 w-40" />
          </label>
          <label className="grid gap-1">
            <span className="text-xs text-muted-foreground">Target type</span>
            <Input name="targetType" defaultValue={filters.targetType ?? ""} placeholder="webhook_event" className="h-8 w-40" />
          </label>
          <label className="grid gap-1">
            <span className="text-xs text-muted-foreground">Target ID</span>
            <Input name="targetId" defaultValue={filters.targetId ?? ""} className="h-8 w-56" />
          </label>
          <button type="submit" className={buttonVariants({ size: "sm" })}>
            Filter
          </button>
          {filtered ? (
            <Link href="/ops/audit" className={buttonVariants({ variant: "ghost", size: "sm" })}>
              Clear
            </Link>
          ) : null}
        </form>

        {list.rows.length === 0 ? (
          <EmptyState title={filtered ? "No audit rows match these filters." : "No audit rows yet."} />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Time</TableHead>
                <TableHead>Actor</TableHead>
                <TableHead>Action</TableHead>
                <TableHead>Target</TableHead>
                <TableHead>Changed (before → after)</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {list.rows.map((row) => {
                const href = auditTargetHref(row.targetType, row.targetId);
                const changes = diffAudit(row.before, row.after);
                return (
                  <TableRow key={row.id} className="align-top">
                    <TableCell className="text-xs">
                      <LocalTime iso={row.at} withSeconds />
                    </TableCell>
                    <TableCell className="text-xs">
                      {row.actorEmail ?? "system"}
                      {row.actorRole ? <span className="text-muted-foreground"> · {row.actorRole}</span> : null}
                    </TableCell>
                    <TableCell className="font-mono text-xs">{row.action}</TableCell>
                    <TableCell className="max-w-56 text-xs">
                      {row.targetType ? <span className="text-muted-foreground">{row.targetType} </span> : null}
                      {row.targetId ? <IdText id={row.targetId} href={href ?? undefined} /> : null}
                      {!row.targetType && !row.targetId ? "—" : null}
                    </TableCell>
                    <TableCell className="max-w-md">
                      <div className="grid gap-2">
                        {changes.length === 0 ? (
                          <span className="text-xs text-muted-foreground">No change recorded</span>
                        ) : (
                          <ul className="grid gap-0.5 text-xs">
                            {changes.map((c) => (
                              <li key={c.key} className="break-all">
                                <span className="font-mono">{c.key}</span>: {short(c.before)} → {short(c.after)}
                              </li>
                            ))}
                          </ul>
                        )}
                        {row.before !== null || row.after !== null ? (
                          <details className="text-xs">
                            <summary className="cursor-pointer text-muted-foreground select-none">Before and after</summary>
                            <div className="mt-2 grid gap-2">
                              <span className="text-muted-foreground">Before</span>
                              <JsonView value={row.before} />
                              <span className="text-muted-foreground">After</span>
                              <JsonView value={row.after} />
                            </div>
                          </details>
                        ) : null}
                      </div>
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
