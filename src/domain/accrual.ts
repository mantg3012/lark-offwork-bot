import { parseDate, roundAmount } from "./date";
import { DEFAULT_CONFIG, type PolicyConfig } from "./types";

/**
 * Compute cumulative leave days accrued in `year` up to `month` (1..12)
 * given the employee's probation pass date (or null if not yet passed).
 */
export function accrued(
  passDate: string | null,
  year: number,
  month: number,
  cfg: PolicyConfig = DEFAULT_CONFIG,
): number {
  if (!Number.isInteger(month) || month < 1 || month > 12) {
    throw new Error(`Invalid month ${month}, expected integer 1..12`);
  }
  if (passDate === null) {
    return 0;
  }

  const pass = parseDate(passDate);

  // Not yet passed by the target month
  if (pass.year > year || (pass.year === year && pass.month > month)) {
    return 0;
  }

  // Determine the first month of accrual in `year`
  let startMonth: number;
  if (pass.year < year) {
    startMonth = 1;
  } else {
    startMonth = pass.day <= cfg.probationCutoffDay ? pass.month : pass.month + 1;
  }

  const endMonth = cfg.accrualTiming === "start" ? month : month - 1;
  if (endMonth < startMonth) {
    return 0;
  }

  const months = endMonth - startMonth + 1;
  return Math.min(roundAmount(months * cfg.monthlyAccrual), cfg.annualQuota);
}

/**
 * Compute full-year leave entitlement in `year` (as of month 12)
 * given the employee's contract / probation pass date (or null).
 */
export function entitlement(
  passDate: string | null,
  year: number,
  cfg: PolicyConfig = DEFAULT_CONFIG,
): number {
  return accrued(passDate, year, 12, cfg);
}
