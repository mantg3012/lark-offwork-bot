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
import type { TimeKind } from "../domain/timeRequest";
import type { DayEntry, ParsedRequest, PolicyConfig } from "../domain/types";
import type { LarkClient } from "../lark/client";
import { createConfigRepo } from "../repo/config";
import type { Employee } from "../repo/employees";
import { createHolidaysRepo } from "../repo/holidays";
import { createLedgerRepo, type LedgerRecord } from "../repo/ledger";
import type { RequestSource } from "../repo/requests";

export const DRAFT_TTL_SEC = 86400; // 24h
export const SUBMIT_LOCK_TTL_SEC = 86400; // 24h
export const CANCEL_LOCK_TTL_SEC = 300; // 5m

export interface LeaveDraftRecord {
  draftKind?: "leave_remote";
  openId: string;
  req: ParsedRequest;
  source: RequestSource;
}

export interface TimeDraftPayload {
  kind: TimeKind;
  date: string;
  time?: string;
  minutes?: number;
  reason?: string;
}

export interface TimeDraftRecord {
  draftKind: "time";
  openId: string;
  timeReq: TimeDraftPayload;
  source: RequestSource;
}

export type DraftRecord = LeaveDraftRecord | TimeDraftRecord;

export function isTimeDraft(draft: DraftRecord): draft is TimeDraftRecord {
  return draft.draftKind === "time";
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
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object") return null;
    const validSource =
      parsed.source === "rule" || parsed.source === "ai" || parsed.source === "form";
    if (typeof parsed.openId !== "string" || !validSource) {
      return null;
    }
    if (
      parsed.draftKind === "time" &&
      parsed.timeReq &&
      typeof parsed.timeReq === "object"
    ) {
      const tr = parsed.timeReq as Record<string, unknown>;
      if ((tr.kind === "late" || tr.kind === "early") && typeof tr.date === "string") {
        return parsed as unknown as TimeDraftRecord;
      }
      return null;
    }
    if (parsed.req && typeof parsed.req === "object") {
      return parsed as unknown as LeaveDraftRecord;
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

export const MAX_LEDGER_YEARS = 4;

/**
 * Compute years to fetch from Ledger so carryover can be evaluated from `carryoverBaseYear`
 * up to the maximum target year.
 * shortcut: capped at MAX_LEDGER_YEARS (4) parallel requests to stay within Worker subrequest
 * budget; advance `CARRYOVER_BASE_YEAR` in Base Config once history exceeds 4 years.
 */
export function ledgerYearsToFetch(
  targetYears: readonly number[],
  carryoverBaseYear: number,
): number[] {
  if (targetYears.length === 0) return [];
  const minTarget = Math.min(...targetYears);
  const maxTarget = Math.max(...targetYears);
  const startYear = Math.min(minTarget, carryoverBaseYear);
  const cappedStart = Math.max(startYear, maxTarget - MAX_LEDGER_YEARS + 1);
  const years: number[] = [];
  for (let y = cappedStart; y <= maxTarget; y++) {
    years.push(y);
  }
  return years;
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

export interface EvaluationData {
  cfg: PolicyConfig;
  holidays: ReadonlySet<string>;
  existing: readonly LedgerRecord[];
}

export interface PrefetchedEvaluationData {
  cfg: PolicyConfig;
  holidays: ReadonlySet<string>;
  holidayYears: readonly number[];
  existing: readonly LedgerRecord[];
  ledgerYears: readonly number[];
}

export async function loadEvaluationData(
  client: LarkClient,
  env: Env,
  employee: Employee,
  req: ParsedRequest,
  timeZone: string,
  prefetched?: PrefetchedEvaluationData,
): Promise<EvaluationData> {
  const neededHolidayYears = yearsInRange(req.start, req.end);

  const configRepo = createConfigRepo(client, env.BASE_APP_TOKEN, env.TABLE_CONFIG, env.KV);
  const holidaysRepo = createHolidaysRepo(
    client,
    env.BASE_APP_TOKEN,
    env.TABLE_HOLIDAYS,
    timeZone,
    env.KV,
  );
  const ledgerRepo = createLedgerRepo(client, env.BASE_APP_TOKEN, env.TABLE_LEDGER, timeZone);

  const cfg = prefetched ? prefetched.cfg : await configRepo.getPolicyConfig();
  const neededLedgerYears =
    req.type === "leave" && !employee.leaveExempt
      ? ledgerYearsToFetch(neededHolidayYears, cfg.carryoverBaseYear)
      : neededHolidayYears;

  const prefetchedHolidaySet = new Set(prefetched?.holidayYears ?? []);
  const prefetchedLedgerSet = new Set(prefetched?.ledgerYears ?? []);
  const missingHolidayYears = neededHolidayYears.filter((y) => !prefetchedHolidaySet.has(y));
  const missingLedgerYears = neededLedgerYears.filter((y) => !prefetchedLedgerSet.has(y));

  if (prefetched && missingHolidayYears.length === 0 && missingLedgerYears.length === 0) {
    return {
      cfg,
      holidays: prefetched.holidays,
      existing: prefetched.existing,
    };
  }

  const [extraHolidays, ...extraLedgerByYear] = await Promise.all([
    missingHolidayYears.length > 0 && env.BASE_APP_TOKEN && env.TABLE_HOLIDAYS
      ? holidaysRepo.listYears(missingHolidayYears)
      : Promise.resolve(new Set<string>()),
    ...missingLedgerYears.map((y) => ledgerRepo.listByOpenIdYear(employee.openId, y)),
  ]);

  const holidays = new Set<string>(prefetched?.holidays ?? []);
  for (const d of extraHolidays) {
    holidays.add(d);
  }
  const existing: LedgerRecord[] = [...(prefetched?.existing ?? []), ...extraLedgerByYear.flat()];

  return { cfg, holidays, existing };
}

export function evaluateRequestWithData(
  employee: Employee,
  requestId: string,
  req: ParsedRequest,
  today: string,
  data: EvaluationData,
): EvaluatedRequest {
  const { cfg, holidays, existing } = data;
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
    if (employee.leaveExempt) {
      const summary: ConfirmPolicySummary = { kind: "leave_exempt" };
      return {
        ok: true,
        days,
        totalDays,
        summary,
        card: buildConfirmCard({ requestId, req, totalDays, summary }),
      };
    }

    const check = checkLeave(employee.probationPassDate, existing, days, cfg);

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
      year: refYear,
      quota: balance.quota,
      used: balance.used,
      pending: balance.pending,
      carryRemaining: balance.carryRemaining,
      carryExpires: balance.carryExpires,
      remainingBefore: balance.remaining,
      remainingAfter: roundAmount(balance.remaining - daysInRefYear),
      ...(check.ok ? {} : { warning: { date: check.date, shortBy: check.shortBy } }),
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
  const firstDay = parseDate(days[0].date);
  const usage = remoteUsage(existing, firstDay.year, firstDay.month);
  const summary: ConfirmPolicySummary = {
    kind: "remote",
    year: firstDay.year,
    month: firstDay.month,
    approved: usage.approved,
    pending: usage.pending,
    cap: cfg.remoteMonthlyCap,
    ...(check.ok
      ? {}
      : {
          warning: {
            year: check.year,
            month: check.month,
            approved: check.approved,
            requested: check.requested,
            cap: check.cap,
          },
        }),
  };

  return {
    ok: true,
    days,
    totalDays,
    summary,
    card: buildConfirmCard({ requestId, req, totalDays, summary }),
  };
}

export async function evaluateRequest(
  client: LarkClient,
  env: Env,
  employee: Employee,
  requestId: string,
  req: ParsedRequest,
  today: string,
  timeZone: string,
  prefetched?: PrefetchedEvaluationData,
): Promise<EvaluatedRequest> {
  const data = await loadEvaluationData(client, env, employee, req, timeZone, prefetched);
  return evaluateRequestWithData(employee, requestId, req, today, data);
}
