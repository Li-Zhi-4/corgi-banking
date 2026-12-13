import { redirect } from "next/navigation";
import { requireRole } from "@/lib/auth/session";

export const dynamic = "force-dynamic";

/** Ops lands on Events (PLAN §B ops flow). Sign-in sends ops here, so this stays the ops home. */
export default async function OpsHomePage() {
  await requireRole("ops");
  redirect("/ops/events");
}
