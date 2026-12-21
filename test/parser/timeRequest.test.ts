import { describe, expect, it } from "vitest";
import { parseMessage } from "../../src/parser/rules";
import { parseTimeMessage } from "../../src/parser/timeRequest";

// Fixed reference date from brief: 2026-11-27 (Friday / Thứ 6)
const TODAY = "2026-11-27";

describe("parseTimeMessage", () => {
  it("parses all brief scenarios accurately", () => {
    expect(parseTimeMessage("mai em đi trễ 20ph vì kẹt xe", TODAY)).toEqual({
      ok: true,
      data: {
        kind: "late",
        date: "2026-11-28",
        time: "08:50",
        minutes: 20,
        reason: "vì kẹt xe",
      },
    });

    expect(parseTimeMessage("đi trễ 20 phút", TODAY)).toEqual({
      ok: true,
      data: {
        kind: "late",
        date: "2026-11-27",
        time: "08:50",
        minutes: 20,
      },
    });

    expect(parseTimeMessage("em đến muộn 1 tiếng rưỡi sáng thứ 2", TODAY)).toEqual({
      ok: true,
      data: {
        kind: "late",
        date: "2026-11-30",
        time: "10:00",
        minutes: 90,
      },
    });

    expect(parseTimeMessage("đi trễ lúc 9h15 thứ 2 tuần sau", TODAY)).toEqual({
      ok: true,
      data: {
        kind: "late",
        date: "2026-11-30",
        time: "09:15",
        minutes: 45,
      },
    });

    expect(parseTimeMessage("về sớm lúc 16h đón con", TODAY)).toEqual({
      ok: true,
      data: {
        kind: "early",
        date: "2026-11-27",
        time: "16:00",
        minutes: 90,
        reason: "đón con",
      },
    });

    expect(parseTimeMessage("xin về sớm 4h chiều mai", TODAY)).toEqual({
      ok: true,
      data: {
        kind: "early",
        date: "2026-11-28",
        time: "16:00",
        minutes: 90,
      },
    });

    // 11:00 -> 17:30 = 390 raw min - 60 min lunch = 330 working minutes
    expect(parseTimeMessage("về sớm lúc 11h", TODAY)).toEqual({
      ok: true,
      data: {
        kind: "early",
        date: "2026-11-27",
        time: "11:00",
        minutes: 330,
      },
    });

    expect(parseTimeMessage("về sớm lúc 12h", TODAY)).toEqual({
      ok: true,
      data: {
        kind: "early",
        date: "2026-11-27",
        time: "12:00",
        minutes: 270,
      },
    });

    expect(parseTimeMessage("em đi trễ", TODAY)).toEqual({
      ok: false,
      reason: "time_unspecified",
      partial: {
        kind: "late",
        date: "2026-11-27",
      },
    });

    expect(parseTimeMessage("nghỉ mai", TODAY)).toEqual({ ok: false, reason: "not_time" });
    expect(parseTimeMessage("remote thứ tư", TODAY)).toEqual({ ok: false, reason: "not_time" });
  });

  it("does not change existing parseMessage behavior on late/early text", () => {
    expect(parseMessage("đi trễ 20ph", TODAY)).toEqual({ ok: false, reason: "no_type" });
  });

  it("supports duration variants (p, ', m, min, tieng, h, gio, 1.5h, 1,5 tieng, nua tieng)", () => {
    expect(parseTimeMessage("vào trễ 20p", TODAY)).toEqual({
      ok: true,
      data: { kind: "late", date: TODAY, time: "08:50", minutes: 20 },
    });
    expect(parseTimeMessage("đến trễ 20'", TODAY)).toEqual({
      ok: true,
      data: { kind: "late", date: TODAY, time: "08:50", minutes: 20 },
    });
    expect(parseTimeMessage("đi muộn 20m", TODAY)).toEqual({
      ok: true,
      data: { kind: "late", date: TODAY, time: "08:50", minutes: 20 },
    });
    expect(parseTimeMessage("trễ 20 min", TODAY)).toEqual({
      ok: true,
      data: { kind: "late", date: TODAY, time: "08:50", minutes: 20 },
    });
    expect(parseTimeMessage("đi trễ 1 tiếng", TODAY)).toEqual({
      ok: true,
      data: { kind: "late", date: TODAY, time: "09:30", minutes: 60 },
    });
    expect(parseTimeMessage("đi trễ 1h", TODAY)).toEqual({
      ok: true,
      data: { kind: "late", date: TODAY, time: "09:30", minutes: 60 },
    });
    expect(parseTimeMessage("đi trễ 1 giờ", TODAY)).toEqual({
      ok: true,
      data: { kind: "late", date: TODAY, time: "09:30", minutes: 60 },
    });
    expect(parseTimeMessage("đi trễ 1.5h", TODAY)).toEqual({
      ok: true,
      data: { kind: "late", date: TODAY, time: "10:00", minutes: 90 },
    });
    expect(parseTimeMessage("đi trễ 1,5 tiếng", TODAY)).toEqual({
      ok: true,
      data: { kind: "late", date: TODAY, time: "10:00", minutes: 90 },
    });
    expect(parseTimeMessage("đi trễ nửa tiếng", TODAY)).toEqual({
      ok: true,
      data: { kind: "late", date: TODAY, time: "09:00", minutes: 30 },
    });
  });

  it("supports clock time variants and early afternoon inference (< 8 -> PM)", () => {
    expect(parseTimeMessage("đi trễ 9:15", TODAY)).toEqual({
      ok: true,
      data: { kind: "late", date: TODAY, time: "09:15", minutes: 45 },
    });
    expect(parseTimeMessage("đi trễ 9h", TODAY)).toEqual({
      ok: true,
      data: { kind: "late", date: TODAY, time: "09:00", minutes: 30 },
    });
    expect(parseTimeMessage("về trước 16h30 đi khám", TODAY)).toEqual({
      ok: true,
      data: { kind: "early", date: TODAY, time: "16:30", minutes: 60, reason: "đi khám" },
    });
    expect(parseTimeMessage("tan sớm 16 giờ ngày 01/12", TODAY)).toEqual({
      ok: true,
      data: { kind: "early", date: "2026-12-01", time: "16:00", minutes: 90 },
    });
    expect(parseTimeMessage("đi trễ 20ph ngày 1 tháng 12", TODAY)).toEqual({
      ok: true,
      data: { kind: "late", date: "2026-12-01", time: "08:50", minutes: 20 },
    });
    expect(parseTimeMessage("về sớm 16h mùng 1 tháng 12 đón con", TODAY)).toEqual({
      ok: true,
      data: {
        kind: "early",
        date: "2026-12-01",
        time: "16:00",
        minutes: 90,
        reason: "đón con",
      },
    });
    expect(parseTimeMessage("về sớm 4h", TODAY)).toEqual({
      ok: true,
      data: { kind: "early", date: TODAY, time: "16:00", minutes: 90 },
    });
  });

  it("checks Vietnamese accents to avoid false matches on 'muốn' and 'trẻ'", () => {
    expect(parseTimeMessage("em muốn nghỉ mai", TODAY)).toEqual({ ok: false, reason: "not_time" });
    expect(parseTimeMessage("em muon nghi mai", TODAY)).toEqual({ ok: false, reason: "not_time" });
    expect(parseTimeMessage("nghỉ chăm con trẻ", TODAY)).toEqual({ ok: false, reason: "not_time" });
    expect(parseTimeMessage("về sớm lúc 16h đón con ở nhà trẻ", TODAY)).toEqual({
      ok: true,
      data: {
        kind: "early",
        date: TODAY,
        time: "16:00",
        minutes: 90,
        reason: "đón con ở nhà trẻ",
      },
    });
  });

  it("returns ambiguous for conflicting or out-of-working-hours inputs", () => {
    expect(parseTimeMessage("đi trễ 20p và về sớm 16h", TODAY)).toEqual({
      ok: false,
      reason: "ambiguous",
    });
    expect(parseTimeMessage("đi trễ lúc 7h", TODAY)).toEqual({
      ok: false,
      reason: "ambiguous",
    });
    expect(parseTimeMessage("đi trễ 20p thứ 2 và thứ 3", TODAY)).toEqual({
      ok: false,
      reason: "ambiguous",
    });
    expect(parseTimeMessage("đi trễ 20ph 31 tháng 11", TODAY)).toEqual({
      ok: false,
      reason: "ambiguous",
    });
  });
});
