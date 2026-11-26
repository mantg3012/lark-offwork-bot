import { type BitableRecord, searchRecords } from "../lark/bitable";
import type { LarkClient } from "../lark/client";
import { DEFAULT_TIMEZONE, readBoolean, readDate, readText } from "./fields";

export interface Employee {
  recordId: string;
  openId: string;
  name: string;
  probationPassDate: string | null;
  active: boolean;
}

export interface EmployeesRepo {
  getByOpenId(openId: string): Promise<Employee | null>;
}

function mapEmployee(record: BitableRecord, timeZone: string): Employee {
  return {
    recordId: record.record_id,
    openId: readText(record.fields.open_id) ?? "",
    name: readText(record.fields.name) ?? "",
    probationPassDate: readDate(record.fields.probation_pass_date, timeZone),
    active: readBoolean(record.fields.active),
  };
}

export function createEmployeesRepo(
  client: LarkClient,
  appToken: string,
  tableId: string,
  timeZone: string = DEFAULT_TIMEZONE,
): EmployeesRepo {
  return {
    async getByOpenId(openId: string): Promise<Employee | null> {
      const records = await searchRecords(client, appToken, tableId, {
        conjunction: "and",
        conditions: [{ field_name: "open_id", operator: "is", value: [openId] }],
      });
      if (records.length === 0) return null;
      return mapEmployee(records[0], timeZone);
    },
  };
}
