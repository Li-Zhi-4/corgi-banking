/**
 * Money is integer cents everywhere. This is the only place cents become
 * dollars, and only for display.
 */

const MINUS = "−"; // typographic minus, not a hyphen
const dollarsFormat = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });

/** formatCents(123456) -> "$1,234.56"; formatCents(-8000) -> "−$80.00" */
export function formatCents(cents: number): string {
  if (!Number.isSafeInteger(cents)) {
    throw new RangeError(`formatCents expects a safe integer number of cents, got ${cents}`);
  }
  const abs = Math.abs(cents);
  const remainder = abs % 100;
  // abs - remainder is an exact multiple of 100, so this division is exact.
  const dollars = (abs - remainder) / 100;
  const sign = cents < 0 ? MINUS : "";
  return `${sign}$${dollarsFormat.format(dollars)}.${String(remainder).padStart(2, "0")}`;
}

/** The most a drawer amount field accepts: $1,000,000.00. Sandbox demo amounts are far smaller. */
export const MAX_INPUT_CENTS = 100_000_000;

/**
 * Parses a dollar amount typed by a person ("65", "65.5", "1,234.56", "$80.00") into integer cents,
 * by string, never through a float. Returns null for anything else, including zero, negatives and
 * more than two decimal places.
 */
export function parseDollarsToCents(input: string): number | null {
  const text = input.trim().replace(/^\$/, "").replaceAll(",", "");
  const match = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(text);
  if (!match) return null;
  const cents = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
  if (!Number.isSafeInteger(cents) || cents <= 0 || cents > MAX_INPUT_CENTS) return null;
  return cents;
}

/** Cents as a plain dollar string for a form field's default value: 8000 -> "80.00". */
export function centsToInputValue(cents: number): string {
  if (!Number.isSafeInteger(cents) || cents < 0) throw new RangeError(`Expected non-negative integer cents, got ${cents}`);
  return `${(cents - (cents % 100)) / 100}.${String(cents % 100).padStart(2, "0")}`;
}
