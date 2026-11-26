import { z } from "zod";
import { parseDate } from "../domain/date";
import type { ParsedRequest } from "../domain/types";

export const ANTHROPIC_API_URL = "https://api.anthropic.com/v1/messages";
export const ANTHROPIC_VERSION = "2023-06-01";
export const ANTHROPIC_MODEL = "claude-haiku-5-5";
export const AI_MAX_TOKENS = 200;
export const AI_TIMEOUT_MS = 5000;

export interface AiFallbackEnv {
  ANTHROPIC_API_KEY?: string;
  TIMEZONE?: string;
}

export interface AiParseOptions {
  fetchFn?: typeof fetch;
  timeoutMs?: number;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const UnclearSchema = z.object({
  unclear: z.literal(true),
});

const ParsedRequestSchema = z
  .object({
    type: z.enum(["leave", "remote"]),
    start: z.string().regex(DATE_RE),
    startPart: z.enum(["full", "morning", "afternoon"]),
    end: z.string().regex(DATE_RE),
    endPart: z.enum(["full", "morning", "afternoon"]),
    reason: z.string().optional(),
  })
  .superRefine((val, ctx) => {
    try {
      parseDate(val.start);
    } catch {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "invalid start date" });
      return;
    }
    try {
      parseDate(val.end);
    } catch {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "invalid end date" });
      return;
    }
    if (val.start > val.end) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "start after end" });
      return;
    }
    if (val.start === val.end && val.startPart !== val.endPart) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "single-day part mismatch" });
      return;
    }
    if (val.start < val.end && (val.startPart === "morning" || val.endPart === "afternoon")) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "invalid multi-day part" });
    }
  });

const WEEKDAY_VI = [
  "Chủ nhật",
  "Thứ 2",
  "Thứ 3",
  "Thứ 4",
  "Thứ 5",
  "Thứ 6",
  "Thứ 7",
] as const;

function weekdayOf(dateStr: string): string {
  const { year, month, day } = parseDate(dateStr);
  const dow = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  return WEEKDAY_VI[dow];
}

function buildSystemPrompt(today: string, timeZone: string): string {
  const weekday = weekdayOf(today);
  return [
    `Bạn là bộ phân tích tin nhắn xin nghỉ phép hoặc làm việc từ xa (remote).`,
    `Hôm nay là ${weekday}, ngày ${today} (múi giờ ${timeZone}).`,
    `Chỉ trả về một JSON object duy nhất, không giải thích, không markdown.`,
    `Schema hợp lệ:`,
    `{"type":"leave"|"remote","start":"YYYY-MM-DD","startPart":"full"|"morning"|"afternoon","end":"YYYY-MM-DD","endPart":"full"|"morning"|"afternoon","reason":"tùy chọn"}`,
    `Nếu một ngày thì start=end và startPart=endPart. Nếu nhiều ngày thì startPart chỉ nhận "full" hoặc "afternoon", endPart chỉ nhận "full" hoặc "morning".`,
    `Nếu tin nhắn mơ hồ hoặc không chắc ngày/loại, trả về: {"unclear":true}`,
  ].join("\n");
}

function stripJsonFences(raw: string): string {
  const trimmed = raw.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  return fenced ? fenced[1].trim() : trimmed;
}

interface AnthropicResponse {
  content?: Array<{ type?: string; text?: string }>;
}

/**
 * Fallback parser using Claude Haiku when rule parser cannot deterministically parse a request.
 * Sends only the message text and today's date/weekday (no user identity).
 * Never logs message content. Returns null on error, timeout, unclear, or invalid schema.
 */
export async function aiParse(
  text: string,
  today: string,
  env: AiFallbackEnv,
  options: AiParseOptions = {},
): Promise<ParsedRequest | null> {
  if (!env.ANTHROPIC_API_KEY) {
    return null;
  }

  const fetchFn = options.fetchFn ?? fetch;
  const timeoutMs = options.timeoutMs ?? AI_TIMEOUT_MS;
  const timeZone = env.TIMEZONE || "Asia/Ho_Chi_Minh";

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetchFn(ANTHROPIC_API_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": env.ANTHROPIC_API_KEY,
        "anthropic-version": ANTHROPIC_VERSION,
      },
      body: JSON.stringify({
        model: ANTHROPIC_MODEL,
        max_tokens: AI_MAX_TOKENS,
        thinking: { type: "disabled" },
        output_config: { effort: "low" },
        system: buildSystemPrompt(today, timeZone),
        messages: [{ role: "user", content: text }],
      }),
      signal: controller.signal,
    });

    if (!res.ok) {
      return null;
    }

    const body = (await res.json()) as AnthropicResponse;
    const textBlock = body.content?.find((b) => b.type === "text" && typeof b.text === "string");
    if (!textBlock?.text) {
      return null;
    }

    const jsonText = stripJsonFences(textBlock.text);
    const parsedJson: unknown = JSON.parse(jsonText);

    if (UnclearSchema.safeParse(parsedJson).success) {
      return null;
    }

    const validated = ParsedRequestSchema.safeParse(parsedJson);
    if (!validated.success) {
      return null;
    }

    const data = validated.data;
    const trimmedReason = data.reason?.trim();
    return {
      type: data.type,
      start: data.start,
      startPart: data.startPart,
      end: data.end,
      endPart: data.endPart,
      ...(trimmedReason ? { reason: trimmedReason } : {}),
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
