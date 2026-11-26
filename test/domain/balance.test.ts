import { describe, expect, it } from "vitest";
import { leaveBalance, remoteUsage } from "../../src/domain/balance";
import { DEFAULT_CONFIG, type LedgerEntry } from "../../src/domain/types";

describe("leaveBalance", () => {
  it("computes accrued, used, pending, remaining, and annualQuota for current year", () => {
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
    expect(leaveBalance("2026-03-10", existing, "2026-11-26", DEFAULT_CONFIG)).toEqual({
      accrued: 9,
      used: 1.5,
      pending: 2,
      remaining: 7.5,
      annualQuota: 12,
    });
  });

  it("returns 0 accrued and 0 remaining when employee has not passed probation", () => {
    expect(leaveBalance(null, [], "2026-11-26", DEFAULT_CONFIG)).toEqual({
      accrued: 0,
      used: 0,
      pending: 0,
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
