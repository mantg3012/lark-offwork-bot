import type { LarkClient } from "./client";

export interface SendMessageResponse {
  message_id?: string;
}

export async function sendText(
  client: LarkClient,
  openId: string,
  text: string,
): Promise<SendMessageResponse> {
  return client.request<SendMessageResponse>("POST", "/im/v1/messages", {
    query: { receive_id_type: "open_id" },
    body: {
      receive_id: openId,
      msg_type: "text",
      content: JSON.stringify({ text }),
    },
  });
}

export async function sendCard(
  client: LarkClient,
  openId: string,
  card: unknown,
): Promise<SendMessageResponse> {
  return client.request<SendMessageResponse>("POST", "/im/v1/messages", {
    query: { receive_id_type: "open_id" },
    body: {
      receive_id: openId,
      msg_type: "interactive",
      content: JSON.stringify(card),
    },
  });
}

export async function updateCard(
  client: LarkClient,
  messageId: string,
  card: unknown,
): Promise<void> {
  await client.request<unknown>("PATCH", `/im/v1/messages/${encodeURIComponent(messageId)}`, {
    body: {
      content: JSON.stringify(card),
    },
  });
}
