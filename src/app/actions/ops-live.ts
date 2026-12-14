"use server";

import { requireRole } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { type LiveList, type NewRows, countNewRows } from "@/lib/ops/new-rows";
import { getOpsScope } from "@/lib/ops/scope";

/** The live bar's check on Events and Ledger: how many rows arrived above the one on top. Read-only. */
export async function countNewRowsAction(list: LiveList, query: Record<string, string>, topKey: string | null): Promise<NewRows> {
  const session = await requireRole("ops");
  void session;
  if (list !== "events" && list !== "ledger") return { count: 0, more: false };
  const db = getDb();
  const scope = await getOpsScope(db);
  const clean = Object.fromEntries(Object.entries(query ?? {}).filter(([k, v]) => typeof k === "string" && typeof v === "string").slice(0, 20));
  return countNewRows(db, list, clean, scope.customer?.id ?? null, typeof topKey === "string" ? topKey.slice(0, 200) : null);
}
