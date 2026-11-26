import { parseDate } from "../domain/date";

export const DEFAULT_TIMEZONE = "Asia/Ho_Chi_Minh";

function getZonedParts(
  ms: number,
  timeZone: string,
): { year: number; month: number; day: number; hour: number; minute: number; second: number } {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });

  let year = 0;
  let month = 0;
  let day = 0;
  let hour = 0;
  let minute = 0;
  let second = 0;

  for (const part of formatter.formatToParts(new Date(ms))) {
    switch (part.type) {
      case "year":
        year = Number(part.value);
        break;
      case "month":
        month = Number(part.value);
        break;
      case "day":
        day = Number(part.value);
        break;
      case "hour":
        hour = Number(part.value);
        break;
      case "minute":
        minute = Number(part.value);
        break;
      case "second":
        second = Number(part.value);
        break;
    }
  }

  return { year, month, day, hour, minute, second };
}

function getTimeZoneOffsetMs(ms: number, timeZone: string): number {
  const p = getZonedParts(ms, timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  const truncatedMs = Math.floor(ms / 1000) * 1000;
  return asUtc - truncatedMs;
}

/** Convert a Unix millisecond timestamp to "YYYY-MM-DD" in the given IANA timezone. */
export function msToDateStr(ms: number, timeZone: string = DEFAULT_TIMEZONE): string {
  const { year, month, day } = getZonedParts(ms, timeZone);
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** Convert "YYYY-MM-DD" to Unix milliseconds at 00:00:00 in the given IANA timezone. */
export function dateStrToMs(dateStr: string, timeZone: string = DEFAULT_TIMEZONE): number {
  const { year, month, day } = parseDate(dateStr);
  const utcGuess = Date.UTC(year, month - 1, day, 0, 0, 0);
  const offset1 = getTimeZoneOffsetMs(utcGuess, timeZone);
  const candidate = utcGuess - offset1;
  const offset2 = getTimeZoneOffsetMs(candidate, timeZone);
  return utcGuess - offset2;
}

/** Return today's "YYYY-MM-DD" in the given IANA timezone. */
export function todayInTimezone(
  now: Date = new Date(),
  timeZone: string = DEFAULT_TIMEZONE,
): string {
  return msToDateStr(now.getTime(), timeZone);
}

/** Extract plain text from a Bitable Text or SingleSelect field value. */
export function readText(value: unknown): string | null {
  if (typeof value === "string") {
    return value;
  }
  if (Array.isArray(value)) {
    const parts: string[] = [];
    for (const item of value) {
      if (typeof item === "string") {
        parts.push(item);
      } else if (
        typeof item === "object" &&
        item !== null &&
        "text" in item &&
        typeof (item as { text?: unknown }).text === "string"
      ) {
        parts.push((item as { text: string }).text);
      }
    }
    return parts.length > 0 ? parts.join("") : null;
  }
  return null;
}

/** Extract a finite number from a Bitable Number field value. */
export function readNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

/** Extract a boolean from a Bitable Checkbox field value. */
export function readBoolean(value: unknown): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") return value.toLowerCase() === "true";
  return false;
}

/** Extract "YYYY-MM-DD" from a Bitable Date field (Unix ms) in the given timezone. */
export function readDate(value: unknown, timeZone: string = DEFAULT_TIMEZONE): string | null {
  const ms = readNumber(value);
  if (ms === null) return null;
  return msToDateStr(ms, timeZone);
}
