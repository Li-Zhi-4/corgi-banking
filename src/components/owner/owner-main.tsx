"use client";

import { usePathname } from "next/navigation";
import type { ReactNode } from "react";

/**
 * The owner pages' content area. Overview lays itself out in full-width bands (`Band`), so it gets
 * no wrapper; every other page keeps the centred column it had before.
 */
export function OwnerMain({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  if (pathname === "/app") return <main className="flex flex-1 flex-col">{children}</main>;
  return <main className="mx-auto grid w-full max-w-6xl grid-cols-[minmax(0,1fr)] gap-6 px-6 py-8">{children}</main>;
}
