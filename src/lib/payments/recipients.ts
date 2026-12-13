import { and, eq } from "drizzle-orm";
import { getCurrentAccount } from "@/lib/accounts/current";
import type { Session } from "@/lib/auth/session";
import type { Db } from "@/lib/db/client";
import { auditLog, externalAccounts } from "@/lib/db/schema";
import type { SandboxIncrease } from "@/lib/sandbox/types";
import type { LinkedAccount } from "./link-bank";

/**
 * Add recipient: a payee typed in by routing and account number, for paying someone else (a
 * supplier, a person). Plaid can't do this: it links accounts you can sign into, i.e. your own.
 * Increase stores the account as an External Account, exactly as it does for a Plaid-linked one,
 * so Send transfer works the same for both.
 *
 * Nothing proves the account belongs to the name typed in. A real bank would check it (test
 * micro-deposits or a name match) before the first transfer; in the sandbox we take it as given.
 * Like Plaid linking, we keep only the last four digits; Increase holds the full number.
 */

export interface AddRecipientInput {
  name: string;
  routingNumber: string;
  accountNumber: string;
  funding: "checking" | "savings";
  holder: "business" | "individual";
}

export type AddRecipientResult =
  | { ok: true; message: string; recipient: LinkedAccount; duplicate: boolean }
  | { ok: false; message: string };

export interface RecipientDeps {
  db: Db;
  increase: Pick<SandboxIncrease, "externalAccounts">;
  actor: Session;
}

/** The ABA routing number checksum: 3·(d1+d4+d7) + 7·(d2+d5+d8) + (d3+d6+d9) is a multiple of 10. */
export function isValidRoutingNumber(routing: string): boolean {
  if (!/^\d{9}$/.test(routing)) return false;
  const d = [...routing].map(Number);
  return (3 * (d[0] + d[3] + d[6]) + 7 * (d[1] + d[4] + d[7]) + (d[2] + d[5] + d[8])) % 10 === 0;
}

/** Checks and normalises the form's text. Messages are written for the owner. */
export function parseAddRecipient(raw: Record<string, unknown>): { ok: true; value: AddRecipientInput } | { ok: false; message: string } {
  const text = (key: string) => (typeof raw[key] === "string" ? (raw[key] as string).trim() : "");
  const name = text("name").replace(/\s+/g, " ");
  const routingNumber = text("routingNumber").replace(/[\s-]/g, "");
  const accountNumber = text("accountNumber").replace(/[\s-]/g, "");
  const funding = text("funding");
  const holder = text("holder");
  if (!name || name.length > 40) return { ok: false, message: "Enter the recipient's name (up to 40 characters)." };
  if (!isValidRoutingNumber(routingNumber)) return { ok: false, message: "That isn't a valid 9-digit routing number." };
  if (!/^\d{4,17}$/.test(accountNumber)) return { ok: false, message: "Enter an account number of 4 to 17 digits." };
  if (funding !== "checking" && funding !== "savings") return { ok: false, message: "Pick checking or savings." };
  if (holder !== "business" && holder !== "individual") return { ok: false, message: "Pick a business or a person." };
  return { ok: true, value: { name, routingNumber, accountNumber, funding, holder } };
}

export async function addRecipient(deps: RecipientDeps, input: AddRecipientInput): Promise<AddRecipientResult> {
  const account = await getCurrentAccount(deps.db);
  if (!account) return { ok: false, message: "There is no open account to add a recipient to." };
  const mask = input.accountNumber.slice(-4);

  let externalAccountId: string;
  try {
    const external = await deps.increase.externalAccounts.create(
      {
        account_number: input.accountNumber,
        routing_number: input.routingNumber,
        description: input.name.slice(0, 200),
        account_holder: input.holder,
        funding: input.funding,
      },
      // The same account added twice is one External Account, so a double submit is harmless.
      { idempotencyKey: `recipient:${account.id}:${input.routingNumber}:${input.accountNumber}` },
    );
    externalAccountId = external.id;
  } catch (error) {
    const status = (error as { status?: number }).status;
    return { ok: false, message: `Increase ${status ?? "error"}: couldn't add the recipient.` };
  }

  const [existing] = await deps.db
    .select({ id: externalAccounts.id, createdAt: externalAccounts.createdAt, holderName: externalAccounts.holderName })
    .from(externalAccounts)
    .where(and(eq(externalAccounts.businessAccountId, account.id), eq(externalAccounts.increaseExternalAccountId, externalAccountId)));
  if (existing) {
    const recipient: LinkedAccount = {
      id: existing.id,
      institutionName: null,
      mask,
      holderName: existing.holderName,
      increaseExternalAccountId: externalAccountId,
      createdAt: existing.createdAt,
      source: "manual",
    };
    return { ok: true, duplicate: true, message: `${existing.holderName ?? "That account"} ••${mask} is already a recipient.`, recipient };
  }

  const [row] = await deps.db
    .insert(externalAccounts)
    .values({
      businessAccountId: account.id,
      increaseExternalAccountId: externalAccountId,
      institutionName: null,
      mask,
      holderName: input.name,
      routingNumber: input.routingNumber,
    })
    .returning({ id: externalAccounts.id, createdAt: externalAccounts.createdAt });

  await deps.db.insert(auditLog).values({
    actorId: deps.actor.userId,
    actorRole: deps.actor.role,
    action: "payments.add_recipient",
    targetType: "external_account",
    targetId: row.id,
    before: null,
    after: { increase_external_account_id: externalAccountId, name: input.name, mask, funding: input.funding, account_holder: input.holder },
  });

  const recipient: LinkedAccount = {
    id: row.id,
    institutionName: null,
    mask,
    holderName: input.name,
    increaseExternalAccountId: externalAccountId,
    createdAt: row.createdAt,
    source: "manual",
  };
  return { ok: true, duplicate: false, message: `Added ${input.name} ••${mask}.`, recipient };
}
