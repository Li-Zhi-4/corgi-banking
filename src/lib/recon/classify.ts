import type { ReconResult } from "./types";

/**
 * The reconciliation classifier (PLAN §D6). Pure: no I/O, no clock. The engine gathers both sides
 * and passes them in; this decides, for every object either side knows about, what ops is told.
 *
 * Amounts are integer cents, signed from the customer's point of view on both sides:
 *   - Transaction:          bank = `amount`;       ours = Σ cust_posted lines referencing it.
 *   - Pending Transaction:  bank = `held_amount`;  ours = Σ cust_holds lines referencing it.
 * `held_amount`, not `amount`, is what hold convergence targets (`src/lib/ledger/holds.ts`): a
 * completed hold keeps its last `amount` but holds nothing (SPIKE Q5).
 */

export type ReconObjectType = "transaction" | "pending_transaction";

/** "active" means money is held right now; "complete" means nothing is held. */
export type HoldStatusClass = "active" | "complete";

export interface BankItem {
  objectType: ReconObjectType;
  externalId: string;
  /** Transaction: `amount`. Pending Transaction: `held_amount`. */
  amountCents: number;
  /** Pending Transaction: Increase's `status` (`pending` | `complete`). Transaction: null. */
  status: string | null;
  createdAt: Date;
  /** The money unit the object belongs to (`unitOfTransaction` / `unitOfPendingTransaction`). */
  unitId: string;
}

export interface OurItem {
  objectType: ReconObjectType;
  externalId: string;
  /** Σ of the customer-side lines (see above) on every journal referencing the ID, adjustments included. */
  oursCents: number;
  /** How many journals reference the ID. 0 is never passed: an object with no journal is simply absent. */
  journalCount: number;
}

/** A non-adjustment journal that names no Increase object we can look up (PLAN §D6 "phantom"). */
export interface OrphanJournal {
  journalId: number;
  /** Σ of its cust_posted and cust_holds lines. */
  oursCents: number;
}

/** A journal posted to suspense because its Increase category has no mapping (PLAN §E E11). */
export interface UnmappedJournal {
  journalId: number;
  objectType: ReconObjectType | null;
  externalId: string | null;
}

export interface ClassifyInput {
  bank: readonly BankItem[];
  ours: readonly OurItem[];
  orphanJournals: readonly OrphanJournal[];
  unmappedJournals: readonly UnmappedJournal[];
  /**
   * Object and money-unit IDs with a `received` or `failed` event created within IN_FLIGHT_SECONDS
   * of now. The engine works out the window; this only checks membership.
   */
  inFlightIds: ReadonlySet<string>;
  cutoff: Date;
}

export interface ClassifiedItem {
  /** null for an orphan journal (its externalId is `journal:<id>`). */
  objectType: ReconObjectType | null;
  externalId: string;
  result: ReconResult;
  /** null when we have no journal for it. */
  oursCents: number | null;
  /** null when Increase doesn't return it. */
  bankCents: number | null;
  /** Pending Transactions only: our hold's status class. */
  oursStatus: HoldStatusClass | null;
  /** Pending Transactions only: Increase's raw `status`. */
  bankStatus: string | null;
}

export interface ClassifyOutput {
  items: ClassifiedItem[];
  /** One per object (or orphan journal) posted to suspense; each opens an `unmapped` case. */
  unmapped: { objectType: ReconObjectType | null; externalId: string }[];
}

/** The synthetic ID for a journal that references no Increase object. */
export function orphanJournalExternalId(journalId: number): string {
  return `journal:${journalId}`;
}

/** Ours is active while any hold remains. */
export function oursStatusClass(oursCents: number): HoldStatusClass {
  return oursCents !== 0 ? "active" : "complete";
}

/**
 * Increase's side. `pending` with nothing held (a positive or zero Pending Transaction) holds no
 * money, and convergence leaves our hold at 0 for it, so it counts as complete. Without this, such
 * an object could never match.
 */
export function bankStatusClass(bank: Pick<BankItem, "status" | "amountCents">): HoldStatusClass {
  return bank.status === "pending" && bank.amountCents !== 0 ? "active" : "complete";
}

const key = (objectType: ReconObjectType, externalId: string) => `${objectType}:${externalId}`;

export function classify(input: ClassifyInput): ClassifyOutput {
  const bankByKey = new Map<string, BankItem>();
  for (const b of input.bank) bankByKey.set(key(b.objectType, b.externalId), b);
  const oursByKey = new Map<string, OurItem>();
  for (const o of input.ours) oursByKey.set(key(o.objectType, o.externalId), o);

  // The union, bank order first, then objects only we know about.
  const keys = [...bankByKey.keys(), ...[...oursByKey.keys()].filter((k) => !bankByKey.has(k))];
  const items: ClassifiedItem[] = keys.map((k) => classifyObject(bankByKey.get(k), oursByKey.get(k), input));

  for (const orphan of input.orphanJournals) {
    items.push({
      objectType: null,
      externalId: orphanJournalExternalId(orphan.journalId),
      result: "missing_at_bank",
      oursCents: orphan.oursCents,
      bankCents: null,
      oursStatus: null,
      bankStatus: null,
    });
  }

  const unmapped = new Map<string, { objectType: ReconObjectType | null; externalId: string }>();
  for (const j of input.unmappedJournals) {
    const externalId = j.externalId ?? orphanJournalExternalId(j.journalId);
    unmapped.set(externalId, { objectType: j.externalId ? j.objectType : null, externalId });
  }

  return { items, unmapped: [...unmapped.values()] };
}

/** The rules, in precedence order. The first that applies wins. */
export function classifyObject(
  bank: BankItem | undefined,
  ours: OurItem | undefined,
  ctx: Pick<ClassifyInput, "inFlightIds" | "cutoff">,
): ClassifiedItem {
  const objectType = (bank ?? ours)?.objectType;
  const externalId = (bank ?? ours)?.externalId;
  if (!objectType || !externalId) throw new Error("classifyObject needs at least one side");
  const isHold = objectType === "pending_transaction";
  const hasJournal = (ours?.journalCount ?? 0) > 0;
  const oursCents = ours?.oursCents ?? 0;

  const item = (result: ReconResult): ClassifiedItem => ({
    objectType,
    externalId,
    result,
    oursCents: hasJournal ? oursCents : null,
    bankCents: bank ? bank.amountCents : null,
    oursStatus: isHold && hasJournal ? oursStatusClass(oursCents) : null,
    bankStatus: isHold && bank ? bank.status : null,
  });

  // 1. Agreement always wins, so a matching object is never reported as timing. With no journal,
  //    ours is 0: a hold that completed before we ever saw it (held_amount 0) agrees.
  if (bank && oursCents === bank.amountCents && (!isHold || oursStatusClass(oursCents) === bankStatusClass(bank))) {
    return item("matched");
  }

  // 2. Timing: too recent to judge. Created after the cutoff, or an event for it (or for its money
  //    unit, which every event converges as a whole) is still being processed.
  const inFlight = ctx.inFlightIds.has(externalId) || (bank !== undefined && ctx.inFlightIds.has(bank.unitId));
  if ((bank && bank.createdAt.getTime() > ctx.cutoff.getTime()) || inFlight) return item("timing");

  // 3. Increase has it and we never posted anything for it. A Pending Transaction that holds
  //    nothing can't be missing (and agreed above when we have no journal).
  if (bank && !hasJournal && (!isHold || bank.amountCents !== 0)) return item("missing_in_ledger");

  // 4. Phantom: we posted against an ID Increase doesn't return for this account.
  if (!bank) {
    if (!hasJournal) throw new Error(`No journal and no bank object for ${externalId}`);
    return item("missing_at_bank");
  }

  // 5. A hold active on one side and complete on the other.
  if (isHold && oursStatusClass(oursCents) !== bankStatusClass(bank)) return item("status_mismatch");

  // 6. Both exist and are in the same state, but the amounts differ.
  if (oursCents !== bank.amountCents) return item("amount_mismatch");

  // Unreachable: equal amounts and status classes matched in rule 1.
  throw new Error(`Unclassifiable reconciliation item ${externalId}`);
}
