import { aiParse } from "../ai/fallback";
import { buildBalanceCard, buildFormCard, buildRequestsCard } from "../cards";
import type { Env } from "../config";
import { leaveBalance, remoteUsage } from "../domain/balance";
import { parseDate } from "../domain/date";
import type { ParsedRequest } from "../domain/types";
import { createLarkClient } from "../lark/client";
import { decryptLarkPayload } from "../lark/event";
import { sendCard, sendText } from "../lark/im";
import { getCachedTenantAccessToken } from "../lark/token";
import { looksLikeRequest, parseMessage } from "../parser/rules";
import { createConfigRepo } from "../repo/config";
import { createEmployeesRepo } from "../repo/employees";
import { DEFAULT_TIMEZONE, todayInTimezone } from "../repo/fields";
import { createLedgerRepo } from "../repo/ledger";
import { createParseLogRepo } from "../repo/parselog";
import { createRequestsRepo, type RequestSource } from "../repo/requests";
import { evaluateRequest, saveDraft, subtractDays } from "./requestFlow";

export function inactiveUserReply(openId: string): string {
  return `Bot đang thử nghiệm, chưa mở cho bạn. Gửi mã này cho admin để được thêm: ${openId}`;
}

export const HELP_TEXT = [
  "Hướng dẫn sử dụng HR Bot (nghỉ phép & remote):",
  "- /nghi : mở form xin nghỉ phép năm",
  "- /remote : mở form đăng ký remote",
  "- /phep : xem số ngày phép còn lại và số ngày remote trong tháng",
  "- /don : xem danh sách đơn (30 ngày gần nhất + sắp tới) và hủy đơn đang chờ",
  "- /help : xem hướng dẫn này",
  "",
  "Bạn cũng có thể nhắn tự nhiên, ví dụ:",
  '- "mai mình remote"',
  '- "nghỉ chiều thứ 6"',
  '- "xin nghỉ 15/12 - 17/12 đi du lịch"',
  '- "wfh thứ 2 tuần sau"',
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

  // P1 Gate: only active employees in Employees table can use the bot.
  const employeesRepo = createEmployeesRepo(client, env.BASE_APP_TOKEN, env.TABLE_EMPLOYEES, timeZone);
  const employee = await employeesRepo.getByOpenId(msg.openId);
  if (!employee || !employee.active) {
    await sendText(client, msg.openId, inactiveUserReply(msg.openId));
    return;
  }

  const trimmed = msg.text.trim();
  const cmd = trimmed.split(/\s+/)[0].toLowerCase();

  if (cmd === "/help") {
    await sendText(client, msg.openId, HELP_TEXT);
    return;
  }

  if (cmd === "/nghi" || cmd === "/remote") {
    const type = cmd === "/remote" ? "remote" : "leave";
    const requestId = crypto.randomUUID();
    await saveDraft(env.KV, requestId, {
      openId: employee.openId,
      req: {
        type,
        start: today,
        startPart: "full",
        end: today,
        endPart: "full",
      },
      source: "form",
    });
    await sendCard(client, msg.openId, buildFormCard({ requestId, today, initial: { type } }));
    return;
  }

  if (cmd === "/phep") {
    const { year, month } = parseDate(today);
    const configRepo = createConfigRepo(client, env.BASE_APP_TOKEN, env.TABLE_CONFIG, env.KV);
    const ledgerRepo = createLedgerRepo(client, env.BASE_APP_TOKEN, env.TABLE_LEDGER, timeZone);

    const [cfg, entries] = await Promise.all([
      configRepo.getPolicyConfig(),
      ledgerRepo.listByOpenIdYear(employee.openId, year),
    ]);

    const balance = leaveBalance(employee.probationPassDate, entries, today, cfg);
    const remote = remoteUsage(entries, year, month);
    await sendCard(
      client,
      msg.openId,
      buildBalanceCard({
        year,
        month,
        balance,
        remote,
        remoteCap: cfg.remoteMonthlyCap,
      }),
    );
    return;
  }

  if (cmd === "/don") {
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

  // Free-text request: rule parser first, then AI fallback if it looks like a request.
  let parsed: ParsedRequest | null = null;
  let aiAttempted = false;

  const ruleResult = parseMessage(trimmed, today);
  if (ruleResult.ok) {
    parsed = ruleResult.data;
  } else if (looksLikeRequest(trimmed)) {
    aiAttempted = true;
    parsed = await aiParse(trimmed, today, env, { fetchFn });
  }

  if (!parsed) {
    if (env.BASE_APP_TOKEN && env.TABLE_PARSELOG) {
      const parseLogRepo = createParseLogRepo(client, env.BASE_APP_TOKEN, env.TABLE_PARSELOG);
      await parseLogRepo.log({
        text: trimmed,
        aiResult: aiAttempted ? "null" : "",
        finalResult: "unparsed",
      });
    }
    await sendText(
      client,
      msg.openId,
      "Mình chưa hiểu rõ yêu cầu của bạn. Bạn có thể dùng /nghi, /remote để điền form hoặc gõ /help để xem hướng dẫn nhé.",
    );
    return;
  }

  const requestId = crypto.randomUUID();
  const source: RequestSource = aiAttempted ? "ai" : "rule";
  await saveDraft(env.KV, requestId, {
    openId: employee.openId,
    req: parsed,
    source,
  });

  const evaluated = await evaluateRequest(
    client,
    env,
    employee,
    requestId,
    parsed,
    today,
    timeZone,
  );
  await sendCard(client, msg.openId, evaluated.card);
}
