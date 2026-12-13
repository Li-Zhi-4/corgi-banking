import { StatusPill, type StatusTone } from "@/components/owner/status-pill";
import { cn } from "@/lib/utils";

export { StatusPill, type StatusTone };

/**
 * A pill for something the demo simulated (a forged delivery, a dropped webhook, an injected fault):
 * dashed Corgi orange, like the Sandbox controls button, so it never reads as a real-world status.
 */
export function SimulatedPill({ label }: { label: string }) {
  return <StatusPill label={label} tone="neutral" className="border border-dashed border-[#cc4a00] bg-white text-[#7e2a0c]" />;
}
