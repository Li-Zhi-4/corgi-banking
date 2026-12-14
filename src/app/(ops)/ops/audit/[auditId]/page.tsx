import Link from "next/link";
import { notFound } from "next/navigation";
import { Card, CardContent } from "@/components/ops/card";
import { CopyId } from "@/components/ops/copy-id";
import { JsonView } from "@/components/ops/json-view";
import { PageHeader } from "@/components/ops/page-header";
import { SimulatedTag, StatusPill } from "@/components/ops/pill";
import { Section } from "@/components/ops/section";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ops/table";
import { LocalTime } from "@/components/owner/local-time";
import { auditTargetHref, diffAudit, getAuditRow } from "@/lib/ops/audit-log";
import { loadOps } from "@/lib/ops/load";

export const dynamic = "force-dynamic";

function show(value: unknown): string {
  return value === undefined ? "—" : JSON.stringify(value);
}

/** One audit row: who did it, what failed (in full), and what changed. */
export default async function AuditRowPage({ params }: PageProps<"/ops/audit/[auditId]">) {
  const { db } = await loadOps();
  const { auditId } = await params;
  const row = await getAuditRow(db, /^\d+$/.test(auditId) ? Number(auditId) : NaN);
  if (!row) notFound();
  const { summary } = row;
  const after = typeof row.after === "object" && row.after !== null ? (row.after as Record<string, unknown>) : {};
  const error = typeof after.error === "string" ? after.error : null;
  const changes = diffAudit(row.before, row.after);
  const href = auditTargetHref(row.targetType, row.targetId);

  return (
    <>
      <PageHeader
        back={
          <Link href="/ops/audit" className="underline underline-offset-2">
            ← Audit log
          </Link>
        }
        title={summary.title}
        description={
          <span className="inline-flex flex-wrap items-center gap-1.5">
            {summary.simulated ? <SimulatedTag label="sandbox" /> : null}
            {summary.failed ? <StatusPill label="failed" tone="failed" /> : null}
            {!summary.failed && summary.detail ? <span>{summary.detail}</span> : null}
          </span>
        }
      />

      <Section className="gap-6">
        <Card>
          <CardContent>
            <dl className="grid grid-cols-[max-content_1fr] gap-x-6 gap-y-1.5 text-sm">
              <dt className="text-muted-foreground">Who</dt>
              <dd>
                {row.actorEmail ?? "System"}
                {row.actorRole ? <span className="text-muted-foreground capitalize"> · {row.actorRole}</span> : null}
              </dd>
              <dt className="text-muted-foreground">Customer</dt>
              <dd>{row.customerName ?? "—"}</dd>
              <dt className="text-muted-foreground">When</dt>
              <dd>
                <LocalTime iso={row.at} withSeconds />
              </dd>
              <dt className="text-muted-foreground">Action</dt>
              <dd className="font-mono text-xs leading-5">{row.action}</dd>
              <dt className="text-muted-foreground">Target</dt>
              <dd className="flex items-center gap-2">
                <span>{row.targetType?.replace(/_/g, " ") ?? "—"}</span>
                {row.targetId ? <CopyId id={row.targetId} href={href ?? undefined} /> : null}
              </dd>
            </dl>
          </CardContent>
        </Card>

        {error ? (
          <div role="alert" className="rounded-xl border border-[#fecdca] bg-[#fef3f2] p-4 text-sm text-[#b42318]">
            <div className="mb-1 font-medium">What went wrong</div>
            <p className="break-words">{error}</p>
          </div>
        ) : null}

        <div className="grid gap-2">
          <h2 className="text-sm font-medium">What changed</h2>
          {changes.length === 0 ? (
            <p className="text-sm text-muted-foreground">{row.before === null && row.after === null ? "Nothing recorded." : "No fields changed."}</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Field</TableHead>
                  <TableHead>Before</TableHead>
                  <TableHead>After</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {changes.map((c) => (
                  <TableRow key={c.key} className="align-top">
                    <TableCell className="font-mono text-xs">{c.key}</TableCell>
                    <TableCell className="max-w-md font-mono text-xs break-all whitespace-normal text-muted-foreground">{show(c.before)}</TableCell>
                    <TableCell className="max-w-md font-mono text-xs break-all whitespace-normal">{show(c.after)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </div>

        <div className="grid gap-4 lg:grid-cols-2">
          <div className="grid content-start gap-2">
            <h2 className="text-sm font-medium">Before</h2>
            <JsonView value={row.before} />
          </div>
          <div className="grid content-start gap-2">
            <h2 className="text-sm font-medium">After</h2>
            <JsonView value={row.after} />
          </div>
        </div>
      </Section>
    </>
  );
}
