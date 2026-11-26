import { describe, expect, it } from "vitest";
import { looksLikeRequest, parseMessage } from "../../src/parser/rules";

// Fixed reference date: 2026-11-26 (Thursday / Thứ 5)
const TODAY = "2026-11-26";

describe("parseMessage — valid Vietnamese requests", () => {
  it("1. leave today with reason (accented)", () => {
    expect(parseMessage("Xin nghỉ phép hôm nay vì sốt cao", TODAY)).toEqual({
      ok: true,
      data: {
        type: "leave",
        start: "2026-11-26",
        startPart: "full",
        end: "2026-11-26",
        endPart: "full",
        reason: "vì sốt cao",
      },
    });
  });

  it("2. standalone 'nay' (today) without accent", () => {
    expect(parseMessage("nay xin nghi", TODAY)).toEqual({
      ok: true,
      data: {
        type: "leave",
        start: "2026-11-26",
        startPart: "full",
        end: "2026-11-26",
        endPart: "full",
      },
    });
  });

  it("3. tomorrow ('ngày mai') with reason strips leading pronoun and trailing particle", () => {
    expect(parseMessage("Em xin nghỉ ngày mai đi khám răng ạ", TODAY)).toEqual({
      ok: true,
      data: {
        type: "leave",
        start: "2026-11-27",
        startPart: "full",
        end: "2026-11-27",
        endPart: "full",
        reason: "đi khám răng",
      },
    });
  });

  it("4. 'mai' without accents and abbreviation 'off'", () => {
    expect(parseMessage("mai off di kham benh", TODAY)).toEqual({
      ok: true,
      data: {
        type: "leave",
        start: "2026-11-27",
        startPart: "full",
        end: "2026-11-27",
        endPart: "full",
        reason: "di kham benh",
      },
    });
  });

  it("5. day after tomorrow ('mốt')", () => {
    expect(parseMessage("Xin nghỉ mốt đi đám cưới bạn", TODAY)).toEqual({
      ok: true,
      data: {
        type: "leave",
        start: "2026-11-28",
        startPart: "full",
        end: "2026-11-28",
        endPart: "full",
        reason: "đi đám cưới bạn",
      },
    });
  });

  it("6. day after tomorrow ('ngày kia')", () => {
    expect(parseMessage("wfh ngày kia", TODAY)).toEqual({
      ok: true,
      data: {
        type: "remote",
        start: "2026-11-28",
        startPart: "full",
        end: "2026-11-28",
        endPart: "full",
      },
    });
  });

  it("7. upcoming weekday without modifier (t6 when today is Thu -> tomorrow)", () => {
    expect(parseMessage("wfh t6", TODAY)).toEqual({
      ok: true,
      data: {
        type: "remote",
        start: "2026-11-27",
        startPart: "full",
        end: "2026-11-27",
        endPart: "full",
      },
    });
  });

  it("8. weekday matching today without modifier resolves to next week", () => {
    expect(parseMessage("Xin nghỉ thứ 5", TODAY)).toEqual({
      ok: true,
      data: {
        type: "leave",
        start: "2026-12-03",
        startPart: "full",
        end: "2026-12-03",
        endPart: "full",
      },
    });
  });

  it("9. Friday 'thứ 6' when today is Friday resolves to next Friday", () => {
    expect(parseMessage("Xin nghỉ thứ 6", "2026-11-27")).toEqual({
      ok: true,
      data: {
        type: "leave",
        start: "2026-12-04",
        startPart: "full",
        end: "2026-12-04",
        endPart: "full",
      },
    });
  });

  it("10. weekday with 'tuần này' (does not confuse 'nay' in 'tuần này' with today)", () => {
    expect(parseMessage("Off t6 tuần này vì có việc gia đình", TODAY)).toEqual({
      ok: true,
      data: {
        type: "leave",
        start: "2026-11-27",
        startPart: "full",
        end: "2026-11-27",
        endPart: "full",
        reason: "vì có việc gia đình",
      },
    });
  });

  it("11. weekday with 'tuần sau' ('thứ 2 tuần sau')", () => {
    expect(parseMessage("làm ở nhà thứ 2 tuần sau", TODAY)).toEqual({
      ok: true,
      data: {
        type: "remote",
        start: "2026-11-30",
        startPart: "full",
        end: "2026-11-30",
        endPart: "full",
      },
    });
  });

  it("12. weekday with 'tuần tới' and no accents ('t3 tuan toi')", () => {
    expect(parseMessage("lam online t3 tuan toi, o nha doi tho sua dien", TODAY)).toEqual({
      ok: true,
      data: {
        type: "remote",
        start: "2026-12-01",
        startPart: "full",
        end: "2026-12-01",
        endPart: "full",
        reason: "o nha doi tho sua dien",
      },
    });
  });

  it("13. Sunday ('chủ nhật' / 'cn')", () => {
    expect(parseMessage("remote cn tuần sau", TODAY)).toEqual({
      ok: true,
      data: {
        type: "remote",
        start: "2026-12-06",
        startPart: "full",
        end: "2026-12-06",
        endPart: "full",
      },
    });
  });

  it("14. absolute date without year (DD/MM >= today)", () => {
    expect(parseMessage("Xin nghỉ ngày 15/12 làm hộ chiếu", TODAY)).toEqual({
      ok: true,
      data: {
        type: "leave",
        start: "2026-12-15",
        startPart: "full",
        end: "2026-12-15",
        endPart: "full",
        reason: "làm hộ chiếu",
      },
    });
  });

  it("15. absolute date with dash separator (15-12)", () => {
    expect(parseMessage("wfh 15-12 chờ giao hàng", TODAY)).toEqual({
      ok: true,
      data: {
        type: "remote",
        start: "2026-12-15",
        startPart: "full",
        end: "2026-12-15",
        endPart: "full",
        reason: "chờ giao hàng",
      },
    });
  });

  it("16. absolute date earlier in calendar year rolls to next year", () => {
    expect(parseMessage("Xin nghỉ 25/11", TODAY)).toEqual({
      ok: true,
      data: {
        type: "leave",
        start: "2027-11-25",
        startPart: "full",
        end: "2027-11-25",
        endPart: "full",
      },
    });
  });

  it("17. absolute date with explicit year (15/12/2026)", () => {
    expect(parseMessage("Nghỉ phép 15/12/2026", TODAY)).toEqual({
      ok: true,
      data: {
        type: "leave",
        start: "2026-12-15",
        startPart: "full",
        end: "2026-12-15",
        endPart: "full",
      },
    });
  });

  it("18. half-day morning prefix ('sáng mai')", () => {
    expect(parseMessage("Xin nghỉ sáng mai đi xét nghiệm", TODAY)).toEqual({
      ok: true,
      data: {
        type: "leave",
        start: "2026-11-27",
        startPart: "morning",
        end: "2026-11-27",
        endPart: "morning",
        reason: "đi xét nghiệm",
      },
    });
  });

  it("19. half-day afternoon suffix ('thứ 6 buổi chiều')", () => {
    expect(parseMessage("Làm ở nhà thứ 6 buổi chiều", TODAY)).toEqual({
      ok: true,
      data: {
        type: "remote",
        start: "2026-11-27",
        startPart: "afternoon",
        end: "2026-11-27",
        endPart: "afternoon",
      },
    });
  });

  it("20. 'nửa ngày sáng' is unambiguous", () => {
    expect(parseMessage("Xin nghỉ nửa ngày sáng thứ 2", TODAY)).toEqual({
      ok: true,
      data: {
        type: "leave",
        start: "2026-11-30",
        startPart: "morning",
        end: "2026-11-30",
        endPart: "morning",
      },
    });
  });

  it("21. 'chiều nay' remote", () => {
    expect(parseMessage("chiều nay wfh họp online với khách", TODAY)).toEqual({
      ok: true,
      data: {
        type: "remote",
        start: "2026-11-26",
        startPart: "afternoon",
        end: "2026-11-26",
        endPart: "afternoon",
        reason: "họp online với khách",
      },
    });
  });

  it("22. multi-day range with 'từ X đến Y'", () => {
    expect(parseMessage("Xin nghỉ từ 15/12 đến 17/12 về quê ăn cưới", TODAY)).toEqual({
      ok: true,
      data: {
        type: "leave",
        start: "2026-12-15",
        startPart: "full",
        end: "2026-12-17",
        endPart: "full",
        reason: "về quê ăn cưới",
      },
    });
  });

  it("23. multi-day cross-year range ('30/12 - 2/1')", () => {
    expect(parseMessage("Xin nghỉ phép 30/12 - 2/1 đi du lịch", TODAY)).toEqual({
      ok: true,
      data: {
        type: "leave",
        start: "2026-12-30",
        startPart: "full",
        end: "2027-01-02",
        endPart: "full",
        reason: "đi du lịch",
      },
    });
  });

  it("24. multi-day range with half-day boundaries ('chiều thứ 6 đến sáng thứ 2 tuần sau')", () => {
    expect(parseMessage("Nghỉ từ chiều thứ 6 đến sáng thứ 2 tuần sau", TODAY)).toEqual({
      ok: true,
      data: {
        type: "leave",
        start: "2026-11-27",
        startPart: "afternoon",
        end: "2026-11-30",
        endPart: "morning",
      },
    });
  });

  it("25. multi-day range with half-day boundaries ('chiều 26/11 đến sáng 30/11')", () => {
    expect(parseMessage("Nghỉ từ chiều 26/11 đến sáng 30/11 về quê", TODAY)).toEqual({
      ok: true,
      data: {
        type: "leave",
        start: "2026-11-26",
        startPart: "afternoon",
        end: "2026-11-30",
        endPart: "morning",
        reason: "về quê",
      },
    });
  });

  it("26. multi-day range using arrow '→' and weekday modifier inheritance ('t2 → t4 tuần sau')", () => {
    expect(parseMessage("wfh t2 → t4 tuần sau", TODAY)).toEqual({
      ok: true,
      data: {
        type: "remote",
        start: "2026-11-30",
        startPart: "full",
        end: "2026-12-02",
        endPart: "full",
      },
    });
  });

  it("27. multi-day range using 'tới hết' ('từ mai tới hết t7')", () => {
    expect(parseMessage("Xin off từ mai tới hết t7", TODAY)).toEqual({
      ok: true,
      data: {
        type: "leave",
        start: "2026-11-27",
        startPart: "full",
        end: "2026-11-28",
        endPart: "full",
      },
    });
  });

  it("28. multi-day range 'sáng X đến chiều Y' normalizes to full/full for expandDays compatibility", () => {
    expect(parseMessage("Nghỉ từ sáng 15/12 đến chiều 16/12", TODAY)).toEqual({
      ok: true,
      data: {
        type: "leave",
        start: "2026-12-15",
        startPart: "full",
        end: "2026-12-16",
        endPart: "full",
      },
    });
  });

  it("29. preserves accented reason even when 'làm' appears in reason", () => {
    expect(parseMessage("Xin nghỉ mai làm thủ tục ngân hàng", TODAY)).toEqual({
      ok: true,
      data: {
        type: "leave",
        start: "2026-11-27",
        startPart: "full",
        end: "2026-11-27",
        endPart: "full",
        reason: "làm thủ tục ngân hàng",
      },
    });
  });

  it("30. 'này' in reason ('làm việc này') is not misparsed as today", () => {
    expect(parseMessage("Xin nghỉ thứ 6 để giải quyết việc này", TODAY)).toEqual({
      ok: true,
      data: {
        type: "leave",
        start: "2026-11-27",
        startPart: "full",
        end: "2026-11-27",
        endPart: "full",
        reason: "để giải quyết việc này",
      },
    });
  });

  it("30b. strips pronouns/fillers from reason ('mai mình remote', 'em xin nghỉ mai đi khám ạ')", () => {
    expect(parseMessage("mai mình remote", TODAY)).toEqual({
      ok: true,
      data: {
        type: "remote",
        start: "2026-11-27",
        startPart: "full",
        end: "2026-11-27",
        endPart: "full",
      },
    });

    expect(parseMessage("em xin nghỉ mai đi khám ạ", TODAY)).toEqual({
      ok: true,
      data: {
        type: "leave",
        start: "2026-11-27",
        startPart: "full",
        end: "2026-11-27",
        endPart: "full",
        reason: "đi khám",
      },
    });
  });

  it("30c. strips trailing question/permission phrases from reason", () => {
    expect(parseMessage("xin remote vào ngày 30/11 có được không", TODAY)).toEqual({
      ok: true,
      data: {
        type: "remote",
        start: "2026-11-30",
        startPart: "full",
        end: "2026-11-30",
        endPart: "full",
      },
    });

    expect(parseMessage("cho em nghỉ mai đi khám được không ạ?", TODAY)).toEqual({
      ok: true,
      data: {
        type: "leave",
        start: "2026-11-27",
        startPart: "full",
        end: "2026-11-27",
        endPart: "full",
        reason: "đi khám",
      },
    });
  });
});

describe("parseMessage — errors & ambiguity", () => {
  it("31. 'nửa ngày' without sáng/chiều -> ambiguous", () => {
    expect(parseMessage("Xin nghỉ nửa ngày mai", TODAY)).toEqual({
      ok: false,
      reason: "ambiguous",
    });
    expect(parseMessage("Xin nghỉ mai nửa ngày", TODAY)).toEqual({
      ok: false,
      reason: "ambiguous",
    });
    expect(parseMessage("Xin nghỉ nửa ngày", TODAY)).toEqual({
      ok: false,
      reason: "ambiguous",
    });
  });

  it("32. ambiguous phrases ('đầu tuần', 'cuối tháng', 'mấy hôm', standalone 'tuần sau')", () => {
    expect(parseMessage("Xin nghỉ đầu tuần", TODAY)).toEqual({
      ok: false,
      reason: "ambiguous",
    });
    expect(parseMessage("wfh cuối tháng", TODAY)).toEqual({
      ok: false,
      reason: "ambiguous",
    });
    expect(parseMessage("Xin nghỉ mấy hôm về quê", TODAY)).toEqual({
      ok: false,
      reason: "ambiguous",
    });
    expect(parseMessage("Xin nghỉ tuần sau", TODAY)).toEqual({
      ok: false,
      reason: "ambiguous",
    });
  });

  it("33. open-ended 'từ <date>' without end date -> ambiguous", () => {
    expect(parseMessage("Xin nghỉ từ 15/12", TODAY)).toEqual({
      ok: false,
      reason: "ambiguous",
    });
  });

  it("34. two unrelated dates without range connector -> ambiguous", () => {
    expect(parseMessage("Xin nghỉ thứ 2 và thứ 4", TODAY)).toEqual({
      ok: false,
      reason: "ambiguous",
    });
  });

  it("35. both leave and remote keywords -> ambiguous", () => {
    expect(parseMessage("Xin nghỉ ngày mai để làm việc ở nhà", TODAY)).toEqual({
      ok: false,
      reason: "ambiguous",
    });
  });

  it("36. start > end -> invalid_range", () => {
    expect(parseMessage("Xin nghỉ từ 20/12 đến 15/12", TODAY)).toEqual({
      ok: false,
      reason: "invalid_range",
    });
    expect(parseMessage("Nghỉ từ chiều 15/12 đến sáng 15/12", TODAY)).toEqual({
      ok: false,
      reason: "invalid_range",
    });
  });

  it("37. request keyword without any date -> no_date", () => {
    expect(parseMessage("Xin nghỉ phép nhé", TODAY)).toEqual({
      ok: false,
      reason: "no_date",
    });
    expect(parseMessage("Xin nghỉ 30/02", TODAY)).toEqual({
      ok: false,
      reason: "no_date",
    });
  });
});

describe("looksLikeRequest & non-request messages", () => {
  it("38. returns false and no_type for non-request messages and commands", () => {
    const nonRequests = [
      "Hôm nay ăn gì thế mọi người?",
      "Thứ 2 tuần sau họp sprint lúc 9h nhé",
      "15/12 có lịch release không?",
      "/phep",
      "/don",
      "/help",
      "Em nghĩ mai xong task rồi anh",
      "Đề nghị anh kiểm tra lại PR giúp em",
    ];

    for (const msg of nonRequests) {
      expect(looksLikeRequest(msg)).toBe(false);
      expect(parseMessage(msg, TODAY)).toEqual({ ok: false, reason: "no_type" });
    }
  });

  it("39. returns true when type keyword exists even if date is missing or ambiguous", () => {
    expect(looksLikeRequest("Xin nghỉ mấy hôm")).toBe(true);
    expect(looksLikeRequest("wfh tuần sau")).toBe(true);
    expect(looksLikeRequest("cho mình off")).toBe(true);
    expect(looksLikeRequest("làm ở nhà mai")).toBe(true);
  });
});
