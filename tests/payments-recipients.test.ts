import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { getCurrentAccount } from "@/lib/accounts/current";
import { getHistory } from "@/lib/activity/history";
import { auditLog, externalAccounts } from "@/lib/db/schema";
import { getBalances } from "@/lib/ledger/balances";
import { journalTitle } from "@/lib/ops/journal-labels";
import { journalPayees, listJournals } from "@/lib/ops/ledger";
import { describeReconItems } from "@/lib/ops/recon-items";
import { getLinkedAccounts, linkedLabel } from "@/lib/payments/link-bank";
import { addRecipient, isValidRoutingNumber, parseAddRecipient } from "@/lib/payments/recipients";
import { sendPayment } from "@/lib/payments/send";
import { fund, openAccount } from "@/lib/sandbox/actions";
import { useSandboxEnv } from "./helpers/fake-sandbox";

/** Add recipient: a payee by routing and account number, with no Plaid, that Send transfer can pay. */
describe("Add recipient", () => {
  const env = useSandboxEnv();
  const maple = { name: "Maple Roasters", routingNumber: "101050001", accountNumber: "987654321", funding: "checking", holder: "business" } as const;

  it("checks routing numbers with the ABA checksum", () => {
    expect(isValidRoutingNumber("101050001")).toBe(true);
    expect(isValidRoutingNumber("011401533")).toBe(true);
    expect(isValidRoutingNumber("101050002")).toBe(false);
    expect(isValidRoutingNumber("12345678")).toBe(false);
  });

  it("rejects bad input with a message for the owner, and normalises spaces and dashes", () => {
    expect(parseAddRecipient({ ...maple, name: " " })).toMatchObject({ ok: false });
    expect(parseAddRecipient({ ...maple, routingNumber: "101050002" })).toMatchObject({ ok: false, message: "That isn't a valid 9-digit routing number." });
    expect(parseAddRecipient({ ...maple, accountNumber: "12a4" })).toMatchObject({ ok: false });
    expect(parseAddRecipient({ ...maple, funding: "money_market" })).toMatchObject({ ok: false });
    expect(parseAddRecipient({ ...maple, routingNumber: "1010-50001", accountNumber: "9876 54321" })).toEqual({ ok: true, value: maple });
  });

  it("creates an Increase External Account, keeps only the last 4, audits it, and is labelled by name", async () => {
    const e = env();
    await openAccount(e.deps, { name: "Corgi Coffee Co" });
    const result = await addRecipient(e.deps, maple);
    expect(result).toMatchObject({ ok: true, duplicate: false, message: "Added Maple Roasters ••4321." });
    expect(e.increase.creates.externalAccounts).toBe(1);

    const [row] = await e.db.db.select().from(externalAccounts);
    expect(row).toMatchObject({ holderName: "Maple Roasters", mask: "4321", institutionName: null, plaidItemId: null, plaidAccessToken: null });
    expect(JSON.stringify(row)).not.toContain("987654321");

    const account = await getCurrentAccount(e.db.db);
    const [recipient] = await getLinkedAccounts(e.db.db, account!.id);
    expect(recipient.source).toBe("manual");
    expect(linkedLabel(recipient)).toBe("Maple Roasters ••4321");

    const audits = await e.db.db.select().from(auditLog).where(eq(auditLog.action, "payments.add_recipient"));
    expect(audits).toHaveLength(1);
    expect(JSON.stringify(audits)).not.toContain("987654321");
  });

  it("adding the same account twice is one recipient", async () => {
    const e = env();
    await openAccount(e.deps, { name: "Corgi Coffee Co" });
    await addRecipient(e.deps, maple);
    const again = await addRecipient(e.deps, maple);
    expect(again).toMatchObject({ ok: true, duplicate: true });
    expect(e.increase.creates.externalAccounts).toBe(1);
    expect(await e.db.db.select().from(externalAccounts)).toHaveLength(1);
  });

  it("a transfer to it works like any other: held, and named in Transactions", async () => {
    const e = env();
    await openAccount(e.deps, { name: "Corgi Coffee Co" });
    await fund(e.deps, { amountCents: 50000, sender: "Acme Payroll", availableInMinutes: null });
    const added = await addRecipient(e.deps, maple);
    if (!added.ok) throw new Error(added.message);

    const sent = await sendPayment(e.deps, { idempotencyKey: randomUUID(), amountCents: 2500, externalAccountId: added.recipient.id, memo: "Beans" });
    expect(sent).toMatchObject({ ok: true });
    const account = await getCurrentAccount(e.db.db);
    const b = await getBalances(e.db.db, account!.id);
    expect({ ledger: b.ledgerCents, available: b.availableCents }).toEqual({ ledger: 50000, available: 47500 });
    const row = (await getHistory(e.db.db, account!.id)).find((r) => r.kind === "ach_out");
    expect(row).toMatchObject({ description: "Transfer to Maple Roasters ••4321", status: "Hold", heldCents: -2500 });

    // The ops Ledger names the recipient on the transfer's hold, and finds it by title or name.
    const hold = await listJournals(e.db.db, { businessAccountId: account!.id, q: "hold placed" });
    expect(hold.rows.map((r) => [journalTitle(r.kind), r.payee, r.customerCents])).toEqual([["Hold placed", "Maple Roasters ••4321", -2500]]);
    expect((await listJournals(e.db.db, { businessAccountId: account!.id, q: "maple" })).rows.map((r) => r.id)).toEqual([hold.rows[0].id]);
    expect(await journalPayees(e.db.db, [hold.rows[0].id, 999_999])).toEqual(new Map([[hold.rows[0].id, "Maple Roasters ••4321"]]));

    // Reconciliation names the hold, its recipient, our journal and how much it first held.
    const holdId = hold.rows[0].externalObjectId!;
    const described = await describeReconItems(e.db.db, [holdId, "not_a_known_id"]);
    expect(described.get(holdId)).toMatchObject({
      title: "Hold",
      counterparty: "Maple Roasters ••4321",
      journalIds: [hold.rows[0].id],
      firstHeldCents: 2500,
    });
    expect(described.get("not_a_known_id")).toMatchObject({ title: null, journalIds: [], firstHeldCents: null });
  });
});
