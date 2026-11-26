import { accrued } from "./accrual";
import { parseDate, roundAmount } from "./date";
import { DEFAULT_CONFIG, type LedgerEntry, type PolicyConfig } from "./types";

export interface LeaveBalance {
  accrued: number;
  used: number;
  pending: number;
  remaining: number;
  annualQuota: number;
}

export interface RemoteUsage {
  approved: number;
  pending: number;
}

/**
 * Compute leave balance summary for the year/month of `today` ("YYYY-MM-DD").
 * `remaining = accrued(year, month) - approved leave in that year`.
 */
export function leaveBalance(
  passDate: string | null,
  existing: readonly LedgerEntry[],
  today: string,
  cfg: PolicyConfig = DEFAULT_CONFIG,
): LeaveBalance {
  const { year, month } = parseDate(today);
  const accruedTotal = accrued(passDate, year, month, cfg);

  let used = 0;
  let pending = 0;

  for (const entry of existing) {
    if (entry.type !== "leave") continue;
    const { year: entryYear } = parseDate(entry.date);
    if (entryYear !== year) continue;

    if (entry.status === "approved") {
      used = roundAmount(used + entry.amount);
    } else if (entry.status === "pending") {
      pending = roundAmount(pending + entry.amount);
    }
  }

  return {
    accrued: accruedTotal,
    used,
    pending,
    remaining: roundAmount(accruedTotal - used),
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
