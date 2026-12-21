import { describe, expect, it } from "vitest";
import {
  createTimeRequestFromMinutes,
  createTimeRequestFromTime,
  LUNCH,
  minutesFromTime,
  timeFromMinutes,
  WORK_END,
  WORK_START,
} from "../../src/domain/timeRequest";

describe("domain/timeRequest", () => {
  it("exports expected working-hour constants", () => {
    expect(WORK_START).toBe("08:30");
    expect(WORK_END).toBe("17:30");
    expect(LUNCH).toEqual(["12:00", "13:00"]);
  });

  it("computes late minutes and time without crossing lunch", () => {
    expect(minutesFromTime("late", "08:50")).toBe(20);
    expect(minutesFromTime("late", "09:15")).toBe(45);
    expect(minutesFromTime("late", "10:00")).toBe(90);
    expect(minutesFromTime("late", "12:00")).toBe(210);

    expect(timeFromMinutes("late", 20)).toBe("08:50");
    expect(timeFromMinutes("late", 45)).toBe("09:15");
    expect(timeFromMinutes("late", 90)).toBe("10:00");
    expect(timeFromMinutes("late", 210)).toBe("12:00");
  });

  it("subtracts lunch break (12:00-13:00) for late arrival in afternoon", () => {
    expect(minutesFromTime("late", "12:30")).toBe(210);
    expect(minutesFromTime("late", "13:00")).toBe(210);
    expect(minutesFromTime("late", "13:30")).toBe(240);
    expect(minutesFromTime("late", "17:30")).toBe(480);

    expect(timeFromMinutes("late", 240)).toBe("13:30");
    expect(timeFromMinutes("late", 480)).toBe("17:30");
  });

  it("computes early minutes and time without and with lunch break", () => {
    expect(minutesFromTime("early", "16:00")).toBe(90);
    expect(minutesFromTime("early", "17:00")).toBe(30);
    expect(minutesFromTime("early", "13:00")).toBe(270);
    expect(minutesFromTime("early", "12:00")).toBe(270);
    // 11:00 -> 17:30 is 390 raw minutes minus 60 min lunch = 330 working minutes
    expect(minutesFromTime("early", "11:00")).toBe(330);
    expect(minutesFromTime("early", "08:30")).toBe(480);

    expect(timeFromMinutes("early", 30)).toBe("17:00");
    expect(timeFromMinutes("early", 90)).toBe("16:00");
    expect(timeFromMinutes("early", 270)).toBe("13:00");
    expect(timeFromMinutes("early", 330)).toBe("11:00");
    expect(timeFromMinutes("early", 480)).toBe("08:30");
  });

  it("rejects out-of-range times and non-positive or excessive minutes", () => {
    expect(minutesFromTime("late", "08:30")).toBeNull();
    expect(minutesFromTime("late", "08:29")).toBeNull();
    expect(minutesFromTime("late", "17:31")).toBeNull();
    expect(minutesFromTime("late", "25:00")).toBeNull();

    expect(minutesFromTime("early", "17:30")).toBeNull();
    expect(minutesFromTime("early", "17:31")).toBeNull();
    expect(minutesFromTime("early", "08:00")).toBeNull();

    expect(timeFromMinutes("late", 0)).toBeNull();
    expect(timeFromMinutes("late", -10)).toBeNull();
    expect(timeFromMinutes("late", 481)).toBeNull();
    expect(timeFromMinutes("late", 15.5)).toBeNull();
    expect(timeFromMinutes("early", 0)).toBeNull();
    expect(timeFromMinutes("early", 481)).toBeNull();
  });

  it("builds validated TimeRequest via helpers", () => {
    expect(createTimeRequestFromTime("late", "2026-11-27", "09:15", " kẹt xe ")).toEqual({
      kind: "late",
      date: "2026-11-27",
      time: "09:15",
      minutes: 45,
      reason: "kẹt xe",
    });
    expect(createTimeRequestFromMinutes("early", "2026-11-27", 90)).toEqual({
      kind: "early",
      date: "2026-11-27",
      time: "16:00",
      minutes: 90,
    });
    expect(createTimeRequestFromTime("late", "2026-02-30", "09:15")).toBeNull();
    expect(createTimeRequestFromTime("late", "2026-11-27", "08:30")).toBeNull();
  });
});
