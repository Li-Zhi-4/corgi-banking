import Link from "next/link";
import { CaseStatusBadge, ResolutionBadge, TypeBadge, explainDifference, typeLabel } from "@/components/ops/cases/badges";
import { CopyId } from "@/components/ops/copy-id";
import { FilterPopover } from "@/components/ops/filter-popover";
import { IdsHeader } from "@/components/ops/ids-header";
import { EmptyState } from "@/components/ops/empty-state";
import { PageHeader } from "@/components/ops/page-header";
import { Section } from "@/components/ops/section";
import { LocalTime } from "@/components/owner/local-time";
import { Money } from "@/components/owner/money";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ops/table";
import { formatCents } from "@/lib/money";
import { loadOps } from "@/lib/ops/load";
import { describeReconItems } from "@/lib/ops/recon-items";
import { type StatusFilter, listDiscrepancies, parseStatusFilter, parseTypeFilter } from "@/lib/recon/cases";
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
  const { db, scope } = await loadOps();
  const params = await searchParams;
  const status = parseStatusFilter(first(params.status));
  const type = parseTypeFilter(first(params.type));
  // The customer comes from the sidebar switcher; null shows every customer's.
  const businessAccountId = scope.customer?.id ?? null;

  const { rows, counts } = await listDiscrepancies(db, { status, type, businessAccountId });
  const info = await describeReconItems(db, rows.flatMap((r) => (r.externalId ? [r.externalId] : [])));
  const all = scope.customer === null;
  const tabCount = (value: StatusFilter) =>
    value === "active" ? counts.open + counts.investigating : value === "all" ? counts.open + counts.investigating + counts.resolved : counts[value];

  const href = (next: { status?: StatusFilter; type?: string | null }) => {
    const q = new URLSearchParams();
    const s = next.status ?? status;
    if (s !== "active") q.set("status", s);
    const t = next.type === undefined ? type : next.type;
    if (t) q.set("type", t);
    const text = q.toString();
    return text ? `/ops/discrepancies?${text}` : "/ops/discrepancies";
  };

  return (
    <>
      <PageHeader
        title="Discrepancies"
        description="The problems reconciliation found, one case each. Open a case to compare both sides, then re-sync it, propose a fix for a second person to approve, or explain it."
      />

      <Section className="gap-4">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#eceff2] pb-2">
          <nav className="flex flex-wrap gap-1 text-sm" aria-label="Status">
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
          <FilterPopover activeCount={type ? 1 : 0}>
            <div className="grid gap-1 text-sm" aria-label="Filter by problem">
              <span className="mb-1 text-xs font-medium text-muted-foreground">Problem</span>
              <Link href={href({ type: null })} className={cn("rounded-lg px-2 py-1.5 hover:bg-[#f2f3f5]", !type && "bg-[#f2f3f5] font-medium")}>
                Any problem
              </Link>
              {DISCREPANCY_TYPES.map((t) => (
                <Link key={t} href={href({ type: t })} className={cn("rounded-lg px-2 py-1.5 hover:bg-[#f2f3f5]", type === t && "bg-[#f2f3f5] font-medium")}>
                  {typeLabel(t)}
                </Link>
              ))}
            </div>
          </FilterPopover>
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
                <TableHead>What</TableHead>
                <TableHead>Problem</TableHead>
                {all ? <TableHead>Customer</TableHead> : null}
                <TableHead className="text-right">Ours</TableHead>
                <TableHead className="text-right">Increase</TableHead>
                <TableHead>Opened</TableHead>
                <TableHead className="w-48 text-right">Status</TableHead>
                <TableHead>
                  <IdsHeader ids={["object"]} />
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => {
                const d = row.externalId ? info.get(row.externalId) : undefined;
                const isHold = row.objectType === "pending_transaction";
                const title =
                  d?.title ??
                  (row.type === "balance_difference"
                    ? "Account balance"
                    : !row.externalId
                      ? "Journal with no Increase ID"
                      : isHold
                        ? "Hold we never received"
                        : "Transaction we never received");
                return (
                  <TableRow key={row.id} className="align-top">
                    <TableCell className="min-w-52 whitespace-normal">
                      <Link href={`/ops/discrepancies/${row.id}`} className="font-medium hover:text-[#cc4a00]">
                        {title}
                      </Link>
                      {d?.counterparty ? <div className="text-xs text-muted-foreground">{d.counterparty}</div> : null}
                      <div className="text-xs text-muted-foreground">
                        {d && d.journalIds.length ? (
                          <>
                            {d.journalIds.length === 1 ? "Journal " : "Journals "}
                            {d.journalIds.map((id, i) => (
                              <span key={id}>
                                {i > 0 ? ", " : null}
                                <Link href={`/ops/ledger/${id}`} className="underline underline-offset-2">
                                  #{id}
                                </Link>
                              </span>
                            ))}
                          </>
                        ) : row.externalId ? (
                          "No journal of ours"
                        ) : null}
                      </div>
                    </TableCell>
                    <TableCell className="min-w-52 whitespace-normal">
                      <TypeBadge type={row.type} />
                      <div className="mt-1 text-xs text-muted-foreground">
                        {explainDifference(row.type, row.oursCents, row.bankCents, formatCents)}
                        {row.lastSeenRunId ? (
                          <>
                            {" "}
                            · seen in{" "}
                            <Link href={`/ops/reconciliation/${row.lastSeenRunId}`} className="underline underline-offset-2">
                              run #{row.lastSeenRunId}
                            </Link>
                          </>
                        ) : null}
                      </div>
                    </TableCell>
                    {all ? <TableCell className="text-xs">{row.customerName ?? "—"}</TableCell> : null}
                    <TableCell className="text-right">
                      {row.oursCents === null ? <span className="text-xs text-muted-foreground">nothing</span> : <Money cents={row.oursCents} signed />}
                    </TableCell>
                    <TableCell className="text-right">
                      {row.bankCents === null ? <span className="text-xs text-muted-foreground">nothing</span> : <Money cents={row.bankCents} signed />}
                    </TableCell>
                    <TableCell className="text-xs">
                      <LocalTime iso={row.openedAt} withSeconds />
                    </TableCell>
                    <TableCell className="text-right">
                      <div className="flex flex-wrap justify-end gap-1">
                        <CaseStatusBadge status={row.status} />
                        <ResolutionBadge resolution={row.resolution} />
                      </div>
                      {row.hasProposedAdjustment ? (
                        <Link href="/ops/approvals" className="mt-1 block text-xs text-[#9a3412] underline underline-offset-2">
                          Fix awaiting approval
                        </Link>
                      ) : null}
                      <div className="mt-1 text-xs text-muted-foreground">{row.assigneeEmail ? `Assigned to ${row.assigneeEmail}` : "Unassigned"}</div>
                    </TableCell>
                    <TableCell>{row.externalId ? <CopyId id={row.externalId} label="Object" /> : <span className="text-muted-foreground">—</span>}</TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </Section>
    </>
  );
}
