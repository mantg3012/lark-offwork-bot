import { type LarkClient, LarkApiError } from "./client";

export interface ApprovalInstance {
  approval_code: string;
  status: string;
  open_id: string;
  form: string;
  reverted?: boolean;
}

interface ListInstancesData {
  instance_code_list?: string[];
  page_token?: string;
  has_more?: boolean;
}

const LIST_PAGE_SIZE = 100;

const ALREADY_SUBSCRIBED_CODES = new Set([60007, 1390007]);

export function isAlreadySubscribedError(err: unknown): boolean {
  if (!(err instanceof LarkApiError)) return false;
  if (ALREADY_SUBSCRIBED_CODES.has(err.code)) return true;
  return /already.*subscrib|subscrib.*exist/i.test(err.msg);
}

export async function createInstance(
  client: LarkClient,
  code: string,
  openId: string,
  form: string,
): Promise<string> {
  const res = await client.request<{ instance_code?: unknown }>("POST", "/approval/v4/instances", {
    body: {
      approval_code: code,
      open_id: openId,
      form,
    },
  });
  if (typeof res?.instance_code !== "string" || !res.instance_code.trim()) {
    throw new Error("Approval createInstance response missing instance_code");
  }
  return res.instance_code;
}

export async function cancelInstance(
  client: LarkClient,
  code: string,
  instanceCode: string,
  openId: string,
): Promise<void> {
  await client.request<Record<string, unknown>>("POST", "/approval/v4/instances/cancel", {
    query: { user_id_type: "open_id" },
    body: {
      approval_code: code,
      instance_code: instanceCode,
      user_id: openId,
    },
  });
}

export async function listInstanceCodes(
  client: LarkClient,
  approvalCode: string,
  startMs: number,
  endMs: number,
): Promise<string[]> {
  const all: string[] = [];
  let pageToken: string | undefined;

  while (true) {
    const data = await client.request<ListInstancesData>("GET", "/approval/v4/instances", {
      query: {
        approval_code: approvalCode,
        start_time: String(startMs),
        end_time: String(endMs),
        page_size: LIST_PAGE_SIZE,
        page_token: pageToken,
      },
    });

    if (Array.isArray(data?.instance_code_list)) {
      all.push(...data.instance_code_list);
    }

    if (!data?.has_more || !data.page_token) {
      break;
    }
    pageToken = data.page_token;
  }

  return all;
}

export async function getInstance(
  client: LarkClient,
  instanceCode: string,
): Promise<ApprovalInstance> {
  const res = await client.request<Partial<ApprovalInstance>>(
    "GET",
    `/approval/v4/instances/${encodeURIComponent(instanceCode)}`,
    {
      query: { user_id_type: "open_id" },
    },
  );
  return {
    approval_code: typeof res?.approval_code === "string" ? res.approval_code : "",
    status: typeof res?.status === "string" ? res.status : "",
    open_id: typeof res?.open_id === "string" ? res.open_id : "",
    form: typeof res?.form === "string" ? res.form : "",
    ...(typeof res?.reverted === "boolean" ? { reverted: res.reverted } : {}),
  };
}

export async function subscribe(client: LarkClient, code: string): Promise<void> {
  await client.request<Record<string, unknown>>(
    "POST",
    `/approval/v4/approvals/${encodeURIComponent(code)}/subscribe`,
  );
}
