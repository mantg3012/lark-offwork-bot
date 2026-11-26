import type { KVNamespace } from "@cloudflare/workers-types";
import { DEFAULT_CONFIG, type PolicyConfig } from "../domain/types";
import { searchRecords } from "../lark/bitable";
import type { LarkClient } from "../lark/client";
import { readText } from "./fields";

export const CONFIG_CACHE_KEY = "config:policy";
export const CONFIG_CACHE_TTL_SEC = 600;

export interface ConfigRepo {
  getPolicyConfig(): Promise<PolicyConfig>;
}

function parseFinitePositive(raw: string | undefined, fallback: number): number {
  if (raw === undefined) return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

function parsePolicyMap(map: Map<string, string>): PolicyConfig {
  const timingRaw = map.get("ACCRUAL_TIMING");
  const accrualTiming =
    timingRaw === "start" || timingRaw === "end" ? timingRaw : DEFAULT_CONFIG.accrualTiming;

  const reserveRaw = map.get("RESERVE_PENDING_LEAVE");
  const reservePendingLeave =
    reserveRaw === "true"
      ? true
      : reserveRaw === "false"
        ? false
        : DEFAULT_CONFIG.reservePendingLeave;

  const cutoffRaw = map.get("PROBATION_CUTOFF_DAY");
  const cutoffNum = cutoffRaw !== undefined ? Number(cutoffRaw) : NaN;
  const probationCutoffDay =
    Number.isInteger(cutoffNum) && cutoffNum >= 1 && cutoffNum <= 31
      ? cutoffNum
      : DEFAULT_CONFIG.probationCutoffDay;

  return {
    annualQuota: parseFinitePositive(map.get("ANNUAL_QUOTA"), DEFAULT_CONFIG.annualQuota),
    monthlyAccrual: parseFinitePositive(map.get("MONTHLY_ACCRUAL"), DEFAULT_CONFIG.monthlyAccrual),
    remoteMonthlyCap: parseFinitePositive(
      map.get("REMOTE_MONTHLY_CAP"),
      DEFAULT_CONFIG.remoteMonthlyCap,
    ),
    accrualTiming,
    probationCutoffDay,
    reservePendingLeave,
  };
}

export function createConfigRepo(
  client: LarkClient,
  appToken: string,
  tableId: string,
  kv: KVNamespace,
): ConfigRepo {
  return {
    async getPolicyConfig(): Promise<PolicyConfig> {
      const cached = await kv.get(CONFIG_CACHE_KEY);
      if (cached) {
        try {
          const parsed = JSON.parse(cached) as Partial<PolicyConfig>;
          return { ...DEFAULT_CONFIG, ...parsed };
        } catch {
          // Ignore corrupted cache entry and reload from Bitable.
        }
      }

      const records = await searchRecords(client, appToken, tableId);
      const map = new Map<string, string>();
      for (const record of records) {
        const key = readText(record.fields.key)?.trim();
        const value = readText(record.fields.value)?.trim();
        if (key && value !== undefined) {
          map.set(key, value);
        }
      }

      const config = parsePolicyMap(map);
      await kv.put(CONFIG_CACHE_KEY, JSON.stringify(config), {
        expirationTtl: CONFIG_CACHE_TTL_SEC,
      });
      return config;
    },
  };
}
