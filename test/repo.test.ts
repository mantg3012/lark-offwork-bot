import { describe, expect, it, vi } from "vitest";
import { DEFAULT_CONFIG } from "../src/domain/types";
import { createLarkClient } from "../src/lark/client";
import { CONFIG_CACHE_KEY, createConfigRepo } from "../src/repo/config";
import { createEmployeesRepo } from "../src/repo/employees";
import { dateStrToMs, msToDateStr } from "../src/repo/fields";
import { createHolidaysRepo } from "../src/repo/holidays";
import { createLedgerRepo } from "../src/repo/ledger";
import { createParseLogRepo } from "../src/repo/parselog";
import { createRequestsRepo } from "../src/repo/requests";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function createMemoryKv(): KVNamespace & { store: Map<string, { value: string; ttl?: number }> } {
  const store = new Map<string, { value: string; ttl?: number }>();
  return {
    store,
    async get(key: string) {
      return store.get(key)?.value ?? null;
    },
    async put(key: string, value: string, opts?: KVNamespacePutOptions) {
      store.set(key, { value, ttl: opts?.expirationTtl });
    },
  } as unknown as KVNamespace & { store: Map<string, { value: string; ttl?: number }> };
}

describe("repo date mapping (Asia/Ho_Chi_Minh)", () => {
  it("maps Base ms <-> YYYY-MM-DD accurately across UTC midnight boundary", () => {
    // 2026-11-26 00:00:00+07:00 === 2026-11-25T17:00:00.000Z
    const msStartOfDayVn = Date.UTC(2026, 10, 25, 17, 0, 0);
    expect(dateStrToMs("2026-11-26", "Asia/Ho_Chi_Minh")).toBe(msStartOfDayVn);
    expect(msToDateStr(msStartOfDayVn, "Asia/Ho_Chi_Minh")).toBe("2026-11-26");

    // 1 second earlier is 2026-11-25 23:59:59+07:00
    expect(msToDateStr(msStartOfDayVn - 1000, "Asia/Ho_Chi_Minh")).toBe("2026-11-25");

    // 2026-01-01 00:00:00+07:00 === 2025-12-31T17:00:00.000Z
    const newYearVn = Date.UTC(2025, 11, 31, 17, 0, 0);
    expect(dateStrToMs("2026-01-01", "Asia/Ho_Chi_Minh")).toBe(newYearVn);
    expect(msToDateStr(newYearVn, "Asia/Ho_Chi_Minh")).toBe("2026-01-01");
  });
});

describe("employees repo", () => {
  it("maps rich-text and date fields from searchRecords", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      jsonResponse({
        code: 0,
        data: {
          items: [
            {
              record_id: "rec_emp_1",
              fields: {
                open_id: [{ text: "ou_123", type: "text" }],
                name: [{ text: "Nguyen Van A", type: "text" }],
                probation_pass_date: dateStrToMs("2026-03-10"),
                active: true,
              },
            },
          ],
          has_more: false,
        },
      }),
    );
    const client = createLarkClient("https://open.larksuite.com", "t-1", fetchMock);
    const repo = createEmployeesRepo(client, "app_1", "tbl_emp");

    const emp = await repo.getByOpenId("ou_123");
    expect(emp).toEqual({
      recordId: "rec_emp_1",
      openId: "ou_123",
      name: "Nguyen Van A",
      probationPassDate: "2026-03-10",
      active: true,
    });
  });
});

describe("requests & ledger repos", () => {
  it("creates, lists with from filter, and updates request status", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({
          code: 0,
          data: {
            records: [
              {
                record_id: "rec_req_1",
                fields: {
                  request_id: "req-1",
                  open_id: "ou_1",
                  type: "leave",
                  start_date: dateStrToMs("2026-11-26"),
                  end_date: dateStrToMs("2026-11-27"),
                  start_part: "full",
                  end_part: "morning",
                  total_days: 1.5,
                  reason: "Việc riêng",
                  status: "pending",
                  approval_instance_code: "inst_1",
                  source: "rule",
                  created_at: 1000,
                  updated_at: 1000,
                },
              },
            ],
          },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          code: 0,
          data: {
            items: [
              {
                record_id: "rec_req_old",
                fields: {
                  request_id: "req-old",
                  open_id: "ou_1",
                  type: "remote",
                  start_date: dateStrToMs("2026-10-01"),
                  end_date: dateStrToMs("2026-10-01"),
                  start_part: "full",
                  end_part: "full",
                  total_days: 1,
                  status: "approved",
                  source: "rule",
                },
              },
              {
                record_id: "rec_req_new",
                fields: {
                  request_id: "req-new",
                  open_id: "ou_1",
                  type: "leave",
                  start_date: dateStrToMs("2026-11-26"),
                  end_date: dateStrToMs("2026-11-27"),
                  start_part: "full",
                  end_part: "full",
                  total_days: 2,
                  status: "pending",
                  source: "rule",
                },
              },
            ],
            has_more: false,
          },
        }),
      );

    const client = createLarkClient("https://open.larksuite.com", "t-1", fetchMock);
    const repo = createRequestsRepo(client, "app_1", "tbl_req");

    const created = await repo.create({
      requestId: "req-1",
      openId: "ou_1",
      type: "leave",
      startDate: "2026-11-26",
      endDate: "2026-11-27",
      startPart: "full",
      endPart: "morning",
      totalDays: 1.5,
      reason: "Việc riêng",
      approvalInstanceCode: "inst_1",
      source: "rule",
      createdAt: 1000,
      updatedAt: 1000,
    });
    expect(created.startDate).toBe("2026-11-26");
    expect(created.endDate).toBe("2026-11-27");

    const list = await repo.listByOpenId("ou_1", "2026-11-01");
    expect(list).toHaveLength(1);
    expect(list[0].requestId).toBe("req-new");
  });

  it("ledger createForRequest converts DayEntry[] to ms + year/month and updates status", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({
          code: 0,
          data: {
            records: [
              {
                record_id: "rec_l1",
                fields: {
                  request_id: "req-1",
                  open_id: "ou_1",
                  type: "leave",
                  date: dateStrToMs("2026-12-31"),
                  amount: 1,
                  year: 2026,
                  month: 12,
                  status: "pending",
                },
              },
              {
                record_id: "rec_l2",
                fields: {
                  request_id: "req-1",
                  open_id: "ou_1",
                  type: "leave",
                  date: dateStrToMs("2027-01-01"),
                  amount: 0.5,
                  year: 2027,
                  month: 1,
                  status: "pending",
                },
              },
            ],
          },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          code: 0,
          data: {
            items: [
              { record_id: "rec_l1", fields: { request_id: "req-1" } },
              { record_id: "rec_l2", fields: { request_id: "req-1" } },
            ],
            has_more: false,
          },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          code: 0,
          data: {
            records: [
              { record_id: "rec_l1", fields: { status: "approved" } },
              { record_id: "rec_l2", fields: { status: "approved" } },
            ],
          },
        }),
      );

    const client = createLarkClient("https://open.larksuite.com", "t-1", fetchMock);
    const repo = createLedgerRepo(client, "app_1", "tbl_led");

    const rows = await repo.createForRequest({
      requestId: "req-1",
      openId: "ou_1",
      type: "leave",
      status: "pending",
      entries: [
        { date: "2026-12-31", amount: 1 },
        { date: "2027-01-01", amount: 0.5 },
      ],
    });
    expect(rows.map((r) => ({ d: r.date, y: r.year, m: r.month, a: r.amount }))).toEqual([
      { d: "2026-12-31", y: 2026, m: 12, a: 1 },
      { d: "2027-01-01", y: 2027, m: 1, a: 0.5 },
    ]);

    const updatedCount = await repo.updateStatusByRequestId("req-1", "approved");
    expect(updatedCount).toBe(2);
  });
});

describe("holidays, config, and parselog repos", () => {
  it("holidays listYears filters to requested years", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      jsonResponse({
        code: 0,
        data: {
          items: [
            { record_id: "h1", fields: { date: dateStrToMs("2026-01-01"), name: "Tết DL" } },
            { record_id: "h2", fields: { date: dateStrToMs("2027-01-01"), name: "Tết DL 2027" } },
          ],
          has_more: false,
        },
      }),
    );
    const client = createLarkClient("https://open.larksuite.com", "t-1", fetchMock);
    const repo = createHolidaysRepo(client, "app_1", "tbl_hol");

    const set = await repo.listYears([2026]);
    expect(set).toEqual(new Set(["2026-01-01"]));
  });

  it("config repo fills missing keys from DEFAULT_CONFIG and caches in KV for 10 minutes", async () => {
    const kv = createMemoryKv();
    const fetchMock = vi.fn<typeof fetch>(async () =>
      jsonResponse({
        code: 0,
        data: {
          items: [
            { record_id: "c1", fields: { key: "REMOTE_MONTHLY_CAP", value: "6" } },
            { record_id: "c2", fields: { key: "ACCRUAL_TIMING", value: "end" } },
          ],
          has_more: false,
        },
      }),
    );
    const client = createLarkClient("https://open.larksuite.com", "t-1", fetchMock);
    const repo = createConfigRepo(client, "app_1", "tbl_cfg", kv);

    const cfg1 = await repo.getPolicyConfig();
    const cfg2 = await repo.getPolicyConfig();

    expect(cfg1).toEqual({
      ...DEFAULT_CONFIG,
      remoteMonthlyCap: 6,
      accrualTiming: "end",
    });
    expect(cfg2).toEqual(cfg1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(kv.store.get(CONFIG_CACHE_KEY)?.ttl).toBe(600);
  });

  it("parselog writes text/results without any open_id", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      jsonResponse({ code: 0, data: { records: [{ record_id: "pl_1", fields: {} }] } }),
    );
    const client = createLarkClient("https://open.larksuite.com", "t-1", fetchMock);
    const repo = createParseLogRepo(client, "app_1", "tbl_pl");

    await repo.log({ text: "nghỉ mấy hôm", aiResult: "null", finalResult: "unparsed", createdAt: 123 });
    const body = JSON.parse(fetchMock.mock.calls[0][1]?.body as string);
    expect(body.records[0].fields).toEqual({
      text: "nghỉ mấy hôm",
      ai_result: "null",
      final_result: "unparsed",
      created_at: 123,
    });
    expect(body.records[0].fields.open_id).toBeUndefined();
  });
});
