import { describe, expect, it } from "vitest";
import { accrued, entitlement } from "../../src/domain/accrual";
import { DEFAULT_CONFIG, type PolicyConfig } from "../../src/domain/types";

describe("accrued", () => {
  it("returns 0 when employee has not passed probation", () => {
    expect(accrued(null, 2026, 6, DEFAULT_CONFIG)).toBe(0);
    expect(accrued("2026-07-01", 2026, 6, DEFAULT_CONFIG)).toBe(0);
    expect(accrued("2027-01-01", 2026, 12, DEFAULT_CONFIG)).toBe(0);
  });

  it("handles probation pass on day 10 (<= cutoff 15) vs day 20 (> cutoff 15)", () => {
    // Pass 2026-03-10 -> starts accruing in month 3
    expect(accrued("2026-03-10", 2026, 2, DEFAULT_CONFIG)).toBe(0);
    expect(accrued("2026-03-10", 2026, 3, DEFAULT_CONFIG)).toBe(1);
    expect(accrued("2026-03-10", 2026, 5, DEFAULT_CONFIG)).toBe(3);
    expect(accrued("2026-03-10", 2026, 12, DEFAULT_CONFIG)).toBe(10);

    // Exact cutoff day 15 counts the pass month
    expect(accrued("2026-03-15", 2026, 3, DEFAULT_CONFIG)).toBe(1);

    // Pass 2026-03-20 -> starts accruing in month 4
    expect(accrued("2026-03-20", 2026, 3, DEFAULT_CONFIG)).toBe(0);
    expect(accrued("2026-03-20", 2026, 4, DEFAULT_CONFIG)).toBe(1);
    expect(accrued("2026-03-20", 2026, 12, DEFAULT_CONFIG)).toBe(9);

    // Pass 2026-12-20 -> 0 in 2026
    expect(accrued("2026-12-20", 2026, 12, DEFAULT_CONFIG)).toBe(0);
  });

  it("starts from month 1 when probation was passed in a previous year", () => {
    expect(accrued("2025-05-20", 2026, 1, DEFAULT_CONFIG)).toBe(1);
    expect(accrued("2025-12-25", 2026, 1, DEFAULT_CONFIG)).toBe(1);
    expect(accrued("2025-12-25", 2026, 12, DEFAULT_CONFIG)).toBe(12);
  });

  it("distinguishes accrualTiming 'start' vs 'end'", () => {
    const endCfg: PolicyConfig = { ...DEFAULT_CONFIG, accrualTiming: "end" };

    // Passed previous year
    expect(accrued("2025-06-10", 2026, 1, endCfg)).toBe(0);
    expect(accrued("2025-06-10", 2026, 2, endCfg)).toBe(1);
    expect(accrued("2025-06-10", 2026, 12, endCfg)).toBe(11);

    // Passed 2026-03-10 -> starts accruing month 3, credited at end of month 3 (available in month 4)
    expect(accrued("2026-03-10", 2026, 3, endCfg)).toBe(0);
    expect(accrued("2026-03-10", 2026, 4, endCfg)).toBe(1);

    // Passed 2026-03-20 -> starts accruing month 4, credited at end of month 4 (available in month 5)
    expect(accrued("2026-03-20", 2026, 4, endCfg)).toBe(0);
    expect(accrued("2026-03-20", 2026, 5, endCfg)).toBe(1);
  });

  it("caps accrued leave at annualQuota", () => {
    const cfg: PolicyConfig = { ...DEFAULT_CONFIG, monthlyAccrual: 2, annualQuota: 12 };
    expect(accrued("2025-01-01", 2026, 6, cfg)).toBe(12);
    expect(accrued("2025-01-01", 2026, 10, cfg)).toBe(12);
  });
});

describe("entitlement", () => {
  it("computes full-year leave entitlement from contract/pass date with cutoff rule", () => {
    expect(entitlement("2025-12-31", 2026, DEFAULT_CONFIG)).toBe(12);
    expect(entitlement("2026-11-01", 2026, DEFAULT_CONFIG)).toBe(2);
    expect(entitlement("2026-11-20", 2026, DEFAULT_CONFIG)).toBe(1);
    expect(entitlement("2026-08-01", 2026, DEFAULT_CONFIG)).toBe(5);
    expect(entitlement("2026-12-20", 2026, DEFAULT_CONFIG)).toBe(0);
    expect(entitlement(null, 2026, DEFAULT_CONFIG)).toBe(0);
  });
});
