import Link from "next/link";
import { parseIsoParam, stringParam } from "@/components/ops/ledger/account-options";
import { LocalDateTimeInput } from "@/components/ops/ledger/local-datetime-input";
import { EmptyState } from "@/components/ops/empty-state";
import { IdText } from "@/components/ops/id-text";
import { PageHeader } from "@/components/ops/page-header";
import { StatusPill } from "@/components/ops/pill";
import { Section } from "@/components/ops/section";
import { BankBadge } from "@/components/owner/bank-badge";
import { BreakdownTable } from "@/components/owner/breakdown-table";
import { FIGURE_INFO } from "@/components/owner/figures";
import { LocalTime } from "@/components/owner/local-time";
import { Money } from "@/components/owner/money";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ops/card";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ops/table";
import { checkAgainstBank } from "@/lib/accounts/bank-check";
import { getIncrease } from "@/lib/increase/client";
import { getBalances } from "@/lib/ledger/balances";
import { FIGURES, figureCents, getBreakdown } from "@/lib/ledger/breakdown";
import { checkInvariants } from "@/lib/ledger/invariants";
import { listBusinessAccounts } from "@/lib/ops/ledger";
import { setOpsCustomerAction } from "@/app/actions/ops-scope";
import type { Customer } from "@/lib/accounts/current";
import { loadOps } from "@/lib/ops/load";
import { getSystemAccountBalances } from "@/lib/ops/system-balances";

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

  return (
    <>
      <PageHeader
        title="Balances"
        description="Every figure is a SUM over ledger lines, as of a moment (lines count when their journal's effective_at is at or before it)."
      />

      <Section className="gap-4">
        <form method="get" className="flex flex-wrap items-end gap-3 rounded-xl border border-[#eceff2] p-3">
          <div className="grid gap-1">
            <Label htmlFor="b-asof">As of (empty = now)</Label>
            <LocalDateTimeInput id="b-asof" name="asOf" defaultIso={asOf?.toISOString() ?? null} />
          </div>
          <div className="flex gap-2 pb-5">
            <Button type="submit" size="sm">
              Show
            </Button>
            <Link href="/ops/balances" className="self-center text-sm underline underline-offset-2">
              Now
            </Link>
          </div>
        </form>

        <p className="text-sm text-muted-foreground">
          {selected.name} <IdText id={selected.increaseAccountId} /> {selected.status === "archived" ? <StatusPill label="archived" tone="neutral" /> : null} ·{" "}
          {asOf ? (
            <>
              as of <LocalTime iso={asOf.toISOString()} withSeconds /> <span className="font-mono text-xs">({asOf.toISOString()})</span>
            </>
          ) : (
            "now"
          )}
          {rawAsOf && !asOf ? <> · couldn&apos;t read &ldquo;{rawAsOf}&rdquo; as a time, so showing now</> : null}
        </p>
      </Section>

      <Section className="gap-4">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {FIGURES.map((f) => (
            <Card key={f}>
              <CardHeader>
                <CardDescription>{FIGURE_INFO[f].label}</CardDescription>
                <CardTitle className="text-2xl">
                  <Money cents={figureCents(f, balances)} />
                </CardTitle>
              </CardHeader>
              <CardContent className="text-xs text-muted-foreground">
                {f === "pending-incoming" ? "Always now: the mirror has no history." : asOf ? "As of the time above." : "Now."}
              </CardContent>
            </Card>
          ))}
        </div>

        <Card>
          <CardHeader>
            <CardTitle>Bank check</CardTitle>
            <CardDescription>Increase&apos;s balance lookup against our derived figures.</CardDescription>
          </CardHeader>
          <CardContent>
            {bankCheck ? (
              <BankBadge check={bankCheck} ours={balances} />
            ) : (
              <p className="text-sm text-muted-foreground">
                {asOf
                  ? "Hidden for a past time: Increase only reports its balance now, and a past available balance isn't historical."
                  : "Only for open accounts: an archived account's balance at Increase isn't what this demo tracks."}
              </p>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Invariants</CardTitle>
            <CardDescription>All accounts and businesses, now: Σ of all lines is 0, every journal sums to 0, no hold is positive.</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-2 text-sm">
            {invariants.ok ? (
              <div>
                <StatusPill label="Books balance ✓" tone="done" />
              </div>
            ) : (
              <div>
                <StatusPill label="Invariant broken" tone="failed" />
              </div>
            )}
            <dl className="grid grid-cols-[max-content_1fr] gap-x-6 gap-y-1">
              <dt className="text-muted-foreground">Σ of all ledger lines</dt>
              <dd>
                <Money cents={invariants.totalCents} /> {invariants.totalCents === 0 ? "✓" : "(must be $0.00)"}
              </dd>
              <dt className="text-muted-foreground">Unbalanced journals</dt>
              <dd>
                {invariants.unbalancedJournalIds.length === 0
                  ? "None ✓"
                  : invariants.unbalancedJournalIds.map((id) => (
                      <Link key={id} href={journalHref(id)} className="mr-2 underline underline-offset-2">
                        #{id}
                      </Link>
                    ))}
              </dd>
              <dt className="text-muted-foreground">Accounts with a positive hold</dt>
              <dd>
                {invariants.positiveHoldAccounts.length === 0
                  ? "None ✓"
                  : invariants.positiveHoldAccounts.map((id) => (
                      <Link key={id} href={`/ops/ledger?account=${id}&key=hold%3A`} className="mr-2 underline underline-offset-2">
                        <IdText id={id} />
                      </Link>
                    ))}
              </dd>
            </dl>
          </CardContent>
        </Card>
      </Section>

      <Section
        title="Where the money went"
        description={
          <>
            This account&apos;s lines in every ledger account, customer and system. Every journal sums to zero, so these do too: a
            card settlement moves money from cust_posted to card_network, and a refund moves it back.
          </>
        }
      >
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Account</TableHead>
              <TableHead>Kind</TableHead>
              <TableHead className="text-right">Balance (customer&apos;s view)</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {system.map((r) => (
              <TableRow key={r.code}>
                <TableCell>
                  <span className="font-mono text-xs">{r.code}</span> · {r.name}
                </TableCell>
                <TableCell className="text-muted-foreground">{r.kind}</TableCell>
                <TableCell className="text-right">
                  <Money cents={r.cents} signed />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
          <TableFooter>
            <TableRow>
              <TableCell colSpan={2} className="font-medium">
                Total (must be $0.00)
              </TableCell>
              <TableCell className="text-right font-semibold">
                <Money cents={systemTotal} />
                {systemTotal === 0 ? " ✓" : null}
              </TableCell>
            </TableRow>
          </TableFooter>
        </Table>
      </Section>

      <Section title="How each figure was calculated">
        {breakdowns.map((b) => (
          <details key={b.figure} open={b.figure === "available"} className="rounded-xl border border-[#eceff2]">
            <summary className="cursor-pointer px-3 py-2 text-sm font-medium select-none">
              {FIGURE_INFO[b.figure].label}: <Money cents={b.figureCents} />{" "}
              <span className="font-normal text-muted-foreground">· {FIGURE_INFO[b.figure].formula}</span>
            </summary>
            <div className="border-t border-[#eceff2] px-1">
              <BreakdownTable
                breakdown={b}
                label={FIGURE_INFO[b.figure].label}
                comparedTo={b.figure === "pending-incoming" ? "now" : asOf ? "at this time" : "now"}
                journalHref={journalHref}
              />
            </div>
          </details>
        ))}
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
