import { describe, expect, it } from "vitest";
import { formatCents } from "@/lib/money";

describe("formatCents", () => {
  it.each([
    [0, "$0.00"],
    [1, "$0.01"],
    [99, "$0.99"],
    [100, "$1.00"],
    [6500, "$65.00"],
    [50000, "$500.00"],
    [123456, "$1,234.56"],
    [123456789012, "$1,234,567,890.12"],
  ])("formats %i as %s", (cents, expected) => {
    expect(formatCents(cents)).toBe(expected);
  });

  it.each([
    [-1, "−$0.01"],
    [-8000, "−$80.00"],
    [-123456, "−$1,234.56"],
  ])("formats negative %i with a typographic minus", (cents, expected) => {
    expect(formatCents(cents)).toBe(expected);
  });

  it("does not use an ASCII hyphen for negatives", () => {
    expect(formatCents(-8000)).not.toContain("-");
  });

  it("treats -0 as zero", () => {
    expect(formatCents(-0)).toBe("$0.00");
  });

  it("formats the largest safe integer exactly", () => {
    expect(formatCents(Number.MAX_SAFE_INTEGER)).toBe("$90,071,992,547,409.91");
  });

  it.each([1.5, 0.1, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1])(
    "rejects %s (not a safe integer)",
    (value) => {
      expect(() => formatCents(value)).toThrow(RangeError);
    },
  );
});
