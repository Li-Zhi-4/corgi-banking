import { toSafeInteger } from "@/lib/ledger/balances";

/**
 * Converters for raw `db.execute()` rows. postgres.js returns bigint and SUM/COUNT values as strings,
 * and timestamps as strings or Dates depending on the query; these normalise them, refusing anything
 * that isn't what it should be.
 */

export { toSafeInteger };

export function toNullableInteger(value: unknown): number | null {
  return value === null || value === undefined ? null : toSafeInteger(value);
}

export function toIso(value: unknown): string {
  const date = value instanceof Date ? value : new Date(String(value));
  if (Number.isNaN(date.getTime())) throw new RangeError(`Expected a timestamp, got ${String(value)}`);
  return date.toISOString();
}

export function toNullableIso(value: unknown): string | null {
  return value === null || value === undefined || value === "" ? null : toIso(value);
}

export function toNullableString(value: unknown): string | null {
  return value === null || value === undefined ? null : String(value);
}

/** A Postgres array (or its text form, `{1,2}`) of integers. */
export function toIntegerArray(value: unknown): number[] {
  if (value === null || value === undefined) return [];
  const items = Array.isArray(value) ? value : String(value).replace(/^\{|\}$/g, "").split(",").filter(Boolean);
  return items.map(toSafeInteger);
}

/** A Postgres array (or its text form) of text. Used only for IDs, which never contain commas or quotes. */
export function toStringArray(value: unknown): string[] {
  if (value === null || value === undefined) return [];
  if (Array.isArray(value)) return value.map(String);
  return String(value).replace(/^\{|\}$/g, "").split(",").filter(Boolean);
}
