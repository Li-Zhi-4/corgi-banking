import { FlaskConical } from "lucide-react";
import { StatusPill, type StatusTone } from "@/components/owner/status-pill";

export { StatusPill, type StatusTone };

/**
 * A pill for something the demo simulated (a forged delivery, a dropped webhook, an injected fault):
 * dashed Corgi orange, like the Sandbox controls button, so it never reads as a real-world status.
 */
export function SimulatedPill({ label }: { label: string }) {
  return <StatusPill label={label} tone="neutral" className="border border-dashed border-[#cc4a00] bg-white text-[#7e2a0c]" />;
}

/**
 * The compact form for tight table cells: the flask (the Sandbox controls icon) says "simulated", so
 * the label can be one word. Screen readers and hover still get "(simulated)".
 */
export function SimulatedTag({ label }: { label: string }) {
  return (
    <span
      title={`${label} (simulated)`}
      className="inline-flex h-5 items-center gap-1 whitespace-nowrap rounded-full border border-dashed border-[#cc4a00] bg-white px-2 text-xs font-medium text-[#7e2a0c]"
    >
      <FlaskConical className="size-3 text-[#cc4a00]" aria-hidden />
      {label}
      <span className="sr-only"> (simulated)</span>
    </span>
  );
}
