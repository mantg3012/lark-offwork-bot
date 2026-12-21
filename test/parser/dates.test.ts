import { describe, expect, it } from "vitest";
import {
  addDays,
  getVietnameseWeekday,
  normalizeText,
  normalizeWithMap,
  resolveAbsoluteDate,
  resolveNthWeekdayOfMonth,
  resolveRelativeDate,
  resolveWeekday,
} from "../../src/parser/dates";

// 2026-11-26 is Thursday (Thứ 5)
const TODAY = "2026-11-26";

describe("normalizeText / normalizeWithMap", () => {
  it("lowercases, removes Vietnamese diacritics including đ/Đ, collapses spaces, and trims", () => {
    expect(normalizeText("  Xin   NGHỈ  Phép   Đầu   Tuần  ")).toBe(
      "xin nghi phep dau tuan",
    );
    expect(normalizeText("Làm Ở Nhà\tchiều   Thứ 5\n")).toBe("lam o nha chieu thu 5");
  });

  it("maps normalized character positions back to precomposed and NFD decomposed original text", () => {
    const nfd = "  Xin   nghi\u0309   mai  ";
    const mapped = normalizeWithMap(nfd);
    expect(mapped.normalized).toBe("xin nghi mai");
    // "nghi\u0309" spans indices 8..13 in `nfd`
    const nghiStart = mapped.normalized.indexOf("nghi");
    const origNghi = nfd.slice(mapped.origStart[nghiStart], mapped.origEnd[nghiStart + 3]);
    expect(origNghi).toBe("nghi\u0309");
  });
});

describe("resolveRelativeDate", () => {
  it("resolves today, tomorrow, and day after tomorrow", () => {
    expect(resolveRelativeDate("today", TODAY)).toBe("2026-11-26");
    expect(resolveRelativeDate("tomorrow", TODAY)).toBe("2026-11-27");
    expect(resolveRelativeDate("day_after_tomorrow", TODAY)).toBe("2026-11-28");
  });

  it("crosses month and year boundaries cleanly", () => {
    expect(addDays("2026-12-30", 2)).toBe("2027-01-01");
    expect(resolveRelativeDate("day_after_tomorrow", "2026-12-30")).toBe("2027-01-01");
  });
});

describe("resolveWeekday", () => {
  it("resolves weekday without modifier to strictly upcoming occurrence after today", () => {
    // Today = Thu 2026-11-26
    expect(resolveWeekday(6, TODAY)).toBe("2026-11-27"); // Thứ 6 -> tomorrow
    expect(resolveWeekday(8, TODAY)).toBe("2026-11-29"); // CN -> this Sunday
    expect(resolveWeekday(2, TODAY)).toBe("2026-11-30"); // Thứ 2 -> next Monday
    expect(resolveWeekday(5, TODAY)).toBe("2026-12-03"); // Thứ 5 (same day) -> next Thursday

    // Today = Fri 2026-11-27 -> "thứ 6" = next Friday 2026-12-04
    expect(resolveWeekday(6, "2026-11-27")).toBe("2026-12-04");
  });

  it("resolves 'this' and 'next' week using Monday-start weeks", () => {
    // Today = Thu 2026-11-26 (Monday of this week is 2026-11-23)
    expect(resolveWeekday(2, TODAY, "this")).toBe("2026-11-23");
    expect(resolveWeekday(5, TODAY, "this")).toBe("2026-11-26");
    expect(resolveWeekday(6, TODAY, "this")).toBe("2026-11-27");
    expect(resolveWeekday(8, TODAY, "this")).toBe("2026-11-29");

    expect(resolveWeekday(2, TODAY, "next")).toBe("2026-11-30");
    expect(resolveWeekday(5, TODAY, "next")).toBe("2026-12-03");
    expect(resolveWeekday(8, TODAY, "next")).toBe("2026-12-06");
  });
});

describe("resolveAbsoluteDate", () => {
  it("uses explicit year when provided and validates calendar dates", () => {
    expect(resolveAbsoluteDate(15, 12, 2026, TODAY)).toBe("2026-12-15");
    expect(resolveAbsoluteDate(2, 1, 2027, TODAY)).toBe("2027-01-02");
    expect(resolveAbsoluteDate(29, 2, 2026, TODAY)).toBeNull();
    expect(resolveAbsoluteDate(29, 2, 2028, TODAY)).toBe("2028-02-29");
    expect(resolveAbsoluteDate(31, 4, 2026, TODAY)).toBeNull();
  });

  it("picks nearest year >= today when year is omitted", () => {
    expect(resolveAbsoluteDate(26, 11, undefined, TODAY)).toBe("2026-11-26"); // == today
    expect(resolveAbsoluteDate(15, 12, undefined, TODAY)).toBe("2026-12-15"); // > today same year
    expect(resolveAbsoluteDate(25, 11, undefined, TODAY)).toBe("2027-11-25"); // < today -> next year
    expect(resolveAbsoluteDate(2, 1, undefined, TODAY)).toBe("2027-01-02");   // cross-year
    expect(resolveAbsoluteDate(29, 2, undefined, TODAY)).toBe("2028-02-29");  // next leap year
    expect(resolveAbsoluteDate(30, 2, undefined, TODAY)).toBeNull();
  });
});

describe("resolveNthWeekdayOfMonth", () => {
  it("resolves Nth and last weekday for numeric months (rolling past months to next year)", () => {
    expect(resolveNthWeekdayOfMonth(2, 1, 12, TODAY)).toBe("2026-12-07");
    expect(resolveNthWeekdayOfMonth(3, 2, 1, TODAY)).toBe("2027-01-12");
    expect(resolveNthWeekdayOfMonth(8, "last", 1, TODAY)).toBe("2027-01-31");
  });

  it("resolves 'this' and 'next' month including Dec -> Jan rollover", () => {
    expect(resolveNthWeekdayOfMonth(6, "last", "this", TODAY)).toBe("2026-11-27");
    expect(resolveNthWeekdayOfMonth(2, 1, "next", TODAY)).toBe("2026-12-07");
    expect(resolveNthWeekdayOfMonth(2, 1, "next", "2026-12-15")).toBe("2027-01-04");
  });

  it("returns null for non-existent occurrences or invalid month", () => {
    expect(resolveNthWeekdayOfMonth(5, 5, 11, TODAY)).toBeNull(); // Nov 2026 has 4 Thursdays
    expect(resolveNthWeekdayOfMonth(5, 5, 12, TODAY)).toBe("2026-12-31"); // Dec 2026 has 5 Thursdays
    expect(resolveNthWeekdayOfMonth(2, 1, 13, TODAY)).toBeNull();
    expect(resolveNthWeekdayOfMonth(2, 1, 0, TODAY)).toBeNull();
  });
});

describe("getVietnameseWeekday", () => {
  it("returns 2..7 for Mon..Sat and 8 for Sunday", () => {
    expect(getVietnameseWeekday("2026-11-26")).toBe(5); // Thu
    expect(getVietnameseWeekday("2026-11-27")).toBe(6); // Fri
    expect(getVietnameseWeekday("2026-11-28")).toBe(7); // Sat
    expect(getVietnameseWeekday("2026-11-29")).toBe(8); // Sun
    expect(getVietnameseWeekday("2026-11-30")).toBe(2); // Mon
    expect(getVietnameseWeekday("2026-12-02")).toBe(4); // Wed
  });
});
