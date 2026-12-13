import { requireRole } from "@/lib/auth/session";

export const dynamic = "force-dynamic";

/** Placeholder: P1 replaces this with the events CSV export. The role check stays. */
export async function GET(): Promise<Response> {
  await requireRole("ops");
  return new Response("Not implemented yet: the events export comes in P1.", { status: 501 });
}
