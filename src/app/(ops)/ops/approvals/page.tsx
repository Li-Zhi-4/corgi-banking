import Link from "next/link";
import { ApprovalSheet } from "@/components/ops/approval-sheet";
import { TypeBadge } from "@/components/ops/cases/badges";
import { CopyId } from "@/components/ops/copy-id";
import { EmptyState } from "@/components/ops/empty-state";
import { IdsHeader } from "@/components/ops/ids-header";
import { PageHeader } from "@/components/ops/page-header";
import { StatusPill } from "@/components/ops/pill";
import { Section } from "@/components/ops/section";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ops/table";
import { LocalTime } from "@/components/owner/local-time";
import { Money } from "@/components/owner/money";
import { loadOps } from "@/lib/ops/load";
import { describeReconItems } from "@/lib/ops/recon-items";
import { listApprovals } from "@/lib/recon/adjustments";
import { cn } from "@/lib/utils";

export const dynamic = "force-dynamic";

type Tab = "waiting" | "decided" | "all";
const TABS: { value: Tab; label: string }[] = [
  { value: "waiting", label: "Waiting" },
  { value: "decided", label: "Decided" },
  { value: "all", label: "All" },
];

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/** Corrections to a customer's books, each waiting for (or decided by) a second ops person. */
export default async function ApprovalsPage({ searchParams }: PageProps<"/ops/approvals">) {
  const { db, session, scope } = await loadOps();
  const params = await searchParams;
  const tab: Tab = TABS.some((t) => t.value === first(params.status)) ? (first(params.status) as Tab) : "waiting";
  const openId = first(params.adjustment) ?? null;

  const all = await listApprovals(db, { businessAccountId: scope.customer?.id ?? null });
  const counts = { waiting: all.filter((r) => r.status === "proposed").length, decided: all.filter((r) => r.status !== "proposed").length, all: all.length };
  const rows = all.filter((r) => (tab === "all" ? true : tab === "waiting" ? r.status === "proposed" : r.status !== "proposed"));
  const info = await describeReconItems(db, all.flatMap((r) => (r.externalId ? [r.externalId] : [])));
  const showCustomer = scope.customer === null;

  const base = tab === "waiting" ? "/ops/approvals" : `/ops/approvals?status=${tab}`;
  const sheetHref = (id: string) => `${base}${base.includes("?") ? "&" : "?"}adjustment=${encodeURIComponent(id)}`;
  const open = openId ? all.find((r) => r.id === openId) : undefined;

  return (
    <>
      <PageHeader
        title="Approvals"
        description="Corrections to a customer's books need a second ops person: whoever proposes one can't approve or reject it. Open one to check it and decide."
      />
      <Section className="gap-4">
        <nav className="flex flex-wrap gap-1 border-b border-[#eceff2] pb-2 text-sm" aria-label="Status">
          {TABS.map((t) => (
            <Link
              key={t.value}
              href={t.value === "waiting" ? "/ops/approvals" : `/ops/approvals?status=${t.value}`}
              aria-current={tab === t.value ? "page" : undefined}
              className={cn(
                "rounded-lg px-3 py-1.5 text-muted-foreground hover:bg-[#f2f3f5] hover:text-foreground",
                tab === t.value && "bg-[#f2f3f5] font-medium text-foreground",
              )}
            >
              {t.label} <span className="tabular-nums">({counts[t.value]})</span>
            </Link>
          ))}
        </nav>

        {rows.length === 0 ? (
          <EmptyState
            title={tab === "waiting" ? "Nothing waiting for approval" : "No corrections here"}
            hint="Corrections are proposed from a discrepancy's page, then wait here for a second ops person."
          />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>What</TableHead>
                <TableHead>Problem</TableHead>
                {showCustomer ? <TableHead>Customer</TableHead> : null}
                <TableHead className="text-right">Correction</TableHead>
                <TableHead>Proposed</TableHead>
                <TableHead className="w-56 text-right">Status</TableHead>
                <TableHead>
                  <IdsHeader ids={["object"]} />
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => {
                const d = row.externalId ? info.get(row.externalId) : undefined;
                const mine = row.proposedBy === session.userId;
                const selected = row.id === openId;
                return (
                  <TableRow key={row.id} className={cn("align-top", selected && "bg-[#fff7ed]")}>
                    <TableCell className="min-w-52 whitespace-normal">
                      <Link href={sheetHref(row.id)} scroll={false} className="font-medium hover:text-[#cc4a00]">
                        {d?.title ?? "Correction"}
                      </Link>
                      {d?.counterparty ? <div className="text-xs text-muted-foreground">{d.counterparty}</div> : null}
                      <Link href={`/ops/discrepancies/${row.discrepancyId}`} className="text-xs text-muted-foreground underline underline-offset-2">
                        Open case
                      </Link>
                    </TableCell>
                    <TableCell>
                      <TypeBadge type={row.discrepancyType} />
                    </TableCell>
                    {showCustomer ? <TableCell className="text-xs">{row.accountName ?? "—"}</TableCell> : null}
                    <TableCell className="text-right">
                      <Money cents={row.amountCents} signed />
                      <div className="text-xs text-muted-foreground">{row.ledgerAccountCode === "cust_posted" ? "posted balance" : "holds"}</div>
                    </TableCell>
                    <TableCell className="text-xs">
                      <div>{mine ? "You" : (row.proposedByEmail ?? row.proposedBy)}</div>
                      <div className="text-muted-foreground">
                        <LocalTime iso={row.proposedAt} withSeconds />
                      </div>
                    </TableCell>
                    <TableCell className="text-right">
                      {row.status === "proposed" ? (
                        mine ? (
                          <>
                            <StatusPill label="Waiting for another reviewer" tone="neutral" />
                            <div className="mt-1 text-xs text-muted-foreground">You can&apos;t approve your own</div>
                          </>
                        ) : (
                          <>
                            <StatusPill label="Needs your decision" tone="progress" />
                            <Link href={sheetHref(row.id)} scroll={false} className="mt-1 block text-xs text-[#cc4a00] underline underline-offset-2">
                              Review →
                            </Link>
                          </>
                        )
                      ) : (
                        <>
                          <StatusPill label={row.status === "approved" ? "Approved" : "Rejected"} tone={row.status === "approved" ? "done" : "failed"} />
                          <div className="mt-1 text-xs text-muted-foreground">
                            by {row.decidedBy === session.userId ? "you" : (row.decidedByEmail ?? row.decidedBy)}
                          </div>
                        </>
                      )}
                    </TableCell>
                    <TableCell>{row.externalId ? <CopyId id={row.externalId} label="Object" /> : <span className="text-muted-foreground">—</span>}</TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </Section>

      {open ? (
        <ApprovalSheet
          row={open}
          title={open.externalId ? (info.get(open.externalId)?.title ?? null) : null}
          counterparty={open.externalId ? (info.get(open.externalId)?.counterparty ?? null) : null}
          closeHref={base}
          ownProposal={open.proposedBy === session.userId}
        />
      ) : null}
    </>
  );
}
