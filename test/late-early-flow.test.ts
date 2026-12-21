import { describe, expect, it, vi } from "vitest";
import {
  EMPLOYEES_DESIRED_FIELDS,
  planTableMigration,
  REQUESTS_DESIRED_FIELDS,
} from "../scripts/migrate-base-lib";
import { buildRequestsCard, buildTimeConfirmCard, buildTimeFormCard } from "../src/cards";
import type { Env } from "../src/config";
import { handleApprovalEvent } from "../src/handlers/approval";
import { handleCardAction } from "../src/handlers/card";
import { handleImMessage, HELP_TEXT } from "../src/handlers/message";
import { saveDraft } from "../src/handlers/requestFlow";
import { buildTimeForm } from "../src/lark/approvalForm";
import { dateStrToMs } from "../src/repo/fields";
import type { LeaveRequestRecord } from "../src/repo/requests";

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
    async delete(key: string) {
      store.delete(key);
    },
  } as unknown as KVNamespace & { store: Map<string, { value: string; ttl?: number }> };
}

const CODE_REMOTE = "72FA0E8B-4446-4E4B-8D05-66F151CE604C";
const CODE_LEAVE = "72A5FBFF-7F4C-4233-A0E5-E421E1E6276D";
const CODE_LATE = "B7D5CDAA-2BA8-4885-925D-F0AE035CE922";
const CODE_EARLY = "715C9766-AAFE-499A-9182-A415ECA818D9";

function makeEnv(kv = createMemoryKv()): Env {
  return {
    KV: kv,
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

// 2026-11-27 09:00 VN (Friday)
const NOW = new Date("2026-11-27T02:00:00Z");

describe("late/early message & card flows", () => {
  it("documents /tre, /vesom and natural examples in HELP_TEXT", () => {
    expect(HELP_TEXT).toContain("/tre");
    expect(HELP_TEXT).toContain("/vesom");
    expect(HELP_TEXT).toContain("mai em đi trễ 20ph vì kẹt xe");
    expect(HELP_TEXT).toContain("về sớm lúc 16h hôm nay đón con");
  });

  it("handles /tre, /vesom, time_unspecified, missing reason, and full free-text message", async () => {
    const kv = createMemoryKv();
    const env = makeEnv(kv);
    const sentCards: Array<Record<string, unknown>> = [];

    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      if (url.includes("/auth/v3/tenant_access_token/internal")) {
        return jsonResponse({ code: 0, tenant_access_token: "t-1", expire: 7200 });
      }
      if (url.includes("/tbl_emp/records/search")) {
        return jsonResponse({
          code: 0,
          data: {
            items: [{ record_id: "e1", fields: { open_id: "ou_1", name: "An", active: true } }],
            has_more: false,
          },
        });
      }
      if (url.includes("/im/v1/messages")) {
        const body = JSON.parse(init?.body as string);
        sentCards.push(JSON.parse(body.content));
        return jsonResponse({ code: 0, data: { message_id: `om_${sentCards.length}` } });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    // 1. /tre opens form card with picker_time
    await handleImMessage({ openId: "ou_1", text: "/tre" }, env, { fetchFn: fetchMock, now: NOW });
    expect(JSON.stringify(sentCards[0])).toContain("Tạo đơn Đi trễ");
    expect(JSON.stringify(sentCards[0])).toContain('"tag":"picker_time"');

    // 2. /vesom opens early form card
    await handleImMessage({ openId: "ou_1", text: "/vesom" }, env, { fetchFn: fetchMock, now: NOW });
    expect(JSON.stringify(sentCards[1])).toContain("Tạo đơn Về sớm");

    // 3. "em đi trễ" -> time_unspecified -> pre-filled form with error message
    await handleImMessage({ openId: "ou_1", text: "em đi trễ" }, env, {
      fetchFn: fetchMock,
      now: NOW,
    });
    expect(JSON.stringify(sentCards[2])).toContain("Bạn đến lúc mấy giờ?");

    // 4. "đi trễ 20 phút" (missing reason) -> pre-filled form with "Bạn nhập lý do nhé."
    await handleImMessage({ openId: "ou_1", text: "đi trễ 20 phút" }, env, {
      fetchFn: fetchMock,
      now: NOW,
    });
    expect(JSON.stringify(sentCards[3])).toContain("Bạn nhập lý do nhé.");
    expect(JSON.stringify(sentCards[3])).toContain('"initial_time":"08:50"');

    // 5. "mai em đi trễ 20ph vì kẹt xe" -> confirm card (no leave/warning lines)
    await handleImMessage({ openId: "ou_1", text: "mai em đi trễ 20ph vì kẹt xe" }, env, {
      fetchFn: fetchMock,
      now: NOW,
    });
    const confirmRaw = JSON.stringify(sentCards[4]);
    expect(confirmRaw).toContain("Xác nhận đơn Đi trễ");
    expect(confirmRaw).toContain("28/11/2026");
    expect(confirmRaw).toContain("08:50");
    expect(confirmRaw).toContain("trễ 20 phút");
    expect(confirmRaw).toContain("vì kẹt xe");
    expect(confirmRaw).not.toContain("Phép năm");
    expect(confirmRaw).not.toContain("⚠️");
  });

  it("handles edit -> review -> idempotent submit for late/early without touching Ledger or logging reason", async () => {
    const kv = createMemoryKv();
    const env = makeEnv(kv);
    const { ctx, pending } = makeCtx();
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    await saveDraft(kv, "req_late_1", {
      draftKind: "time",
      openId: "ou_1",
      timeReq: {
        kind: "late",
        date: "2026-11-27",
        time: "08:50",
        minutes: 20,
        reason: "SECRET_REASON_KET_XE",
      },
      source: "rule",
    });

    // Edit opens time form card
    const editRes = await handleCardAction(
      { operatorOpenId: "ou_1", openMessageId: "om_1", action: "edit", requestId: "req_late_1" },
      env,
      ctx,
      { now: NOW },
    );
    expect(JSON.stringify(editRes.card?.data)).toContain('"name":"time_request_form"');
    expect(JSON.stringify(editRes.card?.data)).toContain('"initial_time":"08:50"');

    // Review missing reason -> returns form error
    const badReview = await handleCardAction(
      {
        operatorOpenId: "ou_1",
        openMessageId: "om_1",
        action: "review",
        requestId: "req_late_1",
        formValue: { kind: "late", date: "2026-11-27 +0700", time: "09:15 +0700", reason: "  " },
      },
      env,
      ctx,
      { now: NOW },
    );
    expect(badReview.toast?.type).toBe("error");
    expect(JSON.stringify(badReview.card?.data)).toContain("Bạn nhập lý do nhé.");

    // Review valid form -> synchronously returns confirm card
    const goodReview = await handleCardAction(
      {
        operatorOpenId: "ou_1",
        openMessageId: "om_1",
        action: "review",
        requestId: "req_late_1",
        formValue: {
          kind: "late",
          date: "2026-11-27 +0700",
          time: "09:15 +0700",
          reason: "SECRET_REASON_KET_XE",
        },
      },
      env,
      ctx,
      { now: NOW },
    );
    expect(JSON.stringify(goodReview.card?.data)).toContain("Xác nhận đơn Đi trễ");
    expect(JSON.stringify(goodReview.card?.data)).toContain("trễ 45 phút");

    let createInstanceCalls = 0;
    const approvalBodies: Record<string, unknown>[] = [];
    const createdRequestFieldsList: Record<string, unknown>[] = [];
    let ledgerCalls = 0;
    let updatedCard: Record<string, unknown> | null = null;

    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      if (url.includes("/auth/v3/tenant_access_token/internal")) {
        return jsonResponse({ code: 0, tenant_access_token: "t-1", expire: 7200 });
      }
      if (url.includes("/tbl_emp/records/search")) {
        return jsonResponse({
          code: 0,
          data: {
            items: [{ record_id: "e1", fields: { open_id: "ou_1", name: "An", active: true } }],
            has_more: false,
          },
        });
      }
      if (url.endsWith("/approval/v4/instances")) {
        createInstanceCalls++;
        approvalBodies.push(JSON.parse(init?.body as string));
        return jsonResponse({ code: 0, data: { instance_code: "INST-LATE-1" } });
      }
      if (url.includes("/tbl_req/records/batch_create")) {
        const body = JSON.parse(init?.body as string);
        createdRequestFieldsList.push(body.records[0].fields);
        return jsonResponse({
          code: 0,
          data: { records: [{ record_id: "rec_r1", fields: body.records[0].fields }] },
        });
      }
      if (url.includes("/tbl_led/")) {
        ledgerCalls++;
        return jsonResponse({ code: 0, data: { records: [] } });
      }
      if (url.includes("/im/v1/messages/om_1") && init?.method === "PATCH") {
        updatedCard = JSON.parse(JSON.parse(init.body as string).content);
        return jsonResponse({ code: 0, data: {} });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    try {
      const submitEv = {
        operatorOpenId: "ou_1",
        openMessageId: "om_1",
        action: "submit" as const,
        requestId: "req_late_1",
      };
      const res1 = await handleCardAction(submitEv, env, ctx, { fetchFn: fetchMock, now: NOW });
      const res2 = await handleCardAction(submitEv, env, ctx, { fetchFn: fetchMock, now: NOW });

      expect(res1.toast?.type).toBe("info");
      expect(res2.toast?.content).toContain("đang được gửi");
      expect(pending).toHaveLength(1);

      await Promise.all(pending);

      expect(createInstanceCalls).toBe(1);
      expect(approvalBodies[0]?.approval_code).toBe(CODE_LATE);
      expect(createdRequestFieldsList[0]).toMatchObject({
        type: "late",
        total_days: 0,
        time: "09:15",
        minutes: 45,
        status: "pending",
        approval_instance_code: "INST-LATE-1",
      });
      expect(createdRequestFieldsList[0]?.start_part).toBeUndefined();
      expect(createdRequestFieldsList[0]?.end_part).toBeUndefined();
      expect(ledgerCalls).toBe(0);
      expect(JSON.stringify(updatedCard)).toContain("INST-LATE-1");
      expect(JSON.stringify(updatedCard)).toContain("Đã gửi đơn Đi trễ");

      const allLogs = [...logSpy.mock.calls, ...errSpy.mock.calls].flat().join(" ");
      expect(allLogs).not.toContain("SECRET_REASON_KET_XE");
    } finally {
      logSpy.mockRestore();
      errSpy.mockRestore();
    }
  });

  it("renders /don card for late/early with expected format and cancel button for pending", () => {
    const records: LeaveRequestRecord[] = [
      {
        recordId: "r1",
        requestId: "req-late",
        openId: "ou_1",
        type: "late",
        startDate: "2026-11-27",
        endDate: "2026-11-27",
        totalDays: 0,
        time: "08:50",
        minutes: 20,
        reason: "Kẹt xe",
        status: "pending",
        approvalInstanceCode: "INST-L1",
        source: "rule",
        createdAt: 200,
        updatedAt: 200,
      },
      {
        recordId: "r2",
        requestId: "req-early",
        openId: "ou_1",
        type: "early",
        startDate: "2026-11-26",
        endDate: "2026-11-26",
        totalDays: 0,
        time: "16:00",
        minutes: 90,
        reason: "Đón con",
        status: "approved",
        approvalInstanceCode: "INST-E1",
        source: "rule",
        createdAt: 100,
        updatedAt: 100,
      },
    ];
    const card = buildRequestsCard({ requests: records });
    const raw = JSON.stringify(card);
    expect(raw).toContain("Đi trễ 27/11 – đến 8:50, 20 phút");
    expect(raw).toContain("Về sớm 26/11 – về 16:00, 90 phút");
    expect(raw).toContain('"request_id":"req-late"');
    expect(raw).not.toContain('"request_id":"req-early"');

    // Quick sanity check on standalone builders
    expect(buildTimeFormCard({ requestId: "r", today: "2026-11-27" }).schema).toBe("2.0");
    expect(
      buildTimeConfirmCard({
        requestId: "r",
        req: { kind: "early", date: "2026-11-27", time: "16:00", minutes: 90, reason: "Đón con" },
      }).header.title.content,
    ).toBe("Xác nhận đơn Về sớm");
  });
});

describe("late/early approval event handler", () => {
  it("updates Requests (without Ledger) and sends DM result card for known late request", async () => {
    const env = makeEnv();
    let reqUpdates = 0;
    let ledgerCalls = 0;
    const sentDms: string[] = [];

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
                record_id: "rec_late_1",
                fields: {
                  request_id: "req_late_1",
                  open_id: "ou_1",
                  type: "late",
                  start_date: dateStrToMs("2026-11-27"),
                  end_date: dateStrToMs("2026-11-27"),
                  total_days: 0,
                  time: "08:50",
                  minutes: 20,
                  reason: "Kẹt xe",
                  status: "pending",
                  approval_instance_code: "INST-LATE-KNOWN",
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
      if (url.includes("/tbl_req/records/batch_update")) {
        reqUpdates++;
        return jsonResponse({ code: 0, data: { records: [{ record_id: "rec_late_1", fields: {} }] } });
      }
      if (url.includes("/tbl_led/")) {
        ledgerCalls++;
        return jsonResponse({ code: 0, data: { items: [] } });
      }
      if (url.includes("/im/v1/messages")) {
        const body = JSON.parse(init?.body as string);
        sentDms.push(body.content);
        return jsonResponse({ code: 0, data: { message_id: "om_dm" } });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    await handleApprovalEvent(
      { approvalCode: CODE_LATE, instanceCode: "INST-LATE-KNOWN", status: "APPROVED" },
      env,
      { fetchFn: fetchMock },
    );

    expect(reqUpdates).toBe(1);
    expect(ledgerCalls).toBe(0);
    expect(sentDms).toHaveLength(1);
    expect(sentDms[0]).toContain("Đơn đã được duyệt");
    expect(sentDms[0]).toContain("Đi trễ");
    expect(sentDms[0]).toContain("08:50");
    expect(sentDms[0]).toContain("trễ 20 phút");
  });

  it("records external early Approval instance in Requests (source=form) without Ledger or DM", async () => {
    const env = makeEnv();
    const createdRequests: Record<string, unknown>[] = [];
    let ledgerCalls = 0;
    let dmCalls = 0;

    const extEarlyForm = buildTimeForm({
      kind: "early",
      date: "2026-11-27",
      time: "16:00",
      minutes: 90,
      reason: "PRIVATE_EARLY_REASON",
    });

    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      if (url.includes("/auth/v3/tenant_access_token/internal")) {
        return jsonResponse({ code: 0, tenant_access_token: "t-1", expire: 7200 });
      }
      if (url.includes("/tbl_req/records/search")) {
        return jsonResponse({ code: 0, data: { items: [], has_more: false } });
      }
      if (url.includes("/approval/v4/instances/INST-EXT-EARLY")) {
        return jsonResponse({
          code: 0,
          data: {
            approval_code: CODE_EARLY,
            status: "APPROVED",
            open_id: "ou_ext",
            form: extEarlyForm,
          },
        });
      }
      if (url.includes("/tbl_req/records/batch_create")) {
        const body = JSON.parse(init?.body as string);
        createdRequests.push(body.records[0].fields);
        return jsonResponse({
          code: 0,
          data: { records: [{ record_id: "rec_ext_1", fields: body.records[0].fields }] },
        });
      }
      if (url.includes("/tbl_led/")) {
        ledgerCalls++;
        return jsonResponse({ code: 0, data: { records: [] } });
      }
      if (url.includes("/im/v1/messages")) {
        dmCalls++;
        return jsonResponse({ code: 0, data: { message_id: "om_none" } });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    await handleApprovalEvent(
      { approvalCode: CODE_EARLY, instanceCode: "INST-EXT-EARLY", status: "APPROVED" },
      env,
      { fetchFn: fetchMock },
    );

    expect(createdRequests).toHaveLength(1);
    expect(createdRequests[0]).toMatchObject({
      open_id: "ou_ext",
      type: "early",
      total_days: 0,
      time: "16:00",
      minutes: 90,
      status: "approved",
      source: "form",
      approval_instance_code: "INST-EXT-EARLY",
    });
    expect(createdRequests[0].start_part).toBeUndefined();
    expect(createdRequests[0].end_part).toBeUndefined();
    expect(ledgerCalls).toBe(0);
    expect(dmCalls).toBe(0);
  });
});

describe("migrate-base planner", () => {
  it("plans missing fields/options and is idempotent when already present", () => {
    const reqActions = planTableMigration(
      "Requests",
      "tbl_req",
      [
        {
          field_id: "fld_type",
          field_name: "type",
          type: 3,
          property: { options: [{ id: "opt1", name: "leave" }, { id: "opt2", name: "remote" }] },
        },
      ],
      REQUESTS_DESIRED_FIELDS,
    );
    expect(reqActions).toHaveLength(3);
    expect(reqActions[0]).toMatchObject({
      kind: "add_select_options",
      fieldId: "fld_type",
      addedOptions: ["late", "early"],
    });
    expect(reqActions[1]).toMatchObject({ kind: "create_field", field: { field_name: "time", type: 1 } });
    expect(reqActions[2]).toMatchObject({ kind: "create_field", field: { field_name: "minutes", type: 2 } });

    // Idempotent once migrated
    const reqActionsAfter = planTableMigration(
      "Requests",
      "tbl_req",
      [
        {
          field_id: "fld_type",
          field_name: "type",
          type: 3,
          property: {
            options: [{ name: "leave" }, { name: "remote" }, { name: "late" }, { name: "early" }],
          },
        },
        { field_id: "fld_time", field_name: "time", type: 1 },
        { field_id: "fld_min", field_name: "minutes", type: 2 },
      ],
      REQUESTS_DESIRED_FIELDS,
    );
    expect(reqActionsAfter).toEqual([]);

    const empActions = planTableMigration("Employees", "tbl_emp", [], EMPLOYEES_DESIRED_FIELDS);
    expect(empActions).toEqual([
      {
        kind: "create_field",
        tableName: "Employees",
        tableId: "tbl_emp",
        field: { field_name: "leave_exempt", type: 7 },
      },
    ]);
  });
});
