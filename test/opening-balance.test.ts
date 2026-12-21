import type { ExecutionContext, KVNamespace } from "@cloudflare/workers-types";
import { describe, expect, it, vi } from "vitest";
import {
  formatReport,
  OPENING_REQUEST_ID,
  parseCsv,
  parseOpeningCsv,
  planOpeningImport,
} from "../scripts/opening-lib";
import type { Env } from "../src/config";
import { handleCardAction } from "../src/handlers/card";
import { handleImMessage } from "../src/handlers/message";
import { evaluateRequest, ledgerYearsToFetch, saveDraft } from "../src/handlers/requestFlow";
import { createLarkClient } from "../src/lark/client";
import type { Employee } from "../src/repo/employees";
import { dateStrToMs } from "../src/repo/fields";
import { createLedgerRepo, type LedgerRecord } from "../src/repo/ledger";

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
    async put(key: string, value: string, opts?: { expirationTtl?: number }) {
      store.set(key, { value, ttl: opts?.expirationTtl });
    },
    async delete(key: string) {
      store.delete(key);
    },
  } as unknown as KVNamespace & { store: Map<string, { value: string; ttl?: number }> };
}

function makeEnv(kv = createMemoryKv()): Env {
  return {
    KV: kv,
    LARK_APP_ID: "app_1",
    LARK_APP_SECRET: "sec_1",
    LARK_VERIFICATION_TOKEN: "verify_1",
    LARK_ENCRYPT_KEY: "encrypt_1",
    ANTHROPIC_API_KEY: "ai_1",
    LARK_DOMAIN: "https://open.larksuite.com",
    TIMEZONE: "Asia/Ho_Chi_Minh",
    BASE_APP_TOKEN: "base_1",
    TABLE_EMPLOYEES: "tbl_emp",
    TABLE_REQUESTS: "tbl_req",
    TABLE_LEDGER: "tbl_led",
    TABLE_HOLIDAYS: "tbl_hol",
    TABLE_CONFIG: "tbl_cfg",
    TABLE_PARSELOG: "tbl_pl",
    APPROVAL_CODE_REMOTE: "CODE_REMOTE",
    APPROVAL_CODE_LEAVE: "CODE_LEAVE",
    APPROVAL_CODE_LATE: "CODE_LATE",
    APPROVAL_CODE_EARLY: "CODE_EARLY",
  };
}

function makeCtx(): { ctx: ExecutionContext; pending: Promise<unknown>[] } {
  const pending: Promise<unknown>[] = [];
  const ctx = {
    waitUntil(p: Promise<unknown>) {
      pending.push(p);
    },
    passThroughOnException() {},
  } as unknown as ExecutionContext;
  return { ctx, pending };
}

describe("leave_exempt in requestFlow and card submit", () => {
  it("skips checkLeave for exempt employee, shows exempt summary, and still creates Approval + Requests + Ledger", async () => {
    const kv = createMemoryKv();
    const env = makeEnv(kv);
    const { ctx, pending } = makeCtx();

    const req = {
      type: "leave" as const,
      start: "2026-11-27",
      startPart: "full" as const,
      end: "2026-11-27",
      endPart: "full" as const,
      reason: "Nghỉ việc riêng",
    };

    const exemptEmp: Employee = {
      recordId: "emp_exempt",
      openId: "ou_leader1",
      name: "Leader",
      probationPassDate: null, // 0 accrued leave; would fail checkLeave if not exempt
      active: true,
      leaveExempt: true,
    };

    let approvalCreated = 0;
    let requestCreated = 0;
    let ledgerCreated = 0;

    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      if (url.includes("/auth/v3/tenant_access_token/internal")) {
        return jsonResponse({ code: 0, tenant_access_token: "t-1", expire: 7200 });
      }
      if (url.includes("/tbl_emp/records/search")) {
        return jsonResponse({
          code: 0,
          data: {
            items: [
              {
                record_id: "emp_exempt",
                fields: {
                  open_id: "ou_leader1",
                  name: "Leader",
                  active: true,
                  leave_exempt: true,
                },
              },
            ],
            has_more: false,
          },
        });
      }
      if (url.includes("/tbl_cfg/records/search") || url.includes("/tbl_hol/records/search") || url.includes("/tbl_led/records/search")) {
        return jsonResponse({ code: 0, data: { items: [], has_more: false } });
      }
      if (url.endsWith("/approval/v4/instances")) {
        approvalCreated++;
        return jsonResponse({ code: 0, data: { instance_code: "INST-EXEMPT-1" } });
      }
      if (url.includes("/tbl_req/records/batch_create")) {
        requestCreated++;
        const body = JSON.parse(init?.body as string);
        return jsonResponse({
          code: 0,
          data: { records: [{ record_id: "rec_r1", fields: body.records[0].fields }] },
        });
      }
      if (url.includes("/tbl_led/records/batch_create")) {
        ledgerCreated++;
        const body = JSON.parse(init?.body as string);
        return jsonResponse({
          code: 0,
          data: { records: [{ record_id: "rec_l1", fields: body.records[0].fields }] },
        });
      }
      if (url.includes("/im/v1/messages/om_1") && init?.method === "PATCH") {
        return jsonResponse({ code: 0, data: {} });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const client = createLarkClient(env.LARK_DOMAIN, "t-1", fetchMock);
    const evaluated = await evaluateRequest(
      client,
      env,
      exemptEmp,
      "req-exempt-1",
      req,
      "2026-11-26",
      "Asia/Ho_Chi_Minh",
    );

    expect(evaluated.ok).toBe(true);
    if (evaluated.ok) {
      expect(evaluated.summary).toEqual({ kind: "leave_exempt" });
      expect(JSON.stringify(evaluated.card)).toContain("Không tính phép năm");
    }

    await saveDraft(kv, "req-exempt-1", {
      openId: "ou_leader1",
      req,
      source: "rule",
    });

    const res = await handleCardAction(
      {
        operatorOpenId: "ou_leader1",
        openMessageId: "om_1",
        action: "submit",
        requestId: "req-exempt-1",
      },
      env,
      ctx,
      { fetchFn: fetchMock, now: new Date("2026-11-26T02:00:00Z") },
    );
    expect(res.toast?.type).toBe("info");
    await Promise.all(pending);

    expect(approvalCreated).toBe(1);
    expect(requestCreated).toBe(1);
    expect(ledgerCreated).toBe(1);
  });

  it("warns without blocking leave for non-exempt employee and warns without blocking remote cap for exempt employee", async () => {
    const env = makeEnv();
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.includes("/tbl_cfg/records/search") || url.includes("/tbl_hol/records/search")) {
        return jsonResponse({ code: 0, data: { items: [], has_more: false } });
      }
      if (url.includes("/tbl_led/records/search")) {
        return jsonResponse({
          code: 0,
          data: {
            items: [
              {
                record_id: "l1",
                fields: {
                  request_id: "r_old",
                  open_id: "ou_leader1",
                  type: "remote",
                  date: dateStrToMs("2026-11-02"),
                  amount: 5,
                  year: 2026,
                  month: 11,
                  status: "approved",
                },
              },
            ],
            has_more: false,
          },
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });
    const client = createLarkClient(env.LARK_DOMAIN, "t-1", fetchMock);

    const nonExemptEmp: Employee = {
      recordId: "emp_normal",
      openId: "ou_normal1",
      name: "Normal",
      probationPassDate: null,
      active: true,
      leaveExempt: false,
    };

    const leaveEval = await evaluateRequest(
      client,
      env,
      nonExemptEmp,
      "req-normal-1",
      {
        type: "leave",
        start: "2026-11-27",
        startPart: "full",
        end: "2026-11-27",
        endPart: "full",
      },
      "2026-11-26",
      "Asia/Ho_Chi_Minh",
    );
    expect(leaveEval.ok).toBe(true);
    if (leaveEval.ok) {
      expect(leaveEval.summary).toEqual({
        kind: "leave",
        year: 2026,
        quota: 0,
        used: 0,
        pending: 0,
        carryRemaining: 0,
        carryExpires: "2026-03-31",
        remainingBefore: 0,
        remainingAfter: -1,
        warning: { date: "2026-11-27", shortBy: 1 },
      });
      const raw = JSON.stringify(leaveEval.card);
      expect(raw).toContain("Phép năm 2026: 0 ngày");
      expect(raw).toContain("Phép sau khi trừ:** -1 ngày");
      expect(raw).toContain(
        "⚠️ Vượt số phép 1 ngày (tính đến 27/11/2026). Bạn vẫn gửi đơn được, HR sẽ xem xét.",
      );
      expect(raw).toContain("Gửi đơn");
    }

    expect(ledgerYearsToFetch([2026], 2026)).toEqual([2026]);
    expect(ledgerYearsToFetch([2027], 2026)).toEqual([2026, 2027]);
    expect(ledgerYearsToFetch([2030], 2026)).toEqual([2027, 2028, 2029, 2030]);

    const exemptEmp: Employee = {
      recordId: "emp_exempt",
      openId: "ou_leader1",
      name: "Leader",
      probationPassDate: null,
      active: true,
      leaveExempt: true,
    };
    const remoteEval = await evaluateRequest(
      client,
      env,
      exemptEmp,
      "req-exempt-remote",
      {
        type: "remote",
        start: "2026-11-27",
        startPart: "full",
        end: "2026-11-27",
        endPart: "full",
      },
      "2026-11-26",
      "Asia/Ho_Chi_Minh",
    );
    expect(remoteEval.ok).toBe(true);
    if (remoteEval.ok) {
      expect(remoteEval.summary).toEqual({
        kind: "remote",
        year: 2026,
        month: 11,
        approved: 5,
        pending: 0,
        cap: 5,
        warning: { year: 2026, month: 11, approved: 5, requested: 1, cap: 5 },
      });
      const raw = JSON.stringify(remoteEval.card);
      expect(raw).toContain(
        "⚠️ Vượt giới hạn remote 5 ngày/tháng 11/2026 (đã duyệt 5, xin thêm 1). Bạn vẫn gửi đơn được, quản lý sẽ xem xét.",
      );
      expect(raw).toContain("Gửi đơn");
    }
  });
});

describe("/phep for leave_exempt employee", () => {
  it("replies with exempt leave message while still showing remote usage", async () => {
    const env = makeEnv();
    let sentCardRaw = "";

    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      if (url.includes("/auth/v3/tenant_access_token/internal")) {
        return jsonResponse({ code: 0, tenant_access_token: "t-1", expire: 7200 });
      }
      if (url.includes("/tbl_emp/records/search")) {
        return jsonResponse({
          code: 0,
          data: {
            items: [
              {
                record_id: "emp_1",
                fields: {
                  open_id: "ou_leader1",
                  name: "Leader",
                  active: true,
                  leave_exempt: true,
                },
              },
            ],
            has_more: false,
          },
        });
      }
      if (url.includes("/tbl_cfg/records/search")) {
        return jsonResponse({ code: 0, data: { items: [], has_more: false } });
      }
      if (url.includes("/tbl_led/records/search")) {
        return jsonResponse({
          code: 0,
          data: {
            items: [
              {
                record_id: "led_r1",
                fields: {
                  request_id: "r1",
                  open_id: "ou_leader1",
                  type: "remote",
                  date: dateStrToMs("2026-11-10"),
                  amount: 1.5,
                  year: 2026,
                  month: 11,
                  status: "approved",
                },
              },
            ],
            has_more: false,
          },
        });
      }
      if (url.includes("/im/v1/messages")) {
        const body = JSON.parse(init?.body as string);
        sentCardRaw = body.content;
        return jsonResponse({ code: 0, data: { message_id: "om_phep_1" } });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    await handleImMessage(
      { openId: "ou_leader1", text: "/phep" },
      env,
      { fetchFn: fetchMock, now: new Date("2026-11-26T02:00:00Z") },
    );

    expect(sentCardRaw).toContain("Bạn thuộc diện không tính phép năm.");
    expect(sentCardRaw).toContain("1.5 / 5 ngày");
    expect(sentCardRaw).not.toContain("Đã tích:");
  });
});

describe("ledgerRepo listByRequestId and updateAmount", () => {
  it("lists records by request_id and updates amount via batchUpdate", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({
          code: 0,
          data: {
            items: [
              {
                record_id: "rec_open_1",
                fields: {
                  request_id: OPENING_REQUEST_ID,
                  open_id: "ou_abc1234567",
                  type: "leave",
                  date: dateStrToMs("2026-01-01"),
                  amount: 3.5,
                  year: 2026,
                  month: 1,
                  status: "approved",
                },
              },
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
              {
                record_id: "rec_open_1",
                fields: {
                  request_id: OPENING_REQUEST_ID,
                  open_id: "ou_abc1234567",
                  type: "leave",
                  date: dateStrToMs("2026-01-01"),
                  amount: 7.4,
                  year: 2026,
                  month: 1,
                  status: "approved",
                },
              },
            ],
          },
        }),
      );

    const client = createLarkClient("https://open.larksuite.com", "t-1", fetchMock);
    const repo = createLedgerRepo(client, "app_1", "tbl_led");

    const listed = await repo.listByRequestId(OPENING_REQUEST_ID);
    expect(listed).toHaveLength(1);
    expect(listed[0].amount).toBe(3.5);

    const updated = await repo.updateAmount("rec_open_1", 7.4);
    expect(updated.amount).toBe(7.4);
  });
});

describe("import-opening CSV parser and validation", () => {
  it("parses CSV with BOM, quoted fields, commas inside cells, and escaped quotes", () => {
    const csv =
      '\uFEFFteam,hr_name,role,lark_name,open_id,quota_hr,used_hr,approval_leave_2026,opening_used,probation_pass_date,leave_exempt,note\r\n' +
      'Eng,"Nguyen, ""Van"" A",Dev,Van A,ou_1111111111,12,7.4,0,7.4,2025-05-01,FALSE,"secret, note"\r\n' +
      'Eng,"Tran Thi B",Lead,Thi B,ou_2222222222,12,0,0,0,,TRUE,"do not print"\r\n' +
      'HR,Le Van C,HR,, ,12,1,0,1,2025-01-01,FALSE,missing open_id\r\n';

    const raw = parseCsv(csv);
    expect(raw).toHaveLength(4);
    expect(raw[1][1]).toBe('Nguyen, "Van" A');
    expect(raw[1][11]).toBe("secret, note");

    const parsed = parseOpeningCsv(csv);
    expect(parsed.errors).toEqual([]);
    expect(parsed.skippedNoOpenId).toEqual(["Le Van C"]);
    expect(parsed.rows).toEqual([
      {
        lineNumber: 2,
        hrName: 'Nguyen, "Van" A',
        openId: "ou_1111111111",
        openingUsed: 7.4,
        probationPassDate: "2025-05-01",
        leaveExempt: false,
      },
      {
        lineNumber: 3,
        hrName: "Tran Thi B",
        openId: "ou_2222222222",
        openingUsed: 0,
        probationPassDate: null,
        leaveExempt: true,
      },
    ]);
  });

  it("reports validation errors for bad open_id, duplicate open_id, invalid date, negative number", () => {
    const csv = [
      "team,hr_name,role,lark_name,open_id,quota_hr,used_hr,approval_leave_2026,opening_used,probation_pass_date,leave_exempt,note",
      "Eng,User 1,Dev,U1,bad_id,12,0,0,1,2025-01-01,FALSE,",
      "Eng,User 2,Dev,U2,ou_dup111,12,0,0,-2,2025-02-30,MAYBE,",
      "Eng,User 3,Dev,U3,ou_dup111,12,0,0,1,2025-01-01,FALSE,",
    ].join("\n");

    const parsed = parseOpeningCsv(csv);
    expect(parsed.errors.length).toBeGreaterThanOrEqual(5);
    expect(parsed.errors.some((e) => e.includes('invalid open_id "bad_id"'))).toBe(true);
    expect(parsed.errors.some((e) => e.includes("duplicate open_id"))).toBe(true);
    expect(parsed.errors.some((e) => e.includes("invalid probation_pass_date"))).toBe(true);
    expect(parsed.errors.some((e) => e.includes("invalid opening_used"))).toBe(true);
    expect(parsed.errors.some((e) => e.includes("invalid leave_exempt"))).toBe(true);
  });
});

describe("import-opening planOpeningImport and formatReport", () => {
  it("decides create / update / skip for employees and opening-2026 ledger idempotently", () => {
    const rows = [
      // 1. New employee + opening_used > 0 -> emp create, ledger create
      {
        lineNumber: 2,
        hrName: "New User",
        openId: "ou_newuser12345",
        openingUsed: 4.5,
        probationPassDate: "2025-06-01",
        leaveExempt: false,
      },
      // 2. Existing employee changed name + existing ledger different amount -> emp update, ledger update
      {
        lineNumber: 3,
        hrName: "Updated Name",
        openId: "ou_upduser12345",
        openingUsed: 7.4,
        probationPassDate: "2025-01-15",
        leaveExempt: false,
      },
      // 3. Existing employee unchanged (active=true untouched) + existing ledger same amount -> emp skip, ledger skip
      {
        lineNumber: 4,
        hrName: "Same User",
        openId: "ou_sameuser1234",
        openingUsed: 2,
        probationPassDate: "2024-12-01",
        leaveExempt: false,
      },
      // 4. Exempt leader with opening_used > 0 -> emp create, ledger skip
      {
        lineNumber: 5,
        hrName: "Exempt Leader",
        openId: "ou_leader123456",
        openingUsed: 5,
        probationPassDate: null,
        leaveExempt: true,
      },
    ];

    const existingEmployees: Employee[] = [
      {
        recordId: "rec_e_upd",
        openId: "ou_upduser12345",
        name: "Old Name",
        probationPassDate: "2025-01-15",
        active: true,
        leaveExempt: false,
      },
      {
        recordId: "rec_e_same",
        openId: "ou_sameuser1234",
        name: "Same User",
        probationPassDate: "2024-12-01",
        active: true,
        leaveExempt: false,
      },
    ];

    const existingOpeningLedgers: LedgerRecord[] = [
      {
        recordId: "rec_l_upd",
        requestId: OPENING_REQUEST_ID,
        openId: "ou_upduser12345",
        type: "leave",
        date: "2026-01-01",
        amount: 3,
        year: 2026,
        month: 1,
        status: "approved",
      },
      {
        recordId: "rec_l_same",
        requestId: OPENING_REQUEST_ID,
        openId: "ou_sameuser1234",
        type: "leave",
        date: "2026-01-01",
        amount: 2,
        year: 2026,
        month: 1,
        status: "approved",
      },
    ];

    const plan = planOpeningImport(rows, existingEmployees, existingOpeningLedgers);
    expect(
      plan.map((p) => ({
        openId: p.row.openId,
        emp: p.employeeAction,
        led: p.ledgerAction,
      })),
    ).toEqual([
      { openId: "ou_newuser12345", emp: "create", led: "create" },
      { openId: "ou_upduser12345", emp: "update", led: "update" },
      { openId: "ou_sameuser1234", emp: "skip", led: "skip" },
      { openId: "ou_leader123456", emp: "create", led: "skip" },
    ]);

    const report = formatReport(plan, ["Missing OpenId Person"]);
    expect(report).toContain("Skipped rows without open_id (1): Missing OpenId Person");
    expect(report).toContain("ou_newuser");
    expect(report).not.toContain("ou_newuser12345");
    expect(report).toContain("Employees: create=2, update=1, skip=1");
    expect(report).toContain("Ledger(opening-2026): create=1, update=1, skip=2");
  });
});
