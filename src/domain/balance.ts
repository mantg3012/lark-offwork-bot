import { accrued, entitlement } from "./accrual";
import { parseDate, roundAmount } from "./date";
import { DEFAULT_CONFIG, type DayEntry, type LedgerEntry, type PolicyConfig } from "./types";

export interface LeaveBalance {
  quota: number;
  accrued: number;
  used: number;
  pending: number;
  carryIn: number;
  carryUsed: number;
  carryRemaining: number;
  carryExpires: string;
  remaining: number;
  annualQuota: number;
}

export interface RemoteUsage {
  approved: number;
  pending: number;
}

/** Format carryover expiry date for `year` as "YYYY-MM-DD". */
export function carryExpiryDate(year: number, cfg: PolicyConfig = DEFAULT_CONFIG): string {
  return `${year}-${cfg.carryoverExpiry}`;
}

/**
 * Compute unused leave carried into `targetYear` recursively from `cfg.carryoverBaseYear`.
 * `carryIn(base) = 0`; overused leave in a year never carries negative into the next year.
 */
export function computeYearCarryIn(
  passDate: string | null,
  entriesByYear: ReadonlyMap<number, readonly DayEntry[]>,
  targetYear: number,
  cfg: PolicyConfig = DEFAULT_CONFIG,
): number {
  if (targetYear <= cfg.carryoverBaseYear) {
    return 0;
  }

  let carry = 0;
  for (let y = cfg.carryoverBaseYear; y < targetYear; y++) {
    const expiry = carryExpiryDate(y, cfg);
    const yearEntries = entriesByYear.get(y) ?? [];
    let usedTotal = 0;
    let q1Used = 0;
    for (const e of yearEntries) {
      usedTotal = roundAmount(usedTotal + e.amount);
      if (e.date <= expiry) {
        q1Used = roundAmount(q1Used + e.amount);
      }
    }
    const carryUsed = roundAmount(Math.min(carry, q1Used));
    const fromQuota = roundAmount(usedTotal - carryUsed);
    const yearEntitlement = entitlement(passDate, y, cfg);
    carry = Math.max(0, roundAmount(yearEntitlement - fromQuota));
  }
  return carry;
}

/**
 * Compute leave balance summary for the year/month of `today` ("YYYY-MM-DD").
 * `existing` should cover all years from `cfg.carryoverBaseYear` through the year of `today`.
 * Counts `approved` leave entries toward `used`, carryover consumption, and `remaining`;
 * reports `pending` separately.
 */
export function leaveBalance(
  passDate: string | null,
  existing: readonly LedgerEntry[],
  today: string,
  cfg: PolicyConfig = DEFAULT_CONFIG,
): LeaveBalance {
  const { year, month } = parseDate(today);
  const quota = cfg.advanceLeave
    ? entitlement(passDate, year, cfg)
    : accrued(passDate, year, month, cfg);
  const carryExpires = carryExpiryDate(year, cfg);

  const approvedByYear = new Map<number, DayEntry[]>();
  let used = 0;
  let q1Used = 0;
  let pending = 0;

  for (const entry of existing) {
    if (entry.type !== "leave") continue;
    const { year: entryYear } = parseDate(entry.date);

    if (entry.status === "approved") {
      if (entryYear >= cfg.carryoverBaseYear && entryYear < year) {
        const list = approvedByYear.get(entryYear) ?? [];
        list.push(entry);
        approvedByYear.set(entryYear, list);
      } else if (entryYear === year) {
        used = roundAmount(used + entry.amount);
        if (entry.date <= carryExpires) {
          q1Used = roundAmount(q1Used + entry.amount);
        }
      }
    } else if (entry.status === "pending" && entryYear === year) {
      pending = roundAmount(pending + entry.amount);
    }
  }

  const carryIn = computeYearCarryIn(passDate, approvedByYear, year, cfg);
  const carryUsed = roundAmount(Math.min(carryIn, q1Used));
  const fromQuota = roundAmount(used - carryUsed);
  const carryRemaining = today <= carryExpires ? roundAmount(carryIn - carryUsed) : 0;
  const remaining = roundAmount(quota - fromQuota + carryRemaining);

  return {
    quota,
    accrued: quota,
    used,
    pending,
    carryIn,
    carryUsed,
    carryRemaining,
    carryExpires,
    remaining,
    annualQuota: cfg.annualQuota,
  };
}

/**
 * Compute remote days approved and pending in the given `year` and `month` (1..12).
 */
export function remoteUsage(
  existing: readonly LedgerEntry[],
  year: number,
  month: number,
): RemoteUsage {
  if (!Number.isInteger(month) || month < 1 || month > 12) {
    throw new Error(`Invalid month ${month}, expected integer 1..12`);
  }

  let approved = 0;
  let pending = 0;

  for (const entry of existing) {
    if (entry.type !== "remote") continue;
    const parts = parseDate(entry.date);
    if (parts.year !== year || parts.month !== month) continue;

    if (entry.status === "approved") {
      approved = roundAmount(approved + entry.amount);
    } else if (entry.status === "pending") {
      pending = roundAmount(pending + entry.amount);
    }
  }

  return { approved, pending };
}
