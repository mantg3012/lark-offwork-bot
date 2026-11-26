export interface DateParts {
  year: number;
  month: number; // 1..12
  day: number;   // 1..31
}

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Parse a "YYYY-MM-DD" string using UTC calendar validation (no local timezone). */
export function parseDate(dateStr: string): DateParts {
  const match = DATE_RE.exec(dateStr);
  if (!match) {
    throw new Error(`Invalid date format "${dateStr}", expected YYYY-MM-DD`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);

  const dt = new Date(Date.UTC(year, month - 1, day));
  if (
    dt.getUTCFullYear() !== year ||
    dt.getUTCMonth() !== month - 1 ||
    dt.getUTCDate() !== day
  ) {
    throw new Error(`Invalid calendar date "${dateStr}"`);
  }
  return { year, month, day };
}

/** Format UTC year, month (1..12), day (1..31) into "YYYY-MM-DD". */
export function formatUTCDate(dt: Date): string {
  const y = String(dt.getUTCFullYear()).padStart(4, "0");
  const m = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const d = String(dt.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/** Return true if the given UTC date falls on Saturday (6) or Sunday (0). */
export function isWeekendUTC(dt: Date): boolean {
  const dow = dt.getUTCDay();
  return dow === 0 || dow === 6;
}

/** Round to avoid IEEE-754 floating point drift on 0.5-day sums or fractional accruals. */
export function roundAmount(value: number): number {
  return Math.round(value * 1e6) / 1e6;
}
