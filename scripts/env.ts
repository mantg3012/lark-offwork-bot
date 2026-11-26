import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";

export interface ScriptEnv {
  domain: string;
  appId: string;
  appSecret: string;
}

function requireNonEmpty(value: string | undefined, name: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`Missing or empty required env variable: ${name}`);
  }
  return value.trim();
}

export function loadScriptEnv(): ScriptEnv {
  try {
    // .dev.vars must win over the shell: process.loadEnvFile keeps existing vars, and a shell LARK_APP_ID of another app caused 99991672.
    Object.assign(process.env, parseEnv(readFileSync(".dev.vars", "utf8")));
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    if (code !== "ENOENT") {
      console.error(`Failed to load .dev.vars: ${err instanceof Error ? err.message : String(err)}`);
      process.exit(1);
    }
  }

  try {
    const appId = requireNonEmpty(process.env.LARK_APP_ID, "LARK_APP_ID");
    const appSecret = requireNonEmpty(process.env.LARK_APP_SECRET, "LARK_APP_SECRET");
    const domain = (process.env.LARK_DOMAIN?.trim() || "https://open.larksuite.com").replace(/\/+$/, "");

    return {
      domain,
      appId,
      appSecret,
    };
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}
