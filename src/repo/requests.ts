import type { TimeKind } from "../domain/timeRequest";
import type { DayPart, RequestStatus, RequestType } from "../domain/types";
import {
  batchCreate,
  batchUpdate,
  type BitableRecord,
  searchRecords,
} from "../lark/bitable";
import type { LarkClient } from "../lark/client";
import {
  dateStrToMs,
  DEFAULT_TIMEZONE,
  readDate,
  readNumber,
  readText,
} from "./fields";

export type RequestSource = "rule" | "ai" | "form";
export type StoredRequestType = RequestType | TimeKind;

export function isTimeRequestType(type: StoredRequestType): type is TimeKind {
  return type === "late" || type === "early";
}

export interface LeaveRequestRecord {
  recordId: string;
  requestId: string;
  openId: string;
  type: StoredRequestType;
  startDate: string;
  endDate: string;
  startPart?: DayPart;
  endPart?: DayPart;
  totalDays: number;
  time?: string;
  minutes?: number;
  reason: string;
  status: RequestStatus;
  approvalInstanceCode: string;
  source: RequestSource;
  createdAt: number;
  updatedAt: number;
}

export interface CreateRequestInput {
  requestId: string;
  openId: string;
  type: StoredRequestType;
  startDate: string;
  endDate: string;
  startPart?: DayPart;
  endPart?: DayPart;
  totalDays: number;
  time?: string;
  minutes?: number;
  reason?: string;
  status?: RequestStatus;
  approvalInstanceCode?: string;
  source: RequestSource;
  createdAt?: number;
  updatedAt?: number;
}

export interface RequestsRepo {
  create(input: CreateRequestInput): Promise<LeaveRequestRecord>;
  getByInstanceCode(instanceCode: string): Promise<LeaveRequestRecord | null>;
  listByOpenId(openId: string, from?: string): Promise<LeaveRequestRecord[]>;
  updateStatus(
    requestId: string,
    status: RequestStatus,
    updatedAt?: number,
  ): Promise<LeaveRequestRecord | null>;
}

function asStoredRequestType(value: string | null): StoredRequestType {
  if (value === "remote" || value === "late" || value === "early") return value;
  return "leave";
}

function asDayPartOptional(value: string | null): DayPart | undefined {
  if (value === "full" || value === "morning" || value === "afternoon") return value;
  return undefined;
}

function asDayPart(value: string | null): DayPart {
  return asDayPartOptional(value) ?? "full";
}

function asRequestStatus(value: string | null): RequestStatus {
  if (value === "approved" || value === "rejected" || value === "canceled") return value;
  return "pending";
}

function asRequestSource(value: string | null): RequestSource {
  if (value === "ai" || value === "form") return value;
  return "rule";
}

function mapRequest(record: BitableRecord, timeZone: string): LeaveRequestRecord {
  const f = record.fields;
  const type = asStoredRequestType(readText(f.type));
  const isTime = isTimeRequestType(type);
  const startPart = isTime ? asDayPartOptional(readText(f.start_part)) : asDayPart(readText(f.start_part));
  const endPart = isTime ? asDayPartOptional(readText(f.end_part)) : asDayPart(readText(f.end_part));
  const time = readText(f.time)?.trim() || undefined;
  const minutes = readNumber(f.minutes) ?? undefined;

  return {
    recordId: record.record_id,
    requestId: readText(f.request_id) ?? "",
    openId: readText(f.open_id) ?? "",
    type,
    startDate: readDate(f.start_date, timeZone) ?? "",
    endDate: readDate(f.end_date, timeZone) ?? "",
    ...(startPart !== undefined ? { startPart } : {}),
    ...(endPart !== undefined ? { endPart } : {}),
    totalDays: readNumber(f.total_days) ?? 0,
    ...(time !== undefined ? { time } : {}),
    ...(minutes !== undefined ? { minutes } : {}),
    reason: readText(f.reason) ?? "",
    status: asRequestStatus(readText(f.status)),
    approvalInstanceCode: readText(f.approval_instance_code) ?? "",
    source: asRequestSource(readText(f.source)),
    createdAt: readNumber(f.created_at) ?? 0,
    updatedAt: readNumber(f.updated_at) ?? 0,
  };
}

export function createRequestsRepo(
  client: LarkClient,
  appToken: string,
  tableId: string,
  timeZone: string = DEFAULT_TIMEZONE,
): RequestsRepo {
  return {
    async create(input: CreateRequestInput): Promise<LeaveRequestRecord> {
      const now = Date.now();
      const createdAt = input.createdAt ?? now;
      const updatedAt = input.updatedAt ?? now;
      const status: RequestStatus = input.status ?? "pending";
      const isTime = isTimeRequestType(input.type);

      const fields: Record<string, unknown> = {
        request_id: input.requestId,
        open_id: input.openId,
        type: input.type,
        start_date: dateStrToMs(input.startDate, timeZone),
        end_date: dateStrToMs(input.endDate, timeZone),
        total_days: isTime ? 0 : input.totalDays,
        reason: input.reason ?? "",
        status,
        approval_instance_code: input.approvalInstanceCode ?? "",
        source: input.source,
        created_at: createdAt,
        updated_at: updatedAt,
      };

      if (isTime) {
        if (input.time !== undefined) fields.time = input.time;
        if (input.minutes !== undefined) fields.minutes = input.minutes;
      } else {
        fields.start_part = input.startPart ?? "full";
        fields.end_part = input.endPart ?? "full";
      }

      const created = await batchCreate(client, appToken, tableId, [{ fields }]);
      if (created.length === 0) {
        throw new Error("Bitable batchCreate returned no records for Requests");
      }
      return mapRequest(created[0], timeZone);
    },

    async getByInstanceCode(instanceCode: string): Promise<LeaveRequestRecord | null> {
      const records = await searchRecords(client, appToken, tableId, {
        conjunction: "and",
        conditions: [
          { field_name: "approval_instance_code", operator: "is", value: [instanceCode] },
        ],
      });
      if (records.length === 0) return null;
      return mapRequest(records[0], timeZone);
    },

    async listByOpenId(openId: string, from?: string): Promise<LeaveRequestRecord[]> {
      const records = await searchRecords(client, appToken, tableId, {
        conjunction: "and",
        conditions: [{ field_name: "open_id", operator: "is", value: [openId] }],
      });
      const mapped = records.map((r) => mapRequest(r, timeZone));
      if (!from) return mapped;
      return mapped.filter((r) => r.endDate >= from);
    },

    async updateStatus(
      requestId: string,
      status: RequestStatus,
      updatedAt: number = Date.now(),
    ): Promise<LeaveRequestRecord | null> {
      const records = await searchRecords(client, appToken, tableId, {
        conjunction: "and",
        conditions: [{ field_name: "request_id", operator: "is", value: [requestId] }],
      });
      if (records.length === 0) return null;

      const updated = await batchUpdate(client, appToken, tableId, [
        {
          record_id: records[0].record_id,
          fields: {
            status,
            updated_at: updatedAt,
          },
        },
      ]);
      if (updated.length === 0) return null;
      return mapRequest(updated[0], timeZone);
    },
  };
}
