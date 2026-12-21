import { isAlreadySubscribedError, subscribe } from "../src/lark/approval";
import { getTenantAccessToken } from "../src/lark/auth";
import { createLarkClient, LarkApiError } from "../src/lark/client";
import { loadScriptEnv } from "./env";

const DEFAULT_APPROVAL_CODE_REMOTE = "72FA0E8B-4446-4E4B-8D05-66F151CE604C";
const DEFAULT_APPROVAL_CODE_LEAVE = "72A5FBFF-7F4C-4233-A0E5-E421E1E6276D";
const DEFAULT_APPROVAL_CODE_LATE = "B7D5CDAA-2BA8-4885-925D-F0AE035CE922";
const DEFAULT_APPROVAL_CODE_EARLY = "715C9766-AAFE-499A-9182-A415ECA818D9";

async function main(): Promise<void> {
  const env = loadScriptEnv();
  const codes: Array<{ kind: "remote" | "leave" | "late" | "early"; code: string }> = [
    {
      kind: "remote",
      code: process.env.APPROVAL_CODE_REMOTE?.trim() || DEFAULT_APPROVAL_CODE_REMOTE,
    },
    {
      kind: "leave",
      code: process.env.APPROVAL_CODE_LEAVE?.trim() || DEFAULT_APPROVAL_CODE_LEAVE,
    },
    {
      kind: "late",
      code: process.env.APPROVAL_CODE_LATE?.trim() || DEFAULT_APPROVAL_CODE_LATE,
    },
    {
      kind: "early",
      code: process.env.APPROVAL_CODE_EARLY?.trim() || DEFAULT_APPROVAL_CODE_EARLY,
    },
  ];

  const token = await getTenantAccessToken(env.domain, env.appId, env.appSecret);
  const client = createLarkClient(env.domain, token);

  let hadFailure = false;
  for (const { kind, code } of codes) {
    try {
      await subscribe(client, code);
      console.log(JSON.stringify({ approval: kind, approval_code: code, status: "subscribed" }));
    } catch (err) {
      if (isAlreadySubscribedError(err)) {
        console.log(
          JSON.stringify({ approval: kind, approval_code: code, status: "already_subscribed" }),
        );
      } else {
        hadFailure = true;
        if (err instanceof LarkApiError) {
          console.error(
            JSON.stringify({
              approval: kind,
              approval_code: code,
              status: "error",
              code: err.code,
              msg: err.msg,
            }),
          );
        } else {
          console.error(
            JSON.stringify({
              approval: kind,
              approval_code: code,
              status: "error",
              msg: err instanceof Error ? err.message : String(err),
            }),
          );
        }
      }
    }
  }

  if (hadFailure) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
