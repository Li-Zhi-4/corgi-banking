"use server";

import { revalidatePath } from "next/cache";
import { requireRole } from "@/lib/auth/session";
import {
  type SandboxResult,
  achNetwork,
  authorize,
  describeError,
  expireAuthorization,
  fund,
  incrementAuthorization,
  injectDuplicate,
  openAccount,
  refundCharge,
  replayEvent,
  resetDemo,
  reverseAuthorization,
  settleFinal,
  syncNow,
} from "@/lib/sandbox/actions";
import { syncForOps } from "@/lib/ops/events";
import { appSandboxDeps } from "@/lib/sandbox/app-deps";
import {
  type Parsed,
  parseAchReturn,
  parseAuthorize,
  parseEvent,
  parseFund,
  parseHold,
  parseIncrement,
  parseOpenAccount,
  parsePayment,
  parseRefund,
  parseReverse,
  parseSettle,
} from "@/lib/sandbox/form";
import type { SandboxDeps } from "@/lib/sandbox/types";

/**
 * Server actions for the Sandbox drawer ("Simulated outside world"). They are public POST endpoints,
 * so each one checks the role on the server first (owner and ops can both use the drawer), then
 * parses its form, runs the action and refreshes the owner pages. The logic is in lib/sandbox.
 */

export type SandboxActionState = SandboxResult | null;

async function run<T>(
  action: string,
  form: FormData | null,
  parse: ((form: FormData) => Parsed<T>) | null,
  exec: (deps: SandboxDeps, input: T) => Promise<SandboxResult>,
): Promise<SandboxResult> {
  const session = await requireRole(["owner", "ops"]);
  let input = undefined as T;
  if (parse && form) {
    const parsed = parse(form);
    if (!parsed.ok) return { ok: false, action, message: parsed.message };
    input = parsed.value;
  }
  let result: SandboxResult;
  try {
    result = await exec(await appSandboxDeps(session), input);
  } catch (error) {
    const message = describeError(error);
    console.error(JSON.stringify({ msg: "sandbox_action_failed", action, error: message }));
    result = { ok: false, action, message: `Something went wrong: ${message}` };
  }
  revalidatePath("/app", "layout");
  return result;
}

export async function openAccountAction(_prev: SandboxActionState, form: FormData): Promise<SandboxResult> {
  return run("open_account", form, parseOpenAccount, openAccount);
}

export async function resetDemoAction(): Promise<SandboxResult> {
  return run("reset_demo", null, null, (deps) => resetDemo(deps));
}

export async function fundAction(_prev: SandboxActionState, form: FormData): Promise<SandboxResult> {
  return run("inbound_ach_transfer", form, parseFund, fund);
}

export async function authorizeAction(_prev: SandboxActionState, form: FormData): Promise<SandboxResult> {
  return run("card_authorization", form, parseAuthorize, authorize);
}

export async function settleAction(_prev: SandboxActionState, form: FormData): Promise<SandboxResult> {
  return run("card_settlement", form, parseSettle, settleFinal);
}

export async function reverseAction(_prev: SandboxActionState, form: FormData): Promise<SandboxResult> {
  return run("card_reversal", form, parseReverse, reverseAuthorization);
}

export async function incrementAction(_prev: SandboxActionState, form: FormData): Promise<SandboxResult> {
  return run("card_increment", form, parseIncrement, incrementAuthorization);
}

export async function expireAction(_prev: SandboxActionState, form: FormData): Promise<SandboxResult> {
  return run("card_authorization_expiration", form, parseHold, expireAuthorization);
}

export async function refundAction(_prev: SandboxActionState, form: FormData): Promise<SandboxResult> {
  return run("card_refund", form, parseRefund, refundCharge);
}

export async function achSubmitAction(_prev: SandboxActionState, form: FormData): Promise<SandboxResult> {
  return run("ach_transfer_submit", form, parsePayment, (deps, input) => achNetwork(deps, { ...input, step: "submit" }));
}

export async function achSettleAction(_prev: SandboxActionState, form: FormData): Promise<SandboxResult> {
  return run("ach_transfer_settle", form, parsePayment, (deps, input) => achNetwork(deps, { ...input, step: "settle" }));
}

export async function achReturnAction(_prev: SandboxActionState, form: FormData): Promise<SandboxResult> {
  return run("ach_transfer_return", form, parseAchReturn, (deps, input) => achNetwork(deps, { ...input, step: "return" }));
}

export async function replayAction(_prev: SandboxActionState, form: FormData): Promise<SandboxResult> {
  return run("replay_event", form, parseEvent, replayEvent);
}

export async function injectDuplicateAction(_prev: SandboxActionState, form: FormData): Promise<SandboxResult> {
  return run("inject_duplicate", form, parseEvent, injectDuplicate);
}

/**
 * "Sync from Increase" (the top bar and the drawer). For ops it's the audited sync: an
 * `ops.event.sync` row with the event counts before and after, and the ops pages refresh.
 */
export async function syncAction(): Promise<SandboxResult> {
  return run("sync", null, null, async (deps) => {
    if (deps.actor.role !== "ops") return syncNow(deps);
    const result = await syncForOps(deps);
    revalidatePath("/ops", "layout");
    return result;
  });
}
