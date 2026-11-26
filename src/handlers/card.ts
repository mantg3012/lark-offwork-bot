/**
 * Subrequest budget per flow (Cloudflare Free limit = 50 fetch subrequests; target <= ~25):
 * - card `submit`:          0-1 (token) + 1 (employee) + 0-1 (config) + 1 (holidays) + 1-2 (ledger)
 *                           + 1 (createInstance) + 1 (requests.create) + 1 (ledger.createForRequest)
 *                           + 1 (updateCard) = 7-10 fetch subrequests (+ ~5 KV ops).
 * - card `review`:          0-1 (token) + 1 (employee) + 0-1 (config) + 1 (holidays) + 1-2 (ledger)
 *                           + 1 (updateCard) = 4-7 fetch subrequests (+ ~4 KV ops).
 * - card `edit`:            0 fetch subrequests (1 KV get).
 * - card `cancel_draft`:    0 fetch subrequests (1 KV get + 1 KV delete).
 * - card `cancel_request`:  0-1 (token) + 1 (employee) + 1 (requests.listByOpenId) + 1 (cancelInstance)
 *                           + 2 (requests.updateStatus) + 2 (ledger.updateStatusByRequestId)
 *                           + 1 (updateCard) = 8-9 fetch subrequests (+ ~3 KV ops).
 * - message free-text:      0-1 (token) + 1 (employee) + 0-1 (AI) + 0-1 (config) + 1 (holidays)
 *                           + 1-2 (ledger) + 1 (sendCard) = 5-8 fetch subrequests.
 * - approval event (known): 0-1 (token) + 1 (getByInstanceCode) + 2 (requests.updateStatus)
 *                           + 2 (ledger.updateStatusByRequestId) + 1 (sendCard DM) = 6-7 fetch subrequests.
 * - approval event (ext):   0-1 (token) + 1 (getByInstanceCode) + 1 (getInstance) + 1 (holidays)
 *                           + 1 (requests.create) + 1 (ledger.createForRequest) = 5-6 fetch subrequests.
 */

import type { ExecutionContext, KVNamespace } from "@cloudflare/workers-types";
import {
  buildConfirmCard,
  buildFormCard,
  buildRequestsCard,
  type CardActionName,
  type LarkCard,
} from "../cards";
import type { Env } from "../config";
import { parseDate } from "../domain/date";
import type { DayPart, ParsedRequest, RequestType } from "../domain/types";
import { cancelInstance, createInstance } from "../lark/approval";
import { buildForm } from "../lark/approvalForm";
import { createLarkClient, LarkApiError } from "../lark/client";
import { updateCard } from "../lark/im";
import { getCachedTenantAccessToken } from "../lark/token";
import { createEmployeesRepo } from "../repo/employees";
import { DEFAULT_TIMEZONE, todayInTimezone } from "../repo/fields";
import { createLedgerRepo } from "../repo/ledger";
import { createRequestsRepo } from "../repo/requests";
import { extractEventId } from "./message";
import {
  CANCEL_LOCK_TTL_SEC,
  cancelLockKey,
  deleteDraft,
  type DraftRecord,
  evaluateRequest,
  loadDraft,
  saveDraft,
  SUBMIT_LOCK_TTL_SEC,
  submitLockKey,
  subtractDays,
} from "./requestFlow";

export interface CardActionEvent {
  eventId?: string;
  operatorOpenId: string;
  openMessageId: string;
  action: CardActionName;
  requestId: string;
  formValue?: Record<string, string>;
}

export interface CardCallbackResponse {
  toast?: {
    type: "info" | "success" | "warning" | "error";
    content: string;
  };
  card?: {
    type: "raw";
    data: LarkCard;
  };
}

export interface HandleCardDeps {
  fetchFn?: typeof fetch;
  now?: Date;
}

const VALID_ACTIONS = new Set<CardActionName>([
  "submit",
  "edit",
  "review",
  "cancel_draft",
  "cancel_request",
]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseMaybeJsonObject(raw: unknown): Record<string, unknown> | null {
  if (isPlainObject(raw)) return raw;
  if (typeof raw === "string" && raw.trim()) {
    try {
      const parsed: unknown = JSON.parse(raw);
      return isPlainObject(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }
  return null;
}

function normalizeFormValue(raw: unknown): Record<string, string> | undefined {
  const obj = parseMaybeJsonObject(raw);
  if (!obj) return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (typeof v === "string") {
      out[k] = v;
    } else if (typeof v === "number" || typeof v === "boolean") {
      out[k] = String(v);
    }
  }
  return out;
}

export function parseCardActionEvent(payload: Record<string, unknown>): CardActionEvent | null {
  const header = isPlainObject(payload.header) ? payload.header : undefined;
  if (header?.event_type !== "card.action.trigger") {
    return null;
  }

  const event = isPlainObject(payload.event) ? payload.event : undefined;
  if (!event) return null;

  const operator = isPlainObject(event.operator) ? event.operator : undefined;
  const operatorOpenId = typeof operator?.open_id === "string" ? operator.open_id.trim() : "";
  if (!operatorOpenId) return null;

  const context = isPlainObject(event.context) ? event.context : undefined;
  const openMessageId =
    typeof context?.open_message_id === "string"
      ? context.open_message_id.trim()
      : typeof event.open_message_id === "string"
        ? event.open_message_id.trim()
        : "";
  if (!openMessageId) return null;

  const actionObj = isPlainObject(event.action) ? event.action : undefined;
  if (!actionObj) return null;

  const valueObj = parseMaybeJsonObject(actionObj.value);
  const action = typeof valueObj?.action === "string" ? valueObj.action : "";
  const requestId = typeof valueObj?.request_id === "string" ? valueObj.request_id.trim() : "";
  if (!VALID_ACTIONS.has(action as CardActionName) || !requestId) {
    return null;
  }

  const formValue = normalizeFormValue(actionObj.form_value ?? event.form_value);
  const eventId = extractEventId(payload) ?? undefined;

  return {
    eventId,
    operatorOpenId,
    openMessageId,
    action: action as CardActionName,
    requestId,
    ...(formValue ? { formValue } : {}),
  };
}

function extractIsoDate(raw: string | undefined): string | null {
  if (!raw) return null;
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(raw.trim());
  if (!match) return null;
  try {
    parseDate(match[1]);
    return match[1];
  } catch {
    return null;
  }
}

function asDayPart(raw: string | undefined, fallback: DayPart = "full"): DayPart {
  if (raw === "morning" || raw === "afternoon" || raw === "full") return raw;
  return fallback;
}

function asRequestType(raw: string | undefined): RequestType | null {
  if (raw === "leave" || raw === "remote") return raw;
  return null;
}

function parseFormSubmission(
  formValue: Record<string, string> | undefined,
): { ok: true; req: ParsedRequest } | { ok: false; message: string; partial: Partial<ParsedRequest> } {
  const type = asRequestType(formValue?.type) ?? "leave";
  const start = extractIsoDate(formValue?.start_date);
  const end = extractIsoDate(formValue?.end_date) ?? start;
  let startPart = asDayPart(formValue?.start_part, "full");
  let endPart = asDayPart(formValue?.end_part, start && end && start === end ? startPart : "full");
  const reason = formValue?.reason?.trim() || undefined;

  const partial: Partial<ParsedRequest> = {
    type,
    ...(start ? { start } : {}),
    ...(end ? { end } : {}),
    startPart,
    endPart,
    ...(reason ? { reason } : {}),
  };

  if (!start || !end) {
    return { ok: false, message: "Vui lòng chọn đầy đủ ngày bắt đầu và ngày kết thúc.", partial };
  }
  if (start > end) {
    return { ok: false, message: "Ngày bắt đầu không được sau ngày kết thúc.", partial };
  }

  if (start === end) {
    if (startPart !== endPart) {
      if (startPart === "full") {
        startPart = endPart;
      } else if (endPart === "full") {
        endPart = startPart;
      } else {
        return {
          ok: false,
          message: "Đơn 1 ngày không thể chọn sáng và chiều khác nhau. Hãy chọn Cả ngày.",
          partial,
        };
      }
    }
  } else {
    if (startPart === "morning") {
      return {
        ok: false,
        message: "Đơn nhiều ngày không thể bắt đầu chỉ buổi sáng (chọn Cả ngày hoặc Buổi chiều).",
        partial,
      };
    }
    if (endPart === "afternoon") {
      return {
        ok: false,
        message: "Đơn nhiều ngày không thể kết thúc chỉ buổi chiều (chọn Cả ngày hoặc Buổi sáng).",
        partial,
      };
    }
  }

  return {
    ok: true,
    req: {
      type,
      start,
      startPart,
      end,
      endPart,
      ...(reason ? { reason } : {}),
    },
  };
}

async function releaseKvKey(kv: KVNamespace, key: string): Promise<void> {
  if (typeof kv.delete === "function") {
    await kv.delete(key);
  }
}

async function runSubmitWork(
  ev: CardActionEvent,
  draft: DraftRecord,
  env: Env,
  today: string,
  timeZone: string,
  fetchFn: typeof fetch,
): Promise<void> {
  const lockKey = submitLockKey(ev.requestId);
  const token = await getCachedTenantAccessToken(env, fetchFn);
  const client = createLarkClient(env.LARK_DOMAIN, token, fetchFn);

  const employeesRepo = createEmployeesRepo(client, env.BASE_APP_TOKEN, env.TABLE_EMPLOYEES, timeZone);
  const employee = await employeesRepo.getByOpenId(ev.operatorOpenId);
  if (!employee || !employee.active) {
    await releaseKvKey(env.KV, lockKey);
    await updateCard(
      client,
      ev.openMessageId,
      buildConfirmCard({
        requestId: ev.requestId,
        req: draft.req,
        state: "error",
        errorMessage: "Tài khoản của bạn chưa được kích hoạt cho bot.",
      }),
    );
    return;
  }

  // Re-validate policy before creating Approval instance (data may have changed since draft).
  const evaluated = await evaluateRequest(
    client,
    env,
    employee,
    ev.requestId,
    draft.req,
    today,
    timeZone,
  );
  if (!evaluated.ok) {
    await releaseKvKey(env.KV, lockKey);
    await updateCard(client, ev.openMessageId, evaluated.card);
    return;
  }

  const approvalCode =
    draft.req.type === "remote" ? env.APPROVAL_CODE_REMOTE : env.APPROVAL_CODE_LEAVE;
  const form = buildForm(draft.req, evaluated.totalDays);

  let instanceCode: string;
  try {
    instanceCode = await createInstance(client, approvalCode, ev.operatorOpenId, form);
  } catch (err) {
    await releaseKvKey(env.KV, lockKey);
    const errorMessage =
      err instanceof LarkApiError
        ? `Không tạo được đơn Approval (mã ${err.code}).`
        : "Không tạo được đơn Approval, vui lòng thử lại.";
    console.error(
      JSON.stringify({
        action: "create_instance_failed",
        requestId: ev.requestId,
        type: draft.req.type,
        error: err instanceof Error ? err.message : String(err),
      }),
    );
    await updateCard(
      client,
      ev.openMessageId,
      buildConfirmCard({
        requestId: ev.requestId,
        req: draft.req,
        totalDays: evaluated.totalDays,
        summary: evaluated.summary,
        state: "error",
        errorMessage,
      }),
    );
    return;
  }

  const requestsRepo = createRequestsRepo(client, env.BASE_APP_TOKEN, env.TABLE_REQUESTS, timeZone);
  const ledgerRepo = createLedgerRepo(client, env.BASE_APP_TOKEN, env.TABLE_LEDGER, timeZone);

  await requestsRepo.create({
    requestId: ev.requestId,
    openId: ev.operatorOpenId,
    type: draft.req.type,
    startDate: draft.req.start,
    endDate: draft.req.end,
    startPart: draft.req.startPart,
    endPart: draft.req.endPart,
    totalDays: evaluated.totalDays,
    reason: draft.req.reason ?? "",
    status: "pending",
    approvalInstanceCode: instanceCode,
    source: draft.source,
  });

  await ledgerRepo.createForRequest({
    requestId: ev.requestId,
    openId: ev.operatorOpenId,
    type: draft.req.type,
    status: "pending",
    entries: evaluated.days,
  });

  await deleteDraft(env.KV, ev.requestId);

  await updateCard(
    client,
    ev.openMessageId,
    buildConfirmCard({
      requestId: ev.requestId,
      req: draft.req,
      totalDays: evaluated.totalDays,
      summary: evaluated.summary,
      state: "submitted",
      instanceCode,
    }),
  );
}

async function runReviewWork(
  ev: CardActionEvent,
  req: ParsedRequest,
  env: Env,
  today: string,
  timeZone: string,
  fetchFn: typeof fetch,
): Promise<void> {
  const token = await getCachedTenantAccessToken(env, fetchFn);
  const client = createLarkClient(env.LARK_DOMAIN, token, fetchFn);

  const employeesRepo = createEmployeesRepo(client, env.BASE_APP_TOKEN, env.TABLE_EMPLOYEES, timeZone);
  const employee = await employeesRepo.getByOpenId(ev.operatorOpenId);
  if (!employee || !employee.active) {
    await updateCard(
      client,
      ev.openMessageId,
      buildFormCard({
        requestId: ev.requestId,
        today,
        initial: req,
        errorMessage: "Tài khoản của bạn chưa được kích hoạt cho bot.",
      }),
    );
    return;
  }

  const evaluated = await evaluateRequest(client, env, employee, ev.requestId, req, today, timeZone);
  await updateCard(client, ev.openMessageId, evaluated.card);
}

async function runCancelRequestWork(
  ev: CardActionEvent,
  env: Env,
  today: string,
  timeZone: string,
  fetchFn: typeof fetch,
): Promise<void> {
  const lockKey = cancelLockKey(ev.requestId);
  const token = await getCachedTenantAccessToken(env, fetchFn);
  const client = createLarkClient(env.LARK_DOMAIN, token, fetchFn);

  const employeesRepo = createEmployeesRepo(client, env.BASE_APP_TOKEN, env.TABLE_EMPLOYEES, timeZone);
  const employee = await employeesRepo.getByOpenId(ev.operatorOpenId);
  if (!employee || !employee.active) {
    await releaseKvKey(env.KV, lockKey);
    return;
  }

  const requestsRepo = createRequestsRepo(client, env.BASE_APP_TOKEN, env.TABLE_REQUESTS, timeZone);
  const allUserRequests = await requestsRepo.listByOpenId(ev.operatorOpenId);
  const target = allUserRequests.find((r) => r.requestId === ev.requestId);

  // Only allow canceling own pending requests.
  if (!target || target.openId !== ev.operatorOpenId || target.status !== "pending") {
    await releaseKvKey(env.KV, lockKey);
    return;
  }

  const approvalCode =
    target.type === "remote" ? env.APPROVAL_CODE_REMOTE : env.APPROVAL_CODE_LEAVE;

  try {
    await cancelInstance(client, approvalCode, target.approvalInstanceCode, ev.operatorOpenId);
  } catch (err) {
    await releaseKvKey(env.KV, lockKey);
    console.error(
      JSON.stringify({
        action: "cancel_instance_failed",
        requestId: ev.requestId,
        error: err instanceof Error ? err.message : String(err),
      }),
    );
    return;
  }

  const ledgerRepo = createLedgerRepo(client, env.BASE_APP_TOKEN, env.TABLE_LEDGER, timeZone);
  await requestsRepo.updateStatus(target.requestId, "canceled");
  await ledgerRepo.updateStatusByRequestId(target.requestId, "canceled");

  const fromDate = subtractDays(today, 30);
  const refreshed = allUserRequests
    .map((r) => (r.requestId === target.requestId ? { ...r, status: "canceled" as const } : r))
    .filter((r) => r.endDate >= fromDate)
    .sort((a, b) => {
      if (b.startDate !== a.startDate) return b.startDate.localeCompare(a.startDate);
      return b.createdAt - a.createdAt;
    });

  await updateCard(client, ev.openMessageId, buildRequestsCard({ requests: refreshed }));
}

export async function handleCardAction(
  ev: CardActionEvent,
  env: Env,
  ctx: ExecutionContext,
  deps: HandleCardDeps = {},
): Promise<CardCallbackResponse> {
  const fetchFn = deps.fetchFn ?? fetch;
  const timeZone = env.TIMEZONE || DEFAULT_TIMEZONE;
  const today = todayInTimezone(deps.now ?? new Date(), timeZone);

  if (ev.action === "cancel_request") {
    const lockKey = cancelLockKey(ev.requestId);
    const locked = await env.KV.get(lockKey);
    if (locked !== null) {
      return {
        toast: { type: "info", content: "Đơn này đang được hủy." },
      };
    }
    await env.KV.put(lockKey, "1", { expirationTtl: CANCEL_LOCK_TTL_SEC });
    ctx.waitUntil(
      runCancelRequestWork(ev, env, today, timeZone, fetchFn).catch(async (err) => {
        await releaseKvKey(env.KV, lockKey);
        console.error(
          JSON.stringify({
            action: "cancel_request_error",
            requestId: ev.requestId,
            error: err instanceof Error ? err.message : String(err),
          }),
        );
      }),
    );
    return {
      toast: { type: "info", content: "Đang xử lý hủy đơn..." },
    };
  }

  const draft = await loadDraft(env.KV, ev.requestId);
  if (!draft) {
    return {
      toast: { type: "warning", content: "Nháp đã hết hạn hoặc đã được xử lý." },
    };
  }
  if (draft.openId !== ev.operatorOpenId) {
    return {
      toast: { type: "error", content: "Chỉ người tạo đơn mới có thể thao tác." },
    };
  }

  if (ev.action === "cancel_draft") {
    await deleteDraft(env.KV, ev.requestId);
    return {
      toast: { type: "info", content: "Đã hủy nháp." },
      card: {
        type: "raw",
        data: buildConfirmCard({
          requestId: ev.requestId,
          req: draft.req,
          state: "canceled",
        }),
      },
    };
  }

  if (ev.action === "edit") {
    return {
      toast: { type: "info", content: "Chỉnh sửa thông tin đơn." },
      card: {
        type: "raw",
        data: buildFormCard({
          requestId: ev.requestId,
          today,
          initial: draft.req,
        }),
      },
    };
  }

  if (ev.action === "review") {
    const parsedForm = parseFormSubmission(ev.formValue);
    if (!parsedForm.ok) {
      return {
        toast: { type: "error", content: parsedForm.message },
        card: {
          type: "raw",
          data: buildFormCard({
            requestId: ev.requestId,
            today,
            initial: parsedForm.partial,
            errorMessage: parsedForm.message,
          }),
        },
      };
    }

    await saveDraft(env.KV, ev.requestId, {
      openId: ev.operatorOpenId,
      req: parsedForm.req,
      source: "form",
    });

    ctx.waitUntil(
      runReviewWork(ev, parsedForm.req, env, today, timeZone, fetchFn).catch((err) => {
        console.error(
          JSON.stringify({
            action: "review_card_error",
            requestId: ev.requestId,
            error: err instanceof Error ? err.message : String(err),
          }),
        );
      }),
    );

    return {
      toast: { type: "info", content: "Đang kiểm tra thông tin đơn..." },
    };
  }

  // ev.action === "submit"
  const lockKey = submitLockKey(ev.requestId);
  const existingLock = await env.KV.get(lockKey);
  if (existingLock !== null) {
    return {
      toast: { type: "info", content: "Đơn này đang được gửi hoặc đã gửi rồi." },
    };
  }
  await env.KV.put(lockKey, "1", { expirationTtl: SUBMIT_LOCK_TTL_SEC });

  ctx.waitUntil(
    runSubmitWork(ev, draft, env, today, timeZone, fetchFn).catch(async (err) => {
      await releaseKvKey(env.KV, lockKey);
      console.error(
        JSON.stringify({
          action: "submit_card_error",
          requestId: ev.requestId,
          error: err instanceof Error ? err.message : String(err),
        }),
      );
    }),
  );

  return {
    toast: { type: "info", content: "Đang gửi đơn lên Lark Approval..." },
    card: {
      type: "raw",
      data: buildConfirmCard({
        requestId: ev.requestId,
        req: draft.req,
        state: "submitting",
      }),
    },
  };
}
