import { CircleAlert, CircleCheck, Info, Snowflake } from "lucide-react";
import Link from "next/link";
import { parseIsoParam, stringParam } from "@/components/ops/ledger/account-options";
import { LocalDateTimeInput } from "@/components/ops/ledger/local-datetime-input";
import { EmptyState } from "@/components/ops/empty-state";
import { IdText } from "@/components/ops/id-text";
import { PageHeader } from "@/components/ops/page-header";
import { StatusPill } from "@/components/ops/pill";
import { Section } from "@/components/ops/section";
import { OpsBreakdownTable } from "@/components/ops/breakdown-table";
import { InfoAccordion } from "@/components/ops/info-accordion";
import { LiveStatus } from "@/components/ops/live-status";
import { BankBadge } from "@/components/owner/bank-badge";
import { FigureCard } from "@/components/owner/figure-card";
import { FIGURE_INFO } from "@/components/owner/figures";
import { LocalTime } from "@/components/owner/local-time";
import { Money } from "@/components/owner/money";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ops/table";
import { checkAgainstBank } from "@/lib/accounts/bank-check";
import { getIncrease } from "@/lib/increase/client";
import { getBalances } from "@/lib/ledger/balances";
import { FIGURES, figureCents, getBreakdown } from "@/lib/ledger/breakdown";
import { checkInvariants } from "@/lib/ledger/invariants";
import { journalPayees, listBusinessAccounts } from "@/lib/ops/ledger";
import { setOpsCustomerAction } from "@/app/actions/ops-scope";
import type { Customer } from "@/lib/accounts/current";
import { loadOps } from "@/lib/ops/load";
import { getSystemAccountBalances } from "@/lib/ops/system-balances";
import { cn } from "@/lib/utils";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const journalHref = (id: number) => `/ops/ledger/${id}`;

export default async function BalancesPage({ searchParams }: PageProps<"/ops/balances">) {
  const { db, scope } = await loadOps();
  const params = await searchParams;
  const accounts = await listBusinessAccounts(db);
  const selected = scope.customer ? accounts.find((a) => a.id === scope.customer!.id) : undefined;
  const rawAsOf = stringParam(params.asOf);
  const asOf = parseIsoParam(rawAsOf);
  const options = asOf ? { asOf } : undefined;

  if (scope.customers.length === 0) {
    return (
      <>
        <PageHeader title="Balances" />
        <Section>
          <EmptyState title="No business accounts yet" hint="Open one from Sandbox controls." />
        </Section>
      </>
    );
  }
  if (!selected) return <AllCustomersBalances customers={scope.customers} />;

  const balances = await getBalances(db, selected.id, options);
  const [breakdowns, system, invariants] = await Promise.all([
    Promise.all(FIGURES.map((f) => getBreakdown(db, selected.id, f, options))),
    getSystemAccountBalances(db, selected.id, options),
    checkInvariants(db),
  ]);
  // Increase's balance is only "now": a past available_balance isn't historical (SPIKE Q9).
  const isActive = selected.status === "active";
  const bankCheck = !asOf && isActive ? await checkAgainstBank(getIncrease(), selected.increaseAccountId, balances) : null;
  const systemTotal = system.reduce((sum, r) => sum + r.cents, 0);
  const payees = await journalPayees(db, breakdowns.flatMap((b) => (b.figure === "pending-incoming" ? [] : b.lines.map((l) => l.journalId))));

  const openFigure = stringParam(params.open);
  const renderedAt = new Date().toISOString();
  const asOfQuery = rawAsOf && asOf ? `asOf=${encodeURIComponent(rawAsOf)}&` : "";
  const booksOk = invariants.ok && systemTotal === 0;
  const verdict = bankCheck?.state === "match" ? "match" : bankCheck?.state === "mismatch" ? "mismatch" : "unchecked";

  return (
    <>
      <PageHeader
        title="Balances"
        description={`${selected.name}'s balances, built from our ledger line by line and checked against the bank. Open a section to see how we know.`}
      />

      <Section className="gap-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div
            role="status"
            className={cn(
              "flex min-w-72 flex-1 items-start gap-3 rounded-xl border p-4 text-sm",
              verdict === "match" && booksOk && "border-[#abefc6] bg-[#ecfdf3] text-[#067647]",
              (verdict === "mismatch" || !booksOk) && "border-[#fecdca] bg-[#fef3f2] text-[#b42318]",
              verdict === "unchecked" && booksOk && "border-[#eceff2] bg-[#f7f8f9] text-[#30313d]",
            )}
          >
            {verdict === "mismatch" || !booksOk ? (
              <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
            ) : verdict === "match" ? (
              <CircleCheck className="mt-0.5 size-4 shrink-0" aria-hidden />
            ) : (
              <Info className="mt-0.5 size-4 shrink-0" aria-hidden />
            )}
            <div>
              <div className="font-medium">
                {!booksOk
                  ? "Our books don't balance"
                  : verdict === "match"
                    ? "Matches the bank"
                    : verdict === "mismatch"
                      ? "Different from the bank"
                      : asOf
                        ? "Frozen at a past moment"
                        : "Not checked against the bank"}
              </div>
              <div className="opacity-90">
                {!booksOk
                  ? "A journal or a hold breaks the bookkeeping rules. See Books balance below."
                  : verdict === "match"
                    ? "Our ledger balance and available balance agree with Increase right now."
                    : verdict === "mismatch"
                      ? "Usually an event we haven't synced yet. Sync from Increase, then run reconciliation if it's still different."
                      : asOf
                        ? "Increase only reports its balance now, so a past moment can't be checked against it."
                        : bankCheck?.state === "unavailable"
                          ? "Couldn't reach Increase just now, so these figures are ours alone."
                          : "This account is archived, so its balance at Increase isn't tracked."}
              </div>
            </div>
          </div>

        </div>

        {rawAsOf && !asOf ? (
          <p className="text-sm text-muted-foreground">Couldn&apos;t read &ldquo;{rawAsOf}&rdquo; as a time, so showing now.</p>
        ) : null}

        <div className="flex flex-wrap items-center justify-between gap-3">
          {asOf ? (
            <div className="flex items-center gap-2 text-sm" role="status">
              <Snowflake className="size-4 text-[#1570ef]" aria-hidden />
              <span className="font-medium">Frozen at</span>
              <LocalTime iso={asOf.toISOString()} withSeconds />
              <Link href="/ops/balances" className="text-muted-foreground underline underline-offset-2">
                Back to live
              </Link>
            </div>
          ) : (
            <LiveStatus renderedAt={renderedAt} />
          )}
          <form method="get" className="flex items-center gap-2 text-sm" aria-label="Freeze the balances at a moment">
            <Label htmlFor="b-asof" className="text-muted-foreground">
              Freeze at
            </Label>
            <LocalDateTimeInput id="b-asof" name="asOf" defaultIso={asOf?.toISOString() ?? null} inline />
            <Button type="submit" size="sm" variant="outline">
              Freeze
            </Button>
          </form>
        </div>

        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {FIGURES.map((f) => (
            <FigureCard key={f} figure={f} cents={figureCents(f, balances)} href={`/ops/balances?${asOfQuery}open=${f}#how-${f}`} />
          ))}
        </div>
        {asOf || selected.status === "archived" ? (
          <p className="text-xs text-muted-foreground">
            {asOf ? "Pending incoming always shows now: the bank keeps no history of it. " : null}
            {selected.status === "archived" ? <StatusPill label="archived" tone="neutral" /> : null}
          </p>
        ) : null}
      </Section>

      <Section title="How we know" description="Each check, and every ledger line behind each figure.">
        <div className="grid gap-3">
          <InfoAccordion
            title="Bank check"
            description="Our figures against Increase's balance, right now."
            result={
              verdict === "match" ? (
                <StatusPill label="Matches ✓" tone="done" />
              ) : verdict === "mismatch" ? (
                <StatusPill label="Different" tone="failed" />
              ) : (
                <span className="text-muted-foreground">Not checked</span>
              )
            }
          >
            {bankCheck && bankCheck.state !== "unavailable" ? (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Figure</TableHead>
                    <TableHead className="text-right">Ours</TableHead>
                    <TableHead className="text-right">Increase</TableHead>
                    <TableHead className="w-40 text-right">Result</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {[
                    { label: "Ledger balance", ours: balances.ledgerCents, bank: bankCheck.bank.currentCents, ok: bankCheck.ledgerMatches, field: "current_balance" },
                    { label: "Available", ours: balances.availableCents, bank: bankCheck.bank.availableCents, ok: bankCheck.availableMatches, field: "available_balance" },
                  ].map((r) => (
                    <TableRow key={r.label}>
                      <TableCell>
                        {r.label} <span className="text-xs text-muted-foreground">vs Increase {r.field}</span>
                      </TableCell>
                      <TableCell className="text-right">
                        <Money cents={r.ours} />
                      </TableCell>
                      <TableCell className="text-right">
                        <Money cents={r.bank} />
                      </TableCell>
                      <TableCell className="text-right">{r.ok ? <StatusPill label="Match ✓" tone="done" /> : <StatusPill label="Different" tone="failed" />}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            ) : (
              <p className="px-2 py-3 text-sm text-muted-foreground">
                {asOf
                  ? "Hidden for a past moment: Increase only reports its balance now."
                  : bankCheck?.state === "unavailable"
                    ? "Couldn't reach Increase just now."
                    : "Only for open accounts."}
              </p>
            )}
          </InfoAccordion>

          <InfoAccordion
            title="Books balance"
            description="Bookkeeping rules, across every customer, right now."
            result={invariants.ok ? <StatusPill label="All pass ✓" tone="done" /> : <StatusPill label="Broken" tone="failed" />}
          >
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Rule</TableHead>
                  <TableHead className="w-40 text-right">Result</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                <TableRow>
                  <TableCell>Every journal&apos;s lines add up to $0.00</TableCell>
                  <TableCell className="text-right">
                    {invariants.unbalancedJournalIds.length === 0 ? (
                      <StatusPill label="Pass ✓" tone="done" />
                    ) : (
                      <span className="flex flex-wrap items-center justify-end gap-2">
                        <StatusPill label="Fails" tone="failed" />
                        {invariants.unbalancedJournalIds.map((id) => (
                          <Link key={id} href={journalHref(id)} className="underline underline-offset-2">
                            #{id}
                          </Link>
                        ))}
                      </span>
                    )}
                  </TableCell>
                </TableRow>
                <TableRow>
                  <TableCell>All ledger lines together add up to $0.00</TableCell>
                  <TableCell className="text-right">
                    {invariants.totalCents === 0 ? (
                      <StatusPill label="Pass ✓" tone="done" />
                    ) : (
                      <span className="flex items-center justify-end gap-2">
                        <StatusPill label="Fails" tone="failed" /> off by <Money cents={invariants.totalCents} />
                      </span>
                    )}
                  </TableCell>
                </TableRow>
                <TableRow>
                  <TableCell>No customer&apos;s holds add up to more than $0.00</TableCell>
                  <TableCell className="text-right">
                    {invariants.positiveHoldAccounts.length === 0 ? (
                      <StatusPill label="Pass ✓" tone="done" />
                    ) : (
                      <span className="flex flex-wrap items-center justify-end gap-2">
                        <StatusPill label="Fails" tone="failed" />
                        {invariants.positiveHoldAccounts.map((id) => (
                          <IdText key={id} id={id} />
                        ))}
                      </span>
                    )}
                  </TableCell>
                </TableRow>
              </TableBody>
            </Table>
          </InfoAccordion>

          <InfoAccordion
            title="Where the money sits"
            description="Every entry has two sides. The other side of a card purchase sits in Card network, of a transfer in ACH network, so the total is always $0.00."
            result={
              <span className={systemTotal === 0 ? "" : "text-[#b42318]"}>
                Total <Money cents={systemTotal} />
                {systemTotal === 0 ? " ✓" : null}
              </span>
            }
          >
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Account</TableHead>
                  <TableHead>Side</TableHead>
                  <TableHead className="text-right">Balance</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {system.map((r) => (
                  <TableRow key={r.code}>
                    <TableCell title={r.code}>{r.name}</TableCell>
                    <TableCell className="text-muted-foreground">{r.kind === "customer" ? "Customer" : "Bank / system"}</TableCell>
                    <TableCell className="text-right">
                      <Money cents={r.cents} signed />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </InfoAccordion>

          {breakdowns.map((b) => (
            <InfoAccordion
              key={b.figure}
              id={`how-${b.figure}`}
              open={openFigure === b.figure}
              title={`How ${FIGURE_INFO[b.figure].label.toLowerCase()} adds up`}
              description={FIGURE_INFO[b.figure].explanation}
              result={
                b.matches ? (
                  <span title="Its ledger lines add up to this figure">
                    <Money cents={b.figureCents} /> ✓
                  </span>
                ) : (
                  <span className="text-[#b42318]" title="Its ledger lines don't add up to this figure">
                    <Money cents={b.figureCents} /> ≠ <Money cents={b.totalCents} />
                  </span>
                )
              }
            >
              <OpsBreakdownTable
                breakdown={b}
                label={FIGURE_INFO[b.figure].label}
                comparedTo={b.figure === "pending-incoming" ? "now" : asOf ? "at this time" : "now"}
                payees={payees}
              />
            </InfoAccordion>
          ))}
        </div>
      </Section>
    </>
  );
}

/**
 * With "All customers" chosen: one row per customer with its headline figures and the bank check.
 * The breakdown below them is per customer, so "View" switches the sidebar to that customer.
 */
async function AllCustomersBalances({ customers }: { customers: Customer[] }) {
  const { db } = await loadOps();
  const accounts = await listBusinessAccounts(db);
  const rows = await Promise.all(
    customers.map(async (c) => {
      const balances = await getBalances(db, c.id);
      const account = accounts.find((a) => a.id === c.id);
      const check = account ? await checkAgainstBank(getIncrease(), account.increaseAccountId, balances) : null;
      return { customer: c, balances, check };
    }),
  );
  return (
    <>
      <PageHeader
        title="Balances"
        description="Every customer's figures, each a SUM over its ledger lines, next to Increase's balance. Pick a customer to see how each figure is made up."
      />
      <Section>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Customer</TableHead>
              <TableHead className="text-right">Ledger</TableHead>
              <TableHead className="text-right">Holds</TableHead>
              <TableHead className="text-right">Available</TableHead>
              <TableHead>Bank check</TableHead>
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map(({ customer, balances, check }) => (
              <TableRow key={customer.id}>
                <TableCell className="font-medium">{customer.name}</TableCell>
                <TableCell className="text-right">
                  <Money cents={balances.ledgerCents} />
                </TableCell>
                <TableCell className="text-right">
                  <Money cents={balances.holdsCents} />
                </TableCell>
                <TableCell className="text-right">
                  <Money cents={balances.availableCents} />
                </TableCell>
                <TableCell>{check ? <BankBadge check={check} ours={balances} /> : "—"}</TableCell>
                <TableCell className="text-right">
                  <form action={setOpsCustomerAction.bind(null, customer.id)}>
                    <Button type="submit" size="sm" variant="outline">
                      View
                    </Button>
                  </form>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Section>
    </>
  );
}
