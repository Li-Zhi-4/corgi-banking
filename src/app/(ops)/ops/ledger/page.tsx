import Link from "next/link";
import { accountOptions, parseIsoParam, stringParam } from "@/components/ops/ledger/account-options";
import { JournalBadges } from "@/components/ops/ledger/journal-badges";
import { LocalDateTimeInput } from "@/components/ops/ledger/local-datetime-input";
import { NativeSelect } from "@/components/ops/ledger/native-select";
import { EmptyState } from "@/components/ops/empty-state";
import { IdText } from "@/components/ops/id-text";
import { PageHeader } from "@/components/ops/page-header";
import { Section } from "@/components/ops/section";
import { LocalTime } from "@/components/owner/local-time";
import { Money } from "@/components/owner/money";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ops/table";
import { JOURNAL_KINDS, JOURNAL_SOURCES } from "@/lib/db/schema";
import { type JournalFilters, listBusinessAccounts, listJournals } from "@/lib/ops/ledger";
import { loadOps } from "@/lib/ops/load";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export default async function LedgerPage({ searchParams }: PageProps<"/ops/ledger">) {
  const { db, account } = await loadOps();
  const params = await searchParams;
  const accounts = await listBusinessAccounts(db);

  const accountParam = stringParam(params.account);
  const businessAccountId =
    accountParam === "all" || accounts.some((a) => a.id === accountParam) ? accountParam! : (account?.id ?? "all");
  const kind = stringParam(params.kind);
  const source = stringParam(params.source);
  const fault = stringParam(params.fault);
  const from = parseIsoParam(params.from);
  const to = parseIsoParam(params.to);
  const filters: JournalFilters = {
    businessAccountId,
    kind: kind && (JOURNAL_KINDS as readonly string[]).includes(kind) ? kind : undefined,
    source: source && (JOURNAL_SOURCES as readonly string[]).includes(source) ? source : undefined,
    externalId: stringParam(params.externalId),
    idempotencyKeyPrefix: stringParam(params.key),
    faultInjected: fault === "yes" ? true : fault === "no" ? false : undefined,
    effectiveFrom: from ?? undefined,
    effectiveTo: to ?? undefined,
    page: Number(stringParam(params.page) ?? "1") || 1,
  };
  const list = await listJournals(db, filters);
  const pages = Math.max(1, Math.ceil(list.total / list.pageSize));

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
        description="Every journal and its lines, newest recorded first. Amount is what the journal did to the customer's available (Σ of posted and hold lines)."
      />

      <Section className="gap-6">
        <form method="get" className="flex flex-wrap items-end gap-3 rounded-xl border border-[#eceff2] p-3">
          <div className="grid gap-1">
            <Label htmlFor="f-account">Business account</Label>
            <NativeSelect
              id="f-account"
              name="account"
              defaultValue={businessAccountId}
              options={[...accountOptions(accounts), { value: "all", label: "All accounts" }]}
            />
          </div>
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
            <Input id="f-external" name="externalId" defaultValue={filters.externalId ?? ""} placeholder="transaction_" className="w-56 font-mono" />
          </div>
          <div className="grid gap-1">
            <Label htmlFor="f-key">Idempotency key prefix</Label>
            <Input id="f-key" name="key" defaultValue={filters.idempotencyKeyPrefix ?? ""} placeholder="hold:" className="w-40 font-mono" />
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
          <div className="flex gap-2 pb-5">
            <Button type="submit" size="sm">
              Filter
            </Button>
            <Link href="/ops/ledger" className="self-center text-sm underline underline-offset-2">
              Clear
            </Link>
          </div>
        </form>

        {list.rows.length === 0 ? (
          <EmptyState title="No journals match" hint="Try another account, or clear the filters." />
        ) : (
          <>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Journal</TableHead>
                  <TableHead>Kind · source</TableHead>
                  <TableHead className="text-right">Customer amount</TableHead>
                  <TableHead>External object</TableHead>
                  <TableHead>Idempotency key · event</TableHead>
                  <TableHead>effective_at</TableHead>
                  <TableHead>recorded_at</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {list.rows.map((r) => (
                  <TableRow key={r.id}>
                    <TableCell className="max-w-56 whitespace-normal">
                      <Link href={`/ops/ledger/${r.id}`} className="font-medium underline underline-offset-2">
                        #{r.id}
                      </Link>{" "}
                      <JournalBadges badges={r.badges} />
                      <div className="text-xs text-muted-foreground">{r.description ?? "—"}</div>
                      {businessAccountId === "all" ? <div className="text-xs text-muted-foreground">{r.businessAccountName}</div> : null}
                    </TableCell>
                    <TableCell>
                      <div>{r.kind}</div>
                      <div className="text-xs text-muted-foreground">{r.source}</div>
                    </TableCell>
                    <TableCell className="text-right">
                      <Money cents={r.customerCents} signed />
                    </TableCell>
                    <TableCell className="max-w-56 whitespace-normal">
                      {r.externalObjectId ? (
                        <>
                          <div className="text-xs text-muted-foreground">{r.externalObjectType}</div>
                          <IdText id={r.externalObjectId} />
                        </>
                      ) : (
                        <span className="text-muted-foreground">—</span>
                      )}
                    </TableCell>
                    <TableCell className="max-w-64 whitespace-normal">
                      <IdText id={r.idempotencyKey} />
                      {r.increaseEventId ? (
                        <div>
                          <IdText id={r.increaseEventId} href={`/ops/events/${r.increaseEventId}`} />
                        </div>
                      ) : null}
                    </TableCell>
                    <TableCell>
                      <LocalTime iso={r.effectiveAt} withSeconds />
                    </TableCell>
                    <TableCell>
                      <LocalTime iso={r.recordedAt} withSeconds />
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
