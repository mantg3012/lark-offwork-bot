import { describe, expect, it, vi } from "vitest";
import type { Env } from "../src/config";
import {
  handleImMessage,
  HELP_TEXT,
  inactiveUserReply,
  parseImMessageEvent,
} from "../src/handlers/message";
import worker from "../src/index";
import { dateStrToMs } from "../src/repo/fields";

const VERIFY = "test-verification";
const ENCRYPT_KEY = "test-encrypt-key";
const APP_ID = "test-app-id";
const APP_SECRET = "test-app-secret";
const AI_KEY = "test-ai-key";

const encoder = new TextEncoder();

async function encryptForTest(obj: unknown, key: string): Promise<string> {
  const keyHash = await crypto.subtle.digest("SHA-256", encoder.encode(key));
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    keyHash,
    { name: "AES-CBC" },
    false,
    ["encrypt"],
  );
  const iv = crypto.getRandomValues(new Uint8Array(new ArrayBuffer(16)));
  const plain = encoder.encode(JSON.stringify(obj));
  const cipher = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-CBC", iv }, cryptoKey, plain),
  );
  const combined = new Uint8Array(iv.length + cipher.length);
  combined.set(iv, 0);
  combined.set(cipher, iv.length);

  let binary = "";
  for (let i = 0; i < combined.length; i++) {
    binary += String.fromCharCode(combined[i]);
  }
  return btoa(binary);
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

function makeValidEnv(overrides: Partial<Env> = {}): Env {
  return {
    KV: createMemoryKv(),
    LARK_APP_ID: APP_ID,
    LARK_APP_SECRET: APP_SECRET,
    LARK_VERIFICATION_TOKEN: VERIFY,
    LARK_ENCRYPT_KEY: ENCRYPT_KEY,
    ANTHROPIC_API_KEY: AI_KEY,
    LARK_DOMAIN: "https://open.larksuite.com",
    TIMEZONE: "Asia/Ho_Chi_Minh",
    BASE_APP_TOKEN: "base_app_1",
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
    ...overrides,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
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

describe("worker fetch handler", () => {
  it("returns 404 for unknown routes or non-POST methods", async () => {
    const env = makeValidEnv();
    const { ctx } = makeCtx();

    const resGetEvents = await worker.fetch(
      new Request("https://worker.example/lark/events", { method: "GET" }),
      env,
      ctx,
    );
    expect(resGetEvents.status).toBe(404);

    const resGetCard = await worker.fetch(
      new Request("https://worker.example/lark/card", { method: "GET" }),
      env,
      ctx,
    );
    expect(resGetCard.status).toBe(404);

    const resOther = await worker.fetch(
      new Request("https://worker.example/other", { method: "POST", body: "{}" }),
      env,
      ctx,
    );
    expect(resOther.status).toBe(404);
  });

  it("returns 200 with challenge JSON for encrypted url_verification on /lark/events and /lark/card", async () => {
    const env = makeValidEnv();
    const { ctx } = makeCtx();

    for (const [route, challenge] of [
      ["/lark/events", "chal_events"],
      ["/lark/card", "chal_card"],
    ] as const) {
      const encrypt = await encryptForTest(
        { type: "url_verification", token: VERIFY, challenge },
        ENCRYPT_KEY,
      );

      const res = await worker.fetch(
        new Request(`https://worker.example${route}`, {
          method: "POST",
          body: JSON.stringify({ encrypt }),
        }),
        env,
        ctx,
      );

      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ challenge });
    }
  });

  it("returns 401 for wrong verification token and 400 for malformed body", async () => {
    const env = makeValidEnv();
    const { ctx } = makeCtx();
    const encrypt = await encryptForTest(
      { type: "url_verification", token: "wrong-token", challenge: "chal_bad" },
      ENCRYPT_KEY,
    );

    const resBadToken = await worker.fetch(
      new Request("https://worker.example/lark/events", {
        method: "POST",
        body: JSON.stringify({ encrypt }),
      }),
      env,
      ctx,
    );
    expect(resBadToken.status).toBe(401);

    const resBadBody = await worker.fetch(
      new Request("https://worker.example/lark/card", {
        method: "POST",
        body: "not-json",
      }),
      env,
      ctx,
    );
    expect(resBadBody.status).toBe(400);
  });

  it("returns 200 {} and logs metadata without body for normal events", async () => {
    const env = makeValidEnv();
    const { ctx } = makeCtx();
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});

    try {
      const encrypt = await encryptForTest(
        {
          schema: "2.0",
          header: {
            token: VERIFY,
            event_type: "im.message.receive_v1",
          },
          event: {
            message: { content: "private leave reason" },
          },
        },
        ENCRYPT_KEY,
      );

      const res = await worker.fetch(
        new Request("https://worker.example/lark/events", {
          method: "POST",
          body: JSON.stringify({ encrypt }),
        }),
        env,
        ctx,
      );

      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({});
      expect(logSpy).toHaveBeenCalledTimes(1);
      const logged = logSpy.mock.calls[0][0] as string;
      expect(logged).not.toContain("private leave reason");
      expect(JSON.parse(logged)).toEqual({
        action: "event_received",
        route: "/lark/events",
        kind: "other",
        eventType: "im.message.receive_v1",
      });
    } finally {
      logSpy.mockRestore();
    }
  });

  it("dedupes repeated event_id via KV evt:<id> so duplicate events are processed only once", async () => {
    const kv = createMemoryKv();
    const env = makeValidEnv({ KV: kv });
    const { ctx, pending } = makeCtx();

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/auth/v3/tenant_access_token/internal")) {
        return jsonResponse({ code: 0, tenant_access_token: "t-1", expire: 7200 });
      }
      if (url.includes("/tbl_emp/records/search")) {
        return jsonResponse({
          code: 0,
          data: {
            items: [{ record_id: "r1", fields: { open_id: "ou_1", name: "A", active: true } }],
            has_more: false,
          },
        });
      }
      if (url.includes("/im/v1/messages")) {
        return jsonResponse({ code: 0, data: { message_id: "om_1" } });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});

    try {
      const encrypt = await encryptForTest(
        {
          schema: "2.0",
          header: {
            event_id: "evt_dup_1",
            token: VERIFY,
            event_type: "im.message.receive_v1",
          },
          event: {
            sender: { sender_id: { open_id: "ou_1" } },
            message: {
              chat_type: "p2p",
              message_type: "text",
              content: JSON.stringify({ text: "/help" }),
            },
          },
        },
        ENCRYPT_KEY,
      );

      const req1 = new Request("https://worker.example/lark/events", {
        method: "POST",
        body: JSON.stringify({ encrypt }),
      });
      const req2 = new Request("https://worker.example/lark/events", {
        method: "POST",
        body: JSON.stringify({ encrypt }),
      });

      const res1 = await worker.fetch(req1, env, ctx);
      const res2 = await worker.fetch(req2, env, ctx);

      expect(res1.status).toBe(200);
      expect(res2.status).toBe(200);
      expect(pending).toHaveLength(1);
      expect(kv.store.get("evt:evt_dup_1")).toEqual({ value: "1", ttl: 86400 });

      await Promise.all(pending);
      const imCalls = fetchSpy.mock.calls.filter(([u]) => String(u).includes("/im/v1/messages"));
      expect(imCalls).toHaveLength(1);
    } finally {
      fetchSpy.mockRestore();
      logSpy.mockRestore();
    }
  });

  it("processes im.message.receive_v1 sent to /lark/card", async () => {
    const kv = createMemoryKv();
    const env = makeValidEnv({ KV: kv });
    const { ctx, pending } = makeCtx();

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/auth/v3/tenant_access_token/internal")) {
        return jsonResponse({ code: 0, tenant_access_token: "t-1", expire: 7200 });
      }
      if (url.includes("/tbl_emp/records/search")) {
        return jsonResponse({
          code: 0,
          data: {
            items: [{ record_id: "r1", fields: { open_id: "ou_1", name: "A", active: true } }],
            has_more: false,
          },
        });
      }
      if (url.includes("/im/v1/messages")) {
        return jsonResponse({ code: 0, data: { message_id: "om_1" } });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});

    try {
      const encrypt = await encryptForTest(
        {
          schema: "2.0",
          header: {
            event_id: "evt_card_msg_1",
            token: VERIFY,
            event_type: "im.message.receive_v1",
          },
          event: {
            sender: { sender_id: { open_id: "ou_1" } },
            message: {
              chat_type: "p2p",
              message_type: "text",
              content: JSON.stringify({ text: "/help" }),
            },
          },
        },
        ENCRYPT_KEY,
      );

      const res = await worker.fetch(
        new Request("https://worker.example/lark/card", {
          method: "POST",
          body: JSON.stringify({ encrypt }),
        }),
        env,
        ctx,
      );

      expect(res.status).toBe(200);
      expect(pending).toHaveLength(1);
      await Promise.all(pending);
      const imCalls = fetchSpy.mock.calls.filter(([u]) => String(u).includes("/im/v1/messages"));
      expect(imCalls).toHaveLength(1);
    } finally {
      fetchSpy.mockRestore();
      logSpy.mockRestore();
    }
  });

  it("dedupes duplicate event_id across /lark/events and /lark/card so it is processed only once", async () => {
    const kv = createMemoryKv();
    const env = makeValidEnv({ KV: kv });
    const { ctx, pending } = makeCtx();

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/auth/v3/tenant_access_token/internal")) {
        return jsonResponse({ code: 0, tenant_access_token: "t-1", expire: 7200 });
      }
      if (url.includes("/tbl_emp/records/search")) {
        return jsonResponse({
          code: 0,
          data: {
            items: [{ record_id: "r1", fields: { open_id: "ou_1", name: "A", active: true } }],
            has_more: false,
          },
        });
      }
      if (url.includes("/im/v1/messages")) {
        return jsonResponse({ code: 0, data: { message_id: "om_1" } });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});

    try {
      const encrypt = await encryptForTest(
        {
          schema: "2.0",
          header: {
            event_id: "evt_cross_route_1",
            token: VERIFY,
            event_type: "im.message.receive_v1",
          },
          event: {
            sender: { sender_id: { open_id: "ou_1" } },
            message: {
              chat_type: "p2p",
              message_type: "text",
              content: JSON.stringify({ text: "/help" }),
            },
          },
        },
        ENCRYPT_KEY,
      );

      const res1 = await worker.fetch(
        new Request("https://worker.example/lark/card", {
          method: "POST",
          body: JSON.stringify({ encrypt }),
        }),
        env,
        ctx,
      );
      const res2 = await worker.fetch(
        new Request("https://worker.example/lark/events", {
          method: "POST",
          body: JSON.stringify({ encrypt }),
        }),
        env,
        ctx,
      );

      expect(res1.status).toBe(200);
      expect(res2.status).toBe(200);
      expect(pending).toHaveLength(1);
      expect(kv.store.get("evt:evt_cross_route_1")).toEqual({ value: "1", ttl: 86400 });

      await Promise.all(pending);
      const imCalls = fetchSpy.mock.calls.filter(([u]) => String(u).includes("/im/v1/messages"));
      expect(imCalls).toHaveLength(1);
    } finally {
      fetchSpy.mockRestore();
      logSpy.mockRestore();
    }
  });

  it("routes card.action.trigger synchronously with toast+card and approval_instance via waitUntil", async () => {
    const kv = createMemoryKv();
    const env = makeValidEnv({ KV: kv });
    const { ctx, pending } = makeCtx();
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});

    await kv.put(
      "draft:req_w1",
      JSON.stringify({
        openId: "ou_1",
        req: {
          type: "remote",
          start: "2026-11-27",
          startPart: "full",
          end: "2026-11-27",
          endPart: "full",
        },
        source: "rule",
      }),
    );

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/auth/v3/tenant_access_token/internal")) {
        return jsonResponse({ code: 0, tenant_access_token: "t-1", expire: 7200 });
      }
      if (url.includes("/tbl_req/records/search")) {
        return jsonResponse({ code: 0, data: { items: [], has_more: false } });
      }
      if (url.includes("/approval/v4/instances/INST_W1")) {
        return jsonResponse({
          code: 0,
          data: {
            approval_code: env.APPROVAL_CODE_REMOTE,
            status: "APPROVED",
            open_id: "ou_1",
            form: JSON.stringify([
              {
                id: "widget17804706081600001",
                type: "dateInterval",
                value: {
                  start: "2026-11-26T17:00:00Z",
                  end: "2026-11-27T17:00:00Z",
                  interval: 1,
                  timezoneOffset: -420,
                },
              },
            ]),
          },
        });
      }
      if (url.includes("/tbl_hol/records/search")) {
        return jsonResponse({ code: 0, data: { items: [], has_more: false } });
      }
      if (url.includes("/batch_create")) {
        return jsonResponse({
          code: 0,
          data: { records: [{ record_id: "rec_1", fields: {} }] },
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    try {
      const cardEncrypt = await encryptForTest(
        {
          schema: "2.0",
          header: {
            event_id: "evt_card_act_1",
            token: VERIFY,
            event_type: "card.action.trigger",
          },
          event: {
            operator: { open_id: "ou_1" },
            context: { open_message_id: "om_w1" },
            action: { value: { action: "cancel_draft", request_id: "req_w1" } },
          },
        },
        ENCRYPT_KEY,
      );

      const cardRes = await worker.fetch(
        new Request("https://worker.example/lark/card", {
          method: "POST",
          body: JSON.stringify({ encrypt: cardEncrypt }),
        }),
        env,
        ctx,
      );
      expect(cardRes.status).toBe(200);
      const cardBody = (await cardRes.json()) as {
        toast?: { content: string };
        card?: { type: string; data: { schema: string } };
      };
      expect(cardBody.toast?.content).toContain("Đã hủy");
      expect(cardBody.card?.type).toBe("raw");
      expect(cardBody.card?.data.schema).toBe("2.0");

      const approvalEncrypt = await encryptForTest(
        {
          uuid: "evt_app_1",
          token: VERIFY,
          event: {
            type: "approval_instance",
            approval_code: env.APPROVAL_CODE_REMOTE,
            instance_code: "INST_W1",
            status: "APPROVED",
          },
        },
        ENCRYPT_KEY,
      );

      const appRes = await worker.fetch(
        new Request("https://worker.example/lark/events", {
          method: "POST",
          body: JSON.stringify({ encrypt: approvalEncrypt }),
        }),
        env,
        ctx,
      );
      expect(appRes.status).toBe(200);
      expect(pending).toHaveLength(1);
      await Promise.all(pending);
      expect(fetchSpy.mock.calls.some(([u]) => String(u).includes("/approval/v4/instances/INST_W1"))).toBe(
        true,
      );
    } finally {
      fetchSpy.mockRestore();
      logSpy.mockRestore();
    }
  });
});

describe("parseImMessageEvent", () => {
  it("accepts p2p text messages and ignores group or non-text messages", () => {
    const valid = parseImMessageEvent({
      header: { event_id: "e1", event_type: "im.message.receive_v1" },
      event: {
        sender: { sender_id: { open_id: "ou_1" } },
        message: {
          chat_type: "p2p",
          message_type: "text",
          content: JSON.stringify({ text: "  /phep  " }),
        },
      },
    });
    expect(valid).toEqual({ eventId: "e1", openId: "ou_1", text: "/phep" });

    const group = parseImMessageEvent({
      header: { event_id: "e2", event_type: "im.message.receive_v1" },
      event: {
        sender: { sender_id: { open_id: "ou_1" } },
        message: {
          chat_type: "group",
          message_type: "text",
          content: JSON.stringify({ text: "/phep" }),
        },
      },
    });
    expect(group).toBeNull();

    const image = parseImMessageEvent({
      header: { event_id: "e3", event_type: "im.message.receive_v1" },
      event: {
        sender: { sender_id: { open_id: "ou_1" } },
        message: {
          chat_type: "p2p",
          message_type: "image",
          content: JSON.stringify({ image_key: "img_1" }),
        },
      },
    });
    expect(image).toBeNull();
  });
});

describe("handleImMessage", () => {
  it("blocks unknown or inactive users with P1 gate message", async () => {
    const sent: string[] = [];
    const env = makeValidEnv();
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      if (url.includes("/auth/v3/tenant_access_token/internal")) {
        return jsonResponse({ code: 0, tenant_access_token: "t-1", expire: 7200 });
      }
      if (url.includes("/tbl_emp/records/search")) {
        const body = JSON.parse(init?.body as string);
        const openId = body.filter.conditions[0].value[0];
        if (openId === "ou_inactive") {
          return jsonResponse({
            code: 0,
            data: {
              items: [{ record_id: "r1", fields: { open_id: "ou_inactive", name: "B", active: false } }],
              has_more: false,
            },
          });
        }
        return jsonResponse({ code: 0, data: { items: [], has_more: false } });
      }
      if (url.includes("/im/v1/messages")) {
        const body = JSON.parse(init?.body as string);
        sent.push(JSON.parse(body.content).text);
        return jsonResponse({ code: 0, data: { message_id: "om_1" } });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    await handleImMessage({ openId: "ou_unknown", text: "/phep" }, env, { fetchFn: fetchMock });
    await handleImMessage({ openId: "ou_inactive", text: "/phep" }, env, { fetchFn: fetchMock });

    expect(sent).toEqual([
      inactiveUserReply("ou_unknown"),
      inactiveUserReply("ou_inactive"),
    ]);
    expect(sent[0]).toBe(
      "Bot đang thử nghiệm, chưa mở cho bạn. Gửi mã này cho admin để được thêm: ou_unknown",
    );
  });

  it("handles /phep and sends Balance card with exact leave balance and remote usage", async () => {
    const sent: Array<{ msgType: string; content: string }> = [];
    const env = makeValidEnv();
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
                record_id: "r_emp",
                fields: {
                  open_id: "ou_active",
                  name: "Active User",
                  probation_pass_date: dateStrToMs("2025-05-01"),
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
      if (url.includes("/tbl_led/records/search")) {
        return jsonResponse({
          code: 0,
          data: {
            items: [
              // 2.5 days approved leave in 2026
              {
                record_id: "l1",
                fields: {
                  request_id: "req1",
                  open_id: "ou_active",
                  type: "leave",
                  date: dateStrToMs("2026-04-10"),
                  amount: 1,
                  year: 2026,
                  month: 4,
                  status: "approved",
                },
              },
              {
                record_id: "l2",
                fields: {
                  request_id: "req2",
                  open_id: "ou_active",
                  type: "leave",
                  date: dateStrToMs("2026-06-05"),
                  amount: 1,
                  year: 2026,
                  month: 6,
                  status: "approved",
                },
              },
              {
                record_id: "l3",
                fields: {
                  request_id: "req3",
                  open_id: "ou_active",
                  type: "leave",
                  date: dateStrToMs("2026-11-10"),
                  amount: 0.5,
                  year: 2026,
                  month: 11,
                  status: "approved",
                },
              },
              // 1 day pending leave
              {
                record_id: "l4",
                fields: {
                  request_id: "req4",
                  open_id: "ou_active",
                  type: "leave",
                  date: dateStrToMs("2026-11-28"),
                  amount: 1,
                  year: 2026,
                  month: 11,
                  status: "pending",
                },
              },
              // 1.5 days approved remote in Nov 2026 + 0.5 pending remote
              {
                record_id: "l5",
                fields: {
                  request_id: "req5",
                  open_id: "ou_active",
                  type: "remote",
                  date: dateStrToMs("2026-11-03"),
                  amount: 1,
                  year: 2026,
                  month: 11,
                  status: "approved",
                },
              },
              {
                record_id: "l6",
                fields: {
                  request_id: "req6",
                  open_id: "ou_active",
                  type: "remote",
                  date: dateStrToMs("2026-11-12"),
                  amount: 0.5,
                  year: 2026,
                  month: 11,
                  status: "approved",
                },
              },
              {
                record_id: "l7",
                fields: {
                  request_id: "req7",
                  open_id: "ou_active",
                  type: "remote",
                  date: dateStrToMs("2026-11-27"),
                  amount: 0.5,
                  year: 2026,
                  month: 11,
                  status: "pending",
                },
              },
            ],
            has_more: false,
          },
        });
      }
      if (url.includes("/im/v1/messages")) {
        const body = JSON.parse(init?.body as string);
        sent.push({ msgType: body.msg_type, content: body.content });
        return jsonResponse({ code: 0, data: { message_id: "om_1" } });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    // Today = 2026-11-26 (advanceLeave=true -> quota = 12, used = 2.5, remaining = 9.5, pending = 1)
    // Remote Nov 2026: approved = 1.5 / 5, pending = 0.5, remaining = 3.5
    await handleImMessage({ openId: "ou_active", text: "/phep" }, env, {
      fetchFn: fetchMock,
      now: new Date("2026-11-26T02:00:00Z"),
    });

    expect(sent).toHaveLength(1);
    expect(sent[0].msgType).toBe("interactive");
    const cardStr = sent[0].content;
    expect(cardStr).toContain("Phép năm 2026: 12 ngày");
    expect(cardStr).toContain("9.5 ngày");
    expect(cardStr).toContain("2.5 ngày");
    expect(cardStr).toContain("Đang chờ duyệt: 1 ngày");
    expect(cardStr).toContain("1.5 / 5 ngày");
    expect(cardStr).toContain("Đang chờ duyệt: 0.5 ngày");
    expect(cardStr).toContain("Còn lại: 3.5 ngày");
    expect(cardStr).not.toContain("tích lũy");
  });

  it("handles /phep in 2027 by loading 2026+2027 ledgers in parallel and displaying carryover", async () => {
    const sent: string[] = [];
    const queriedYears: number[] = [];
    const env = makeValidEnv();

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
                record_id: "r_emp",
                fields: {
                  open_id: "ou_carry",
                  name: "Carry User",
                  probation_pass_date: dateStrToMs("2025-12-31"),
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
      if (url.includes("/tbl_led/records/search")) {
        const body = JSON.parse(init?.body as string);
        const yearCond = body.filter.conditions.find(
          (c: { field_name: string }) => c.field_name === "year",
        );
        const y = Number(yearCond?.value?.[0]);
        queriedYears.push(y);
        if (y === 2026) {
          return jsonResponse({
            code: 0,
            data: {
              items: [
                {
                  record_id: "l26",
                  fields: {
                    request_id: "req26",
                    open_id: "ou_carry",
                    type: "leave",
                    date: dateStrToMs("2026-06-01"),
                    amount: 9,
                    year: 2026,
                    month: 6,
                    status: "approved",
                  },
                },
              ],
              has_more: false,
            },
          });
        }
        return jsonResponse({
          code: 0,
          data: {
            items: [
              {
                record_id: "l27",
                fields: {
                  request_id: "req27",
                  open_id: "ou_carry",
                  type: "leave",
                  date: dateStrToMs("2027-01-15"),
                  amount: 2,
                  year: 2027,
                  month: 1,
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
        sent.push(body.content);
        return jsonResponse({ code: 0, data: { message_id: "om_carry" } });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    await handleImMessage({ openId: "ou_carry", text: "/phep" }, env, {
      fetchFn: fetchMock,
      now: new Date("2027-02-10T02:00:00Z"),
    });

    expect(queriedYears.sort()).toEqual([2026, 2027]);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain("Phép năm 2027: 12 ngày");
    expect(sent[0]).toContain("Phép chuyển từ 2026: còn 1 ngày (hết hạn 31/03/2027)");
    expect(sent[0]).toContain("13 ngày");
  });

  it("handles /help, /nghi, /remote, /don, free-text confirm card + KV draft, and ParseLog on failure", async () => {
    const sent: Array<{ msgType: string; content: string }> = [];
    const parseLogs: Record<string, unknown>[] = [];
    const kv = createMemoryKv();
    const env = makeValidEnv({ KV: kv });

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
                record_id: "r1",
                fields: {
                  open_id: "ou_1",
                  name: "A",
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
      if (url.includes("/tbl_req/records/search")) {
        return jsonResponse({
          code: 0,
          data: {
            items: [
              {
                record_id: "rec_req_1",
                fields: {
                  request_id: "req_pending_1",
                  open_id: "ou_1",
                  type: "remote",
                  start_date: dateStrToMs("2026-11-27"),
                  end_date: dateStrToMs("2026-11-27"),
                  start_part: "full",
                  end_part: "full",
                  total_days: 1,
                  reason: "WFH",
                  status: "pending",
                  approval_instance_code: "inst_1",
                  source: "rule",
                  created_at: 1000,
                  updated_at: 1000,
                },
              },
            ],
            has_more: false,
          },
        });
      }
      if (url.includes("api.anthropic.com/v1/messages")) {
        return jsonResponse({ content: [{ type: "text", text: JSON.stringify({ unclear: true }) }] });
      }
      if (url.includes("/tbl_pl/records/batch_create")) {
        const body = JSON.parse(init?.body as string);
        parseLogs.push(body.records[0].fields);
        return jsonResponse({ code: 0, data: { records: [{ record_id: "pl1", fields: {} }] } });
      }
      if (url.includes("/im/v1/messages")) {
        const body = JSON.parse(init?.body as string);
        sent.push({ msgType: body.msg_type, content: body.content });
        return jsonResponse({ code: 0, data: { message_id: "om_1" } });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const now = new Date("2026-11-26T02:00:00Z"); // Thu 2026-11-26
    await handleImMessage({ openId: "ou_1", text: "/help" }, env, { fetchFn: fetchMock, now });
    await handleImMessage({ openId: "ou_1", text: "mai mình remote" }, env, { fetchFn: fetchMock, now });
    await handleImMessage({ openId: "ou_1", text: "xin nghỉ mấy hôm tuần sau" }, env, {
      fetchFn: fetchMock,
      now,
    });
    await handleImMessage({ openId: "ou_1", text: "/nghi" }, env, { fetchFn: fetchMock, now });
    await handleImMessage({ openId: "ou_1", text: "/remote" }, env, { fetchFn: fetchMock, now });
    await handleImMessage({ openId: "ou_1", text: "/don" }, env, { fetchFn: fetchMock, now });

    expect(JSON.parse(sent[0].content).text).toBe(HELP_TEXT);

    expect(sent[1].msgType).toBe("interactive");
    expect(sent[1].content).toContain("Xác nhận đơn Remote");
    expect(sent[1].content).toContain("2026-11-27");
    expect(sent[1].content).toContain("1 ngày");

    expect(JSON.parse(sent[2].content).text).toContain("/help");

    expect(sent[3].msgType).toBe("interactive");
    expect(sent[3].content).toContain("Tạo đơn Nghỉ phép");
    expect(sent[4].msgType).toBe("interactive");
    expect(sent[4].content).toContain("Tạo đơn Remote");
    expect(sent[5].msgType).toBe("interactive");
    expect(sent[5].content).toContain("Danh sách đơn của bạn");
    expect(sent[5].content).toContain("cancel_request");

    // 3 drafts saved in KV: free-text + /nghi + /remote
    const draftKeys = [...kv.store.keys()].filter((k) => k.startsWith("draft:"));
    expect(draftKeys).toHaveLength(3);
    for (const k of draftKeys) {
      expect(kv.store.get(k)?.ttl).toBe(86400);
    }

    expect(parseLogs).toHaveLength(1);
    expect(parseLogs[0].text).toBe("xin nghỉ mấy hôm tuần sau");
    expect(parseLogs[0].open_id).toBeUndefined();
  });

  it("sends pre-filled form card without calling Anthropic when parser returns half_unspecified", async () => {
    const sent: Array<{ msgType: string; content: string }> = [];
    const anthropicCalls: string[] = [];
    const kv = createMemoryKv();
    const env = makeValidEnv({ KV: kv });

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
                record_id: "r1",
                fields: {
                  open_id: "ou_1",
                  name: "A",
                  probation_pass_date: dateStrToMs("2025-01-01"),
                  active: true,
                },
              },
            ],
            has_more: false,
          },
        });
      }
      if (url.includes("api.anthropic.com")) {
        anthropicCalls.push(url);
        throw new Error("Should not call Anthropic API for half_unspecified");
      }
      if (url.includes("/im/v1/messages")) {
        const body = JSON.parse(init?.body as string);
        sent.push({ msgType: body.msg_type, content: body.content });
        return jsonResponse({ code: 0, data: { message_id: "om_1" } });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const now = new Date("2026-11-26T02:00:00Z"); // Thu 2026-11-26
    await handleImMessage({ openId: "ou_1", text: "mai cho em ở nhà nửa ngày nhé" }, env, {
      fetchFn: fetchMock,
      now,
    });
    await handleImMessage({ openId: "ou_1", text: "mai em nghỉ nửa ngày" }, env, {
      fetchFn: fetchMock,
      now,
    });

    expect(anthropicCalls).toHaveLength(0);
    expect(sent).toHaveLength(2);

    const remoteCard = JSON.parse(sent[0].content);
    expect(sent[0].msgType).toBe("interactive");
    expect(remoteCard.header.title.content).toBe("Tạo đơn Remote");
    expect(sent[0].content).toContain("2026-11-27");
    expect(sent[0].content).toContain(
      "Bạn muốn remote buổi sáng hay buổi chiều? Chọn buổi rồi bấm Xem lại nhé.",
    );

    const leaveCard = JSON.parse(sent[1].content);
    expect(sent[1].msgType).toBe("interactive");
    expect(leaveCard.header.title.content).toBe("Tạo đơn Nghỉ phép");
    expect(sent[1].content).toContain("2026-11-27");
    expect(sent[1].content).toContain(
      "Bạn muốn nghỉ buổi sáng hay buổi chiều? Chọn buổi rồi bấm Xem lại nhé.",
    );

    const draftKeys = [...kv.store.keys()].filter((k) => k.startsWith("draft:"));
    expect(draftKeys).toHaveLength(2);
    const drafts = draftKeys.map((k) => JSON.parse(kv.store.get(k)!.value));
    expect(drafts).toEqual(
      expect.arrayContaining([
        {
          openId: "ou_1",
          source: "form",
          req: {
            type: "remote",
            start: "2026-11-27",
            startPart: "morning",
            end: "2026-11-27",
            endPart: "morning",
          },
        },
        {
          openId: "ou_1",
          source: "form",
          req: {
            type: "leave",
            start: "2026-11-27",
            startPart: "morning",
            end: "2026-11-27",
            endPart: "morning",
          },
        },
      ]),
    );
  });

  it("calls AI fallback for no_type and ambiguous messages, but not for /phep or text > 300 chars", async () => {
    const aiPrompts: string[] = [];
    const sent: Array<{ msgType: string; content: string }> = [];
    const kv = createMemoryKv();
    const env = makeValidEnv({ KV: kv });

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
                record_id: "r1",
                fields: {
                  open_id: "ou_ai",
                  name: "AI User",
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
      if (url.includes("/tbl_pl/records/batch_create")) {
        return jsonResponse({ code: 0, data: { records: [{ record_id: "pl1", fields: {} }] } });
      }
      if (url.includes("api.anthropic.com/v1/messages")) {
        const body = JSON.parse(init?.body as string);
        const prompt = body.messages[0].content as string;
        aiPrompts.push(prompt);
        if (prompt.includes("ở với con")) {
          return jsonResponse({
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  type: "leave",
                  start: "2026-11-27",
                  startPart: "full",
                  end: "2026-11-27",
                  endPart: "full",
                  reason: "ở với con",
                }),
              },
            ],
          });
        }
        return jsonResponse({ content: [{ type: "text", text: JSON.stringify({ unclear: true }) }] });
      }
      if (url.includes("/im/v1/messages")) {
        const body = JSON.parse(init?.body as string);
        sent.push({ msgType: body.msg_type, content: body.content });
        return jsonResponse({ code: 0, data: { message_id: "om_1" } });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const now = new Date("2026-11-26T02:00:00Z");

    // 1. no_type -> calls AI and sends confirm card + saves draft
    await handleImMessage({ openId: "ou_ai", text: "mai cho em ở với con nhé" }, env, {
      fetchFn: fetchMock,
      now,
    });
    // 2. ambiguous -> calls AI
    await handleImMessage({ openId: "ou_ai", text: "xin nghỉ mấy hôm tuần sau" }, env, {
      fetchFn: fetchMock,
      now,
    });
    // 3. /phep -> must NOT call AI
    await handleImMessage({ openId: "ou_ai", text: "/phep" }, env, {
      fetchFn: fetchMock,
      now,
    });
    // 4. text > 300 chars -> must NOT call AI
    await handleImMessage({ openId: "ou_ai", text: `mai ${"a".repeat(300)}` }, env, {
      fetchFn: fetchMock,
      now,
    });
    // 5. unknown slash command -> must NOT call AI
    await handleImMessage({ openId: "ou_ai", text: "/unknown" }, env, {
      fetchFn: fetchMock,
      now,
    });

    expect(aiPrompts).toEqual(["mai cho em ở với con nhé", "xin nghỉ mấy hôm tuần sau"]);
    expect(sent[0].msgType).toBe("interactive");
    expect(sent[0].content).toContain("Xác nhận đơn Nghỉ phép");
    expect(sent[0].content).toContain("2026-11-27");
    expect(sent[1].msgType).toBe("text");
    expect(sent[2].msgType).toBe("interactive");
    expect(sent[3].msgType).toBe("text");
    expect(sent[4].msgType).toBe("text");
  });

  it("discards AI result and replies inactive when user is inactive on free-text message", async () => {
    const sent: string[] = [];
    const kv = createMemoryKv();
    const env = makeValidEnv({ KV: kv });

    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      if (url.includes("/auth/v3/tenant_access_token/internal")) {
        return jsonResponse({ code: 0, tenant_access_token: "t-1", expire: 7200 });
      }
      if (url.includes("/tbl_emp/records/search")) {
        return jsonResponse({
          code: 0,
          data: {
            items: [{ record_id: "r1", fields: { open_id: "ou_off", name: "Off", active: false } }],
            has_more: false,
          },
        });
      }
      if (url.includes("/tbl_cfg/records/search") || url.includes("/tbl_hol/records/search") || url.includes("/tbl_led/records/search")) {
        return jsonResponse({ code: 0, data: { items: [], has_more: false } });
      }
      if (url.includes("api.anthropic.com/v1/messages")) {
        return jsonResponse({
          content: [
            {
              type: "text",
              text: JSON.stringify({
                type: "leave",
                start: "2026-11-27",
                startPart: "full",
                end: "2026-11-27",
                endPart: "full",
              }),
            },
          ],
        });
      }
      if (url.includes("/im/v1/messages")) {
        const body = JSON.parse(init?.body as string);
        sent.push(JSON.parse(body.content).text);
        return jsonResponse({ code: 0, data: { message_id: "om_1" } });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    await handleImMessage({ openId: "ou_off", text: "mai cho em ở với con nhé" }, env, {
      fetchFn: fetchMock,
      now: new Date("2026-11-26T02:00:00Z"),
    });

    expect(sent).toEqual([inactiveUserReply("ou_off")]);
    expect([...kv.store.keys()].filter((k) => k.startsWith("draft:"))).toHaveLength(0);
  });

  it("fetches extra year on AI result outside [todayYear, todayYear+1]", async () => {
    const queriedLedgerYears: number[] = [];
    const sent: Array<{ msgType: string; content: string }> = [];
    const env = makeValidEnv();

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
                record_id: "r1",
                fields: {
                  open_id: "ou_future",
                  name: "Future",
                  probation_pass_date: dateStrToMs("2025-01-01"),
                  active: true,
                },
              },
            ],
            has_more: false,
          },
        });
      }
      if (url.includes("/tbl_cfg/records/search") || url.includes("/tbl_hol/records/search")) {
        return jsonResponse({ code: 0, data: { items: [], has_more: false } });
      }
      if (url.includes("/tbl_led/records/search")) {
        const body = JSON.parse(init?.body as string);
        const yearCond = body.filter.conditions.find(
          (c: { field_name: string }) => c.field_name === "year",
        );
        queriedLedgerYears.push(Number(yearCond?.value?.[0]));
        return jsonResponse({ code: 0, data: { items: [], has_more: false } });
      }
      if (url.includes("api.anthropic.com/v1/messages")) {
        return jsonResponse({
          content: [
            {
              type: "text",
              text: JSON.stringify({
                type: "remote",
                start: "2028-01-05",
                startPart: "full",
                end: "2028-01-05",
                endPart: "full",
              }),
            },
          ],
        });
      }
      if (url.includes("/im/v1/messages")) {
        const body = JSON.parse(init?.body as string);
        sent.push({ msgType: body.msg_type, content: body.content });
        return jsonResponse({ code: 0, data: { message_id: "om_1" } });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    await handleImMessage({ openId: "ou_future", text: "cho em làm xa đầu 2028 nhé" }, env, {
      fetchFn: fetchMock,
      now: new Date("2026-11-26T02:00:00Z"),
    });

    expect(queriedLedgerYears.sort()).toEqual([2026, 2027, 2028]);
    expect(sent).toHaveLength(1);
    expect(sent[0].content).toContain("2028-01-05");
  });

  it("keeps rule-ok Base fetch count <= baseline (4 cold, 1 warm) and saves draft before returning", async () => {
    const kv = createMemoryKv();
    const env = makeValidEnv({ KV: kv });
    const baseUrls: string[] = [];

    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.includes("/auth/v3/tenant_access_token/internal")) {
        return jsonResponse({ code: 0, tenant_access_token: "t-1", expire: 7200 });
      }
      if (url.includes("/bitable/")) {
        baseUrls.push(url);
      }
      if (url.includes("/tbl_emp/records/search")) {
        return jsonResponse({
          code: 0,
          data: {
            items: [
              {
                record_id: "r1",
                fields: {
                  open_id: "ou_fast",
                  name: "Fast",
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
      if (url.includes("/im/v1/messages")) {
        return jsonResponse({ code: 0, data: { message_id: "om_1" } });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const now = new Date("2026-11-26T02:00:00Z");

    // Cold cache: 4 Base calls (emp + cfg + hol + led)
    await handleImMessage({ openId: "ou_fast", text: "mai mình remote" }, env, {
      fetchFn: fetchMock,
      now,
    });
    expect(baseUrls).toHaveLength(4);
    expect([...kv.store.keys()].filter((k) => k.startsWith("draft:"))).toHaveLength(1);

    // Warm cache: only 1 Base call (ledger) — emp, cfg, hol all hit KV cache
    baseUrls.length = 0;
    await handleImMessage({ openId: "ou_fast", text: "mai mình remote" }, env, {
      fetchFn: fetchMock,
      now,
    });
    expect(baseUrls).toHaveLength(1);
    expect(baseUrls[0]).toContain("/tbl_led/");
    expect([...kv.store.keys()].filter((k) => k.startsWith("draft:"))).toHaveLength(2);
  });

  it("logs ai_fallback JSON lines with required fields and without user text, reason, or dates", async () => {
    const kv = createMemoryKv();
    const env = makeValidEnv({ KV: kv });
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});

    try {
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
                  record_id: "r1",
                  fields: {
                    open_id: "ou_log",
                    name: "Log User",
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
        if (url.includes("/tbl_pl/records/batch_create")) {
          return jsonResponse({ code: 0, data: { records: [{ record_id: "pl1", fields: {} }] } });
        }
        if (url.includes("api.anthropic.com/v1/messages")) {
          const body = JSON.parse(init?.body as string);
          const prompt = body.messages[0].content as string;
          if (prompt.includes("bí mật")) {
            return jsonResponse({
              content: [
                {
                  type: "text",
                  text: JSON.stringify({
                    type: "leave",
                    start: "2026-12-01",
                    startPart: "full",
                    end: "2026-12-01",
                    endPart: "full",
                    reason: "lý do riêng tư",
                  }),
                },
              ],
            });
          }
          if (prompt.includes("lỗi server")) {
            return new Response(JSON.stringify({ error: "server" }), { status: 503 });
          }
          return jsonResponse({ content: [{ type: "text", text: JSON.stringify({ unclear: true }) }] });
        }
        if (url.includes("/im/v1/messages")) {
          return jsonResponse({ code: 0, data: { message_id: "om_1" } });
        }
        throw new Error(`Unexpected fetch: ${url}`);
      });

      const now = new Date("2026-11-27T02:00:00Z");

      // Rule-parsed message should NOT emit ai_fallback log
      await handleImMessage({ openId: "ou_log", text: "remote ngày 1 tháng 12" }, env, {
        fetchFn: fetchMock,
        now,
      });

      // 1. no_type -> AI ok
      await handleImMessage({ openId: "ou_log", text: "mai cho em ở với con việc bí mật nhé" }, env, {
        fetchFn: fetchMock,
        now,
      });
      // 2. ambiguous -> AI unclear
      await handleImMessage({ openId: "ou_log", text: "xin nghỉ mấy hôm tuần sau" }, env, {
        fetchFn: fetchMock,
        now,
      });
      // 3. time_ambiguous -> AI error (HTTP 503)
      await handleImMessage({ openId: "ou_log", text: "đi trễ lúc 7h lỗi server" }, env, {
        fetchFn: fetchMock,
        now,
      });

      const aiLogs = logSpy.mock.calls
        .map((args) => {
          try {
            return JSON.parse(String(args[0])) as Record<string, unknown>;
          } catch {
            return null;
          }
        })
        .filter((entry): entry is Record<string, unknown> => entry?.action === "ai_fallback");

      expect(aiLogs).toHaveLength(3);
      expect(aiLogs[0]).toMatchObject({
        action: "ai_fallback",
        ruleReason: "no_type",
        result: "ok",
        type: "leave",
      });
      expect(typeof aiLogs[0].ms).toBe("number");

      expect(aiLogs[1]).toMatchObject({
        action: "ai_fallback",
        ruleReason: "ambiguous",
        result: "unclear",
      });
      expect(aiLogs[1].type).toBeUndefined();
      expect(typeof aiLogs[1].ms).toBe("number");

      expect(aiLogs[2]).toMatchObject({
        action: "ai_fallback",
        ruleReason: "time_ambiguous",
        result: "error",
        status: 503,
      });
      expect(typeof aiLogs[2].ms).toBe("number");

      const serialized = JSON.stringify(aiLogs);
      for (const forbidden of ["bí mật", "lý do riêng tư", "mấy hôm", "lỗi server", "2026-12-01", "ou_log"]) {
        expect(serialized).not.toContain(forbidden);
      }
      for (const entry of aiLogs) {
        expect(entry).not.toHaveProperty("text");
        expect(entry).not.toHaveProperty("reason");
        expect(entry).not.toHaveProperty("date");
        expect(entry).not.toHaveProperty("start");
        expect(entry).not.toHaveProperty("end");
      }
    } finally {
      logSpy.mockRestore();
    }
  });
});
