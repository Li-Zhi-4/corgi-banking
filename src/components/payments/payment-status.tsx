import { StatusPill } from "@/components/owner/status-pill";
import type { PaymentStatus } from "@/lib/payments/status";

const STATUS: Record<PaymentStatus, { label: string }> = {
  creating: { label: "Sending" },
  pending: { label: "Pending" },
  completed: { label: "Completed" },
  returned: { label: "Returned" },
  rejected: { label: "Rejected" },
  canceled: { label: "Canceled" },
  failed: { label: "Failed" },
};

/** Pending shows "Submitted" once the network has it (Increase status `submitted`, not yet settled). */
export function PaymentStatusBadge({ status, submitted }: { status: PaymentStatus; submitted: boolean }) {
  const label = status === "pending" && submitted ? "Submitted" : STATUS[status].label;
  return <StatusPill label={label} />;
}
