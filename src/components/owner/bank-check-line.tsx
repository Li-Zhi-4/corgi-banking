import type { BankCheck } from "@/lib/accounts/bank-check";
import type { Balances } from "@/lib/ledger/balances";
import { Money } from "./money";

/**
 * One line comparing our figures with what Increase (the bank) reports right now: a pill, then
 * Increase's two balances. The compact form of `BankBadge`, for the owner Overview.
 */
export function BankCheckLine({ check, ours }: { check: BankCheck; ours: Balances }) {
  if (check.state === "unavailable") {
    return (
      <p className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <span className="rounded-full bg-[#f0f1f3] px-2.5 py-0.5 font-medium text-[#4e4e4e]">Bank balance unavailable</span>
        Couldn&apos;t reach Increase just now, so the figures below are ours alone.
      </p>
    );
  }
  const match = check.state === "match";
  return (
    <p className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
      {match ? (
        <span className="rounded-full bg-[#ecfdf5] px-2.5 py-0.5 font-medium text-[#005f46]">Matches bank ✓</span>
      ) : (
        <span className="rounded-full bg-[#fef2f2] px-2.5 py-0.5 font-medium text-[#b91c1c]">Differs from bank</span>
      )}
      <span>
        Increase reports <Money cents={check.bank.currentCents} /> current
        {check.ledgerMatches ? null : (
          <>
            {" "}
            (our ledger <Money cents={ours.ledgerCents} />)
          </>
        )}{" "}
        and <Money cents={check.bank.availableCents} /> available
        {check.availableMatches ? null : (
          <>
            {" "}
            (ours <Money cents={ours.availableCents} />)
          </>
        )}
        .{match ? null : " Usually an event we haven't synced yet: Sync from Increase to catch up."}
      </span>
    </p>
  );
}
