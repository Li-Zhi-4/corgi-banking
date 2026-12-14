import { type NextRequest } from "next/server";
import { requireRole } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { buildEventsCsv, listDeliveriesForExport, parseEventFilters } from "@/lib/ops/events";
import { getOpsScope } from "@/lib/ops/scope";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * The event log as CSV: one row per delivery, with the page's filters. No raw bodies in the file.
 * The role check is the first statement, as the ops-foundation scan requires: a caller who isn't
 * ops is redirected (sign-in, or their own home) rather than getting the file.
 */
export async function GET(req: NextRequest): Promise<Response> {
  await requireRole("ops");

  const db = getDb();
  // Same customer as the page: the sidebar's choice, kept in a cookie.
  const scope = await getOpsScope(db);
  const filters = { ...parseEventFilters(Object.fromEntries(req.nextUrl.searchParams)), businessAccountId: scope.customer?.id ?? null };
  const csv = buildEventsCsv(await listDeliveriesForExport(db, filters));
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  return new Response(csv, {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename=events-${stamp}.csv`,
      "cache-control": "no-store",
    },
  });
}
