import { parseDate } from "../domain/date";
import type { DayEntry, LedgerEntry, RequestStatus, RequestType } from "../domain/types";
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

export interface LedgerRecord extends LedgerEntry {
  recordId: string;
  requestId: string;
  openId: string;
  year: number;
  month: number;
}

export interface CreateLedgerInput {
  requestId: string;
  openId: string;
  type: RequestType;
  status: RequestStatus;
  entries: readonly DayEntry[];
}

export interface LedgerRepo {
  listByOpenIdYear(openId: string, year: number): Promise<LedgerRecord[]>;
  listByRequestId(requestId: string): Promise<LedgerRecord[]>;
  createForRequest(input: CreateLedgerInput): Promise<LedgerRecord[]>;
  updateStatusByRequestId(requestId: string, status: RequestStatus): Promise<number>;
  updateAmount(recordId: string, amount: number): Promise<LedgerRecord>;
}

function asRequestType(value: string | null): RequestType {
  return value === "remote" ? "remote" : "leave";
}

function asRequestStatus(value: string | null): RequestStatus {
  if (value === "approved" || value === "rejected" || value === "canceled") return value;
  return "pending";
}

function mapLedger(record: BitableRecord, timeZone: string): LedgerRecord {
  const f = record.fields;
  const date = readDate(f.date, timeZone) ?? "";
  const year = readNumber(f.year) ?? (date ? parseDate(date).year : 0);
  const month = readNumber(f.month) ?? (date ? parseDate(date).month : 0);

  return {
    recordId: record.record_id,
    requestId: readText(f.request_id) ?? "",
    openId: readText(f.open_id) ?? "",
    type: asRequestType(readText(f.type)),
    date,
    amount: readNumber(f.amount) ?? 0,
    year,
    month,
    status: asRequestStatus(readText(f.status)),
  };
}

export function createLedgerRepo(
  client: LarkClient,
  appToken: string,
  tableId: string,
  timeZone: string = DEFAULT_TIMEZONE,
): LedgerRepo {
  return {
    async listByOpenIdYear(openId: string, year: number): Promise<LedgerRecord[]> {
      const records = await searchRecords(client, appToken, tableId, {
        conjunction: "and",
        conditions: [
          { field_name: "open_id", operator: "is", value: [openId] },
          { field_name: "year", operator: "is", value: [year] },
        ],
      });
      return records.map((r) => mapLedger(r, timeZone));
    },

    async listByRequestId(requestId: string): Promise<LedgerRecord[]> {
      const records = await searchRecords(client, appToken, tableId, {
        conjunction: "and",
        conditions: [{ field_name: "request_id", operator: "is", value: [requestId] }],
      });
      return records.map((r) => mapLedger(r, timeZone));
    },

    async createForRequest(input: CreateLedgerInput): Promise<LedgerRecord[]> {
      if (input.entries.length === 0) return [];
      const payload = input.entries.map((entry) => {
        const { year, month } = parseDate(entry.date);
        return {
          fields: {
            request_id: input.requestId,
            open_id: input.openId,
            type: input.type,
            date: dateStrToMs(entry.date, timeZone),
            amount: entry.amount,
            year,
            month,
            status: input.status,
          },
        };
      });

      const created = await batchCreate(client, appToken, tableId, payload);
      return created.map((r) => mapLedger(r, timeZone));
    },

    async updateStatusByRequestId(requestId: string, status: RequestStatus): Promise<number> {
      const records = await searchRecords(client, appToken, tableId, {
        conjunction: "and",
        conditions: [{ field_name: "request_id", operator: "is", value: [requestId] }],
      });
      if (records.length === 0) return 0;

      const updated = await batchUpdate(
        client,
        appToken,
        tableId,
        records.map((r) => ({
          record_id: r.record_id,
          fields: { status },
        })),
      );
      return updated.length;
    },

    async updateAmount(recordId: string, amount: number): Promise<LedgerRecord> {
      const updated = await batchUpdate(client, appToken, tableId, [
        {
          record_id: recordId,
          fields: { amount },
        },
      ]);
      if (updated.length === 0) {
        throw new Error("Bitable batchUpdate returned no records for Ledger");
      }
      return mapLedger(updated[0], timeZone);
    },
  };
}
