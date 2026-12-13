import { describe, expect, it } from "vitest";
import { centsToInputValue, formatCents, parseDollarsToCents } from "@/lib/money";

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

describe("parseDollarsToCents", () => {
  it.each([
    ["65", 6500],
    ["65.5", 6550],
    ["65.05", 6505],
    ["80.00", 8000],
    ["$80.00", 8000],
    [" 1,234.56 ", 123456],
    ["0.01", 1],
    ["1000000", 100_000_000],
  ])("parses %j as %i cents", (input, cents) => {
    expect(parseDollarsToCents(input)).toBe(cents);
  });

  it.each(["", "0", "0.00", "-5", "5.001", "1e3", "abc", "65.", ".5", "1000000.01", "12.3.4", "NaN"])(
    "rejects %j",
    (input) => {
      expect(parseDollarsToCents(input)).toBeNull();
    },
  );
});

describe("centsToInputValue", () => {
  it.each([
    [8000, "80.00"],
    [1505, "15.05"],
    [1, "0.01"],
    [0, "0.00"],
  ])("formats %i as %s", (cents, text) => {
    expect(centsToInputValue(cents)).toBe(text);
  });

  it("refuses negatives and fractions", () => {
    expect(() => centsToInputValue(-1)).toThrow(RangeError);
    expect(() => centsToInputValue(1.5)).toThrow(RangeError);
  });
});
