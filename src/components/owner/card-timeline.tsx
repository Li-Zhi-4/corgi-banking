import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import type { CardPaymentTimeline, TimelineStep } from "@/lib/activity/card-timeline";
import { cn } from "@/lib/utils";
import { LocalTime } from "./local-time";
import { Money } from "./money";

/** One step's words: amounts are the journal's ledger-line sums, shown as positive dollars. */
function StepLabel({ step, timeline }: { step: TimelineStep; timeline: CardPaymentTimeline }) {
  switch (step.kind) {
    case "authorized":
      return <>Authorized <Money cents={-step.holdCents} /></>;
    case "incremented":
      return <>Hold increased by <Money cents={-step.holdCents} /></>;
    case "settled":
      return <>Settled <Money cents={-step.postedCents} /></>;
    case "hold_reduced":
      return <>Hold reduced by <Money cents={step.holdCents} /></>;
    case "hold_released": {
      const how = timeline.endedBy === "expiration" ? " (authorization expired)" : timeline.endedBy === "reversal" ? " (merchant reversed)" : "";
      return <><Money cents={step.holdCents} /> hold released{how}</>;
    }
    case "refunded":
      return <>Refunded <Money cents={step.postedCents} /></>;
    default:
      return <>Adjusted <Money cents={step.postedCents || step.holdCents} signed /></>;
  }
}

function StepNote({ step }: { step: TimelineStep }) {
  if (step.kind === "settled" && step.holdChange) {
    return (
      <span>
        hold now <Money cents={-step.holdChange.holdAfterCents} />
      </span>
    );
  }
  if (step.holdAfterCents !== null && step.kind !== "hold_released") {
    return (
      <span>
        hold now <Money cents={-step.holdAfterCents} />
      </span>
    );
  }
  return null;
}

export function CardTimeline({ timeline }: { timeline: CardPaymentTimeline }) {
  return (
    <Card className={cn(timeline.declined && "opacity-60")}>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          {timeline.description}
          {timeline.declined ? <Badge variant="outline">Declined</Badge> : null}
          {!timeline.declined && timeline.holdExpiresAt ? <Badge variant="secondary">Hold</Badge> : null}
        </CardTitle>
        <CardDescription>
          Started <LocalTime iso={timeline.startedAt} />
          {timeline.holdExpiresAt ? <> · hold expires <LocalTime iso={timeline.holdExpiresAt} dateOnly /></> : null}
          {timeline.cardPaymentId ? <span className="font-mono"> · {timeline.cardPaymentId}</span> : null}
        </CardDescription>
      </CardHeader>
      <CardContent>
        {timeline.declined ? (
          <p className="text-sm text-muted-foreground">
            Declined{timeline.declined.amountCents !== null ? <> for <Money cents={Math.abs(timeline.declined.amountCents)} /></> : null}
            {timeline.declined.reason ? ` (${timeline.declined.reason.replaceAll("_", " ")})` : null}. No balance effect.
          </p>
        ) : (
          <ol className="flex flex-wrap items-stretch gap-2 text-sm">
            {timeline.steps.map((step, i) => (
              <li key={step.journalId} className="flex items-center gap-2">
                {i > 0 ? <span aria-hidden className="text-muted-foreground">→</span> : null}
                <span className="grid gap-0.5 rounded-lg border px-3 py-2">
                  <span className="font-medium">
                    <StepLabel step={step} timeline={timeline} />
                  </span>
                  <span className="text-xs text-muted-foreground">
                    <LocalTime iso={step.at} withSeconds /> <StepNote step={step} />
                  </span>
                </span>
              </li>
            ))}
          </ol>
        )}
      </CardContent>
    </Card>
  );
}
