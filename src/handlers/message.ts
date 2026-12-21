/**
 * Fetch subrequest budget per message flow (Cloudflare Free limit = 50; target <= ~20):
 * - /help, /nghi, /remote, /tre, /vesom: 0-1 (token) + 0-1 (emp) + 1 (send) = 1-3 fetch (0-1 Base)
 * - /phep:                               0-1 (token) + 0-1 (emp) + 0-1 (cfg) + 1-4 (ledger) + 1 (send) = 2-8 fetch
 * - /don:                                0-1 (token) + 0-1 (emp) + 1 (requests) + 1 (send) = 2-4 fetch
 * - free-text time rule ok/form:         0-1 (token) + 0-1 (emp) + 1 (send) = 1-3 fetch (0-1 Base)
 * - free-text rule ok:                   0-1 (token) + 0-1 (emp) + 0-1 (cfg) + 0-1 (holidays)
 *                                        + 1-2 (ledger, +0-2 if carryoverBaseYear < default) + 1 (send) = 2-7 fetch (1-5 Base)
 * - free-text half_unspecified:          0-1 (token) + 0-1 (emp) + 1 (send) = 1-3 fetch (0-1 Base)
 * - free-text AI ok:                     0-1 (token) + 0-1 (emp) + 0-1 (cfg) + 0-1 (holidays) + 2-3 (ledger [Y,Y+1])
 *                                        + 1 (AI) + 0-2 (extra year if outside [Y,Y+1]) + 1 (send) = 4-11 fetch
 * - free-text AI null/unclear:           0-1 (token) + 0-1 (emp) + 0-1 (cfg) + 0-1 (holidays) + 2-3 (ledger [Y,Y+1])
 *                                        + 1 (AI) + 0-1 (parseLog) + 1 (send) = 4-10 fetch
 * - free-text no-AI unparsed:            0-1 (token) + 0-1 (emp) + 0-1 (parseLog) + 1 (send) = 1-4 fetch
 */

import { aiParseDetailed, type AiParsedResult, isTimeRequest } from "../ai/fallback";
import {
  buildBalanceCard,
  buildFormCard,
  buildRequestsCard,
  buildTimeConfirmCard,
  buildTimeFormCard,
} from "../cards";
import type { Env } from "../config";
import { leaveBalance, remoteUsage } from "../domain/balance";
import { parseDate } from "../domain/date";
import type { TimeRequest } from "../domain/timeRequest";
import { DEFAULT_CONFIG, type ParsedRequest } from "../domain/types";
import { createLarkClient } from "../lark/client";
import { decryptLarkPayload } from "../lark/event";
import { sendCard, sendText } from "../lark/im";
import { getCachedTenantAccessToken } from "../lark/token";
import { type ParseResult, parseMessage } from "../parser/rules";
import { parseTimeMessage } from "../parser/timeRequest";
import { createConfigRepo } from "../repo/config";
import { createEmployeesRepo } from "../repo/employees";
import { DEFAULT_TIMEZONE, todayInTimezone } from "../repo/fields";
import { createHolidaysRepo } from "../repo/holidays";
import { createLedgerRepo } from "../repo/ledger";
import { createParseLogRepo } from "../repo/parselog";
import { createRequestsRepo, type RequestSource } from "../repo/requests";
import {
  evaluateRequest,
  ledgerYearsToFetch,
  saveDraft,
  subtractDays,
  type TimeDraftPayload,
  yearsInRange,
} from "./requestFlow";

export const AI_FALLBACK_MIN_LEN = 2;
export const AI_FALLBACK_MAX_LEN = 300;

export function shouldCallAiFallback(trimmed: string, ruleResult: ParseResult): boolean {
  if (ruleResult.ok) return false;
  if (ruleResult.reason === "half_unspecified") return false;
  if (trimmed.startsWith("/")) return false;
  return trimmed.length >= AI_FALLBACK_MIN_LEN && trimmed.length <= AI_FALLBACK_MAX_LEN;
}

function canCallAiFallbackText(trimmed: string): boolean {
  if (trimmed.startsWith("/")) return false;
  return trimmed.length >= AI_FALLBACK_MIN_LEN && trimmed.length <= AI_FALLBACK_MAX_LEN;
}

export function inactiveUserReply(openId: string): string {
  return `Bot đang thử nghiệm, chưa mở cho bạn. Gửi mã này cho admin để được thêm: ${openId}`;
}

export const HELP_TEXT = [
  "Hướng dẫn sử dụng HR Bot (nghỉ phép, remote & đi trễ/về sớm):",
  "- /nghi : mở form xin nghỉ phép năm",
  "- /remote : mở form đăng ký remote",
  "- /tre : mở form xin đi trễ",
  "- /vesom : mở form xin về sớm",
  "- /phep : xem số ngày phép còn lại và số ngày remote trong tháng",
  "- /don : xem danh sách đơn (30 ngày gần nhất + sắp tới) và hủy đơn đang chờ",
  "- /help : xem hướng dẫn này",
  "",
  "Bạn cũng có thể nhắn tự nhiên, ví dụ:",
  '- "mai mình remote"',
  '- "nghỉ chiều thứ 6"',
  '- "xin nghỉ 15/12 - 17/12 đi du lịch"',
  '- "wfh thứ 2 tuần sau"',
  '- "mai em đi trễ 20ph vì kẹt xe"',
  '- "về sớm lúc 16h hôm nay đón con"',
].join("\n");

export interface ImMessageEvent {
  eventId?: string;
  openId: string;
  text: string;
}

export interface HandleMessageDeps {
  fetchFn?: typeof fetch;
  now?: Date;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Decode (and decrypt if needed) the raw Lark webhook payload into a plain object.
 * Intended to be called after `parseLarkEvent` has already verified auth and JSON validity.
 */
export async function decodeRawLarkPayload(
  rawBody: string,
  encryptKey: string,
): Promise<Record<string, unknown> | null> {
  try {
    const parsed: unknown = JSON.parse(rawBody);
    if (!isPlainObject(parsed)) return null;
    if (typeof parsed.encrypt === "string") {
      if (!encryptKey) return null;
      const decrypted = await decryptLarkPayload(parsed.encrypt, encryptKey);
      const inner: unknown = JSON.parse(decrypted);
      return isPlainObject(inner) ? inner : null;
    }
    return parsed;
  } catch {
    return null;
  }
}

/** Extract schema 2.0 `header.event_id` (or v1 `uuid`) for idempotency deduplication. */
export function extractEventId(payload: Record<string, unknown>): string | null {
  const header = isPlainObject(payload.header) ? payload.header : undefined;
  if (typeof header?.event_id === "string" && header.event_id.length > 0) {
    return header.event_id;
  }
  if (typeof payload.uuid === "string" && payload.uuid.length > 0) {
    return payload.uuid;
  }
  return null;
}

/**
 * Parse an `im.message.receive_v1` event payload for P2P text messages only.
 * Returns null if the event is not a P2P text message.
 */
export function parseImMessageEvent(payload: Record<string, unknown>): ImMessageEvent | null {
  const header = isPlainObject(payload.header) ? payload.header : undefined;
  if (header?.event_type !== "im.message.receive_v1") {
    return null;
  }

  const event = isPlainObject(payload.event) ? payload.event : undefined;
  if (!event) return null;

  const sender = isPlainObject(event.sender) ? event.sender : undefined;
  const senderId = isPlainObject(sender?.sender_id) ? sender.sender_id : undefined;
  const openId = typeof senderId?.open_id === "string" ? senderId.open_id.trim() : "";
  if (!openId) return null;

  const message = isPlainObject(event.message) ? event.message : undefined;
  if (!message) return null;
  if (message.chat_type !== "p2p") return null;
  if (message.message_type !== "text") return null;
  if (typeof message.content !== "string") return null;

  let text: string;
  try {
    const contentObj: unknown = JSON.parse(message.content);
    if (!isPlainObject(contentObj) || typeof contentObj.text !== "string") {
      return null;
    }
    text = contentObj.text.trim();
  } catch {
    return null;
  }

  if (!text) return null;

  const eventId = extractEventId(payload) ?? undefined;
  return { eventId, openId, text };
}

async function sendFormDraft(
  client: ReturnType<typeof createLarkClient>,
  kv: Env["KV"],
  openId: string,
  today: string,
  initial: ParsedRequest,
  errorMessage?: string,
): Promise<void> {
  const requestId = crypto.randomUUID();
  await Promise.all([
    saveDraft(kv, requestId, {
      openId,
      req: initial,
      source: "form",
    }),
    sendCard(
      client,
      openId,
      buildFormCard({
        requestId,
        today,
        initial,
        ...(errorMessage !== undefined ? { errorMessage } : {}),
      }),
    ),
  ]);
}

async function sendTimeFormDraft(
  client: ReturnType<typeof createLarkClient>,
  kv: Env["KV"],
  openId: string,
  today: string,
  initial: TimeDraftPayload,
  errorMessage?: string,
): Promise<void> {
  const requestId = crypto.randomUUID();
  await Promise.all([
    saveDraft(kv, requestId, {
      draftKind: "time",
      openId,
      timeReq: initial,
      source: "form",
    }),
    sendCard(
      client,
      openId,
      buildTimeFormCard({
        requestId,
        today,
        initial,
        ...(errorMessage !== undefined ? { errorMessage } : {}),
      }),
    ),
  ]);
}

async function sendTimeDraftOrForm(
  client: ReturnType<typeof createLarkClient>,
  kv: Env["KV"],
  openId: string,
  today: string,
  req: TimeRequest,
  source: RequestSource,
): Promise<void> {
  if (!req.reason?.trim()) {
    await sendTimeFormDraft(client, kv, openId, today, req, "Bạn nhập lý do nhé.");
    return;
  }
  const requestId = crypto.randomUUID();
  await Promise.all([
    saveDraft(kv, requestId, {
      draftKind: "time",
      openId,
      timeReq: req,
      source,
    }),
    sendCard(client, openId, buildTimeConfirmCard({ requestId, req })),
  ]);
}

const UNPARSED_REPLY =
  "Mình chưa hiểu rõ yêu cầu của bạn. Bạn có thể dùng /nghi, /remote, /tre, /vesom để điền form hoặc gõ /help để xem hướng dẫn nhé.";

async function callAiFallbackWithLog(
  text: string,
  today: string,
  env: Env,
  fetchFn: typeof fetch,
  ruleReason: string,
): Promise<AiParsedResult | null> {
  const startedAt = Date.now();
  const detailed = await aiParseDetailed(text, today, env, { fetchFn });
  const ms = Date.now() - startedAt;
  const type = detailed.data
    ? isTimeRequest(detailed.data)
      ? detailed.data.kind
      : detailed.data.type
    : undefined;
  console.log(
    JSON.stringify({
      action: "ai_fallback",
      ruleReason,
      result: detailed.result,
      ...(type !== undefined ? { type } : {}),
      ...(detailed.status !== undefined ? { status: detailed.status } : {}),
      ms,
    }),
  );
  return detailed.data;
}

async function replyUnparsed(
  client: ReturnType<typeof createLarkClient>,
  env: Env,
  openId: string,
  trimmed: string,
  aiAttempted: boolean,
): Promise<void> {
  const tasks: Promise<unknown>[] = [sendText(client, openId, UNPARSED_REPLY)];
  if (env.BASE_APP_TOKEN && env.TABLE_PARSELOG) {
    const parseLogRepo = createParseLogRepo(client, env.BASE_APP_TOKEN, env.TABLE_PARSELOG);
    tasks.push(
      parseLogRepo.log({
        text: trimmed,
        aiResult: aiAttempted ? "null" : "",
        finalResult: "unparsed",
      }),
    );
  }
  await Promise.all(tasks);
}

export async function handleImMessage(
  msg: ImMessageEvent,
  env: Env,
  deps: HandleMessageDeps = {},
): Promise<void> {
  const fetchFn = deps.fetchFn ?? fetch;
  const timeZone = env.TIMEZONE || DEFAULT_TIMEZONE;
  const today = todayInTimezone(deps.now ?? new Date(), timeZone);

  const token = await getCachedTenantAccessToken(env, fetchFn);
  const client = createLarkClient(env.LARK_DOMAIN, token, fetchFn);
  const employeesRepo = createEmployeesRepo(
    client,
    env.BASE_APP_TOKEN,
    env.TABLE_EMPLOYEES,
    timeZone,
    env.KV,
  );

  const trimmed = msg.text.trim();
  const cmd = trimmed.split(/\s+/)[0].toLowerCase();

  if (
    cmd === "/help" ||
    cmd === "/nghi" ||
    cmd === "/remote" ||
    cmd === "/tre" ||
    cmd === "/vesom" ||
    cmd === "/phep" ||
    cmd === "/don"
  ) {
    // P1 Gate: only active employees in Employees table can use the bot.
    const employee = await employeesRepo.getByOpenId(msg.openId);
    if (!employee || !employee.active) {
      await sendText(client, msg.openId, inactiveUserReply(msg.openId));
      return;
    }

    if (cmd === "/help") {
      await sendText(client, msg.openId, HELP_TEXT);
      return;
    }

    if (cmd === "/nghi" || cmd === "/remote") {
      const type = cmd === "/remote" ? "remote" : "leave";
      await sendFormDraft(client, env.KV, employee.openId, today, {
        type,
        start: today,
        startPart: "full",
        end: today,
        endPart: "full",
      });
      return;
    }

    if (cmd === "/tre" || cmd === "/vesom") {
      const kind = cmd === "/vesom" ? "early" : "late";
      await sendTimeFormDraft(client, env.KV, employee.openId, today, {
        kind,
        date: today,
      });
      return;
    }

    if (cmd === "/phep") {
      const { year, month } = parseDate(today);
      const configRepo = createConfigRepo(client, env.BASE_APP_TOKEN, env.TABLE_CONFIG, env.KV);
      const ledgerRepo = createLedgerRepo(client, env.BASE_APP_TOKEN, env.TABLE_LEDGER, timeZone);

      const cfg = await configRepo.getPolicyConfig();
      const ledgerYears = employee.leaveExempt
        ? [year]
        : ledgerYearsToFetch([year], cfg.carryoverBaseYear);
      const ledgerByYear = await Promise.all(
        ledgerYears.map((y) => ledgerRepo.listByOpenIdYear(employee.openId, y)),
      );
      const entries = ledgerByYear.flat();

      const remote = remoteUsage(entries, year, month);
      const card = employee.leaveExempt
        ? buildBalanceCard({
            year,
            month,
            leaveExempt: true,
            remote,
            remoteCap: cfg.remoteMonthlyCap,
          })
        : buildBalanceCard({
            year,
            month,
            balance: leaveBalance(employee.probationPassDate, entries, today, cfg),
            remote,
            remoteCap: cfg.remoteMonthlyCap,
          });
      await sendCard(client, msg.openId, card);
      return;
    }

    // cmd === "/don"
    const fromDate = subtractDays(today, 30);
    const requestsRepo = createRequestsRepo(
      client,
      env.BASE_APP_TOKEN,
      env.TABLE_REQUESTS,
      timeZone,
    );
    const requests = await requestsRepo.listByOpenId(employee.openId, fromDate);
    requests.sort((a, b) => {
      if (b.startDate !== a.startDate) return b.startDate.localeCompare(a.startDate);
      return b.createdAt - a.createdAt;
    });
    await sendCard(client, msg.openId, buildRequestsCard({ requests }));
    return;
  }

  // Free-text message: run late/early time parser FIRST.
  const timeResult = parseTimeMessage(trimmed, today);
  if (timeResult.ok) {
    const employee = await employeesRepo.getByOpenId(msg.openId);
    if (!employee || !employee.active) {
      await sendText(client, msg.openId, inactiveUserReply(msg.openId));
      return;
    }
    await sendTimeDraftOrForm(client, env.KV, employee.openId, today, timeResult.data, "rule");
    return;
  }

  if (timeResult.reason === "time_unspecified" && timeResult.partial) {
    const employee = await employeesRepo.getByOpenId(msg.openId);
    if (!employee || !employee.active) {
      await sendText(client, msg.openId, inactiveUserReply(msg.openId));
      return;
    }
    const { kind, date, reason } = timeResult.partial;
    const errorMessage = kind === "late" ? "Bạn đến lúc mấy giờ?" : "Bạn về lúc mấy giờ?";
    await sendTimeFormDraft(
      client,
      env.KV,
      employee.openId,
      today,
      { kind, date, ...(reason ? { reason } : {}) },
      errorMessage,
    );
    return;
  }

  if (timeResult.reason === "ambiguous") {
    const willCallAi = canCallAiFallbackText(trimmed);
    const [employee, parsed] = await Promise.all([
      employeesRepo.getByOpenId(msg.openId),
      willCallAi
        ? callAiFallbackWithLog(trimmed, today, env, fetchFn, "time_ambiguous")
        : Promise.resolve(null),
    ]);
    if (!employee || !employee.active) {
      await sendText(client, msg.openId, inactiveUserReply(msg.openId));
      return;
    }
    if (!parsed) {
      await replyUnparsed(client, env, msg.openId, trimmed, willCallAi);
      return;
    }
    if (isTimeRequest(parsed)) {
      await sendTimeDraftOrForm(client, env.KV, employee.openId, today, parsed, "ai");
      return;
    }
    const requestId = crypto.randomUUID();
    const evaluated = await evaluateRequest(
      client,
      env,
      employee,
      requestId,
      parsed,
      today,
      timeZone,
    );
    await Promise.all([
      saveDraft(env.KV, requestId, {
        openId: employee.openId,
        req: parsed,
        source: "ai",
      }),
      sendCard(client, msg.openId, evaluated.card),
    ]);
    return;
  }

  // timeResult.reason === "not_time" -> existing leave/remote flow unchanged.
  const ruleResult = parseMessage(trimmed, today);

  if (!ruleResult.ok && ruleResult.reason === "half_unspecified") {
    const employee = await employeesRepo.getByOpenId(msg.openId);
    if (!employee || !employee.active) {
      await sendText(client, msg.openId, inactiveUserReply(msg.openId));
      return;
    }
    const { type, date } = ruleResult.partial;
    const typeLabel = type === "remote" ? "remote" : "nghỉ";
    await sendFormDraft(
      client,
      env.KV,
      employee.openId,
      today,
      {
        type,
        start: date,
        startPart: "morning",
        end: date,
        endPart: "morning",
      },
      `Bạn muốn ${typeLabel} buổi sáng hay buổi chiều? Chọn buổi rồi bấm Xem lại nhé.`,
    );
    return;
  }

  const willCallAi = shouldCallAiFallback(trimmed, ruleResult);
  if (!ruleResult.ok && !willCallAi) {
    const employee = await employeesRepo.getByOpenId(msg.openId);
    if (!employee || !employee.active) {
      await sendText(client, msg.openId, inactiveUserReply(msg.openId));
      return;
    }
    await replyUnparsed(client, env, msg.openId, trimmed, false);
    return;
  }

  const holidayYears = ruleResult.ok
    ? yearsInRange(ruleResult.data.start, ruleResult.data.end)
    : (() => {
        const y = parseDate(today).year;
        return [y, y + 1];
      })();
  const ledgerYears = ruleResult.ok
    ? ruleResult.data.type === "leave"
      ? ledgerYearsToFetch(holidayYears, DEFAULT_CONFIG.carryoverBaseYear)
      : holidayYears
    : ledgerYearsToFetch(holidayYears, DEFAULT_CONFIG.carryoverBaseYear);

  const configRepo = createConfigRepo(client, env.BASE_APP_TOKEN, env.TABLE_CONFIG, env.KV);
  const holidaysRepo = createHolidaysRepo(
    client,
    env.BASE_APP_TOKEN,
    env.TABLE_HOLIDAYS,
    timeZone,
    env.KV,
  );
  const ledgerRepo = createLedgerRepo(client, env.BASE_APP_TOKEN, env.TABLE_LEDGER, timeZone);

  const [employee, cfg, holidays, ledgerByYear, parsed] = await Promise.all([
    employeesRepo.getByOpenId(msg.openId),
    configRepo.getPolicyConfig(),
    env.BASE_APP_TOKEN && env.TABLE_HOLIDAYS
      ? holidaysRepo.listYears(holidayYears)
      : Promise.resolve(new Set<string>()),
    Promise.all(ledgerYears.map((y) => ledgerRepo.listByOpenIdYear(msg.openId, y))),
    ruleResult.ok
      ? Promise.resolve(ruleResult.data)
      : callAiFallbackWithLog(trimmed, today, env, fetchFn, ruleResult.reason),
  ]);

  // P1 Gate: inactive/missing users get inactive reply; any AI result is discarded.
  if (!employee || !employee.active) {
    await sendText(client, msg.openId, inactiveUserReply(msg.openId));
    return;
  }

  if (!parsed) {
    await replyUnparsed(client, env, msg.openId, trimmed, willCallAi);
    return;
  }

  if (isTimeRequest(parsed)) {
    await sendTimeDraftOrForm(client, env.KV, employee.openId, today, parsed, "ai");
    return;
  }

  const requestId = crypto.randomUUID();
  const source: RequestSource = willCallAi ? "ai" : "rule";
  const evaluated = await evaluateRequest(
    client,
    env,
    employee,
    requestId,
    parsed,
    today,
    timeZone,
    {
      cfg,
      holidays,
      holidayYears,
      existing: ledgerByYear.flat(),
      ledgerYears,
    },
  );

  await Promise.all([
    saveDraft(env.KV, requestId, {
      openId: employee.openId,
      req: parsed,
      source,
    }),
    sendCard(client, msg.openId, evaluated.card),
  ]);
}
