"use server";

import { revalidatePath } from "next/cache";
import { requireRole } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { armOffset, disarm } from "@/lib/faults/actions";
import { type FaultState, getFaultState } from "@/lib/faults/state";
import { type SandboxResult, describeError, fundWithLostWebhooks } from "@/lib/sandbox/actions";
import { appSandboxDeps } from "@/lib/sandbox/app-deps";
import { parseLostWebhooksFund, parseSettlementOffset } from "@/lib/sandbox/form";
import type { SandboxActionState } from "./sandbox";

/**
 * Server actions for the drawer's "Fault injection" section: simulated faults for the reconciliation
 * demo, ops only (PLAN §A). Each checks the ops role on the server first; the logic is in lib.
 */

function refresh() {
  revalidatePath("/ops", "layout");
  revalidatePath("/app", "layout");
}

async function settle(action: string, run: () => Promise<SandboxResult>): Promise<SandboxResult> {
  try {
    return await run();
  } catch (error) {
    const message = describeError(error);
    console.error(JSON.stringify({ msg: "fault_action_failed", action, error: message }));
    return { ok: false, action, message: `Something went wrong: ${message}` };
  } finally {
    refresh();
  }
}

export async function fundWithLostWebhooksAction(_prev: SandboxActionState, form: FormData): Promise<SandboxResult> {
  const session = await requireRole("ops");
  const parsed = parseLostWebhooksFund(form);
  if (!parsed.ok) return { ok: false, action: "fault_lost_webhooks", message: parsed.message };
  return settle("fault_lost_webhooks", async () => fundWithLostWebhooks(await appSandboxDeps(session), parsed.value));
}

export async function armSettlementOffsetAction(_prev: SandboxActionState, form: FormData): Promise<SandboxResult> {
  const session = await requireRole("ops");
  const parsed = parseSettlementOffset(form);
  if (!parsed.ok) return { ok: false, action: "fault_arm_offset", message: parsed.message };
  return settle("fault_arm_offset", () => armOffset({ db: getDb(), actor: session }, parsed.value));
}

export async function disarmFaultsAction(): Promise<SandboxResult> {
  const session = await requireRole("ops");
  return settle("fault_disarm", () => disarm({ db: getDb(), actor: session }));
}

/** What's armed and which transfers' webhooks are lost, for the drawer section. */
export async function faultStateAction(): Promise<FaultState> {
  const session = await requireRole("ops");
  void session;
  return getFaultState(getDb());
}
