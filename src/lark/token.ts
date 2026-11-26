import type { KVNamespace } from "@cloudflare/workers-types";
import { getTenantAccessTokenWithExpiry } from "./auth";

export const TOKEN_CACHE_KEY = "lark:token";
const REFRESH_MARGIN_SEC = 300;
const MIN_KV_TTL_SEC = 60;

export interface TokenEnv {
  KV: KVNamespace;
  LARK_DOMAIN: string;
  LARK_APP_ID: string;
  LARK_APP_SECRET: string;
}

export async function getCachedTenantAccessToken(
  env: TokenEnv,
  fetchFn: typeof fetch = fetch,
): Promise<string> {
  const cached = await env.KV.get(TOKEN_CACHE_KEY);
  if (cached) {
    return cached;
  }

  const { token, expire } = await getTenantAccessTokenWithExpiry(
    env.LARK_DOMAIN,
    env.LARK_APP_ID,
    env.LARK_APP_SECRET,
    fetchFn,
  );

  const ttl = Math.max(MIN_KV_TTL_SEC, expire - REFRESH_MARGIN_SEC);
  await env.KV.put(TOKEN_CACHE_KEY, token, { expirationTtl: ttl });
  return token;
}
