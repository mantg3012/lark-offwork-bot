import type { KVNamespace } from "@cloudflare/workers-types";
import { parseDate } from "../domain/date";
import { searchRecords } from "../lark/bitable";
import type { LarkClient } from "../lark/client";
import { DEFAULT_TIMEZONE, readDate } from "./fields";

// shortcut: KV cache (6h per year) is not invalidated by seed-holidays;
// newly added holidays in Base take up to 6h to reflect.
export const HOLIDAYS_CACHE_TTL_SEC = 6 * 3600;

export function holidaysCacheKey(year: number): string {
  return `holidays:${year}`;
}

export interface HolidaysRepo {
  listYears(years: readonly number[]): Promise<Set<string>>;
}

function parseCachedHolidayDates(raw: string): string[] | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.every((item) => typeof item === "string")) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

export function createHolidaysRepo(
  client: LarkClient,
  appToken: string,
  tableId: string,
  timeZone: string = DEFAULT_TIMEZONE,
  kv?: KVNamespace,
): HolidaysRepo {
  return {
    async listYears(years: readonly number[]): Promise<Set<string>> {
      const uniqueYears = [...new Set(years)];
      const result = new Set<string>();
      if (uniqueYears.length === 0) return result;

      let missingYears: number[];
      if (kv) {
        const cachedList = await Promise.all(
          uniqueYears.map((year) => kv.get(holidaysCacheKey(year))),
        );
        missingYears = [];
        for (let i = 0; i < uniqueYears.length; i++) {
          const raw = cachedList[i];
          const dates = raw !== null ? parseCachedHolidayDates(raw) : null;
          if (dates !== null) {
            for (const d of dates) result.add(d);
          } else {
            missingYears.push(uniqueYears[i]);
          }
        }
        if (missingYears.length === 0) {
          return result;
        }
      } else {
        missingYears = uniqueYears;
      }

      const missingSet = new Set(missingYears);
      const byYear = new Map<number, Set<string>>();
      const records = await searchRecords(client, appToken, tableId);
      for (const record of records) {
        const dateStr = readDate(record.fields.date, timeZone);
        if (!dateStr) continue;
        const { year } = parseDate(dateStr);
        if (!missingSet.has(year)) continue;
        let bucket = byYear.get(year);
        if (!bucket) {
          bucket = new Set<string>();
          byYear.set(year, bucket);
        }
        bucket.add(dateStr);
        result.add(dateStr);
      }

      if (kv) {
        await Promise.all(
          missingYears.map((year) =>
            kv.put(holidaysCacheKey(year), JSON.stringify([...(byYear.get(year) ?? [])]), {
              expirationTtl: HOLIDAYS_CACHE_TTL_SEC,
            }),
          ),
        );
      }

      return result;
    },
  };
}
