import Link from "next/link";
import { typeLabel } from "@/components/ops/cases/badges";
import { DecideAdjustment } from "@/components/ops/cases/case-forms";
import { CopyId } from "@/components/ops/copy-id";
import { LocalTime } from "@/components/owner/local-time";
import { Money } from "@/components/owner/money";
import { Sheet, SheetSection } from "@/components/owner/sheet";
import { Timeline, TimelineItem } from "@/components/owner/timeline";
import type { ApprovalRow } from "@/lib/recon/adjustments";

/**
 * One proposed correction (`?adjustment=<id>` on Approvals): what it changes, why, and the decision.
 * The person who proposed it sees why they can't decide; anyone else gets Approve and Reject.
 */
export function ApprovalSheet({
  row,
  title,
  counterparty,
  closeHref,
  ownProposal,
}: {
  row: ApprovalRow;
  title: string | null;
  counterparty: string | null;
  closeHref: string;
  ownProposal: boolean;
}) {
  // Holds corrections move the hold; everything else moves posted money. Only posted compares to the bank's amount.
  const onPosted = row.ledgerAccountCode === "cust_posted";
  const after = onPosted && row.oursCents !== null ? row.oursCents + row.amountCents : null;
  const fixes = after !== null && row.bankCents !== null ? after === row.bankCents : null;
  const proposer = row.proposedByEmail ?? row.proposedBy;
  const decider = row.decidedByEmail ?? row.decidedBy;

  return (
    <Sheet kind={`Correction · ${typeLabel(row.discrepancyType)}`} title={<Money cents={row.amountCents} signed />} closeHref={closeHref}>
      <SheetSection className="grid gap-1">
        <p className="font-medium">{[title, counterparty].filter(Boolean).join(" · ") || "This item"}</p>
        <p className="text-sm text-muted-foreground">
          {row.accountName ?? "—"} · {onPosted ? "posted balance" : "holds"}
        </p>
        <Link href={`/ops/discrepancies/${row.discrepancyId}`} className="mt-1 text-sm text-[#cc4a00] underline underline-offset-2">
          Open the case →
        </Link>
      </SheetSection>

      {after !== null ? (
        <SheetSection>
          <h3 className="mb-3 text-sm font-medium">What it changes</h3>
          <dl className="grid grid-cols-[1fr_auto] gap-y-2 text-sm">
            <dt className="text-muted-foreground">Increase has</dt>
            <dd className="text-right">{row.bankCents === null ? "nothing" : <Money cents={row.bankCents} signed />}</dd>
            <dt className="text-muted-foreground">Our books have</dt>
            <dd className="text-right">
              <Money cents={row.oursCents!} signed />
            </dd>
            <dt className="text-muted-foreground">This correction</dt>
            <dd className="text-right">
              <Money cents={row.amountCents} signed />
            </dd>
            <dt className="border-t border-[#eceff2] pt-2 font-medium">Our books after</dt>
            <dd className="border-t border-[#eceff2] pt-2 text-right font-medium">
              <Money cents={after} signed />
              {fixes === null ? null : fixes ? (
                <span className="ml-1 text-[#15803d]" title="Matches Increase">
                  ✓
                </span>
              ) : (
                <span className="ml-1 text-[#b91c1c]" title="Still doesn't match Increase">
                  ≠
                </span>
              )}
            </dd>
          </dl>
          <p className={fixes === false ? "mt-3 text-xs text-[#b91c1c]" : "mt-3 text-xs text-muted-foreground"}>
            {fixes === null
              ? "From the latest reconciliation run."
              : fixes
                ? "After this, our books match Increase. Figures from the latest reconciliation run."
                : "After this, our books still won't match Increase. Check the amount before approving."}
          </p>
        </SheetSection>
      ) : null}

      <SheetSection>
        <h3 className="mb-3 text-sm font-medium">Why</h3>
        <Timeline>
          <TimelineItem
            state={row.status === "proposed" ? "latest" : "done"}
            title={`Proposed by ${proposer}`}
            at={<LocalTime iso={row.proposedAt} />}
          >
            <span className="text-sm whitespace-normal">“{row.reason}”</span>
          </TimelineItem>
          {row.status === "proposed" ? (
            <TimelineItem last state="upcoming" title="Waiting for a second ops person" />
          ) : (
            <TimelineItem
              last
              state={row.status === "rejected" ? "failed" : "latest"}
              title={`${row.status === "approved" ? "Approved" : "Rejected"} by ${decider}`}
              at={<LocalTime iso={row.decidedAt} />}
            >
              {row.decisionNote ? <span className="text-sm whitespace-normal">“{row.decisionNote}”</span> : null}
              {row.journalId ? (
                <Link href={`/ops/ledger/${row.journalId}`} className="text-sm underline underline-offset-2">
                  Posted as journal #{row.journalId}
                </Link>
              ) : null}
            </TimelineItem>
          )}
        </Timeline>
      </SheetSection>

      {row.status === "proposed" ? (
        <SheetSection className="grid gap-3">
          <h3 className="text-sm font-medium">Your decision</h3>
          {ownProposal ? (
            <p className="text-sm text-muted-foreground">
              You proposed this, so a different ops person has to approve or reject it. That second look is the point.
            </p>
          ) : (
            <DecideAdjustment key={row.id} adjustmentId={row.id} fixes={fixes} />
          )}
        </SheetSection>
      ) : null}

      {row.externalId ? (
        <SheetSection>
          <CopyId id={row.externalId} label="Object" />
        </SheetSection>
      ) : null}
    </Sheet>
  );
}
