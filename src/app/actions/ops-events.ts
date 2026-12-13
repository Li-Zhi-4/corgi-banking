"use server";

import { revalidatePath } from "next/cache";
import { requireRole } from "@/lib/auth/session";
import { type OpsEventResult, replayForOps, retryAllFailed, syncForOps } from "@/lib/ops/events";
import { describeError } from "@/lib/sandbox/actions";
import { appSandboxDeps } from "@/lib/sandbox/app-deps";

/**
 * The event log's actions. Public POST endpoints, so each checks the ops role on the server first.
 * The logic (and the `ops.event.*` audit rows) is in lib/ops/events.ts; these only parse the form,
 * build the drawer's dependencies and refresh the pages.
 */

export type OpsEventActionState = OpsEventResult | null;

function eventIdOf(form: FormData): string | null {
  const value = form.get("eventId");
  return typeof value === "string" && value.trim() ? value.trim().slice(0, 200) : null;
}

function failed(action: string, error: unknown): OpsEventResult {
  const message = describeError(error);
  console.error(JSON.stringify({ msg: "ops_event_action_failed", action, error: message }));
  return { ok: false, action, message: `Something went wrong: ${message}` };
}

function refresh(eventId?: string) {
  revalidatePath("/ops/events");
  if (eventId) revalidatePath(`/ops/events/${encodeURIComponent(eventId)}`);
  revalidatePath("/ops/audit");
}

export async function replayEventAction(_prev: OpsEventActionState, form: FormData): Promise<OpsEventResult> {
  const session = await requireRole("ops");
  const eventId = eventIdOf(form);
  if (!eventId) return { ok: false, action: "replay_event", message: "Pick an event to replay." };
  try {
    const result = await replayForOps(await appSandboxDeps(session), { eventId, mode: "replay" });
    refresh(eventId);
    return result;
  } catch (error) {
    return failed("replay_event", error);
  }
}

export async function retryEventAction(_prev: OpsEventActionState, form: FormData): Promise<OpsEventResult> {
  const session = await requireRole("ops");
  const eventId = eventIdOf(form);
  if (!eventId) return { ok: false, action: "retry_event", message: "Pick an event to retry." };
  try {
    const result = await replayForOps(await appSandboxDeps(session), { eventId, mode: "retry" });
    refresh(eventId);
    return result;
  } catch (error) {
    return failed("retry_event", error);
  }
}

export async function retryAllFailedAction(_prev: OpsEventActionState): Promise<OpsEventResult> {
  const session = await requireRole("ops");
  try {
    const result = await retryAllFailed(await appSandboxDeps(session));
    refresh();
    return { ok: result.ok, action: "retry_all_failed", message: result.message };
  } catch (error) {
    return failed("retry_all_failed", error);
  }
}

export async function syncEventsAction(_prev: OpsEventActionState): Promise<OpsEventResult> {
  const session = await requireRole("ops");
  try {
    const result = await syncForOps(await appSandboxDeps(session));
    refresh();
    return result;
  } catch (error) {
    return failed("sync", error);
  }
}
