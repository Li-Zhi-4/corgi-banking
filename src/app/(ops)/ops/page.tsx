import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { requireRole } from "@/lib/auth/session";

export const dynamic = "force-dynamic";

/** Placeholder until the ops console is built: the event log, ledger explorer and reconciliation. */
export default async function OpsHomePage() {
  await requireRole("ops");
  return (
    <Card className="max-w-lg">
      <CardHeader>
        <CardTitle>Ops console</CardTitle>
        <CardDescription>
          You&apos;re signed in as ops. The event log, ledger explorer, reconciliation and discrepancy review will live here.
        </CardDescription>
      </CardHeader>
    </Card>
  );
}
