import { describe, expect, it } from "vitest";
import { leaveBalance, remoteUsage } from "../../src/domain/balance";
import { DEFAULT_CONFIG, type LedgerEntry, type PolicyConfig } from "../../src/domain/types";

const LEGACY_CONFIG: PolicyConfig = { ...DEFAULT_CONFIG, advanceLeave: false };

describe("leaveBalance", () => {
  it("preserves legacy monthly accrual behavior when advanceLeave = false", () => {
    const existing: LedgerEntry[] = [
      { date: "2025-12-20", amount: 2, type: "leave", status: "approved" }, // previous year
      { date: "2026-02-10", amount: 1, type: "leave", status: "approved" },
      { date: "2026-04-15", amount: 0.5, type: "leave", status: "approved" },
      { date: "2026-11-27", amount: 2, type: "leave", status: "pending" },
      { date: "2026-05-05", amount: 1, type: "leave", status: "rejected" },
      { date: "2026-06-05", amount: 1, type: "leave", status: "canceled" },
      { date: "2026-07-05", amount: 3, type: "remote", status: "approved" },
    ];

    // Pass 2026-03-10, today 2026-11-26 -> accrued = 9 (Mar..Nov)
    expect(leaveBalance("2026-03-10", existing, "2026-11-26", LEGACY_CONFIG)).toEqual({
      quota: 9,
      accrued: 9,
      used: 1.5,
      pending: 2,
      carryIn: 0,
      carryUsed: 0,
      carryRemaining: 0,
      carryExpires: "2026-03-31",
      remaining: 7.5,
      annualQuota: 12,
    });
  });

  it("computes full-year advance quota and remaining for tenured and new employees", () => {
    // Tenured employee (pass 2025-12-31), today 2026-11-26, used 7.4 -> quota 12, remaining 4.6
    const existing: LedgerEntry[] = [
      { date: "2026-01-01", amount: 7.4, type: "leave", status: "approved" },
    ];
    expect(leaveBalance("2025-12-31", existing, "2026-11-26", DEFAULT_CONFIG)).toEqual({
      quota: 12,
      accrued: 12,
      used: 7.4,
      pending: 0,
      carryIn: 0,
      carryUsed: 0,
      carryRemaining: 0,
      carryExpires: "2026-03-31",
      remaining: 4.6,
      annualQuota: 12,
    });

    // New hires in 2026
    expect(leaveBalance("2026-11-01", [], "2026-11-26", DEFAULT_CONFIG).quota).toBe(2);
    expect(leaveBalance("2026-11-20", [], "2026-11-26", DEFAULT_CONFIG).quota).toBe(1);
    expect(leaveBalance("2026-08-01", [], "2026-11-26", DEFAULT_CONFIG).quota).toBe(5);
  });

  it("computes carryover consumption before and after 31/03 expiry", () => {
    // 2026 quota 12, used 9 -> carryIn 2027 = 3
    const base2026: LedgerEntry[] = [
      { date: "2026-05-10", amount: 9, type: "leave", status: "approved" },
    ];

    // Used 2 days in Jan 2027
    const withJan2: LedgerEntry[] = [
      ...base2026,
      { date: "2027-01-15", amount: 2, type: "leave", status: "approved" },
    ];

    // Today 2027-02-10 (<= 2027-03-31): carryUsed 2, carryRemaining 1, remaining = 12 + 1
    expect(leaveBalance("2025-12-31", withJan2, "2027-02-10", DEFAULT_CONFIG)).toEqual({
      quota: 12,
      accrued: 12,
      used: 2,
      pending: 0,
      carryIn: 3,
      carryUsed: 2,
      carryRemaining: 1,
      carryExpires: "2027-03-31",
      remaining: 13,
      annualQuota: 12,
    });

    // Today 2027-04-02 (> 2027-03-31): carryRemaining 0, remaining = 12 - 0 = 12
    expect(leaveBalance("2025-12-31", withJan2, "2027-04-02", DEFAULT_CONFIG)).toEqual({
      quota: 12,
      accrued: 12,
      used: 2,
      pending: 0,
      carryIn: 3,
      carryUsed: 2,
      carryRemaining: 0,
      carryExpires: "2027-03-31",
      remaining: 12,
      annualQuota: 12,
    });

    // Used 5 days in Q1/2027 with carry 3 -> carryUsed 3, fromQuota 2, remaining 10
    const withQ1Five: LedgerEntry[] = [
      ...base2026,
      { date: "2027-01-15", amount: 2, type: "leave", status: "approved" },
      { date: "2027-03-10", amount: 3, type: "leave", status: "approved" },
    ];
    expect(leaveBalance("2025-12-31", withQ1Five, "2027-03-20", DEFAULT_CONFIG)).toEqual({
      quota: 12,
      accrued: 12,
      used: 5,
      pending: 0,
      carryIn: 3,
      carryUsed: 3,
      carryRemaining: 0,
      carryExpires: "2027-03-31",
      remaining: 10,
      annualQuota: 12,
    });

    // 2028 carryIn comes only from 2027 entitlement - fromQuota(2027), never from expired 2026 carry
    const bal2028 = leaveBalance("2025-12-31", withJan2, "2028-01-15", DEFAULT_CONFIG);
    expect(bal2028.carryIn).toBe(12);
    expect(bal2028.remaining).toBe(24);
  });

  it("does not carry negative balance into next year when overused", () => {
    const overused2026: LedgerEntry[] = [
      { date: "2026-06-01", amount: 14, type: "leave", status: "approved" },
    ];

    const bal2026 = leaveBalance("2025-12-31", overused2026, "2026-11-26", DEFAULT_CONFIG);
    expect(bal2026.remaining).toBe(-2);

    const bal2027 = leaveBalance("2025-12-31", overused2026, "2027-02-10", DEFAULT_CONFIG);
    expect(bal2027.carryIn).toBe(0);
    expect(bal2027.carryRemaining).toBe(0);
    expect(bal2027.remaining).toBe(12);
  });

  it("returns 0 quota and 0 remaining when employee has not passed probation", () => {
    expect(leaveBalance(null, [], "2026-11-26", DEFAULT_CONFIG)).toEqual({
      quota: 0,
      accrued: 0,
      used: 0,
      pending: 0,
      carryIn: 0,
      carryUsed: 0,
      carryRemaining: 0,
      carryExpires: "2026-03-31",
      remaining: 0,
      annualQuota: 12,
    });
  });
});

describe("remoteUsage", () => {
  it("sums approved and pending remote entries for the specified year and month", () => {
    const existing: LedgerEntry[] = [
      { date: "2026-11-02", amount: 1, type: "remote", status: "approved" },
      { date: "2026-11-03", amount: 0.5, type: "remote", status: "approved" },
      { date: "2026-11-26", amount: 1, type: "remote", status: "pending" },
      { date: "2026-11-27", amount: 0.5, type: "remote", status: "pending" },
      { date: "2026-11-10", amount: 1, type: "remote", status: "rejected" },
      { date: "2026-11-11", amount: 1, type: "remote", status: "canceled" },
      { date: "2026-11-12", amount: 2, type: "leave", status: "approved" },
      { date: "2026-10-15", amount: 3, type: "remote", status: "approved" },
      { date: "2025-11-15", amount: 2, type: "remote", status: "approved" },
    ];

    expect(remoteUsage(existing, 2026, 11)).toEqual({
      approved: 1.5,
      pending: 1.5,
    });
  });
});
