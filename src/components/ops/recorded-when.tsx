import { LocalTime } from "@/components/owner/local-time";
import { isLate, recordedLag } from "@/lib/ops/recorded-lag";

/** Increase's time, and under it how much later we recorded it; amber when over a minute late. */
export function RecordedWhen({ effectiveAt, recordedAt, source }: { effectiveAt: string; recordedAt: string; source?: string }) {
  const late = isLate(effectiveAt, recordedAt);
  return (
    <div className="text-xs">
      <LocalTime iso={effectiveAt} withSeconds />
      <div
        className={late ? "font-medium text-[#b45309]" : "text-muted-foreground"}
        title={`Recorded ${recordedAt}${late ? ": more than a minute after it happened" : ""}`}
      >
        {recordedLag(effectiveAt, recordedAt)}
        {source ? ` · via ${source}` : null}
      </div>
    </div>
  );
}
