import { parseDate } from "../domain/date";
import { searchRecords } from "../lark/bitable";
import type { LarkClient } from "../lark/client";
import { DEFAULT_TIMEZONE, readDate } from "./fields";

export interface HolidaysRepo {
  listYears(years: readonly number[]): Promise<Set<string>>;
}

export function createHolidaysRepo(
  client: LarkClient,
  appToken: string,
  tableId: string,
  timeZone: string = DEFAULT_TIMEZONE,
): HolidaysRepo {
  return {
    async listYears(years: readonly number[]): Promise<Set<string>> {
      const yearSet = new Set(years);
      const result = new Set<string>();
      if (yearSet.size === 0) return result;

      const records = await searchRecords(client, appToken, tableId);
      for (const record of records) {
        const dateStr = readDate(record.fields.date, timeZone);
        if (!dateStr) continue;
        const { year } = parseDate(dateStr);
        if (yearSet.has(year)) {
          result.add(dateStr);
        }
      }
      return result;
    },
  };
}
