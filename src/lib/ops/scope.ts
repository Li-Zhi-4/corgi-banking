import { cookies } from "next/headers";
import { type Customer, listCustomers } from "@/lib/accounts/current";
import type { Executor } from "@/lib/db/client";

/**
 * Which customer ops is looking at, chosen in the sidebar and remembered in a cookie: one business,
 * or all of them (the default). Every ops page filters by it. The cookie only narrows what ops sees;
 * ops can see every customer either way, so it isn't a permission.
 */
export const OPS_CUSTOMER_COOKIE = "ops_customer";
export const ALL_CUSTOMERS = "all";

export interface OpsScope {
  customers: Customer[];
  /** Null means all customers. */
  customer: Customer | null;
}

export function resolveScope(customers: Customer[], value: string | undefined): OpsScope {
  const customer = value && value !== ALL_CUSTOMERS ? (customers.find((c) => c.id === value) ?? null) : null;
  return { customers, customer };
}

export async function getOpsScope(exec: Executor): Promise<OpsScope> {
  const customers = await listCustomers(exec);
  const value = (await cookies()).get(OPS_CUSTOMER_COOKIE)?.value;
  return resolveScope(customers, value);
}
