import { describe, expect, it } from "vitest";
import { checkLeave, checkRemote } from "../../src/domain/policy";
import { DEFAULT_CONFIG, type LedgerEntry, type PolicyConfig } from "../../src/domain/types";

const LEGACY_CONFIG: PolicyConfig = { ...DEFAULT_CONFIG, advanceLeave: false };

describe("checkLeave (advanceLeave = false, legacy)", () => {
  it("blocks in the middle of a multi-day leave on the exact violating day", () => {
    // Passed 2026-01-10 -> by May (month 5), accrued = 5 days
    // Already approved: 3 days in Feb/Mar
    const existing: LedgerEntry[] = [
      { date: "2026-02-10", amount: 1, type: "leave", status: "approved" },
      { date: "2026-02-11", amount: 1, type: "leave", status: "approved" },
      { date: "2026-03-05", amount: 1, type: "leave", status: "approved" },
    ];

    // Request 3 days in May: 2026-05-11 (4), 2026-05-12 (5), 2026-05-13 (6 > 5!)
    const res = checkLeave(
      "2026-01-10",
      existing,
      [
        { date: "2026-05-11", amount: 1 },
        { date: "2026-05-12", amount: 1 },
        { date: "2026-05-13", amount: 1 },
      ],
      LEGACY_CONFIG,
    );

    expect(res).toEqual({ ok: false, date: "2026-05-13", shortBy: 1 });
  });

  it("blocks on exact half-day violation in the middle of a range", () => {
    // Accrued in month 2 = 2. Existing approved = 0.5.
    const existing: LedgerEntry[] = [
      { date: "2026-02-02", amount: 0.5, type: "leave", status: "approved" },
    ];
    // Requesting 2 days: 2026-02-09 (1.5), 2026-02-10 (2.5 > 2)
    const res = checkLeave(
      "2025-06-01",
      existing,
      [
        { date: "2026-02-09", amount: 1 },
        { date: "2026-02-10", amount: 1 },
      ],
      LEGACY_CONFIG,
    );

    expect(res).toEqual({ ok: false, date: "2026-02-10", shortBy: 0.5 });
  });

  it("respects reservePendingLeave and ignores rejected, canceled, and remote entries", () => {
    // Passed 2026-01-10 -> accrued in Feb = 2
    const existing: LedgerEntry[] = [
      { date: "2026-02-02", amount: 1, type: "leave", status: "approved" },
      { date: "2026-02-03", amount: 1, type: "leave", status: "pending" },
      { date: "2026-02-04", amount: 1, type: "leave", status: "rejected" },
      { date: "2026-02-05", amount: 1, type: "leave", status: "canceled" },
      { date: "2026-02-06", amount: 1, type: "remote", status: "approved" },
    ];

    const newDays = [{ date: "2026-02-10", amount: 0.5 }];

    expect(checkLeave("2026-01-10", existing, newDays, LEGACY_CONFIG)).toEqual({
      ok: false,
      date: "2026-02-10",
      shortBy: 0.5,
    });

    const noReserveCfg: PolicyConfig = { ...LEGACY_CONFIG, reservePendingLeave: false };
    expect(checkLeave("2026-01-10", existing, newDays, noReserveCfg)).toEqual({ ok: true });
  });

  it("checks cross-year requests per year when 2026 quota is fully used (carryIn = 0)", () => {
    // Passed 2026-06-20 -> starts accruing in July (month 7) -> 2026 Dec accrued = 6.
    // Used 5 in Dec 2026 + 1 new on 2026-12-31 = 6 -> 0 carryIn for 2027.
    // In Jan 2027 -> accrued = 1.
    const existing: LedgerEntry[] = [
      { date: "2026-12-01", amount: 1, type: "leave", status: "approved" },
      { date: "2026-12-02", amount: 1, type: "leave", status: "approved" },
      { date: "2026-12-03", amount: 1, type: "leave", status: "approved" },
      { date: "2026-12-04", amount: 1, type: "leave", status: "approved" },
      { date: "2026-12-07", amount: 1, type: "leave", status: "approved" },
    ];

    // 2026-12-31 (1 day in 2026 -> 6 <= 6 OK) + 2027-01-01 (1 day in 2027 -> 1 <= 1 OK)
    expect(
      checkLeave(
        "2026-06-20",
        existing,
        [
          { date: "2026-12-31", amount: 1 },
          { date: "2027-01-01", amount: 1 },
        ],
        LEGACY_CONFIG,
      ),
    ).toEqual({ ok: true });

    // Adding 2027-01-04 exceeds Jan 2027 accrued (1)
    expect(
      checkLeave(
        "2026-06-20",
        existing,
        [
          { date: "2026-12-31", amount: 1 },
          { date: "2027-01-01", amount: 1 },
          { date: "2027-01-04", amount: 1 },
        ],
        LEGACY_CONFIG,
      ),
    ).toEqual({ ok: false, date: "2027-01-04", shortBy: 1 });
  });

  it("catches violations caused on a later already-approved date in the same year", () => {
    // Accrued: Feb = 2, Mar = 3.
    // Already approved 2 days in March -> Mar total = 2 <= 3.
    const existing: LedgerEntry[] = [
      { date: "2026-03-10", amount: 1, type: "leave", status: "approved" },
      { date: "2026-03-11", amount: 1, type: "leave", status: "approved" },
    ];

    // Requesting 2 days in Feb fits Feb (2 <= 2), but pushes 2026-03-11 to 4 > 3
    expect(
      checkLeave(
        "2025-01-01",
        existing,
        [
          { date: "2026-02-02", amount: 1 },
          { date: "2026-02-03", amount: 1 },
        ],
        LEGACY_CONFIG,
      ),
    ).toEqual({ ok: false, date: "2026-03-11", shortBy: 1 });
  });

  it("blocks everything when passDate is null and allows empty newDays", () => {
    expect(checkLeave(null, [], [{ date: "2026-06-01", amount: 0.5 }], LEGACY_CONFIG)).toEqual({
      ok: false,
      date: "2026-06-01",
      shortBy: 0.5,
    });
    expect(checkLeave(null, [], [], LEGACY_CONFIG)).toEqual({ ok: true });
  });
});

describe("checkLeave (advanceLeave = true + carryover)", () => {
  it("allows advancing full-year quota early in the year and flags exact violating day", () => {
    const existing: LedgerEntry[] = [
      { date: "2026-01-10", amount: 10, type: "leave", status: "approved" },
    ];

    // 10 + 2 = 12 <= 12 -> OK even in Feb
    expect(
      checkLeave(
        "2025-12-31",
        existing,
        [
          { date: "2026-02-02", amount: 1 },
          { date: "2026-02-03", amount: 1 },
        ],
        DEFAULT_CONFIG,
      ),
    ).toEqual({ ok: true });

    // 10 + 2.5 = 12.5 > 12 -> shortBy 0.5 on 2026-02-04
    expect(
      checkLeave(
        "2025-12-31",
        existing,
        [
          { date: "2026-02-02", amount: 1 },
          { date: "2026-02-03", amount: 1 },
          { date: "2026-02-04", amount: 0.5 },
        ],
        DEFAULT_CONFIG,
      ),
    ).toEqual({ ok: false, date: "2026-02-04", shortBy: 0.5 });
  });

  it("consumes carryover before expiry without warning and enforces quota+carry limit", () => {
    // 2026 quota 12, used 9 -> carryIn 2027 = 3
    // Already approved 12 days in Q2-Q4/2027 (full 2027 quota)
    const existing: LedgerEntry[] = [
      { date: "2026-06-10", amount: 9, type: "leave", status: "approved" },
      { date: "2027-05-10", amount: 12, type: "leave", status: "approved" },
    ];

    // Taking 3 days in Feb 2027 consumes carry (<= 2027-03-31) -> fromQuota stays 12 -> OK!
    expect(
      checkLeave(
        "2025-12-31",
        existing,
        [
          { date: "2027-02-10", amount: 1 },
          { date: "2027-02-11", amount: 1 },
          { date: "2027-02-12", amount: 1 },
        ],
        DEFAULT_CONFIG,
      ),
    ).toEqual({ ok: true });

    // Taking 4 days in Feb 2027: 3 from carry, 1 from quota -> May hits fromQuota 13 > 12
    expect(
      checkLeave(
        "2025-12-31",
        existing,
        [
          { date: "2027-02-10", amount: 1 },
          { date: "2027-02-11", amount: 1 },
          { date: "2027-02-12", amount: 1 },
          { date: "2027-02-13", amount: 1 },
        ],
        DEFAULT_CONFIG,
      ),
    ).toEqual({ ok: false, date: "2027-05-10", shortBy: 1 });

    // Taking 1 day after expiry (2027-04-02) cannot use carry -> May hits fromQuota 13 > 12
    expect(
      checkLeave(
        "2025-12-31",
        existing,
        [{ date: "2027-04-02", amount: 1 }],
        DEFAULT_CONFIG,
      ),
    ).toEqual({ ok: false, date: "2027-05-10", shortBy: 1 });
  });

  it("caps 2027 carryIn at 0 when 2026 was overused and accounts for cross-year newDays", () => {
    const overused2026: LedgerEntry[] = [
      { date: "2026-08-01", amount: 14, type: "leave", status: "approved" },
      { date: "2027-01-10", amount: 12, type: "leave", status: "approved" },
    ];
    // carryIn 2027 = 0 -> 1 more day in Feb 2027 exceeds 12
    expect(
      checkLeave(
        "2025-12-31",
        overused2026,
        [{ date: "2027-02-01", amount: 1 }],
        DEFAULT_CONFIG,
      ),
    ).toEqual({ ok: false, date: "2027-02-01", shortBy: 1 });

    // Cross-year: 2026 used 11 -> 1 remaining; requesting 2026-12-31 uses that last day so carryIn 2027 = 0
    const crossExisting: LedgerEntry[] = [
      { date: "2026-05-01", amount: 11, type: "leave", status: "approved" },
      { date: "2027-02-10", amount: 12, type: "leave", status: "approved" },
    ];
    expect(
      checkLeave(
        "2025-12-31",
        crossExisting,
        [
          { date: "2026-12-31", amount: 1 },
          { date: "2027-01-04", amount: 1 },
        ],
        DEFAULT_CONFIG,
      ),
    ).toEqual({ ok: false, date: "2027-02-10", shortBy: 1 });
  });
});

describe("checkRemote", () => {
  it("allows exactly 5 days in a month and blocks 5.5 days", () => {
    const existing: LedgerEntry[] = [
      { date: "2026-11-02", amount: 1, type: "remote", status: "approved" },
      { date: "2026-11-03", amount: 1, type: "remote", status: "approved" },
      { date: "2026-11-04", amount: 1, type: "remote", status: "approved" },
    ];

    // 3 + 2 = 5 -> allowed
    expect(
      checkRemote(
        existing,
        [
          { date: "2026-11-26", amount: 1 },
          { date: "2026-11-27", amount: 1 },
        ],
        DEFAULT_CONFIG,
      ),
    ).toEqual({ ok: true });

    // 3 + 2.5 = 5.5 -> blocked
    expect(
      checkRemote(
        existing,
        [
          { date: "2026-11-26", amount: 0.5 },
          { date: "2026-11-27", amount: 1 },
          { date: "2026-11-30", amount: 1 },
        ],
        DEFAULT_CONFIG,
      ),
    ).toEqual({
      ok: false,
      year: 2026,
      month: 11,
      approved: 3,
      requested: 2.5,
      cap: 5,
    });
  });

  it("does not count pending, rejected, canceled, or leave entries toward remote cap", () => {
    const existing: LedgerEntry[] = [
      { date: "2026-11-02", amount: 3, type: "remote", status: "approved" },
      { date: "2026-11-05", amount: 4, type: "remote", status: "pending" },
      { date: "2026-11-06", amount: 2, type: "remote", status: "rejected" },
      { date: "2026-11-07", amount: 2, type: "remote", status: "canceled" },
      { date: "2026-11-08", amount: 3, type: "leave", status: "approved" },
    ];

    expect(
      checkRemote(
        existing,
        [
          { date: "2026-11-26", amount: 1 },
          { date: "2026-11-27", amount: 1 },
        ],
        DEFAULT_CONFIG,
      ),
    ).toEqual({ ok: true });
  });

  it("evaluates cross-month and cross-year remote requests per month", () => {
    const existing: LedgerEntry[] = [
      { date: "2026-12-10", amount: 3, type: "remote", status: "approved" },
      { date: "2027-01-05", amount: 4, type: "remote", status: "approved" },
    ];

    // Dec 2026: 3 + 2 = 5 (OK). Jan 2027: 4 + 1 = 5 (OK).
    expect(
      checkRemote(
        existing,
        [
          { date: "2026-12-30", amount: 1 },
          { date: "2026-12-31", amount: 1 },
          { date: "2027-01-01", amount: 1 },
        ],
        DEFAULT_CONFIG,
      ),
    ).toEqual({ ok: true });

    // Jan 2027: 4 + 1.5 = 5.5 -> blocked on 2027-01
    expect(
      checkRemote(
        existing,
        [
          { date: "2026-12-30", amount: 1 },
          { date: "2026-12-31", amount: 1 },
          { date: "2027-01-01", amount: 1 },
          { date: "2027-01-04", amount: 0.5 },
        ],
        DEFAULT_CONFIG,
      ),
    ).toEqual({
      ok: false,
      year: 2027,
      month: 1,
      approved: 4,
      requested: 1.5,
      cap: 5,
    });
  });
});
