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
