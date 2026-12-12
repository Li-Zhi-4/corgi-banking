import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Health check, also hit daily by the Vercel cron (vercel.json) to keep the Supabase free tier awake. */
export async function GET(): Promise<Response> {
  try {
    await getDb().execute(sql`select 1`);
    return Response.json({ ok: true, db: true });
  } catch (error) {
    console.error(
      JSON.stringify({ msg: "health_db_error", error: error instanceof Error ? error.message : "unknown error" }),
    );
    return Response.json({ ok: false, db: false }, { status: 503 });
  }
}
