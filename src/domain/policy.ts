import { accrued, entitlement } from "./accrual";
import { carryExpiryDate } from "./balance";
import { parseDate, roundAmount } from "./date";
import { DEFAULT_CONFIG, type DayEntry, type LedgerEntry, type PolicyConfig } from "./types";

export type CheckLeaveResult =
  | { ok: true }
  | { ok: false; date: string; shortBy: number };

export type CheckRemoteResult =
  | { ok: true }
  | { ok: false; year: number; month: number; approved: number; requested: number; cap: number };

const EPSILON = 1e-9;

/**
 * Verify a leave request against available leave (quota + carryover before expiry)
 * in every year it touches.
 * Counts existing `approved` leave entries, plus `pending` when `cfg.reservePendingLeave` is true.
 */
export function checkLeave(
  passDate: string | null,
  existing: readonly LedgerEntry[],
  newDays: readonly DayEntry[],
  cfg: PolicyConfig = DEFAULT_CONFIG,
): CheckLeaveResult {
  if (newDays.length === 0) {
    return { ok: true };
  }

  const touchedYears = new Set<number>();
  const newByYear = new Map<number, DayEntry[]>();

  for (const entry of newDays) {
    const { year } = parseDate(entry.date);
    touchedYears.add(year);
    const list = newByYear.get(year) ?? [];
    list.push(entry);
    newByYear.set(year, list);
  }

  const sortedYears = [...touchedYears].sort((a, b) => a - b);
  const maxYear = sortedYears[sortedYears.length - 1];
  const minLoopYear = Math.min(sortedYears[0], cfg.carryoverBaseYear);

  const existingByYear = new Map<number, DayEntry[]>();
  for (const entry of existing) {
    if (entry.type !== "leave") continue;
    if (entry.status !== "approved" && !(cfg.reservePendingLeave && entry.status === "pending")) {
      continue;
    }
    const { year } = parseDate(entry.date);
    if (year < minLoopYear || year > maxYear) continue;
    if (!touchedYears.has(year) && year < cfg.carryoverBaseYear) continue;
    const list = existingByYear.get(year) ?? [];
    list.push(entry);
    existingByYear.set(year, list);
  }

  let carry = 0;

  for (let year = minLoopYear; year <= maxYear; year++) {
    const isTouched = touchedYears.has(year);
    if (!isTouched && year < cfg.carryoverBaseYear) {
      continue;
    }

    const carryIn = year <= cfg.carryoverBaseYear ? 0 : carry;
    const expiry = carryExpiryDate(year, cfg);

    const combinedByDate = new Map<string, number>();
    for (const e of existingByYear.get(year) ?? []) {
      combinedByDate.set(e.date, roundAmount((combinedByDate.get(e.date) ?? 0) + e.amount));
    }
    for (const d of newByYear.get(year) ?? []) {
      combinedByDate.set(d.date, roundAmount((combinedByDate.get(d.date) ?? 0) + d.amount));
    }

    if (isTouched) {
      const sortedDates = [...combinedByDate.keys()].sort();
      let used = 0;
      let q1Used = 0;
      let fromQuota = 0;

      for (const date of sortedDates) {
        const amt = combinedByDate.get(date) ?? 0;
        used = roundAmount(used + amt);
        if (date <= expiry) {
          q1Used = roundAmount(q1Used + amt);
        }
        const carryUsed = roundAmount(Math.min(carryIn, q1Used));
        fromQuota = roundAmount(used - carryUsed);
        const allowed = cfg.advanceLeave
          ? entitlement(passDate, year, cfg)
          : accrued(passDate, year, parseDate(date).month, cfg);
        if (fromQuota > allowed + EPSILON) {
          return {
            ok: false,
            date,
            shortBy: roundAmount(fromQuota - allowed),
          };
        }
      }

      if (year >= cfg.carryoverBaseYear) {
        carry = Math.max(0, roundAmount(entitlement(passDate, year, cfg) - fromQuota));
      }
    } else {
      let used = 0;
      let q1Used = 0;
      for (const [date, amt] of combinedByDate.entries()) {
        used = roundAmount(used + amt);
        if (date <= expiry) {
          q1Used = roundAmount(q1Used + amt);
        }
      }
      const carryUsed = roundAmount(Math.min(carryIn, q1Used));
      const fromQuota = roundAmount(used - carryUsed);
      carry = Math.max(0, roundAmount(entitlement(passDate, year, cfg) - fromQuota));
    }
  }

  return { ok: true };
}

/**
 * Verify a remote request against the monthly remote cap in every month it touches.
 * Only `approved` remote entries count toward the cap.
 */
export function checkRemote(
  existing: readonly LedgerEntry[],
  newDays: readonly DayEntry[],
  cfg: PolicyConfig = DEFAULT_CONFIG,
): CheckRemoteResult {
  if (newDays.length === 0) {
    return { ok: true };
  }

  const requestedByMonth = new Map<string, { year: number; month: number; amount: number }>();

  for (const d of newDays) {
    const { year, month } = parseDate(d.date);
    const key = `${year}-${String(month).padStart(2, "0")}`;
    const bucket = requestedByMonth.get(key) ?? { year, month, amount: 0 };
    bucket.amount = roundAmount(bucket.amount + d.amount);
    requestedByMonth.set(key, bucket);
  }

  const approvedByMonth = new Map<string, number>();
  for (const e of existing) {
    if (e.type !== "remote" || e.status !== "approved") continue;
    const { year, month } = parseDate(e.date);
    const key = `${year}-${String(month).padStart(2, "0")}`;
    if (!requestedByMonth.has(key)) continue;
    approvedByMonth.set(key, roundAmount((approvedByMonth.get(key) ?? 0) + e.amount));
  }

  const sortedKeys = [...requestedByMonth.keys()].sort();
  for (const key of sortedKeys) {
    const reqBucket = requestedByMonth.get(key)!;
    const approved = approvedByMonth.get(key) ?? 0;
    const requested = reqBucket.amount;
    if (approved + requested > cfg.remoteMonthlyCap + EPSILON) {
      return {
        ok: false,
        year: reqBucket.year,
        month: reqBucket.month,
        approved,
        requested,
        cap: cfg.remoteMonthlyCap,
      };
    }
  }

  return { ok: true };
}
