import Link from "next/link";
import { notFound } from "next/navigation";
import { JournalBadges } from "@/components/ops/ledger/journal-badges";
import { EmptyState } from "@/components/ops/empty-state";
import { IdText } from "@/components/ops/id-text";
import { JsonView } from "@/components/ops/json-view";
import { PageHeader } from "@/components/ops/page-header";
import { LocalTime } from "@/components/owner/local-time";
import { Money } from "@/components/owner/money";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { type JournalLink, getJournal } from "@/lib/ops/ledger";
import { loadOps } from "@/lib/ops/load";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

function JournalRef({ link }: { link: JournalLink }) {
  return (
    <span>
      <Link href={`/ops/ledger/${link.id}`} className="underline underline-offset-2">
        #{link.id}
      </Link>{" "}
      {link.kind} · {link.description ?? "—"} · <LocalTime iso={link.effectiveAt} withSeconds />
    </span>
  );
}

const RELATION_LABEL: Record<JournalLink["relation"], string> = {
  related_journal_id: "links here (related_journal_id)",
  corrects_journal_id: "corrects this (corrects_journal_id)",
};

export default async function JournalPage({ params }: PageProps<"/ops/ledger/[journalId]">) {
  const { db } = await loadOps();
  const { journalId } = await params;
  const id = /^\d+$/.test(journalId) ? Number(journalId) : NaN;
  const detail = await getJournal(db, id);
  if (!detail) notFound();
  const { journal: j, lines } = detail;

  return (
    <>
      <div className="grid gap-2">
        <Link href="/ops/ledger" className="text-sm text-muted-foreground underline underline-offset-2">
          ← Ledger
        </Link>
        <PageHeader
          title={`Journal #${j.id}: ${j.kind}`}
          description={
            <>
              {j.description ?? "No description"} · {j.businessAccountName} <JournalBadges badges={j.badges} />
            </>
          }
        />
      </div>

      <Card>
        <CardContent>
          <dl className="grid grid-cols-[max-content_1fr] gap-x-6 gap-y-1.5 text-sm">
            <dt className="text-muted-foreground">Customer amount</dt>
            <dd>
              <Money cents={j.customerCents} signed /> <span className="text-xs text-muted-foreground">(Σ posted and hold lines)</span>
            </dd>
            <dt className="text-muted-foreground">Source</dt>
            <dd>{j.source}</dd>
            <dt className="text-muted-foreground">Idempotency key</dt>
            <dd>
              <IdText id={j.idempotencyKey} />
            </dd>
            <dt className="text-muted-foreground">effective_at (Increase)</dt>
            <dd>
              <LocalTime iso={j.effectiveAt} withSeconds />
            </dd>
            <dt className="text-muted-foreground">recorded_at (ours)</dt>
            <dd>
              <LocalTime iso={j.recordedAt} withSeconds />
            </dd>
            <dt className="text-muted-foreground">External object</dt>
            <dd>{j.externalObjectId ? <>{j.externalObjectType} <IdText id={j.externalObjectId} /></> : "—"}</dd>
            <dt className="text-muted-foreground">Triggering event</dt>
            <dd>
              {detail.event ? (
                <>
                  <IdText id={detail.event.increaseEventId} href={`/ops/events/${detail.event.increaseEventId}`} />{" "}
                  <span className="text-muted-foreground">
                    {detail.event.category} · <Badge variant="outline">{detail.event.status}</Badge>
                  </span>
                </>
              ) : j.increaseEventId ? (
                <IdText id={j.increaseEventId} href={`/ops/events/${j.increaseEventId}`} />
              ) : (
                <span className="text-muted-foreground">None ({j.source})</span>
              )}
            </dd>
            {j.linkMethod ? (
              <>
                <dt className="text-muted-foreground">Link method</dt>
                <dd>{j.linkMethod}</dd>
              </>
            ) : null}
          </dl>
        </CardContent>
      </Card>

      <section className="grid gap-2">
        <h2 className="text-base font-medium">Lines</h2>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Line</TableHead>
              <TableHead>Account</TableHead>
              <TableHead>Kind</TableHead>
              <TableHead className="text-right">Amount (customer&apos;s view)</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {lines.map((l) => (
              <TableRow key={l.id}>
                <TableCell className="font-mono text-xs">{l.id}</TableCell>
                <TableCell>
                  <span className="font-mono text-xs">{l.accountCode}</span> · {l.accountName}
                </TableCell>
                <TableCell className="text-muted-foreground">{l.accountKind}</TableCell>
                <TableCell className="text-right">
                  <Money cents={l.amountCents} signed />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
          <TableFooter>
            <TableRow>
              <TableCell colSpan={3} className="font-medium">
                Total (must be $0.00)
              </TableCell>
              <TableCell className="text-right font-semibold">
                <Money cents={detail.linesTotalCents} />
                {detail.linesTotalCents === 0 ? " ✓" : null}
              </TableCell>
            </TableRow>
          </TableFooter>
        </Table>
      </section>

      <section className="grid gap-2">
        <h2 className="text-base font-medium">Links</h2>
        <ul className="grid gap-1 text-sm">
          <li>
            <span className="text-muted-foreground">related_journal_id → </span>
            {detail.related ? <JournalRef link={detail.related} /> : "—"}
          </li>
          <li>
            <span className="text-muted-foreground">corrects_journal_id → </span>
            {detail.corrects ? <JournalRef link={detail.corrects} /> : "—"}
          </li>
          <li>
            <span className="text-muted-foreground">adjustment → </span>
            {detail.adjustment ? (
              <>
                <IdText id={detail.adjustment.id} /> <Badge variant="outline">{detail.adjustment.status}</Badge>{" "}
                {detail.adjustment.reason}
              </>
            ) : j.adjustmentId ? (
              <IdText id={j.adjustmentId} />
            ) : (
              "—"
            )}
          </li>
        </ul>
        <h3 className="text-sm font-medium">Pointed at by</h3>
        {detail.pointedAtBy.length === 0 ? (
          <p className="text-sm text-muted-foreground">No journal points at this one.</p>
        ) : (
          <ul className="grid gap-1 text-sm">
            {detail.pointedAtBy.map((p) => (
              <li key={`${p.relation}-${p.id}`}>
                <JournalRef link={p} /> <span className="text-muted-foreground">{RELATION_LABEL[p.relation]}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="grid gap-2">
        <h2 className="text-base font-medium">Mirrored Increase object</h2>
        {detail.externalObject ? (
          <>
            <p className="text-sm text-muted-foreground">
              {detail.externalObject.objectType} · status {detail.externalObject.status ?? "—"} · last synced{" "}
              <LocalTime iso={detail.externalObject.lastSyncedAt} withSeconds />. Context only: amounts above come from the
              ledger lines.
            </p>
            <JsonView value={detail.externalObject.payload} collapsed />
          </>
        ) : (
          <EmptyState title="No mirrored object" hint={j.externalObjectId ? "We have no mirror row for this ID." : "This journal has no external object."} />
        )}
      </section>
    </>
  );
}
