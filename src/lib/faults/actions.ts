import type { Session } from "@/lib/auth/session";
import type { Db } from "@/lib/db/client";
import { formatCents } from "@/lib/money";
import type { SandboxResult } from "@/lib/sandbox/actions";
import { armSettlementOffset, disarmFaults, getFaultState } from "./state";

/**
 * The drawer's ops-only fault controls that don't call Increase: arming the settlement offset and
 * disarming. ("Fund with its webhooks lost" calls Increase, so it lives with the other drawer actions.)
 */

export interface FaultDeps {
  db: Db;
  actor: Session;
}

export async function armOffset(deps: FaultDeps, input: { cents: number }): Promise<SandboxResult> {
  await armSettlementOffset(deps.db, deps.actor, input.cents);
  return {
    ok: true,
    action: "fault_arm_offset",
    message: `Armed: the next card settlement posts ${formatCents(input.cents)} off Increase's amount. Now Authorize and Settle in Merchant above.`,
  };
}

export async function disarm(deps: FaultDeps): Promise<SandboxResult> {
  await disarmFaults(deps.db, deps.actor);
  const { droppedUnits } = await getFaultState(deps.db);
  return {
    ok: true,
    action: "fault_disarm",
    message:
      droppedUnits.length > 0
        ? `Disarmed. ${droppedUnits.length} transfer${droppedUnits.length === 1 ? "'s" : "s'"} webhooks stay lost until re-synced from its discrepancy.`
        : "Disarmed. Nothing is armed.",
  };
}
