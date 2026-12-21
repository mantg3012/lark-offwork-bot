import { parseDate } from "./date";

export type TimeKind = "late" | "early";

export interface TimeRequest {
  kind: TimeKind;
  date: string; // "YYYY-MM-DD"
  time: string; // "HH:mm"
  minutes: number;
  reason?: string;
}

export const WORK_START = "08:30";
export const WORK_END = "17:30";
export const LUNCH = ["12:00", "13:00"] as const;

const TIME_RE = /^(\d{2}):(\d{2})$/;

const WORK_START_MIN = 8 * 60 + 30; // 510
const WORK_END_MIN = 17 * 60 + 30; // 1050
const LUNCH_START_MIN = 12 * 60; // 720
const LUNCH_END_MIN = 13 * 60; // 780
const MORNING_WORK_MIN = LUNCH_START_MIN - WORK_START_MIN; // 210
const AFTERNOON_WORK_MIN = WORK_END_MIN - LUNCH_END_MIN; // 270
const MAX_WORK_MIN = MORNING_WORK_MIN + AFTERNOON_WORK_MIN; // 480

/** Parse a strict "HH:mm" string into minutes since 00:00, or null if invalid. */
export function parseTimeToMinutes(time: string): number | null {
  const m = TIME_RE.exec(time);
  if (!m) return null;
  const hour = Number(m[1]);
  const minute = Number(m[2]);
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) {
    return null;
  }
  return hour * 60 + minute;
}

/** Format minutes since 00:00 into "HH:mm". */
export function formatMinutesToTime(totalMinutes: number): string {
  const hour = Math.floor(totalMinutes / 60);
  const minute = totalMinutes % 60;
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

function lunchOverlap(startMin: number, endMin: number): number {
  return Math.max(0, Math.min(endMin, LUNCH_END_MIN) - Math.max(startMin, LUNCH_START_MIN));
}

/**
 * Compute working minutes late or early from an expected arrival/departure time ("HH:mm").
 * Subtracts any overlap with the lunch break (12:00–13:00).
 * Returns null if `time` is invalid, outside 08:30–17:30, or results in minutes <= 0.
 */
export function minutesFromTime(kind: TimeKind, time: string): number | null {
  const t = parseTimeToMinutes(time);
  if (t === null) return null;
  if (t < WORK_START_MIN || t > WORK_END_MIN) return null;

  const raw = kind === "late" ? t - WORK_START_MIN : WORK_END_MIN - t;
  const overlap =
    kind === "late" ? lunchOverlap(WORK_START_MIN, t) : lunchOverlap(t, WORK_END_MIN);
  const minutes = raw - overlap;
  if (minutes <= 0) return null;
  return minutes;
}

/**
 * Compute expected arrival/departure time ("HH:mm") from working minutes late or early.
 * Skips the lunch break (12:00–13:00) when the duration crosses noon.
 * Returns null if `minutes` is not a positive integer or exceeds a full 8-hour workday (480 min).
 */
export function timeFromMinutes(kind: TimeKind, minutes: number): string | null {
  if (!Number.isInteger(minutes) || minutes <= 0 || minutes > MAX_WORK_MIN) {
    return null;
  }

  const lunchDuration = LUNCH_END_MIN - LUNCH_START_MIN; // 60
  if (kind === "late") {
    const t =
      minutes <= MORNING_WORK_MIN
        ? WORK_START_MIN + minutes
        : WORK_START_MIN + minutes + lunchDuration;
    return formatMinutesToTime(t);
  }

  const t =
    minutes <= AFTERNOON_WORK_MIN
      ? WORK_END_MIN - minutes
      : WORK_END_MIN - minutes - lunchDuration;
  return formatMinutesToTime(t);
}

/** Build and validate a TimeRequest from a clock time ("HH:mm"). */
export function createTimeRequestFromTime(
  kind: TimeKind,
  date: string,
  time: string,
  reason?: string,
): TimeRequest | null {
  try {
    parseDate(date);
  } catch {
    return null;
  }
  const minutes = minutesFromTime(kind, time);
  if (minutes === null) return null;
  const trimmedReason = reason?.trim();
  return {
    kind,
    date,
    time,
    minutes,
    ...(trimmedReason ? { reason: trimmedReason } : {}),
  };
}

/** Build and validate a TimeRequest from a duration in working minutes. */
export function createTimeRequestFromMinutes(
  kind: TimeKind,
  date: string,
  minutes: number,
  reason?: string,
): TimeRequest | null {
  try {
    parseDate(date);
  } catch {
    return null;
  }
  const time = timeFromMinutes(kind, minutes);
  if (time === null) return null;
  const trimmedReason = reason?.trim();
  return {
    kind,
    date,
    time,
    minutes,
    ...(trimmedReason ? { reason: trimmedReason } : {}),
  };
}
