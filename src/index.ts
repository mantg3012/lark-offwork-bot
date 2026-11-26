import type { Env } from "./config";
import { handleApprovalEvent } from "./handlers/approval";
import { handleCardAction, parseCardActionEvent } from "./handlers/card";
import {
  decodeRawLarkPayload,
  extractEventId,
  handleImMessage,
  parseImMessageEvent,
} from "./handlers/message";
import { EventAuthError, EventFormatError, parseLarkEvent } from "./lark/event";

const WEBHOOK_ROUTES = new Set(["/lark/events", "/lark/card"]);
const DEDUPE_TTL_SEC = 86400; // 24h

export default {
  async fetch(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(req.url);
    if (req.method !== "POST" || !WEBHOOK_ROUTES.has(url.pathname)) {
      return new Response("Not found", { status: 404 });
    }

    const raw = await req.text();

    let ev;
    try {
      ev = await parseLarkEvent(raw, req.headers, {
        encryptKey: env.LARK_ENCRYPT_KEY,
        verificationToken: env.LARK_VERIFICATION_TOKEN,
      });
    } catch (err) {
      if (err instanceof EventAuthError) {
        return new Response("Unauthorized", { status: 401 });
      }
      if (err instanceof EventFormatError) {
        return new Response("Bad request", { status: 400 });
      }
      throw err;
    }

    if (ev.kind === "challenge") {
      return Response.json({ challenge: ev.challenge });
    }

    const eventType = ev.kind === "other" ? ev.eventType : ev.kind;
    console.log(
      JSON.stringify({
        action: "event_received",
        route: url.pathname,
        kind: ev.kind,
        eventType,
      }),
    );

    const payload = await decodeRawLarkPayload(raw, env.LARK_ENCRYPT_KEY);
    if (payload) {
      const eventId = extractEventId(payload);
      if (eventId) {
        const dedupeKey = `evt:${eventId}`;
        const seen = await env.KV.get(dedupeKey);
        if (seen !== null) {
          return Response.json({});
        }
        await env.KV.put(dedupeKey, "1", { expirationTtl: DEDUPE_TTL_SEC });
      }

      const cardAction = parseCardActionEvent(payload);
      if (cardAction) {
        const cardResponse = await handleCardAction(cardAction, env, ctx);
        return Response.json(cardResponse);
      }

      if (ev.kind === "approval_instance") {
        ctx.waitUntil(
          handleApprovalEvent(
            {
              approvalCode: ev.approvalCode,
              instanceCode: ev.instanceCode,
              status: ev.status,
            },
            env,
          ).catch((err) => {
            console.error(
              JSON.stringify({
                action: "handle_approval_event_error",
                error: err instanceof Error ? err.message : String(err),
              }),
            );
          }),
        );
        return Response.json({});
      }

      const imMsg = parseImMessageEvent(payload);
      if (imMsg) {
        ctx.waitUntil(
          handleImMessage(imMsg, env).catch((err) => {
            console.error(
              JSON.stringify({
                action: "handle_im_message_error",
                error: err instanceof Error ? err.message : String(err),
              }),
            );
          }),
        );
      }
    }

    return Response.json({});
  },
} satisfies ExportedHandler<Env>;
