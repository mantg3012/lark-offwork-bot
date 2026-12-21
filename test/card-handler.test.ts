import { describe, expect, it, vi } from "vitest";
import type { Env } from "../src/config";
import { handleCardAction, parseCardActionEvent } from "../src/handlers/card";
import { saveDraft, submitLockKey } from "../src/handlers/requestFlow";
import { dateStrToMs } from "../src/repo/fields";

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
    APPROVAL_CODE_REMOTE: "72FA0E8B-4446-4E4B-8D05-66F151CE604C",
    APPROVAL_CODE_LEAVE: "72A5FBFF-7F4C-4233-A0E5-E421E1E6276D",
    APPROVAL_CODE_LATE: "B7D5CDAA-2BA8-4885-925D-F0AE035CE922",
    APPROVAL_CODE_EARLY: "715C9766-AAFE-499A-9182-A415ECA818D9",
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

const NOW = new Date("2026-11-26T02:00:00Z");

describe("parseCardActionEvent", () => {
  it("parses schema 2.0 card.action.trigger payload including form_value", () => {
    const parsed = parseCardActionEvent({
      schema: "2.0",
      header: { event_id: "evt_c1", event_type: "card.action.trigger" },
      event: {
        operator: { open_id: "ou_1" },
        context: { open_message_id: "om_123" },
        action: {
          value: { action: "review", request_id: "req_1" },
          form_value: {
            type: "remote",
            start_date: "2026-11-27 +0700",
            end_date: "2026-11-27 +0700",
            start_part: "morning",
            end_part: "morning",
            reason: "WFH",
          },
        },
      },
    });

    expect(parsed).toEqual({
      eventId: "evt_c1",
      operatorOpenId: "ou_1",
      openMessageId: "om_123",
      action: "review",
      requestId: "req_1",
      formValue: {
        type: "remote",
        start_date: "2026-11-27 +0700",
        end_date: "2026-11-27 +0700",
        start_part: "morning",
        end_part: "morning",
        reason: "WFH",
      },
    });
  });
});

describe("handleCardAction", () => {
  it("enforces idempotency on submit (clicking twice creates only 1 Approval instance) and stays <= 25 subrequests", async () => {
    const kv = createMemoryKv();
    const env = makeEnv(kv);
    const { ctx, pending } = makeCtx();

    await saveDraft(kv, "req_idem", {
      openId: "ou_1",
      req: {
        type: "remote",
        start: "2026-11-27",
        startPart: "full",
        end: "2026-11-27",
        endPart: "full",
        reason: "Làm ở nhà",
      },
      source: "rule",
    });

    let createInstanceCalls = 0;
    let createReqCalls = 0;
    let createLedgerCalls = 0;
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
            items: [
              {
                record_id: "e1",
                fields: {
                  open_id: "ou_1",
                  name: "User 1",
                  probation_pass_date: dateStrToMs("2025-01-01"),
                  active: true,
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
      if (url.includes("/tbl_hol/records/search")) {
        return jsonResponse({ code: 0, data: { items: [], has_more: false } });
      }
      if (url.includes("/tbl_led/records/search")) {
        return jsonResponse({ code: 0, data: { items: [], has_more: false } });
      }
      if (url.endsWith("/approval/v4/instances")) {
        createInstanceCalls++;
        return jsonResponse({ code: 0, data: { instance_code: "INST-IDEM-1" } });
      }
      if (url.includes("/tbl_req/records/batch_create")) {
        createReqCalls++;
        const body = JSON.parse(init?.body as string);
        return jsonResponse({
          code: 0,
          data: { records: [{ record_id: "rec_r1", fields: body.records[0].fields }] },
        });
      }
      if (url.includes("/tbl_led/records/batch_create")) {
        createLedgerCalls++;
        const body = JSON.parse(init?.body as string);
        return jsonResponse({
          code: 0,
          data: {
            records: body.records.map((r: { fields: Record<string, unknown> }, i: number) => ({
              record_id: `rec_l${i}`,
              fields: r.fields,
            })),
          },
        });
      }
      if (url.includes("/im/v1/messages/om_1") && init?.method === "PATCH") {
        const body = JSON.parse(init.body as string);
        updatedCard = JSON.parse(body.content);
        return jsonResponse({ code: 0, data: {} });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const ev = {
      operatorOpenId: "ou_1",
      openMessageId: "om_1",
      action: "submit" as const,
      requestId: "req_idem",
    };

    const res1 = await handleCardAction(ev, env, ctx, { fetchFn: fetchMock, now: NOW });
    const res2 = await handleCardAction(ev, env, ctx, { fetchFn: fetchMock, now: NOW });

    expect(res1.toast?.type).toBe("info");
    expect(res1.card?.type).toBe("raw");
    expect(res2.toast?.content).toContain("đang được gửi");
    expect(pending).toHaveLength(1);

    await Promise.all(pending);

    expect(createInstanceCalls).toBe(1);
    expect(createReqCalls).toBe(1);
    expect(createLedgerCalls).toBe(1);
    expect(JSON.stringify(updatedCard)).toContain("INST-IDEM-1");
    expect(JSON.stringify(updatedCard)).toContain("Đã gửi đơn");
    expect(fetchMock.mock.calls.length).toBeLessThanOrEqual(25);
  });

  it("re-checks policy on submit and shows error card without creating instance if zero working days", async () => {
    const kv = createMemoryKv();
    const env = makeEnv(kv);
    const { ctx, pending } = makeCtx();

    await saveDraft(kv, "req_changed", {
      openId: "ou_1",
      req: {
        type: "remote",
        start: "2026-11-27",
        startPart: "full",
        end: "2026-11-27",
        endPart: "full",
      },
      source: "rule",
    });

    let createInstanceCalls = 0;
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
            items: [{ record_id: "e1", fields: { open_id: "ou_1", name: "U", active: true } }],
            has_more: false,
          },
        });
      }
      if (url.includes("/tbl_cfg/records/search") || url.includes("/tbl_led/records/search")) {
        return jsonResponse({ code: 0, data: { items: [], has_more: false } });
      }
      if (url.includes("/tbl_hol/records/search")) {
        return jsonResponse({
          code: 0,
          data: {
            items: [{ record_id: "h1", fields: { date: dateStrToMs("2026-11-27"), year: 2026 } }],
            has_more: false,
          },
        });
      }
      if (url.endsWith("/approval/v4/instances")) {
        createInstanceCalls++;
        return jsonResponse({ code: 0, data: { instance_code: "SHOULD-NOT" } });
      }
      if (url.includes("/im/v1/messages/om_2") && init?.method === "PATCH") {
        updatedCard = JSON.parse(JSON.parse(init.body as string).content);
        return jsonResponse({ code: 0, data: {} });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    await handleCardAction(
      { operatorOpenId: "ou_1", openMessageId: "om_2", action: "submit", requestId: "req_changed" },
      env,
      ctx,
      { fetchFn: fetchMock, now: NOW },
    );
    await Promise.all(pending);

    expect(createInstanceCalls).toBe(0);
    expect(kv.store.has(submitLockKey("req_changed"))).toBe(false);
    expect(JSON.stringify(updatedCard)).toContain("Không thể tạo đơn");
    expect(JSON.stringify(updatedCard)).toContain("không có ngày làm việc");
  });

  it("allows submitting remote request exceeding monthly cap with warning and creates Approval + Requests + Ledger", async () => {
    const kv = createMemoryKv();
    const env = makeEnv(kv);
    const { ctx, pending } = makeCtx();

    await saveDraft(kv, "req_remote_over", {
      openId: "ou_1",
      req: {
        type: "remote",
        start: "2026-11-27",
        startPart: "full",
        end: "2026-11-27",
        endPart: "full",
        reason: "Ở nhà",
      },
      source: "rule",
    });

    let createInstanceCalls = 0;
    let createReqCalls = 0;
    let createLedgerCalls = 0;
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
            items: [{ record_id: "e1", fields: { open_id: "ou_1", name: "U", active: true } }],
            has_more: false,
          },
        });
      }
      if (url.includes("/tbl_cfg/records/search") || url.includes("/tbl_hol/records/search")) {
        return jsonResponse({ code: 0, data: { items: [], has_more: false } });
      }
      if (url.includes("/tbl_led/records/search")) {
        return jsonResponse({
          code: 0,
          data: {
            items: [1, 2, 3, 4, 5].map((d) => ({
              record_id: `l${d}`,
              fields: {
                request_id: `old_${d}`,
                open_id: "ou_1",
                type: "remote",
                date: dateStrToMs(`2026-11-0${d}`),
                amount: 1,
                year: 2026,
                month: 11,
                status: "approved",
              },
            })),
            has_more: false,
          },
        });
      }
      if (url.endsWith("/approval/v4/instances")) {
        createInstanceCalls++;
        return jsonResponse({ code: 0, data: { instance_code: "INST-REMOTE-OVER-1" } });
      }
      if (url.includes("/tbl_req/records/batch_create")) {
        createReqCalls++;
        const body = JSON.parse(init?.body as string);
        return jsonResponse({
          code: 0,
          data: { records: [{ record_id: "rec_r1", fields: body.records[0].fields }] },
        });
      }
      if (url.includes("/tbl_led/records/batch_create")) {
        createLedgerCalls++;
        const body = JSON.parse(init?.body as string);
        return jsonResponse({
          code: 0,
          data: {
            records: body.records.map((r: { fields: Record<string, unknown> }, i: number) => ({
              record_id: `rec_l${i}`,
              fields: r.fields,
            })),
          },
        });
      }
      if (url.includes("/im/v1/messages/om_rem_over") && init?.method === "PATCH") {
        updatedCard = JSON.parse(JSON.parse(init.body as string).content);
        return jsonResponse({ code: 0, data: {} });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const res = await handleCardAction(
      { operatorOpenId: "ou_1", openMessageId: "om_rem_over", action: "submit", requestId: "req_remote_over" },
      env,
      ctx,
      { fetchFn: fetchMock, now: NOW },
    );

    expect(res.toast?.type).toBe("info");
    await Promise.all(pending);

    expect(createInstanceCalls).toBe(1);
    expect(createReqCalls).toBe(1);
    expect(createLedgerCalls).toBe(1);
    const raw = JSON.stringify(updatedCard);
    expect(raw).toContain("INST-REMOTE-OVER-1");
    expect(raw).toContain("Đã gửi đơn");
    expect(raw).toContain(
      "⚠️ Vượt giới hạn remote 5 ngày/tháng 11/2026 (đã duyệt 5, xin thêm 1). Bạn vẫn gửi đơn được, quản lý sẽ xem xét.",
    );
  });

  it("allows submitting leave request exceeding accrued leave with warning and creates Approval + Requests + Ledger", async () => {
    const kv = createMemoryKv();
    const env = makeEnv(kv);
    const { ctx, pending } = makeCtx();

    await saveDraft(kv, "req_leave_over", {
      openId: "ou_1",
      req: {
        type: "leave",
        start: "2026-11-27",
        startPart: "full",
        end: "2026-11-27",
        endPart: "full",
        reason: "Việc gia đình",
      },
      source: "rule",
    });

    let createInstanceCalls = 0;
    let createReqCalls = 0;
    let createLedgerCalls = 0;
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
            items: [
              {
                record_id: "e1",
                fields: {
                  open_id: "ou_1",
                  name: "User 1",
                  probation_pass_date: null,
                  active: true,
                },
              },
            ],
            has_more: false,
          },
        });
      }
      if (
        url.includes("/tbl_cfg/records/search") ||
        url.includes("/tbl_hol/records/search") ||
        url.includes("/tbl_led/records/search")
      ) {
        return jsonResponse({ code: 0, data: { items: [], has_more: false } });
      }
      if (url.endsWith("/approval/v4/instances")) {
        createInstanceCalls++;
        return jsonResponse({ code: 0, data: { instance_code: "INST-OVER-1" } });
      }
      if (url.includes("/tbl_req/records/batch_create")) {
        createReqCalls++;
        const body = JSON.parse(init?.body as string);
        return jsonResponse({
          code: 0,
          data: { records: [{ record_id: "rec_r1", fields: body.records[0].fields }] },
        });
      }
      if (url.includes("/tbl_led/records/batch_create")) {
        createLedgerCalls++;
        const body = JSON.parse(init?.body as string);
        return jsonResponse({
          code: 0,
          data: {
            records: body.records.map((r: { fields: Record<string, unknown> }, i: number) => ({
              record_id: `rec_l${i}`,
              fields: r.fields,
            })),
          },
        });
      }
      if (url.includes("/im/v1/messages/om_over") && init?.method === "PATCH") {
        updatedCard = JSON.parse(JSON.parse(init.body as string).content);
        return jsonResponse({ code: 0, data: {} });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const res = await handleCardAction(
      { operatorOpenId: "ou_1", openMessageId: "om_over", action: "submit", requestId: "req_leave_over" },
      env,
      ctx,
      { fetchFn: fetchMock, now: NOW },
    );

    expect(res.toast?.type).toBe("info");
    await Promise.all(pending);

    expect(createInstanceCalls).toBe(1);
    expect(createReqCalls).toBe(1);
    expect(createLedgerCalls).toBe(1);
    const raw = JSON.stringify(updatedCard);
    expect(raw).toContain("INST-OVER-1");
    expect(raw).toContain("Đã gửi đơn");
    expect(raw).toContain("Phép năm 2026: 0 ngày");
    expect(raw).toContain("Phép sau khi trừ:** -1 ngày");
    expect(raw).toContain(
      "⚠️ Vượt số phép 1 ngày (tính đến 27/11/2026). Bạn vẫn gửi đơn được, HR sẽ xem xét.",
    );
  });

  it("releases lock, does not write to Base, and keeps buttons enabled when createInstance fails", async () => {
    const kv = createMemoryKv();
    const env = makeEnv(kv);
    const { ctx, pending } = makeCtx();
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    await saveDraft(kv, "req_fail", {
      openId: "ou_1",
      req: {
        type: "leave",
        start: "2026-11-27",
        startPart: "full",
        end: "2026-11-27",
        endPart: "full",
      },
      source: "rule",
    });

    let baseWrites = 0;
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
            items: [
              {
                record_id: "e1",
                fields: {
                  open_id: "ou_1",
                  name: "U",
                  probation_pass_date: dateStrToMs("2025-01-01"),
                  active: true,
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
        return jsonResponse({ code: 60001, msg: "invalid widget" }, 400);
      }
      if (url.includes("batch_create")) {
        baseWrites++;
        return jsonResponse({ code: 0, data: { records: [] } });
      }
      if (url.includes("/im/v1/messages/om_3") && init?.method === "PATCH") {
        updatedCard = JSON.parse(JSON.parse(init.body as string).content);
        return jsonResponse({ code: 0, data: {} });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    try {
      await handleCardAction(
        { operatorOpenId: "ou_1", openMessageId: "om_3", action: "submit", requestId: "req_fail" },
        env,
        ctx,
        { fetchFn: fetchMock, now: NOW },
      );
      await Promise.all(pending);

      expect(baseWrites).toBe(0);
      expect(kv.store.has(submitLockKey("req_fail"))).toBe(false);
      expect(JSON.stringify(updatedCard)).toContain("Không tạo được đơn Approval");
      // Buttons remain enabled so user can retry
      expect(JSON.stringify(updatedCard)).not.toContain('"disabled":true');
    } finally {
      errSpy.mockRestore();
    }
  });

  it("rejects clicks from another user and supports edit, review, and cancel_draft for the owner", async () => {
    const kv = createMemoryKv();
    const env = makeEnv(kv);
    const { ctx, pending } = makeCtx();

    await saveDraft(kv, "req_own", {
      openId: "ou_owner",
      req: {
        type: "leave",
        start: "2026-11-27",
        startPart: "full",
        end: "2026-11-27",
        endPart: "full",
        reason: "Nghỉ",
      },
      source: "rule",
    });

    // Non-owner blocked for submit, edit, cancel_draft
    for (const action of ["submit", "edit", "cancel_draft"] as const) {
      const res = await handleCardAction(
        { operatorOpenId: "ou_stranger", openMessageId: "om_x", action, requestId: "req_own" },
        env,
        ctx,
        { now: NOW },
      );
      expect(res.toast?.type).toBe("error");
      expect(res.card).toBeUndefined();
      expect(pending).toHaveLength(0);
    }

    // Owner clicks edit -> pre-filled form card immediately
    const editRes = await handleCardAction(
      { operatorOpenId: "ou_owner", openMessageId: "om_x", action: "edit", requestId: "req_own" },
      env,
      ctx,
      { now: NOW },
    );
    expect(editRes.card?.type).toBe("raw");
    expect(JSON.stringify(editRes.card?.data)).toContain('"tag":"form"');
    expect(JSON.stringify(editRes.card?.data)).toContain("2026-11-27");

    // Owner submits invalid date range in review -> immediate form error
    const badReview = await handleCardAction(
      {
        operatorOpenId: "ou_owner",
        openMessageId: "om_x",
        action: "review",
        requestId: "req_own",
        formValue: {
          type: "remote",
          start_date: "2026-11-28 +0700",
          end_date: "2026-11-27 +0700",
          start_part: "full",
          end_part: "full",
        },
      },
      env,
      ctx,
      { now: NOW },
    );
    expect(badReview.toast?.type).toBe("error");
    expect(badReview.card?.type).toBe("raw");

    // Owner submits valid form in review -> saves updated draft & updates card asynchronously
    let reviewUpdatedCard: Record<string, unknown> | null = null;
    const reviewFetch = vi.fn<typeof fetch>(async (input, init) => {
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
                record_id: "e1",
                fields: {
                  open_id: "ou_owner",
                  name: "Owner",
                  probation_pass_date: dateStrToMs("2025-01-01"),
                  active: true,
                },
              },
            ],
            has_more: false,
          },
        });
      }
      if (
        url.includes("/tbl_cfg/records/search") ||
        url.includes("/tbl_hol/records/search") ||
        url.includes("/tbl_led/records/search")
      ) {
        return jsonResponse({ code: 0, data: { items: [], has_more: false } });
      }
      if (url.includes("/im/v1/messages/om_x") && init?.method === "PATCH") {
        reviewUpdatedCard = JSON.parse(JSON.parse(init.body as string).content);
        return jsonResponse({ code: 0, data: {} });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const goodReview = await handleCardAction(
      {
        operatorOpenId: "ou_owner",
        openMessageId: "om_x",
        action: "review",
        requestId: "req_own",
        formValue: {
          type: "remote",
          start_date: "2026-11-27 +0700",
          end_date: "2026-11-27 +0700",
          start_part: "afternoon",
          end_part: "afternoon",
          reason: "WFH chiều",
        },
      },
      env,
      ctx,
      { fetchFn: reviewFetch, now: NOW },
    );
    expect(goodReview.toast?.type).toBe("info");
    await Promise.all(pending);
    expect(JSON.stringify(reviewUpdatedCard)).toContain("Xác nhận đơn Remote");
    expect(JSON.stringify(reviewUpdatedCard)).toContain("0.5 ngày");
    expect(reviewFetch.mock.calls.length).toBeLessThanOrEqual(25);

    // Owner clicks cancel_draft -> canceled card with disabled buttons & draft removed
    const cancelRes = await handleCardAction(
      { operatorOpenId: "ou_owner", openMessageId: "om_x", action: "cancel_draft", requestId: "req_own" },
      env,
      ctx,
      { now: NOW },
    );
    expect(cancelRes.card?.type).toBe("raw");
    expect(JSON.stringify(cancelRes.card?.data)).toContain("Đã hủy nháp");
    expect(JSON.stringify(cancelRes.card?.data)).toContain('"disabled":true');
    expect(kv.store.has("draft:req_own")).toBe(false);
  });

  it("allows cancel_request only for own pending requests and blocks approved or other users' requests", async () => {
    const kv = createMemoryKv();
    const env = makeEnv(kv);

    const reqRecords = [
      {
        record_id: "rr_1",
        fields: {
          request_id: "req_p",
          open_id: "ou_1",
          type: "remote",
          start_date: dateStrToMs("2026-11-27"),
          end_date: dateStrToMs("2026-11-27"),
          start_part: "full",
          end_part: "full",
          total_days: 1,
          reason: "WFH",
          status: "pending",
          approval_instance_code: "INST-P",
          source: "rule",
          created_at: 200,
          updated_at: 200,
        },
      },
      {
        record_id: "rr_2",
        fields: {
          request_id: "req_a",
          open_id: "ou_1",
          type: "leave",
          start_date: dateStrToMs("2026-11-25"),
          end_date: dateStrToMs("2026-11-25"),
          start_part: "full",
          end_part: "full",
          total_days: 1,
          reason: "",
          status: "approved",
          approval_instance_code: "INST-A",
          source: "rule",
          created_at: 100,
          updated_at: 100,
        },
      },
    ];

    let cancelApiCalls = 0;
    const statusUpdates: string[] = [];

    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      if (url.includes("/auth/v3/tenant_access_token/internal")) {
        return jsonResponse({ code: 0, tenant_access_token: "t-1", expire: 7200 });
      }
      if (url.includes("/tbl_emp/records/search")) {
        const body = JSON.parse(init?.body as string);
        const oid = body.filter.conditions[0].value[0];
        return jsonResponse({
          code: 0,
          data: {
            items: [{ record_id: `e_${oid}`, fields: { open_id: oid, name: oid, active: true } }],
            has_more: false,
          },
        });
      }
      if (url.includes("/tbl_req/records/search")) {
        const body = JSON.parse(init?.body as string);
        const cond = body.filter.conditions[0];
        if (cond.field_name === "open_id") {
          const items = reqRecords.filter((r) => r.fields.open_id === cond.value[0]);
          return jsonResponse({ code: 0, data: { items, has_more: false } });
        }
        const items = reqRecords.filter((r) => r.fields.request_id === cond.value[0]);
        return jsonResponse({ code: 0, data: { items, has_more: false } });
      }
      if (url.includes("/tbl_led/records/search")) {
        return jsonResponse({
          code: 0,
          data: {
            items: [{ record_id: "rl_1", fields: { request_id: "req_p", status: "pending" } }],
            has_more: false,
          },
        });
      }
      if (url.includes("/approval/v4/instances/cancel")) {
        cancelApiCalls++;
        return jsonResponse({ code: 0, data: {} });
      }
      if (url.includes("/batch_update")) {
        const body = JSON.parse(init?.body as string);
        statusUpdates.push(`${url}:${body.records[0].fields.status}`);
        return jsonResponse({
          code: 0,
          data: { records: [{ record_id: body.records[0].record_id, fields: reqRecords[0].fields }] },
        });
      }
      if (url.includes("/im/v1/messages/") && init?.method === "PATCH") {
        return jsonResponse({ code: 0, data: {} });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    // 1. Another user tries to cancel ou_1's pending request -> ignored
    const c1 = makeCtx();
    await handleCardAction(
      { operatorOpenId: "ou_other", openMessageId: "om_don", action: "cancel_request", requestId: "req_p" },
      env,
      c1.ctx,
      { fetchFn: fetchMock, now: NOW },
    );
    await Promise.all(c1.pending);
    expect(cancelApiCalls).toBe(0);
    expect(statusUpdates).toHaveLength(0);

    // 2. Owner tries to cancel already-approved request -> ignored
    const c2 = makeCtx();
    await handleCardAction(
      { operatorOpenId: "ou_1", openMessageId: "om_don", action: "cancel_request", requestId: "req_a" },
      env,
      c2.ctx,
      { fetchFn: fetchMock, now: NOW },
    );
    await Promise.all(c2.pending);
    expect(cancelApiCalls).toBe(0);
    expect(statusUpdates).toHaveLength(0);

    // 3. Owner cancels own pending request -> calls cancelInstance + updates Requests & Ledger
    const c3 = makeCtx();
    const callsBefore = fetchMock.mock.calls.length;
    await handleCardAction(
      { operatorOpenId: "ou_1", openMessageId: "om_don", action: "cancel_request", requestId: "req_p" },
      env,
      c3.ctx,
      { fetchFn: fetchMock, now: NOW },
    );
    await Promise.all(c3.pending);
    expect(cancelApiCalls).toBe(1);
    expect(statusUpdates).toHaveLength(2);
    expect(statusUpdates.every((s) => s.endsWith(":canceled"))).toBe(true);
    expect(fetchMock.mock.calls.length - callsBefore).toBeLessThanOrEqual(25);
  });
});
