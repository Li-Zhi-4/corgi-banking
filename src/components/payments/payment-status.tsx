import { Badge } from "@/components/ui/badge";
import type { PaymentStatus } from "@/lib/payments/status";

const STATUS: Record<PaymentStatus, { label: string; variant: "default" | "secondary" | "outline" | "destructive" }> = {
  creating: { label: "Sending", variant: "outline" },
  pending: { label: "Pending", variant: "secondary" },
  completed: { label: "Completed", variant: "default" },
  returned: { label: "Returned", variant: "destructive" },
  rejected: { label: "Rejected", variant: "destructive" },
  canceled: { label: "Canceled", variant: "outline" },
  failed: { label: "Failed", variant: "destructive" },
};

/** Pending shows "Submitted" once the network has it (Increase status `submitted`, not yet settled). */
export function PaymentStatusBadge({ status, submitted }: { status: PaymentStatus; submitted: boolean }) {
  const s = status === "pending" && submitted ? { label: "Submitted", variant: "secondary" as const } : STATUS[status];
  return <Badge variant={s.variant}>{s.label}</Badge>;
}
