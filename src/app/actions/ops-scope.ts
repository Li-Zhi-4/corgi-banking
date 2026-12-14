"use server";

import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { listCustomers } from "@/lib/accounts/current";
import { requireRole } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { ALL_CUSTOMERS, OPS_CUSTOMER_COOKIE } from "@/lib/ops/scope";

/** The sidebar's customer switcher: "all", or one active business account's ID. */
export async function setOpsCustomerAction(value: string): Promise<void> {
  const session = await requireRole("ops");
  const customers = await listCustomers(getDb());
  const next = customers.some((c) => c.id === value) ? value : ALL_CUSTOMERS;
  (await cookies()).set(OPS_CUSTOMER_COOKIE, next, { path: "/ops", httpOnly: true, sameSite: "lax", maxAge: 60 * 60 * 24 * 30 });
  console.info(JSON.stringify({ msg: "ops_customer_scope", user: session.userId, customer: next }));
  revalidatePath("/ops", "layout");
}
