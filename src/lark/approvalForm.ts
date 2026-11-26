import { parseDate, roundAmount } from "../domain/date";
import type { DayPart, ParsedRequest, RequestType } from "../domain/types";
import { DEFAULT_TIMEZONE, msToDateStr } from "../repo/fields";

export const WIDGET_REMOTE_DATE_INTERVAL = "widget17804706081600001";
export const WIDGET_REMOTE_REASON = "widget17939523781130001";
export const WIDGET_LEAVE_GROUP = "widgetLeaveGroupV2";
export const ANNUAL_LEAVE_NAME = "Annual leave";
export const DEFAULT_REMOTE_REASON = "Remote";

export const VN_TIMEZONE_OFFSET = -420;
const VN_OFFSET_MS = 7 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

// shortcut: chưa kiểm chứng giờ sáng (08:30–12:00) trên tenant; chiều 13:00–17:00 đã kiểm chứng ở mục 12.4
export const REMOTE_MORNING_START = { hour: 8, minute: 30 } as const;
export const REMOTE_MORNING_END = { hour: 12, minute: 0 } as const;
export const REMOTE_AFTERNOON_START = { hour: 13, minute: 0 } as const;
export const REMOTE_AFTERNOON_END = { hour: 17, minute: 0 } as const;

export const LEAVE_MORNING_START = { hour: 0, minute: 0 } as const;
export const LEAVE_MORNING_END = { hour: 12, minute: 0 } as const;
export const LEAVE_AFTERNOON_START = { hour: 12, minute: 0 } as const;
export const LEAVE_AFTERNOON_END = { hour: 24, minute: 0 } as const;

function vnDateTimeToUtcIso(dateStr: string, hour: number, minute: number): string {
  const { year, month, day } = parseDate(dateStr);
  const utcMs = Date.UTC(year, month - 1, day, hour, minute, 0) - VN_OFFSET_MS;
  return new Date(utcMs).toISOString().replace(".000Z", "Z");
}

function durationHours(
  start: { hour: number; minute: number },
  end: { hour: number; minute: number },
): number {
  const startMin = start.hour * 60 + start.minute;
  const endMin = end.hour * 60 + end.minute;
  return roundAmount((endMin - startMin) / 60);
}

/**
 * Build the Approval `form` JSON string for Remote or Annual Leave (Option A — existing tenant forms).
 * All Approval form widget mappings live in this single file so switching to Option B only touches here.
 */
export function buildForm(req: ParsedRequest, totalDays: number): string {
  const reason = req.reason?.trim() ?? "";

  if (req.type === "remote") {
    let start: string;
    let end: string;
    let interval: number;

    if (req.start === req.end && req.startPart === "morning") {
      start = vnDateTimeToUtcIso(req.start, REMOTE_MORNING_START.hour, REMOTE_MORNING_START.minute);
      end = vnDateTimeToUtcIso(req.end, REMOTE_MORNING_END.hour, REMOTE_MORNING_END.minute);
      interval = durationHours(REMOTE_MORNING_START, REMOTE_MORNING_END);
    } else if (req.start === req.end && req.startPart === "afternoon") {
      start = vnDateTimeToUtcIso(
        req.start,
        REMOTE_AFTERNOON_START.hour,
        REMOTE_AFTERNOON_START.minute,
      );
      end = vnDateTimeToUtcIso(req.end, REMOTE_AFTERNOON_END.hour, REMOTE_AFTERNOON_END.minute);
      interval = durationHours(REMOTE_AFTERNOON_START, REMOTE_AFTERNOON_END);
    } else {
      start =
        req.startPart === "afternoon"
          ? vnDateTimeToUtcIso(
              req.start,
              REMOTE_AFTERNOON_START.hour,
              REMOTE_AFTERNOON_START.minute,
            )
          : vnDateTimeToUtcIso(req.start, 0, 0);
      end =
        req.endPart === "morning"
          ? vnDateTimeToUtcIso(req.end, REMOTE_MORNING_END.hour, REMOTE_MORNING_END.minute)
          : vnDateTimeToUtcIso(req.end, 24, 0);
      interval = roundAmount(totalDays);
    }

    return JSON.stringify([
      {
        id: WIDGET_REMOTE_DATE_INTERVAL,
        type: "dateInterval",
        value: {
          start,
          end,
          interval,
          timezoneOffset: VN_TIMEZONE_OFFSET,
        },
      },
      {
        id: WIDGET_REMOTE_REASON,
        type: "textarea",
        value: reason || DEFAULT_REMOTE_REASON,
      },
    ]);
  }

  // Leave (Off — widgetLeaveGroupV2)
  let start: string;
  let end: string;

  if (req.start === req.end && req.startPart === "morning") {
    start = vnDateTimeToUtcIso(req.start, LEAVE_MORNING_START.hour, LEAVE_MORNING_START.minute);
    end = vnDateTimeToUtcIso(req.end, LEAVE_MORNING_END.hour, LEAVE_MORNING_END.minute);
  } else if (req.start === req.end && req.startPart === "afternoon") {
    start = vnDateTimeToUtcIso(req.start, LEAVE_AFTERNOON_START.hour, LEAVE_AFTERNOON_START.minute);
    end = vnDateTimeToUtcIso(req.end, LEAVE_AFTERNOON_END.hour, LEAVE_AFTERNOON_END.minute);
  } else {
    start =
      req.startPart === "afternoon"
        ? vnDateTimeToUtcIso(req.start, LEAVE_AFTERNOON_START.hour, LEAVE_AFTERNOON_START.minute)
        : vnDateTimeToUtcIso(req.start, 0, 0);
    end =
      req.endPart === "morning"
        ? vnDateTimeToUtcIso(req.end, LEAVE_MORNING_END.hour, LEAVE_MORNING_END.minute)
        : vnDateTimeToUtcIso(req.end, 24, 0);
  }

  return JSON.stringify([
    {
      id: WIDGET_LEAVE_GROUP,
      type: "leaveGroupV2",
      value: {
        start,
        end,
        interval: String(roundAmount(totalDays)),
        unit: "DAY",
        name: ANNUAL_LEAVE_NAME,
        reason,
        timezoneOffset: VN_TIMEZONE_OFFSET,
      },
    },
  ]);
}

interface RawApprovalWidget {
  id?: unknown;
  type?: unknown;
  value?: unknown;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function getHourInTimezone(ms: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hour: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(ms));
  const hourPart = parts.find((p) => p.type === "hour");
  return hourPart ? Number(hourPart.value) : 0;
}

function inferParts(
  startMs: number,
  endMs: number,
  startDate: string,
  endDate: string,
  timeZone: string,
  hintHalfDay: boolean,
): { startPart: DayPart; endPart: DayPart } {
  const startHour = getHourInTimezone(startMs, timeZone);
  const endDateAtExactEnd = msToDateStr(endMs, timeZone);
  const endHour = getHourInTimezone(endMs, timeZone);

  if (startDate === endDate) {
    const durationMs = endMs - startMs;
    const isHalf = hintHalfDay || durationMs <= 6 * HOUR_MS;
    if (isHalf) {
      const part: DayPart = startHour >= 12 ? "afternoon" : "morning";
      return { startPart: part, endPart: part };
    }
    return { startPart: "full", endPart: "full" };
  }

  const startPart: DayPart = startHour >= 12 ? "afternoon" : "full";
  const endIsMidnightNextDay = endDateAtExactEnd > endDate && endHour === 0;
  const endPart: DayPart = !endIsMidnightNextDay && endHour <= 13 ? "morning" : "full";
  return { startPart, endPart };
}

/**
 * Parse an Approval instance's `form` JSON (e.g. requests created directly in Lark Approval)
 * back into a `ParsedRequest`. Returns null if unsupported or (for leave) not Annual leave.
 */
export function parseApprovalForm(
  type: RequestType,
  formJson: string,
  timeZone: string = DEFAULT_TIMEZONE,
): ParsedRequest | null {
  let rawWidgets: unknown;
  try {
    rawWidgets = JSON.parse(formJson);
  } catch {
    return null;
  }
  if (!Array.isArray(rawWidgets)) return null;

  const widgets = rawWidgets.filter(isPlainObject) as RawApprovalWidget[];

  if (type === "remote") {
    const dateWidget = widgets.find(
      (w) => w.type === "dateInterval" || w.id === WIDGET_REMOTE_DATE_INTERVAL,
    );
    if (!dateWidget || !isPlainObject(dateWidget.value)) return null;

    const startRaw = dateWidget.value.start;
    const endRaw = dateWidget.value.end;
    if (typeof startRaw !== "string" || typeof endRaw !== "string") return null;

    const startMs = Date.parse(startRaw);
    const endMs = Date.parse(endRaw);
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs) return null;

    const startDate = msToDateStr(startMs, timeZone);
    let endDate: string;
    let startPart: DayPart;
    let endPart: DayPart;

    if (endMs === startMs) {
      endDate = startDate;
      startPart = "full";
      endPart = "full";
    } else {
      endDate = msToDateStr(endMs - 1, timeZone);
      if (startDate > endDate) return null;

      ({ startPart, endPart } = inferParts(startMs, endMs, startDate, endDate, timeZone, false));
    }

    const reasonWidget = widgets.find(
      (w) => w.type === "textarea" || w.id === WIDGET_REMOTE_REASON,
    );
    const reason =
      typeof reasonWidget?.value === "string" && reasonWidget.value.trim()
        ? reasonWidget.value.trim()
        : undefined;

    return {
      type: "remote",
      start: startDate,
      startPart,
      end: endDate,
      endPart,
      ...(reason ? { reason } : {}),
    };
  }

  // Leave (Off) — only record Annual leave
  const leaveWidget = widgets.find(
    (w) => w.type === "leaveGroupV2" || w.id === WIDGET_LEAVE_GROUP,
  );
  if (!leaveWidget || !isPlainObject(leaveWidget.value)) return null;

  if (leaveWidget.value.name !== ANNUAL_LEAVE_NAME) {
    return null;
  }

  const startRaw = leaveWidget.value.start;
  const endRaw = leaveWidget.value.end;
  if (typeof startRaw !== "string" || typeof endRaw !== "string") return null;

  const startMs = Date.parse(startRaw);
  const endMs = Date.parse(endRaw);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) return null;

  const startDate = msToDateStr(startMs, timeZone);
  const endDate = msToDateStr(endMs - 1, timeZone);
  if (startDate > endDate) return null;

  const intervalNum = Number(leaveWidget.value.interval);
  const unit = typeof leaveWidget.value.unit === "string" ? leaveWidget.value.unit : "";
  const hintHalfDay =
    (unit === "DAY" && Number.isFinite(intervalNum) && Math.abs(intervalNum - 0.5) < 1e-6) ||
    (unit === "HOUR" && Number.isFinite(intervalNum) && intervalNum <= 5);

  const { startPart, endPart } = inferParts(
    startMs,
    endMs,
    startDate,
    endDate,
    timeZone,
    hintHalfDay,
  );

  const reason =
    typeof leaveWidget.value.reason === "string" && leaveWidget.value.reason.trim()
      ? leaveWidget.value.reason.trim()
      : undefined;

  return {
    type: "leave",
    start: startDate,
    startPart,
    end: endDate,
    endPart,
    ...(reason ? { reason } : {}),
  };
}
