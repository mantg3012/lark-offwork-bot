import { describe, expect, it, vi } from "vitest";
import type { Env } from "../src/config";
import { handleApprovalEvent, mapApprovalStatus } from "../src/handlers/approval";
import { WIDGET_LEAVE_GROUP } from "../src/lark/approvalForm";
import { dateStrToMs } from "../src/repo/fields";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function createMemoryKv(): KVNamespace {
  const store = new Map<string, string>();
  return {
    async get(key: string) {
      return store.get(key) ?? null;
    },
    async put(key: string, value: string) {
      store.set(key, value);
    },
    async delete(key: string) {
      store.delete(key);
    },
  } as unknown as KVNamespace;
}

const CODE_REMOTE = "72FA0E8B-4446-4E4B-8D05-66F151CE604C";
const CODE_LEAVE = "72A5FBFF-7F4C-4233-A0E5-E421E1E6276D";
const CODE_LATE = "B7D5CDAA-2BA8-4885-925D-F0AE035CE922";
const CODE_EARLY = "715C9766-AAFE-499A-9182-A415ECA818D9";

function makeEnv(): Env {
  return {
    KV: createMemoryKv(),
    LARK_APP_ID: "app_1",
    LARK_APP_SECRET: "sec_1",
    LARK_VERIFICATION_TOKEN: "test-verify",
    LARK_ENCRYPT_KEY: "test-encrypt",
    ANTHROPIC_API_KEY: "test-ai",
    LARK_DOMAIN: "https://open.larksuite.com",
    TIMEZONE: "Asia/Ho_Chi_Minh",
    BASE_APP_TOKEN: "base_1",
    TABLE_EMPLOYEES: "tbl_emp",
    TABLE_REQUESTS: "tbl_req",
    TABLE_LEDGER: "tbl_led",
    TABLE_HOLIDAYS: "tbl_hol",
    TABLE_CONFIG: "tbl_cfg",
    TABLE_PARSELOG: "tbl_pl",
    APPROVAL_CODE_REMOTE: CODE_REMOTE,
    APPROVAL_CODE_LEAVE: CODE_LEAVE,
    APPROVAL_CODE_LATE: CODE_LATE,
    APPROVAL_CODE_EARLY: CODE_EARLY,
  };
}

describe("mapApprovalStatus", () => {
  it("maps Lark approval statuses and ignores PENDING", () => {
    expect(mapApprovalStatus("APPROVED")).toBe("approved");
    expect(mapApprovalStatus("REJECTED")).toBe("rejected");
    expect(mapApprovalStatus("CANCELED")).toBe("canceled");
    expect(mapApprovalStatus("REVERTED")).toBe("canceled");
    expect(mapApprovalStatus("DELETED")).toBe("canceled");
    expect(mapApprovalStatus("PENDING")).toBeNull();
  });
});

describe("handleApprovalEvent", () => {
  it("ignores unrelated approval codes and PENDING status", async () => {
    const fetchMock = vi.fn<typeof fetch>();
    const env = makeEnv();

    await handleApprovalEvent(
      { approvalCode: "OTHER_CODE", instanceCode: "INST-1", status: "APPROVED" },
      env,
      { fetchFn: fetchMock },
    );
    await handleApprovalEvent(
      { approvalCode: CODE_REMOTE, instanceCode: "INST-1", status: "PENDING" },
      env,
      { fetchFn: fetchMock },
    );

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("updates Requests + Ledger and sends DM result card when request exists in Base", async () => {
    const env = makeEnv();
    const updatedStatuses: Array<{ table: string; status: string }> = [];
    const sentDms: Array<{ receiveId: string; card: string }> = [];

    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      if (url.includes("/auth/v3/tenant_access_token/internal")) {
        return jsonResponse({ code: 0, tenant_access_token: "t-1", expire: 7200 });
      }
      if (url.includes("/tbl_req/records/search")) {
        return jsonResponse({
          code: 0,
          data: {
            items: [
              {
                record_id: "rec_r1",
                fields: {
                  request_id: "req_1",
                  open_id: "ou_1",
                  type: "leave",
                  start_date: dateStrToMs("2026-11-27"),
                  end_date: dateStrToMs("2026-11-27"),
                  start_part: "full",
                  end_part: "full",
                  total_days: 1,
                  reason: "Việc nhà",
                  status: "pending",
                  approval_instance_code: "INST-KNOWN-1",
                  source: "rule",
                  created_at: 100,
                  updated_at: 100,
                },
              },
            ],
            has_more: false,
          },
        });
      }
      if (url.includes("/tbl_led/records/search")) {
        return jsonResponse({
          code: 0,
          data: {
            items: [{ record_id: "rec_l1", fields: { request_id: "req_1", status: "pending" } }],
            has_more: false,
          },
        });
      }
      if (url.includes("/tbl_req/records/batch_update")) {
        const body = JSON.parse(init?.body as string);
        updatedStatuses.push({ table: "requests", status: body.records[0].fields.status });
        return jsonResponse({ code: 0, data: { records: [{ record_id: "rec_r1", fields: {} }] } });
      }
      if (url.includes("/tbl_led/records/batch_update")) {
        const body = JSON.parse(init?.body as string);
        updatedStatuses.push({ table: "ledger", status: body.records[0].fields.status });
        return jsonResponse({ code: 0, data: { records: [{ record_id: "rec_l1", fields: {} }] } });
      }
      if (url.includes("/im/v1/messages")) {
        const body = JSON.parse(init?.body as string);
        sentDms.push({ receiveId: body.receive_id, card: body.content });
        return jsonResponse({ code: 0, data: { message_id: "om_dm_1" } });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    await handleApprovalEvent(
      { approvalCode: CODE_LEAVE, instanceCode: "INST-KNOWN-1", status: "APPROVED" },
      env,
      { fetchFn: fetchMock },
    );

    expect(updatedStatuses).toEqual([
      { table: "requests", status: "approved" },
      { table: "ledger", status: "approved" },
    ]);
    expect(sentDms).toHaveLength(1);
    expect(sentDms[0].receiveId).toBe("ou_1");
    expect(sentDms[0].card).toContain("Đơn đã được duyệt");
    expect(sentDms[0].card).toContain("INST-KNOWN-1");
  });

  it("creates Requests + Ledger (source=form) without DM for external Approval instances and skips Sick leaves", async () => {
    const env = makeEnv();
    const createdRequests: Record<string, unknown>[] = [];
    const createdLedgers: Record<string, unknown>[] = [];
    let dmCount = 0;

    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const externalLeaveForm = JSON.stringify([
      {
        id: WIDGET_LEAVE_GROUP,
        type: "leaveGroupV2",
        value: {
          start: "2026-11-26T17:00:00Z",
          end: "2026-11-30T17:00:00Z",
          interval: "2",
          unit: "DAY",
          name: "Annual leave",
          reason: "SENSITIVE_MEDICAL_REASON",
          timezoneOffset: -420,
        },
      },
    ]);

    const externalSickForm = JSON.stringify([
      {
        id: WIDGET_LEAVE_GROUP,
        type: "leaveGroupV2",
        value: {
          start: "2026-11-24T17:00:00Z",
          end: "2026-11-25T17:00:00Z",
          interval: "1",
          unit: "DAY",
          name: "Sick leaves",
          reason: "PRIVATE_SICK_REASON",
          timezoneOffset: -420,
        },
      },
    ]);

    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      if (url.includes("/auth/v3/tenant_access_token/internal")) {
        return jsonResponse({ code: 0, tenant_access_token: "t-1", expire: 7200 });
      }
      if (url.includes("/tbl_req/records/search")) {
        return jsonResponse({ code: 0, data: { items: [], has_more: false } });
      }
      if (url.includes("/approval/v4/instances/INST-EXT-ANNUAL")) {
        return jsonResponse({
          code: 0,
          data: {
            approval_code: CODE_LEAVE,
            status: "APPROVED",
            open_id: "ou_ext",
            form: externalLeaveForm,
          },
        });
      }
      if (url.includes("/approval/v4/instances/INST-EXT-SICK")) {
        return jsonResponse({
          code: 0,
          data: {
            approval_code: CODE_LEAVE,
            status: "APPROVED",
            open_id: "ou_ext",
            form: externalSickForm,
          },
        });
      }
      if (url.includes("/tbl_hol/records/search")) {
        return jsonResponse({ code: 0, data: { items: [], has_more: false } });
      }
      if (url.includes("/tbl_req/records/batch_create")) {
        const body = JSON.parse(init?.body as string);
        createdRequests.push(body.records[0].fields);
        return jsonResponse({
          code: 0,
          data: { records: [{ record_id: "rec_ext_r", fields: body.records[0].fields }] },
        });
      }
      if (url.includes("/tbl_led/records/batch_create")) {
        const body = JSON.parse(init?.body as string);
        for (const r of body.records) createdLedgers.push(r.fields);
        return jsonResponse({
          code: 0,
          data: {
            records: body.records.map((r: { fields: Record<string, unknown> }, i: number) => ({
              record_id: `rec_ext_l${i}`,
              fields: r.fields,
            })),
          },
        });
      }
      if (url.includes("/im/v1/messages")) {
        dmCount++;
        return jsonResponse({ code: 0, data: { message_id: "om_none" } });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    try {
      await handleApprovalEvent(
        { approvalCode: CODE_LEAVE, instanceCode: "INST-EXT-ANNUAL", status: "APPROVED" },
        env,
        { fetchFn: fetchMock },
      );
      await handleApprovalEvent(
        { approvalCode: CODE_LEAVE, instanceCode: "INST-EXT-SICK", status: "APPROVED" },
        env,
        { fetchFn: fetchMock },
      );

      // Only Annual leave recorded (Fri 2026-11-27 + Mon 2026-11-30 = 2 ledger rows)
      expect(createdRequests).toHaveLength(1);
      expect(createdRequests[0].source).toBe("form");
      expect(createdRequests[0].status).toBe("approved");
      expect(createdRequests[0].total_days).toBe(2);
      expect(createdRequests[0].approval_instance_code).toBe("INST-EXT-ANNUAL");

      expect(createdLedgers).toHaveLength(2);
      expect(createdLedgers.every((l) => l.status === "approved")).toBe(true);
      expect(dmCount).toBe(0);

      // Privacy check: never log form or reason
      const allLogs = [...logSpy.mock.calls, ...errSpy.mock.calls].flat().join(" ");
      expect(allLogs).not.toContain("SENSITIVE_MEDICAL_REASON");
      expect(allLogs).not.toContain("PRIVATE_SICK_REASON");
    } finally {
      logSpy.mockRestore();
      errSpy.mockRestore();
    }
  });
});
