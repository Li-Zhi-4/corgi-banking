import { Badge } from "@/components/ui/badge";
import type { BankCheck } from "@/lib/accounts/bank-check";
import type { Balances } from "@/lib/ledger/balances";
import { Money } from "./money";

/** "Bank reports ✓": our ledger against Increase's current_balance, our available against its available_balance. */
export function BankBadge({ check, ours }: { check: BankCheck; ours: Balances }) {
  if (check.state === "unavailable") {
    return (
      <div className="grid gap-1">
        <Badge variant="outline">Bank balance unavailable</Badge>
        <p className="text-xs text-muted-foreground">Couldn&apos;t reach Increase just now, so the figures below are ours alone.</p>
      </div>
    );
  }
  return (
    <div className="grid gap-1.5">
      <div>
        {check.state === "match" ? (
          <Badge>Bank reports ✓</Badge>
        ) : (
          <Badge variant="destructive">Bank reports something different</Badge>
        )}
      </div>
      <dl className="grid grid-cols-[auto_auto_auto] gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
        <dt>Increase current balance</dt>
        <dd className="text-right text-foreground">
          <Money cents={check.bank.currentCents} />
        </dd>
        <dd>{check.ledgerMatches ? "= our ledger balance" : <>≠ our ledger balance <Money cents={ours.ledgerCents} /></>}</dd>
        <dt>Increase available balance</dt>
        <dd className="text-right text-foreground">
          <Money cents={check.bank.availableCents} />
        </dd>
        <dd>{check.availableMatches ? "= our available" : <>≠ our available <Money cents={ours.availableCents} /></>}</dd>
      </dl>
      {check.state === "mismatch" ? (
        <p className="text-xs text-muted-foreground">Usually an event we haven&apos;t synced yet. Sync from Increase to catch up.</p>
      ) : null}
    </div>
  );
}
