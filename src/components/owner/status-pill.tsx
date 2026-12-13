import { cn } from "@/lib/utils";

/**
 * One colour scheme for every owner status badge, by what the status means for the money:
 *  - progress (amber): still moving, not final yet: Hold, Pending, Submitted, Incoming, Sending
 *  - done (green):     final, money moved as intended: Posted, Completed, Available, Active
 *  - reversed (blue):  money came back the normal way: Refunded
 *  - neutral (grey):   ended with no money moved: Released, Canceled
 *  - failed (red):     refused or sent back: Declined, Returned, Rejected, Failed
 */
export type StatusTone = "progress" | "done" | "reversed" | "neutral" | "failed";

const TONE: Record<StatusTone, string> = {
  progress: "bg-[#fef3c6] text-[#953d00]",
  done: "bg-[#ecfdf5] text-[#005f46]",
  reversed: "bg-[#e8effd] text-[#1e40af]",
  neutral: "bg-[#f0f1f3] text-[#4e4e4e]",
  failed: "bg-[#fef2f2] text-[#b91c1c]",
};

/** Each status word, with its tone. Unknown words fall back to neutral. */
const TONE_BY_LABEL: Record<string, StatusTone> = {
  Hold: "progress",
  Pending: "progress",
  Submitted: "progress",
  Incoming: "progress",
  Sending: "progress",
  Posted: "done",
  Completed: "done",
  Available: "done",
  Active: "done",
  Refunded: "reversed",
  Released: "neutral",
  Canceled: "neutral",
  Declined: "failed",
  Returned: "failed",
  Rejected: "failed",
  Failed: "failed",
};

export function toneFor(label: string): StatusTone {
  return TONE_BY_LABEL[label] ?? "neutral";
}

export function StatusPill({ label, tone, className }: { label: string; tone?: StatusTone; className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex h-5 items-center whitespace-nowrap rounded-full px-2.5 text-xs font-medium",
        TONE[tone ?? toneFor(label)],
        className,
      )}
    >
      {label}
    </span>
  );
}
