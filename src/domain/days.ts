import { formatUTCDate, isWeekendUTC, parseDate } from "./date";
import type { DayEntry, DayPart, ParsedRequest } from "./types";

function partAmount(part: DayPart): number {
  return part === "full" ? 1 : 0.5;
}

/**
 * Expand a request's start/end date range into working-day entries,
 * excluding weekends (Sat/Sun) and holidays.
 */
export function expandDays(
  req: Pick<ParsedRequest, "start" | "startPart" | "end" | "endPart">,
  holidays: ReadonlySet<string>,
): DayEntry[] {
  const startParts = parseDate(req.start);
  const endParts = parseDate(req.end);

  const startMs = Date.UTC(startParts.year, startParts.month - 1, startParts.day);
  const endMs = Date.UTC(endParts.year, endParts.month - 1, endParts.day);

  if (startMs > endMs) {
    throw new Error(`start (${req.start}) must not be after end (${req.end})`);
  }

  if (startMs === endMs) {
    if (req.startPart !== req.endPart) {
      throw new Error(
        `Single-day request must have matching startPart (${req.startPart}) and endPart (${req.endPart})`,
      );
    }
    const dt = new Date(startMs);
    const date = req.start;
    if (isWeekendUTC(dt) || holidays.has(date)) {
      return [];
    }
    return [{ date, amount: partAmount(req.startPart) }];
  }

  // Multi-day validation
  if (req.startPart === "morning") {
    throw new Error("Multi-day request cannot have startPart='morning'");
  }
  if (req.endPart === "afternoon") {
    throw new Error("Multi-day request cannot have endPart='afternoon'");
  }

  const result: DayEntry[] = [];
  const DAY_MS = 86_400_000;

  for (let ms = startMs; ms <= endMs; ms += DAY_MS) {
    const dt = new Date(ms);
    const date = formatUTCDate(dt);
    if (isWeekendUTC(dt) || holidays.has(date)) {
      continue;
    }

    let amount = 1;
    if (ms === startMs) {
      amount = partAmount(req.startPart);
    } else if (ms === endMs) {
      amount = partAmount(req.endPart);
    }
    result.push({ date, amount });
  }

  return result;
}
