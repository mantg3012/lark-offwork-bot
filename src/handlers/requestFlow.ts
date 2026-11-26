import type { KVNamespace } from "@cloudflare/workers-types";
import {
  buildConfirmCard,
  buildPolicyErrorCard,
  type ConfirmPolicySummary,
  type LarkCard,
  type PolicyViolation,
} from "../cards";
import type { Env } from "../config";
import { leaveBalance, remoteUsage } from "../domain/balance";
import { formatUTCDate, parseDate, roundAmount } from "../domain/date";
import { expandDays } from "../domain/days";
import { checkLeave, checkRemote } from "../domain/policy";
import type { DayEntry, ParsedRequest } from "../domain/types";
import type { LarkClient } from "../lark/client";
import { createConfigRepo } from "../repo/config";
import type { Employee } from "../repo/employees";
import { createHolidaysRepo } from "../repo/holidays";
import { createLedgerRepo, type LedgerRecord } from "../repo/ledger";
import type { RequestSource } from "../repo/requests";

export const DRAFT_TTL_SEC = 86400; // 24h
export const SUBMIT_LOCK_TTL_SEC = 86400; // 24h
export const CANCEL_LOCK_TTL_SEC = 300; // 5m

export interface DraftRecord {
  openId: string;
  req: ParsedRequest;
  source: RequestSource;
}

export function draftKey(requestId: string): string {
  return `draft:${requestId}`;
}

export function submitLockKey(requestId: string): string {
  return `submit:${requestId}`;
}

export function cancelLockKey(requestId: string): string {
  return `cancel:${requestId}`;
}

export async function saveDraft(
  kv: KVNamespace,
  requestId: string,
  draft: DraftRecord,
): Promise<void> {
  await kv.put(draftKey(requestId), JSON.stringify(draft), { expirationTtl: DRAFT_TTL_SEC });
}

export async function loadDraft(kv: KVNamespace, requestId: string): Promise<DraftRecord | null> {
  const raw = await kv.get(draftKey(requestId));
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<DraftRecord>;
    if (
      typeof parsed?.openId === "string" &&
      parsed.req &&
      typeof parsed.req === "object" &&
      (parsed.source === "rule" || parsed.source === "ai" || parsed.source === "form")
    ) {
      return parsed as DraftRecord;
    }
    return null;
  } catch {
    return null;
  }
}

export async function deleteDraft(kv: KVNamespace, requestId: string): Promise<void> {
  if (typeof kv.delete === "function") {
    await kv.delete(draftKey(requestId));
  }
}

export function yearsInRange(start: string, end: string): number[] {
  const startYear = parseDate(start).year;
  const endYear = parseDate(end).year;
  const years: number[] = [];
  for (let y = startYear; y <= endYear; y++) {
    years.push(y);
  }
  return years;
}

export function subtractDays(dateStr: string, days: number): string {
  const { year, month, day } = parseDate(dateStr);
  const ms = Date.UTC(year, month - 1, day) - days * 86_400_000;
  return formatUTCDate(new Date(ms));
}

export type EvaluatedRequest =
  | {
      ok: true;
      days: DayEntry[];
      totalDays: number;
      summary: ConfirmPolicySummary;
      card: LarkCard;
    }
  | {
      ok: false;
      days: DayEntry[];
      totalDays: number;
      violation: PolicyViolation;
      card: LarkCard;
    };

export async function evaluateRequest(
  client: LarkClient,
  env: Env,
  employee: Employee,
  requestId: string,
  req: ParsedRequest,
  today: string,
  timeZone: string,
): Promise<EvaluatedRequest> {
  const years = yearsInRange(req.start, req.end);

  const configRepo = createConfigRepo(client, env.BASE_APP_TOKEN, env.TABLE_CONFIG, env.KV);
  const holidaysRepo = createHolidaysRepo(client, env.BASE_APP_TOKEN, env.TABLE_HOLIDAYS, timeZone);
  const ledgerRepo = createLedgerRepo(client, env.BASE_APP_TOKEN, env.TABLE_LEDGER, timeZone);

  const [cfg, holidays, ...ledgerByYear] = await Promise.all([
    configRepo.getPolicyConfig(),
    env.BASE_APP_TOKEN && env.TABLE_HOLIDAYS
      ? holidaysRepo.listYears(years)
      : Promise.resolve(new Set<string>()),
    ...years.map((y) => ledgerRepo.listByOpenIdYear(employee.openId, y)),
  ]);

  const existing: LedgerRecord[] = ledgerByYear.flat();
  const days = expandDays(req, holidays);
  const totalDays = roundAmount(days.reduce((sum, d) => sum + d.amount, 0));

  if (days.length === 0) {
    const violation: PolicyViolation = { kind: "zero_days" };
    return {
      ok: false,
      days,
      totalDays,
      violation,
      card: buildPolicyErrorCard({ requestId, req, totalDays, violation }),
    };
  }

  if (req.type === "leave") {
    const check = checkLeave(employee.probationPassDate, existing, days, cfg);
    if (!check.ok) {
      const violation: PolicyViolation = {
        kind: "leave",
        date: check.date,
        shortBy: check.shortBy,
      };
      return {
        ok: false,
        days,
        totalDays,
        violation,
        card: buildPolicyErrorCard({ requestId, req, totalDays, violation }),
      };
    }

    const startYear = parseDate(req.start).year;
    const todayYear = parseDate(today).year;
    const refDate = startYear === todayYear && req.start <= today ? today : req.start;
    const refYear = parseDate(refDate).year;
    const balance = leaveBalance(employee.probationPassDate, existing, refDate, cfg);
    const daysInRefYear = roundAmount(
      days
        .filter((d) => parseDate(d.date).year === refYear)
        .reduce((sum, d) => sum + d.amount, 0),
    );
    const summary: ConfirmPolicySummary = {
      kind: "leave",
      remainingBefore: balance.remaining,
      remainingAfter: roundAmount(balance.remaining - daysInRefYear),
      pending: balance.pending,
      accrued: balance.accrued,
      annualQuota: balance.annualQuota,
    };

    return {
      ok: true,
      days,
      totalDays,
      summary,
      card: buildConfirmCard({ requestId, req, totalDays, summary }),
    };
  }

  // Remote
  const check = checkRemote(existing, days, cfg);
  if (!check.ok) {
    const violation: PolicyViolation = {
      kind: "remote",
      year: check.year,
      month: check.month,
      approved: check.approved,
      requested: check.requested,
      cap: check.cap,
    };
    return {
      ok: false,
      days,
      totalDays,
      violation,
      card: buildPolicyErrorCard({ requestId, req, totalDays, violation }),
    };
  }

  const firstDay = parseDate(days[0].date);
  const usage = remoteUsage(existing, firstDay.year, firstDay.month);
  const summary: ConfirmPolicySummary = {
    kind: "remote",
    year: firstDay.year,
    month: firstDay.month,
    approved: usage.approved,
    pending: usage.pending,
    cap: cfg.remoteMonthlyCap,
  };

  return {
    ok: true,
    days,
    totalDays,
    summary,
    card: buildConfirmCard({ requestId, req, totalDays, summary }),
  };
}
