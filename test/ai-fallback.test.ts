import { describe, expect, it, vi } from "vitest";
import {
  aiParse,
  aiParseDetailed,
  ANTHROPIC_API_URL,
  ANTHROPIC_MODEL,
  ANTHROPIC_VERSION,
} from "../src/ai/fallback";

const FAKE = "test-anthropic";

function anthropicJsonResponse(text: string, status = 200): Response {
  return new Response(
    JSON.stringify({
      id: "msg_1",
      type: "message",
      content: [{ type: "text", text }],
    }),
    {
      status,
      headers: { "Content-Type": "application/json" },
    },
  );
}

describe("aiParse fallback", () => {
  it("parses valid JSON response and sends expected Anthropic headers/body without user identity", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      anthropicJsonResponse(
        JSON.stringify({
          type: "remote",
          start: "2026-11-27",
          startPart: "afternoon",
          end: "2026-11-27",
          endPart: "afternoon",
          reason: "đợi thợ sửa điều hòa",
        }),
      ),
    );

    const res = await aiParse("chiều mai nhà có thợ nên mình wfh nhé", "2026-11-26", {
      ANTHROPIC_API_KEY: FAKE,
      TIMEZONE: "Asia/Ho_Chi_Minh",
    }, { fetchFn: fetchMock });

    expect(res).toEqual({
      type: "remote",
      start: "2026-11-27",
      startPart: "afternoon",
      end: "2026-11-27",
      endPart: "afternoon",
      reason: "đợi thợ sửa điều hòa",
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(ANTHROPIC_API_URL);
    const headers = init?.headers as Record<string, string>;
    expect(headers["x-api-key"]).toBe(FAKE);
    expect(headers["anthropic-version"]).toBe(ANTHROPIC_VERSION);

    const body = JSON.parse(init?.body as string);
    expect(body.model).toBe(ANTHROPIC_MODEL);
    expect(body.max_tokens).toBe(200);
    expect(body.thinking).toEqual({ type: "disabled" });
    expect(body.output_config).toEqual({ effort: "low" });
    expect(body.system).toContain("2026-11-26");
    expect(body.system).toContain("Thứ 5");
    expect(body.messages).toEqual([
      { role: "user", content: "chiều mai nhà có thợ nên mình wfh nhé" },
    ]);
  });

  it("returns null on unclear response", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      anthropicJsonResponse(JSON.stringify({ unclear: true })),
    );

    const res = await aiParse("nghỉ mấy hôm tuần sau", "2026-11-26", {
      ANTHROPIC_API_KEY: FAKE,
    }, { fetchFn: fetchMock });

    expect(res).toBeNull();
  });

  it("returns null on invalid JSON or schema mismatch", async () => {
    const fetchBadJson = vi.fn<typeof fetch>(async () =>
      anthropicJsonResponse("not valid json"),
    );
    expect(
      await aiParse("xin nghỉ", "2026-11-26", { ANTHROPIC_API_KEY: FAKE }, { fetchFn: fetchBadJson }),
    ).toBeNull();

    const fetchBadSchema = vi.fn<typeof fetch>(async () =>
      anthropicJsonResponse(
        JSON.stringify({
          type: "sick", // invalid enum
          start: "2026-11-27",
          startPart: "full",
          end: "2026-11-27",
          endPart: "full",
        }),
      ),
    );
    expect(
      await aiParse("xin nghỉ", "2026-11-26", { ANTHROPIC_API_KEY: FAKE }, { fetchFn: fetchBadSchema }),
    ).toBeNull();

    // start > end should fail validation
    const fetchBadRange = vi.fn<typeof fetch>(async () =>
      anthropicJsonResponse(
        JSON.stringify({
          type: "leave",
          start: "2026-11-28",
          startPart: "full",
          end: "2026-11-27",
          endPart: "full",
        }),
      ),
    );
    expect(
      await aiParse("xin nghỉ", "2026-11-26", { ANTHROPIC_API_KEY: FAKE }, { fetchFn: fetchBadRange }),
    ).toBeNull();
  });

  it("returns null when request times out via AbortController", async () => {
    const fetchSlow = vi.fn<typeof fetch>(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(new DOMException("Aborted", "AbortError"));
          });
        }),
    );

    const res = await aiParse(
      "xin nghỉ sớm",
      "2026-11-26",
      { ANTHROPIC_API_KEY: FAKE },
      { fetchFn: fetchSlow, timeoutMs: 20 },
    );

    expect(res).toBeNull();
    expect(fetchSlow).toHaveBeenCalledTimes(1);
  });

  it("returns null without calling fetch when ANTHROPIC_API_KEY is empty", async () => {
    const fetchMock = vi.fn<typeof fetch>();
    const res = await aiParse("xin nghỉ", "2026-11-26", { ANTHROPIC_API_KEY: "" }, { fetchFn: fetchMock });
    expect(res).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("parses late/early AI response and computes minutes via domain", async () => {
    const fetchLate = vi.fn<typeof fetch>(async () =>
      anthropicJsonResponse(
        JSON.stringify({
          type: "late",
          date: "2026-11-27",
          time: "09:15",
          reason: "kẹt xe",
        }),
      ),
    );
    const lateRes = await aiParse(
      "sáng nay có chút việc nên tầm 9h15 em mới tới",
      "2026-11-27",
      { ANTHROPIC_API_KEY: FAKE },
      { fetchFn: fetchLate },
    );
    expect(lateRes).toEqual({
      kind: "late",
      date: "2026-11-27",
      time: "09:15",
      minutes: 45,
      reason: "kẹt xe",
    });

    const body = JSON.parse(fetchLate.mock.calls[0][1]?.body as string);
    expect(body.system).toContain("08:30–17:30");

    const fetchEarlyOutOfHours = vi.fn<typeof fetch>(async () =>
      anthropicJsonResponse(
        JSON.stringify({
          type: "early",
          date: "2026-11-27",
          time: "18:00",
        }),
      ),
    );
    expect(
      await aiParse("về 6h tối", "2026-11-27", { ANTHROPIC_API_KEY: FAKE }, { fetchFn: fetchEarlyOutOfHours }),
    ).toBeNull();
  });

  it("aiParseDetailed reports ok, unclear, null, and HTTP/network errors without changing aiParse null return", async () => {
    const fetchHttpErr = vi.fn<typeof fetch>(async () =>
      new Response(JSON.stringify({ error: { message: "rate_limit" } }), { status: 429 }),
    );
    expect(
      await aiParseDetailed("xin nghỉ", "2026-11-27", { ANTHROPIC_API_KEY: FAKE }, { fetchFn: fetchHttpErr }),
    ).toEqual({ data: null, result: "error", status: 429 });
    expect(
      await aiParse("xin nghỉ", "2026-11-27", { ANTHROPIC_API_KEY: FAKE }, { fetchFn: fetchHttpErr }),
    ).toBeNull();

    const fetchUnclear = vi.fn<typeof fetch>(async () =>
      anthropicJsonResponse(JSON.stringify({ unclear: true })),
    );
    expect(
      await aiParseDetailed("nghỉ mấy hôm", "2026-11-27", { ANTHROPIC_API_KEY: FAKE }, { fetchFn: fetchUnclear }),
    ).toEqual({ data: null, result: "unclear" });

    expect(
      await aiParseDetailed("xin nghỉ", "2026-11-27", { ANTHROPIC_API_KEY: "" }),
    ).toEqual({ data: null, result: "null" });

    const fetchThrow = vi.fn<typeof fetch>(async () => {
      throw new Error("network down");
    });
    expect(
      await aiParseDetailed("xin nghỉ", "2026-11-27", { ANTHROPIC_API_KEY: FAKE }, { fetchFn: fetchThrow }),
    ).toEqual({ data: null, result: "error" });
  });
});
