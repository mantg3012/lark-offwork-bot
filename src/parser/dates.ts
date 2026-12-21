import { formatUTCDate, parseDate } from "../domain/date";

export interface NormalizedText {
  original: string;
  normalized: string;
  /** Inclusive start index in `original` for each character in `normalized`. */
  origStart: number[];
  /** Exclusive end index in `original` for each character in `normalized`. */
  origEnd: number[];
}

export type RelativeDateKind = "today" | "tomorrow" | "day_after_tomorrow";
export type WeekModifier = "this" | "next";
export type MonthModifier = "this" | "next";
/** Vietnamese weekday numbering: 2 = Monday ... 7 = Saturday, 8 = Sunday. */
export type VietnameseWeekday = 2 | 3 | 4 | 5 | 6 | 7 | 8;

const COMBINING_MARKS_RE = /[\u0300-\u036f]/g;
const DAY_MS = 86_400_000;

function stripCharAccents(ch: string): string {
  return ch
    .normalize("NFD")
    .replace(COMBINING_MARKS_RE, "")
    .replace(/[đĐ]/g, "d")
    .toLowerCase();
}

/**
 * Normalize Vietnamese text (lowercase, strip diacritics, collapse whitespace, trim)
 * while maintaining a per-character index map back to `original`.
 */
export function normalizeWithMap(text: string): NormalizedText {
  const normChars: string[] = [];
  const origStart: number[] = [];
  const origEnd: number[] = [];

  let pendingSpaceStart = -1;
  let pendingSpaceEnd = -1;

  let i = 0;
  for (const ch of text) {
    const nextI = i + ch.length;

    if (/\s/.test(ch)) {
      if (normChars.length > 0) {
        if (pendingSpaceStart === -1) {
          pendingSpaceStart = i;
        }
        pendingSpaceEnd = nextI;
      }
      i = nextI;
      continue;
    }

    const stripped = stripCharAccents(ch);
    if (stripped.length === 0) {
      // Standalone combining diacritic (from NFD input): attach to preceding emitted char.
      if (pendingSpaceStart === -1 && origEnd.length > 0) {
        origEnd[origEnd.length - 1] = nextI;
      }
      i = nextI;
      continue;
    }

    if (pendingSpaceStart !== -1) {
      normChars.push(" ");
      origStart.push(pendingSpaceStart);
      origEnd.push(pendingSpaceEnd);
      pendingSpaceStart = -1;
      pendingSpaceEnd = -1;
    }

    for (const nc of stripped) {
      normChars.push(nc);
      origStart.push(i);
      origEnd.push(nextI);
    }

    i = nextI;
  }

  return {
    original: text,
    normalized: normChars.join(""),
    origStart,
    origEnd,
  };
}

/** Lowercase, remove Vietnamese accents, collapse whitespace, and trim. */
export function normalizeText(text: string): string {
  return normalizeWithMap(text).normalized;
}

/** Add `deltaDays` (can be negative) to a YYYY-MM-DD date string. */
export function addDays(dateStr: string, deltaDays: number): string {
  const { year, month, day } = parseDate(dateStr);
  const dt = new Date(Date.UTC(year, month - 1, day) + deltaDays * DAY_MS);
  return formatUTCDate(dt);
}

/** Return Monday=0 .. Sunday=6 for a YYYY-MM-DD date string. */
function getIsoDayIndex(dateStr: string): number {
  const { year, month, day } = parseDate(dateStr);
  const utcDay = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  return (utcDay + 6) % 7;
}

/** Return Vietnamese weekday (2 = Mon .. 7 = Sat, 8 = Sun) for a YYYY-MM-DD date string. */
export function getVietnameseWeekday(dateStr: string): VietnameseWeekday {
  return (getIsoDayIndex(dateStr) + 2) as VietnameseWeekday;
}

/** Resolve relative date keywords ("hôm nay"/"nay", "mai", "mốt"/"ngày kia"). */
export function resolveRelativeDate(kind: RelativeDateKind, today: string): string {
  parseDate(today);
  switch (kind) {
    case "today":
      return today;
    case "tomorrow":
      return addDays(today, 1);
    case "day_after_tomorrow":
      return addDays(today, 2);
  }
}

/**
 * Resolve Vietnamese weekday (2..7 = Mon..Sat, 8 = Sun) relative to `today`.
 * - No modifier: strictly upcoming occurrence after `today` (1..7 days ahead).
 * - "this" / "next": in the Monday-starting week of `today` or next week.
 */
export function resolveWeekday(
  weekday: VietnameseWeekday,
  today: string,
  modifier?: WeekModifier,
): string {
  const targetIso = weekday - 2; // Mon=0 .. Sun=6
  const todayIso = getIsoDayIndex(today);

  if (modifier === undefined) {
    const delta = ((targetIso - todayIso + 7) % 7) || 7;
    return addDays(today, delta);
  }

  const thisMonday = addDays(today, -todayIso);
  const weekOffset = modifier === "next" ? 7 : 0;
  return addDays(thisMonday, weekOffset + targetIso);
}

/**
 * Resolve the Nth (1..5) or "last" occurrence of `weekday` (2..7 = Mon..Sat, 8 = Sun)
 * in the specified `month` relative to `today` (YYYY-MM-DD).
 * - Numeric `month` (1..12): uses `today`'s year, or next year if that month has already passed.
 * - "this" / "next": current or next calendar month relative to `today`.
 * Returns `null` if `month` is invalid or that Nth weekday does not exist in the target month.
 */
export function resolveNthWeekdayOfMonth(
  weekday: VietnameseWeekday,
  n: number | "last",
  month: number | MonthModifier,
  today: string,
): string | null {
  const todayParts = parseDate(today);

  let targetYear = todayParts.year;
  let targetMonth: number;

  if (month === "this") {
    targetMonth = todayParts.month;
  } else if (month === "next") {
    if (todayParts.month === 12) {
      targetYear += 1;
      targetMonth = 1;
    } else {
      targetMonth = todayParts.month + 1;
    }
  } else {
    if (!Number.isInteger(month) || month < 1 || month > 12) {
      return null;
    }
    targetMonth = month;
    if (month < todayParts.month) {
      targetYear += 1;
    }
  }

  const daysInMonth = new Date(Date.UTC(targetYear, targetMonth, 0)).getUTCDate();
  const targetIso = weekday - 2; // Mon=0 .. Sun=6

  if (n === "last") {
    const lastIso = getIsoDayIndex(formatYmd(targetYear, targetMonth, daysInMonth));
    const day = daysInMonth - ((lastIso - targetIso + 7) % 7);
    return formatYmd(targetYear, targetMonth, day);
  }

  if (!Number.isInteger(n) || n < 1) {
    return null;
  }

  const firstIso = getIsoDayIndex(formatYmd(targetYear, targetMonth, 1));
  const firstDay = 1 + ((targetIso - firstIso + 7) % 7);
  const day = firstDay + (n - 1) * 7;
  if (day > daysInMonth) {
    return null;
  }
  return formatYmd(targetYear, targetMonth, day);
}

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month - 1 &&
    dt.getUTCDate() === day
  );
}

function formatYmd(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/**
 * Resolve an absolute calendar date (`day`, `month`, optional `year`).
 * When `year` is omitted, picks the nearest year where the resulting date >= `today`.
 * Returns `null` if the calendar date is invalid (e.g. 30/02, 29/02/2026).
 */
export function resolveAbsoluteDate(
  day: number,
  month: number,
  year: number | undefined,
  today: string,
): string | null {
  const todayParts = parseDate(today);

  if (year !== undefined) {
    const fullYear = year < 100 ? 2000 + year : year;
    if (!isValidCalendarDate(fullYear, month, day)) {
      return null;
    }
    return formatYmd(fullYear, month, day);
  }

  // Up to +4 years handles Feb 29 resolving to the next leap year.
  for (let y = todayParts.year; y <= todayParts.year + 4; y++) {
    if (!isValidCalendarDate(y, month, day)) {
      continue;
    }
    const candidate = formatYmd(y, month, day);
    if (candidate >= today) {
      return candidate;
    }
  }

  return null;
}
