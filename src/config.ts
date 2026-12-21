import type { KVNamespace } from "@cloudflare/workers-types";

export interface Env {
  KV: KVNamespace;
  LARK_APP_ID: string;
  LARK_APP_SECRET: string;
  LARK_VERIFICATION_TOKEN: string;
  LARK_ENCRYPT_KEY: string;
  ANTHROPIC_API_KEY: string;
  LARK_DOMAIN: string;
  TIMEZONE: string;
  BASE_APP_TOKEN: string;
  TABLE_EMPLOYEES: string;
  TABLE_REQUESTS: string;
  TABLE_LEDGER: string;
  TABLE_HOLIDAYS: string;
  TABLE_CONFIG: string;
  TABLE_PARSELOG: string;
  APPROVAL_CODE_REMOTE: string;
  APPROVAL_CODE_LEAVE: string;
  APPROVAL_CODE_LATE: string;
  APPROVAL_CODE_EARLY: string;
}
