import { describe, expect, it } from "vitest";
import { expandDays } from "../../src/domain/days";

const EMPTY_HOLIDAYS = new Set<string>();

describe("expandDays", () => {
  it("expands a single full day, morning, and afternoon on a weekday", () => {
    // 2026-11-26 is Thursday
    expect(
      expandDays(
        { start: "2026-11-26", startPart: "full", end: "2026-11-26", endPart: "full" },
        EMPTY_HOLIDAYS,
      ),
    ).toEqual([{ date: "2026-11-26", amount: 1 }]);

    expect(
      expandDays(
        { start: "2026-11-26", startPart: "morning", end: "2026-11-26", endPart: "morning" },
        EMPTY_HOLIDAYS,
      ),
    ).toEqual([{ date: "2026-11-26", amount: 0.5 }]);

    expect(
      expandDays(
        { start: "2026-11-26", startPart: "afternoon", end: "2026-11-26", endPart: "afternoon" },
        EMPTY_HOLIDAYS,
      ),
    ).toEqual([{ date: "2026-11-26", amount: 0.5 }]);
  });

  it("skips weekends and holidays, including holidays that fall on a weekend", () => {
    // 2026-11-27 (Fri) .. 2026-12-01 (Tue), with Sat 11-28 & Mon 11-30 as holidays
    const holidays = new Set(["2026-11-28", "2026-11-30"]);
    expect(
      expandDays(
        { start: "2026-11-27", startPart: "full", end: "2026-12-01", endPart: "full" },
        holidays,
      ),
    ).toEqual([
      { date: "2026-11-27", amount: 1 },
      { date: "2026-12-01", amount: 1 },
    ]);

    // Single day on weekend / holiday returns empty array
    expect(
      expandDays(
        { start: "2026-11-28", startPart: "full", end: "2026-11-28", endPart: "full" },
        holidays,
      ),
    ).toEqual([]);
  });

  it("handles multi-day half-day boundaries (afternoon start, morning end)", () => {
    // 2026-11-26 (Thu) afternoon .. 2026-11-30 (Mon) morning
    expect(
      expandDays(
        { start: "2026-11-26", startPart: "afternoon", end: "2026-11-30", endPart: "morning" },
        EMPTY_HOLIDAYS,
      ),
    ).toEqual([
      { date: "2026-11-26", amount: 0.5 },
      { date: "2026-11-27", amount: 1 },
      { date: "2026-11-30", amount: 0.5 },
    ]);
  });

  it("splits cross-month and cross-year ranges properly", () => {
    // 2025-12-30 (Tue) .. 2026-01-02 (Fri), with 2026-01-01 New Year holiday
    const holidays = new Set(["2026-01-01"]);
    expect(
      expandDays(
        { start: "2025-12-30", startPart: "full", end: "2026-01-02", endPart: "morning" },
        holidays,
      ),
    ).toEqual([
      { date: "2025-12-30", amount: 1 },
      { date: "2025-12-31", amount: 1 },
      { date: "2026-01-02", amount: 0.5 },
    ]);

    // 2026-12-30 (Wed) .. 2027-01-02 (Sat) without holiday -> 2027-01-02 (Sat) skipped
    expect(
      expandDays(
        { start: "2026-12-30", startPart: "full", end: "2027-01-02", endPart: "full" },
        EMPTY_HOLIDAYS,
      ),
    ).toEqual([
      { date: "2026-12-30", amount: 1 },
      { date: "2026-12-31", amount: 1 },
      { date: "2027-01-01", amount: 1 },
    ]);
  });

  it("throws when start > end", () => {
    expect(() =>
      expandDays(
        { start: "2026-11-27", startPart: "full", end: "2026-11-26", endPart: "full" },
        EMPTY_HOLIDAYS,
      ),
    ).toThrow();
  });

  it("throws on mismatched single-day parts or invalid multi-day half-day parts", () => {
    // Single day with mismatched startPart / endPart
    expect(() =>
      expandDays(
        { start: "2026-11-26", startPart: "morning", end: "2026-11-26", endPart: "afternoon" },
        EMPTY_HOLIDAYS,
      ),
    ).toThrow();

    expect(() =>
      expandDays(
        { start: "2026-11-26", startPart: "full", end: "2026-11-26", endPart: "morning" },
        EMPTY_HOLIDAYS,
      ),
    ).toThrow();

    // Multi-day starting in morning
    expect(() =>
      expandDays(
        { start: "2026-11-26", startPart: "morning", end: "2026-11-27", endPart: "full" },
        EMPTY_HOLIDAYS,
      ),
    ).toThrow();

    // Multi-day ending in afternoon (even when end falls on weekend)
    expect(() =>
      expandDays(
        { start: "2026-11-27", startPart: "full", end: "2026-11-28", endPart: "afternoon" },
        EMPTY_HOLIDAYS,
      ),
    ).toThrow();
  });

  it("throws on invalid calendar dates", () => {
    expect(() =>
      expandDays(
        { start: "2026-02-29", startPart: "full", end: "2026-03-01", endPart: "full" },
        EMPTY_HOLIDAYS,
      ),
    ).toThrow();
  });
});
