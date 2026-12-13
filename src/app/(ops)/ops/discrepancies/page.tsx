import Link from "next/link";
import { CaseStatusBadge, ResolutionBadge, TypeBadge, typeLabel } from "@/components/ops/cases/badges";
import { EmptyState } from "@/components/ops/empty-state";
import { IdText } from "@/components/ops/id-text";
import { PageHeader } from "@/components/ops/page-header";
import { StatusPill } from "@/components/ops/pill";
import { Section } from "@/components/ops/section";
import { LocalTime } from "@/components/owner/local-time";
import { Money } from "@/components/owner/money";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ops/table";
import { loadOps } from "@/lib/ops/load";
import { type StatusFilter, isUuid, listDiscrepancies, parseStatusFilter, parseTypeFilter } from "@/lib/recon/cases";
import { DISCREPANCY_TYPES } from "@/lib/recon/types";
import { cn } from "@/lib/utils";

export const dynamic = "force-dynamic";

const TABS: { value: StatusFilter; label: string }[] = [
  { value: "active", label: "Open + investigating" },
  { value: "open", label: "Open" },
  { value: "investigating", label: "Investigating" },
  { value: "resolved", label: "Resolved" },
  { value: "all", label: "All" },
];

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export default async function DiscrepanciesPage({ searchParams }: PageProps<"/ops/discrepancies">) {
  const { db, account } = await loadOps();
  const params = await searchParams;
  const status = parseStatusFilter(first(params.status));
  const type = parseTypeFilter(first(params.type));
  // Reconciliation runs per account, so the list defaults to the current one; ?account=all shows every account.
  const accountParam = first(params.account);
  const allAccounts = accountParam === "all" || (!account && !isUuid(accountParam));
  const businessAccountId = allAccounts ? null : isUuid(accountParam) ? accountParam : (account?.id ?? null);

  const { rows, counts } = await listDiscrepancies(db, { status, type, businessAccountId });
  const tabCount = (value: StatusFilter) =>
    value === "active" ? counts.open + counts.investigating : value === "all" ? counts.open + counts.investigating + counts.resolved : counts[value];

  const href = (next: { status?: StatusFilter; type?: string | null; account?: string | null }) => {
    const q = new URLSearchParams();
    const s = next.status ?? status;
    if (s !== "active") q.set("status", s);
    const t = next.type === undefined ? type : next.type;
    if (t) q.set("type", t);
    const a = next.account === undefined ? (allAccounts ? "all" : accountParam && isUuid(accountParam) ? accountParam : null) : next.account;
    if (a) q.set("account", a);
    const text = q.toString();
    return text ? `/ops/discrepancies?${text}` : "/ops/discrepancies";
  };

  return (
    <>
      <PageHeader
        title="Discrepancies"
        description="Differences reconciliation found between our ledger and Increase. Open one to compare both sides and resolve it."
        actions={
          <Link href={href({ account: allAccounts ? null : "all" })} className="text-sm underline underline-offset-2">
            {allAccounts ? "Current account only" : "All accounts"}
          </Link>
        }
      />

      <Section className="gap-4">
        <nav className="flex flex-wrap gap-1 border-b border-[#eceff2] pb-2 text-sm" aria-label="Status">
          {TABS.map((tab) => (
            <Link
              key={tab.value}
              href={href({ status: tab.value })}
              aria-current={status === tab.value ? "page" : undefined}
              className={cn(
                "rounded-lg px-3 py-1.5 text-muted-foreground hover:bg-[#f2f3f5] hover:text-foreground",
                status === tab.value && "bg-[#f2f3f5] font-medium text-foreground",
              )}
            >
              {tab.label} <span className="tabular-nums">({tabCount(tab.value)})</span>
            </Link>
          ))}
        </nav>

        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="text-muted-foreground">Type:</span>
          <Link href={href({ type: null })} className={cn("rounded-lg px-2 py-1 hover:bg-[#f2f3f5]", !type && "bg-[#f2f3f5] font-medium")}>
            Any
          </Link>
          {DISCREPANCY_TYPES.map((t) => (
            <Link key={t} href={href({ type: t })} className={cn("rounded-lg px-2 py-1 hover:bg-[#f2f3f5]", type === t && "bg-[#f2f3f5] font-medium")}>
              {typeLabel(t)}
            </Link>
          ))}
        </div>

        {rows.length === 0 ? (
          <EmptyState
            title="No discrepancies here"
            hint={
              status === "active"
                ? "Nothing is open. Run reconciliation to compare our ledger with Increase."
                : "Try another status or type, or run reconciliation."
            }
          />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Opened</TableHead>
                <TableHead>Type</TableHead>
                <TableHead>Object</TableHead>
                <TableHead className="text-right">Ours</TableHead>
                <TableHead className="text-right">Bank</TableHead>
                <TableHead className="text-right">Difference</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Assignee</TableHead>
                <TableHead>Last seen run</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => (
                <TableRow key={row.id}>
                  <TableCell>
                    <Link href={`/ops/discrepancies/${row.id}`} className="underline underline-offset-2">
                      <LocalTime iso={row.openedAt} />
                    </Link>
                  </TableCell>
                  <TableCell>
                    <TypeBadge type={row.type} />
                  </TableCell>
                  <TableCell className="max-w-64">
                    {row.externalId ? <IdText id={row.externalId} href={`/ops/discrepancies/${row.id}`} /> : "—"}
                    {row.objectType ? <div className="text-xs text-muted-foreground">{row.objectType.replace("_", " ")}</div> : null}
                  </TableCell>
                  <TableCell className="text-right">{row.oursCents === null ? "—" : <Money cents={row.oursCents} />}</TableCell>
                  <TableCell className="text-right">{row.bankCents === null ? "—" : <Money cents={row.bankCents} />}</TableCell>
                  <TableCell className="text-right">{row.differenceCents === null ? "—" : <Money cents={row.differenceCents} signed />}</TableCell>
                  <TableCell>
                    <div className="flex flex-wrap gap-1">
                      <CaseStatusBadge status={row.status} />
                      <ResolutionBadge resolution={row.resolution} />
                      {row.hasProposedAdjustment ? <StatusPill label="adjustment proposed" tone="progress" /> : null}
                    </div>
                  </TableCell>
                  <TableCell className="text-sm">{row.assigneeEmail ?? <span className="text-muted-foreground">—</span>}</TableCell>
                  <TableCell>
                    {row.lastSeenRunId ? (
                      <Link href={`/ops/reconciliation/${row.lastSeenRunId}`} className="underline underline-offset-2">
                        #{row.lastSeenRunId}
                      </Link>
                    ) : (
                      "—"
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
        <p className="text-xs text-muted-foreground">Difference is bank − ours, from the latest reconciliation run that saw the case.</p>
      </Section>
    </>
  );
}
