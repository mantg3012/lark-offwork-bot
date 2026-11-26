import { accrued } from "./accrual";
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
 * Verify a leave request against accrued leave in every year it touches.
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

  const existingByYear = new Map<number, DayEntry[]>();
  for (const entry of existing) {
    if (entry.type !== "leave") continue;
    if (entry.status !== "approved" && !(cfg.reservePendingLeave && entry.status === "pending")) {
      continue;
    }
    const { year } = parseDate(entry.date);
    if (!touchedYears.has(year)) continue;
    const list = existingByYear.get(year) ?? [];
    list.push(entry);
    existingByYear.set(year, list);
  }

  const sortedYears = [...touchedYears].sort((a, b) => a - b);

  for (const year of sortedYears) {
    const combinedByDate = new Map<string, number>();
    for (const e of existingByYear.get(year) ?? []) {
      combinedByDate.set(e.date, (combinedByDate.get(e.date) ?? 0) + e.amount);
    }
    for (const d of newByYear.get(year) ?? []) {
      combinedByDate.set(d.date, (combinedByDate.get(d.date) ?? 0) + d.amount);
    }

    const sortedDates = [...combinedByDate.keys()].sort();
    let used = 0;

    for (const date of sortedDates) {
      used = roundAmount(used + (combinedByDate.get(date) ?? 0));
      const { month } = parseDate(date);
      const allowed = accrued(passDate, year, month, cfg);
      if (used > allowed + EPSILON) {
        return {
          ok: false,
          date,
          shortBy: roundAmount(used - allowed),
        };
      }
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
