import type { KVNamespace } from "@cloudflare/workers-types";
import { type BitableRecord, batchCreate, batchUpdate, searchRecords } from "../lark/bitable";
import type { LarkClient } from "../lark/client";
import { dateStrToMs, DEFAULT_TIMEZONE, readBoolean, readDate, readText } from "./fields";

// shortcut: KV cache (active 300s, missing/inactive 60s) is not invalidated by scripts;
// manual edits or activation in Base take up to 60–300s to reflect.
export const EMPLOYEE_ACTIVE_CACHE_TTL_SEC = 300;
export const EMPLOYEE_INACTIVE_CACHE_TTL_SEC = 60;

export function employeeCacheKey(openId: string): string {
  return `emp:${openId}`;
}

export interface Employee {
  recordId: string;
  openId: string;
  name: string;
  probationPassDate: string | null;
  active: boolean;
  leaveExempt: boolean;
}

export interface CreateEmployeeInput {
  openId: string;
  name: string;
  probationPassDate?: string | null;
  active?: boolean;
  leaveExempt?: boolean;
}

export interface UpdateEmployeePatch {
  name?: string;
  probationPassDate?: string | null;
  leaveExempt?: boolean;
}

export interface EmployeesRepo {
  getByOpenId(openId: string): Promise<Employee | null>;
  listAll(): Promise<Employee[]>;
  create(input: CreateEmployeeInput): Promise<Employee>;
  update(recordId: string, patch: UpdateEmployeePatch): Promise<Employee>;
}

function mapEmployee(record: BitableRecord, timeZone: string): Employee {
  return {
    recordId: record.record_id,
    openId: readText(record.fields.open_id) ?? "",
    name: readText(record.fields.name) ?? "",
    probationPassDate: readDate(record.fields.probation_pass_date, timeZone),
    active: readBoolean(record.fields.active),
    leaveExempt: readBoolean(record.fields.leave_exempt),
  };
}

function isCachedEmployee(value: unknown): value is Employee {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.recordId === "string" &&
    typeof v.openId === "string" &&
    typeof v.name === "string" &&
    (typeof v.probationPassDate === "string" || v.probationPassDate === null) &&
    typeof v.active === "boolean" &&
    typeof v.leaveExempt === "boolean"
  );
}

export function createEmployeesRepo(
  client: LarkClient,
  appToken: string,
  tableId: string,
  timeZone: string = DEFAULT_TIMEZONE,
  kv?: KVNamespace,
): EmployeesRepo {
  return {
    async getByOpenId(openId: string): Promise<Employee | null> {
      const cacheKey = employeeCacheKey(openId);
      if (kv) {
        const cached = await kv.get(cacheKey);
        if (cached !== null) {
          try {
            const parsed: unknown = JSON.parse(cached);
            if (parsed === null) return null;
            if (isCachedEmployee(parsed)) return parsed;
          } catch {
            // Ignore corrupted cache entry and reload from Bitable.
          }
        }
      }

      const records = await searchRecords(client, appToken, tableId, {
        conjunction: "and",
        conditions: [{ field_name: "open_id", operator: "is", value: [openId] }],
      });
      const employee = records.length === 0 ? null : mapEmployee(records[0], timeZone);

      if (kv) {
        const ttl = employee?.active
          ? EMPLOYEE_ACTIVE_CACHE_TTL_SEC
          : EMPLOYEE_INACTIVE_CACHE_TTL_SEC;
        await kv.put(cacheKey, JSON.stringify(employee), { expirationTtl: ttl });
      }

      return employee;
    },

    async listAll(): Promise<Employee[]> {
      const records = await searchRecords(client, appToken, tableId);
      return records.map((r) => mapEmployee(r, timeZone));
    },

    async create(input: CreateEmployeeInput): Promise<Employee> {
      const fields: Record<string, unknown> = {
        open_id: input.openId,
        name: input.name,
        active: input.active ?? false,
      };
      if (input.probationPassDate) {
        fields.probation_pass_date = dateStrToMs(input.probationPassDate, timeZone);
      }
      if (input.leaveExempt !== undefined) {
        fields.leave_exempt = input.leaveExempt;
      }

      const created = await batchCreate(client, appToken, tableId, [{ fields }]);
      if (created.length === 0) {
        throw new Error("Bitable batchCreate returned no records for Employees");
      }
      return mapEmployee(created[0], timeZone);
    },

    async update(recordId: string, patch: UpdateEmployeePatch): Promise<Employee> {
      const fields: Record<string, unknown> = {};
      if (patch.name !== undefined) {
        fields.name = patch.name;
      }
      if (patch.probationPassDate !== undefined) {
        fields.probation_pass_date = patch.probationPassDate
          ? dateStrToMs(patch.probationPassDate, timeZone)
          : null;
      }
      if (patch.leaveExempt !== undefined) {
        fields.leave_exempt = patch.leaveExempt;
      }

      const updated = await batchUpdate(client, appToken, tableId, [
        { record_id: recordId, fields },
      ]);
      if (updated.length === 0) {
        throw new Error("Bitable batchUpdate returned no records for Employees");
      }
      return mapEmployee(updated[0], timeZone);
    },
  };
}
