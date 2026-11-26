import { describe, expect, it, vi } from "vitest";
import { listInstanceCodes } from "../src/lark/approval";
import { batchCreate, batchUpdate, searchRecords } from "../src/lark/bitable";
import { createLarkClient } from "../src/lark/client";
import { sendCard, sendText, updateCard } from "../src/lark/im";
import { getCachedTenantAccessToken, TOKEN_CACHE_KEY } from "../src/lark/token";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function createMemoryKv(): KVNamespace & {
  store: Map<string, { value: string; ttl?: number }>;
} {
  const store = new Map<string, { value: string; ttl?: number }>();
  return {
    store,
    async get(key: string) {
      return store.get(key)?.value ?? null;
    },
    async put(key: string, value: string, opts?: KVNamespacePutOptions) {
      store.set(key, { value, ttl: opts?.expirationTtl });
    },
  } as unknown as KVNamespace & { store: Map<string, { value: string; ttl?: number }> };
}

describe("token cache", () => {
  it("fetches token on miss, caches with TTL = expire - 300, and reuses on hit", async () => {
    const kv = createMemoryKv();
    const fetchMock = vi.fn<typeof fetch>(async () =>
      jsonResponse({ code: 0, msg: "ok", tenant_access_token: "t-cached-1", expire: 7200 }),
    );
    const env = {
      KV: kv,
      LARK_DOMAIN: "https://open.larksuite.com",
      LARK_APP_ID: "app_1",
      LARK_APP_SECRET: "sec_1",
    };

    const t1 = await getCachedTenantAccessToken(env, fetchMock);
    const t2 = await getCachedTenantAccessToken(env, fetchMock);

    expect(t1).toBe("t-cached-1");
    expect(t2).toBe("t-cached-1");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(kv.store.get(TOKEN_CACHE_KEY)).toEqual({ value: "t-cached-1", ttl: 6900 });
  });
});

describe("im helpers", () => {
  it("calls IM sendText, sendCard, and updateCard endpoints correctly", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      jsonResponse({ code: 0, msg: "ok", data: { message_id: "om_123" } }),
    );
    const client = createLarkClient("https://open.larksuite.com", "t-1", fetchMock);

    await sendText(client, "ou_user1", "hello");
    await sendCard(client, "ou_user1", { header: { title: "Card" } });
    await updateCard(client, "om_123", { header: { title: "Updated" } });

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock.mock.calls[0][0]).toBe(
      "https://open.larksuite.com/open-apis/im/v1/messages?receive_id_type=open_id",
    );
    expect(JSON.parse(fetchMock.mock.calls[0][1]?.body as string)).toEqual({
      receive_id: "ou_user1",
      msg_type: "text",
      content: JSON.stringify({ text: "hello" }),
    });
    expect(JSON.parse(fetchMock.mock.calls[1][1]?.body as string).msg_type).toBe("interactive");
    expect(fetchMock.mock.calls[2][0]).toBe(
      "https://open.larksuite.com/open-apis/im/v1/messages/om_123",
    );
    expect(fetchMock.mock.calls[2][1]?.method).toBe("PATCH");
  });
});

describe("bitable helpers", () => {
  it("searchRecords paginates until has_more is false", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({
          code: 0,
          data: {
            items: [{ record_id: "rec_1", fields: { a: 1 } }],
            has_more: true,
            page_token: "p2",
          },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          code: 0,
          data: {
            items: [{ record_id: "rec_2", fields: { a: 2 } }],
            has_more: false,
          },
        }),
      );
    const client = createLarkClient("https://open.larksuite.com", "t-1", fetchMock);

    const records = await searchRecords(client, "app_tok", "tbl_1");
    expect(records).toHaveLength(2);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1][0]).toContain("page_token=p2");
  });

  it("batchCreate and batchUpdate chunk payloads into batches of <= 500", async () => {
    const fetchMock = vi.fn<typeof fetch>(async (_url, init) => {
      const body = JSON.parse(init?.body as string) as { records: unknown[] };
      return jsonResponse({
        code: 0,
        data: {
          records: body.records.map((_, idx) => ({ record_id: `rec_${idx}`, fields: {} })),
        },
      });
    });
    const client = createLarkClient("https://open.larksuite.com", "t-1", fetchMock);

    const toCreate = Array.from({ length: 501 }, (_, i) => ({ fields: { idx: i } }));
    const created = await batchCreate(client, "app_tok", "tbl_1", toCreate);
    expect(created).toHaveLength(501);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(JSON.parse(fetchMock.mock.calls[0][1]?.body as string).records).toHaveLength(500);
    expect(JSON.parse(fetchMock.mock.calls[1][1]?.body as string).records).toHaveLength(1);

    fetchMock.mockClear();
    const toUpdate = Array.from({ length: 502 }, (_, i) => ({
      record_id: `rec_${i}`,
      fields: { status: "approved" },
    }));
    const updated = await batchUpdate(client, "app_tok", "tbl_1", toUpdate);
    expect(updated).toHaveLength(502);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe("approval helpers", () => {
  it("listInstanceCodes paginates with page_size 100 until has_more is false", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({
          code: 0,
          data: {
            instance_code_list: ["inst_1", "inst_2"],
            has_more: true,
            page_token: "tok_2",
          },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          code: 0,
          data: {
            instance_code_list: ["inst_3"],
            has_more: false,
          },
        }),
      );
    const client = createLarkClient("https://open.larksuite.com", "t-1", fetchMock);

    const codes = await listInstanceCodes(client, "APP_CODE_1", 1700000000000, 1700100000000);

    expect(codes).toEqual(["inst_1", "inst_2", "inst_3"]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0][0]).toBe(
      "https://open.larksuite.com/open-apis/approval/v4/instances?approval_code=APP_CODE_1&start_time=1700000000000&end_time=1700100000000&page_size=100",
    );
    expect(fetchMock.mock.calls[1][0]).toBe(
      "https://open.larksuite.com/open-apis/approval/v4/instances?approval_code=APP_CODE_1&start_time=1700000000000&end_time=1700100000000&page_size=100&page_token=tok_2",
    );
  });

  it("listInstanceCodes returns empty array when no instances exist", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      jsonResponse({
        code: 0,
        data: {
          has_more: false,
        },
      }),
    );
    const client = createLarkClient("https://open.larksuite.com", "t-1", fetchMock);

    const codes = await listInstanceCodes(client, "APP_CODE_2", 1000, 2000);
    expect(codes).toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
