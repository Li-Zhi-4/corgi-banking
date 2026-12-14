import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { OPS_NAV_LINKS } from "@/components/ops/nav";
import { recordAudit } from "@/lib/audit/record";
import { auditLog, profiles } from "@/lib/db/schema";
import { balanceDifferenceExternalId } from "@/lib/recon/types";
import { useTestEnv } from "./helpers/env";

const OPS_ID = "22222222-2222-4222-8222-222222222222";

describe("every ops page checks the role on the server", () => {
  const root = fileURLToPath(new URL("../src/app/(ops)/ops/", import.meta.url));
  const pages = (function walk(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) return walk(path);
      return entry.name === "page.tsx" ? [path.slice(root.length)] : [];
    });
  })(root);

  it("finds every route's page (CONTRACTS §2)", () => {
    expect(pages).toEqual(
      expect.arrayContaining([
        "page.tsx",
        "events/page.tsx",
        "events/[eventId]/page.tsx",
        "ledger/page.tsx",
        "ledger/[journalId]/page.tsx",
        "balances/page.tsx",
        "reconciliation/page.tsx",
        "reconciliation/[runId]/page.tsx",
        "discrepancies/page.tsx",
        "discrepancies/[id]/page.tsx",
        "approvals/page.tsx",
        "audit/page.tsx",
      ]),
    );
  });

  // A layout alone isn't enough: a client navigation can render a page without re-running its layout.
  it.each(pages)("%s calls loadOps() or requireRole(\"ops\")", (page) => {
    const text = readFileSync(join(root, page), "utf8");
    expect(/await loadOps\(\)/.test(text) || /await requireRole\("ops"\)/.test(text)).toBe(true);
  });

  it("the events export route checks the role too", () => {
    const text = readFileSync(join(root, "events/export/route.ts"), "utf8");
    expect(text).toMatch(/export async function GET\([^)]*\)[^{]*\{\s*await requireRole\("ops"\);/);
  });

  it("the nav lists the seven sections in order, grouped, each with its route", () => {
    expect(OPS_NAV_LINKS.map((l) => [l.group, l.label, l.href])).toEqual([
      ["Activity", "Events", "/ops/events"],
      ["Activity", "Ledger", "/ops/ledger"],
      ["Activity", "Audit log", "/ops/audit"],
      ["Checks", "Balances", "/ops/balances"],
      ["Checks", "Reconciliation", "/ops/reconciliation"],
      ["Checks", "Discrepancies", "/ops/discrepancies"],
      ["Checks", "Approvals", "/ops/approvals"],
    ]);
    for (const link of OPS_NAV_LINKS) expect(pages).toContain(`${link.href.slice("/ops/".length)}/page.tsx`);
  });
});

describe("recordAudit", () => {
  const env = useTestEnv();

  it("writes one row with the actor, action, target and the state before and after", async () => {
    const { db } = env().db;
    await db.insert(profiles).values({ id: OPS_ID, email: "ops@example.com", displayName: "Ops A", role: "ops" });

    await recordAudit(db, {
      actor: { userId: OPS_ID, role: "ops" },
      action: "ops.discrepancy.explain",
      targetType: "discrepancy",
      targetId: "42",
      before: { status: "open" },
      after: { status: "resolved", resolution: "explained", note: "timing" },
    });

    const rows = await db.select().from(auditLog);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actorId: OPS_ID,
      actorRole: "ops",
      action: "ops.discrepancy.explain",
      targetType: "discrepancy",
      targetId: "42",
      before: { status: "open" },
      after: { status: "resolved", resolution: "explained", note: "timing" },
    });
    expect(rows[0].at).toBeInstanceOf(Date);
  });

  it("records a system action with no actor, and missing before/after as null", async () => {
    const { db } = env().db;
    await recordAudit(db, { actor: null, action: "ops.recon.run", targetType: "reconciliation_run", targetId: null, after: { runId: 1 } });
    const [row] = await db.select().from(auditLog);
    expect(row).toMatchObject({ actorId: null, actorRole: null, action: "ops.recon.run", targetId: null, before: null, after: { runId: 1 } });
  });

  it("commits with the transaction it is part of, and rolls back with it", async () => {
    const { db } = env().db;
    await expect(
      db.transaction(async (tx) => {
        await recordAudit(tx, { actor: null, action: "ops.event.sync", targetType: "webhook_event", targetId: null });
        throw new Error("the change failed");
      }),
    ).rejects.toThrow("the change failed");
    expect(await db.select().from(auditLog)).toHaveLength(0);
  });
});

describe("recon vocabulary", () => {
  it("balanceDifferenceExternalId is a synthetic external_id per account and figure", () => {
    expect(balanceDifferenceExternalId("abc", "current")).toBe("balance:abc:current");
    expect(balanceDifferenceExternalId("abc", "available")).toBe("balance:abc:available");
  });
});
