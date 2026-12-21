import { describe, expect, it } from "vitest";
import {
  buildBalanceCard,
  buildConfirmCard,
  buildFormCard,
  buildPolicyErrorCard,
  buildRequestsCard,
  buildResultCard,
} from "../src/cards";
import type { LeaveRequestRecord } from "../src/repo/requests";

function collectButtons(node: unknown, out: Array<Record<string, unknown>> = []): Array<Record<string, unknown>> {
  if (Array.isArray(node)) {
    for (const item of node) collectButtons(item, out);
  } else if (node && typeof node === "object") {
    const obj = node as Record<string, unknown>;
    if (obj.tag === "button") out.push(obj);
    for (const val of Object.values(obj)) collectButtons(val, out);
  }
  return out;
}

describe("Card JSON 2.0 builders", () => {
  it("builds (1) confirm card for leave and remote with action values and disabled states", () => {
    const leaveCard = buildConfirmCard({
      requestId: "req-1",
      req: {
        type: "leave",
        start: "2026-11-27",
        startPart: "afternoon",
        end: "2026-11-27",
        endPart: "afternoon",
        reason: "Khám bệnh",
      },
      totalDays: 0.5,
      summary: {
        kind: "leave",
        year: 2026,
        quota: 12,
        used: 2.5,
        pending: 1,
        carryRemaining: 0,
        carryExpires: "2026-03-31",
        remainingBefore: 9.5,
        remainingAfter: 9,
      },
    });

    expect(leaveCard.schema).toBe("2.0");
    expect(leaveCard.header.template).toBe("blue");
    const leaveRaw = JSON.stringify(leaveCard);
    expect(leaveRaw).toContain("Phép năm 2026: 12 ngày");
    expect(leaveRaw).toContain("Phép sau khi trừ:** 9 ngày");
    expect(leaveRaw).toContain("Khám bệnh");
    expect(leaveRaw).not.toContain("⚠️");
    expect(leaveRaw).not.toContain("tích lũy");
    expect(leaveRaw).not.toContain("Phép chuyển từ");

    const warnCard = buildConfirmCard({
      requestId: "req-warn",
      req: {
        type: "leave",
        start: "2027-02-10",
        startPart: "full",
        end: "2027-02-11",
        endPart: "full",
      },
      totalDays: 2,
      summary: {
        kind: "leave",
        year: 2027,
        quota: 12,
        used: 13.5,
        pending: 0,
        carryRemaining: 1,
        carryExpires: "2027-03-31",
        remainingBefore: 0.5,
        remainingAfter: -1.5,
        warning: { date: "2027-02-11", shortBy: 1.5 },
      },
    });
    expect(warnCard.header.template).toBe("blue");
    const warnRaw = JSON.stringify(warnCard);
    expect(warnRaw).toContain("Phép năm 2027: 12 ngày");
    expect(warnRaw).toContain("Phép chuyển từ 2026: còn 1 ngày (hết hạn 31/03/2027)");
    expect(warnRaw).toContain("Phép sau khi trừ:** -1.5 ngày");
    expect(warnRaw).toContain(
      "⚠️ Vượt số phép 1.5 ngày (tính đến 11/02/2027). Bạn vẫn gửi đơn được, HR sẽ xem xét.",
    );
    expect(warnRaw).not.toContain("tích lũy");
    expect(collectButtons(warnCard).every((b) => !b.disabled)).toBe(true);

    const buttons = collectButtons(leaveCard);
    expect(buttons).toHaveLength(3);
    expect(buttons.map((b) => (b.behaviors as Array<{ value: unknown }>)[0].value)).toEqual([
      { action: "submit", request_id: "req-1" },
      { action: "edit", request_id: "req-1" },
      { action: "cancel_draft", request_id: "req-1" },
    ]);
    expect(buttons.every((b) => !b.disabled)).toBe(true);

    const submittedCard = buildConfirmCard({
      requestId: "req-1",
      req: {
        type: "remote",
        start: "2026-11-27",
        startPart: "full",
        end: "2026-11-27",
        endPart: "full",
      },
      totalDays: 1,
      summary: { kind: "remote", year: 2026, month: 11, approved: 2, pending: 0.5, cap: 5 },
      state: "submitted",
      instanceCode: "INST-99",
    });
    expect(submittedCard.header.template).toBe("green");
    expect(JSON.stringify(submittedCard)).toContain("INST-99");
    expect(JSON.stringify(submittedCard)).not.toContain("⚠️");
    expect(collectButtons(submittedCard).every((b) => b.disabled === true)).toBe(true);

    const remoteWarnCard = buildConfirmCard({
      requestId: "req-remote-warn",
      req: {
        type: "remote",
        start: "2026-03-27",
        startPart: "full",
        end: "2026-03-27",
        endPart: "full",
      },
      totalDays: 1,
      summary: {
        kind: "remote",
        year: 2026,
        month: 3,
        approved: 5,
        pending: 0,
        cap: 5,
        warning: { year: 2026, month: 3, approved: 5, requested: 1, cap: 5 },
      },
    });
    expect(remoteWarnCard.header.template).toBe("blue");
    expect(JSON.stringify(remoteWarnCard)).toContain(
      "⚠️ Vượt giới hạn remote 5 ngày/tháng 03/2026 (đã duyệt 5, xin thêm 1). Bạn vẫn gửi đơn được, quản lý sẽ xem xét.",
    );
    expect(collectButtons(remoteWarnCard).every((b) => !b.disabled)).toBe(true);
  });

  it("builds (2) form card with form container, pickers, selects, input, and submit button", () => {
    const formCard = buildFormCard({
      requestId: "req-form-1",
      today: "2026-11-26",
      initial: {
        type: "remote",
        start: "2026-11-27",
        startPart: "morning",
        end: "2026-11-27",
        endPart: "morning",
        reason: "Ở nhà",
      },
    });

    expect(formCard.schema).toBe("2.0");
    const form = formCard.body.elements.find((e) => e.tag === "form") as Record<string, unknown>;
    expect(form).toBeDefined();
    expect(form.name).toBe("request_form");

    const formElements = form.elements as Array<Record<string, unknown>>;
    const byName = new Map(formElements.filter((e) => e.name).map((e) => [e.name, e]));
    expect(byName.get("type")?.tag).toBe("select_static");
    expect(byName.get("type")?.initial_option).toBe("remote");
    expect(byName.get("start_date")?.tag).toBe("date_picker");
    expect(byName.get("start_date")?.initial_date).toBe("2026-11-27");
    expect(byName.get("end_date")?.tag).toBe("date_picker");
    expect(byName.get("start_part")?.tag).toBe("select_static");
    expect(byName.get("end_part")?.tag).toBe("select_static");
    expect(byName.get("reason")?.tag).toBe("input");
    expect(byName.get("reason")?.default_value).toBe("Ở nhà");

    const buttons = collectButtons(formCard);
    const reviewBtn = buttons.find((b) => b.form_action_type === "submit");
    expect(reviewBtn).toBeDefined();
    expect((reviewBtn?.behaviors as Array<{ value: unknown }>)[0].value).toEqual({
      action: "review",
      request_id: "req-form-1",
    });
  });

  it("builds (3) policy error card for leave shortage and remote cap exceeded", () => {
    const leaveErr = buildPolicyErrorCard({
      requestId: "req-err-1",
      req: { type: "leave", start: "2026-03-10", startPart: "full", end: "2026-03-15", endPart: "full" },
      totalDays: 4,
      violation: { kind: "leave", date: "2026-03-12", shortBy: 1.5 },
    });
    expect(leaveErr.schema).toBe("2.0");
    expect(leaveErr.header.template).toBe("red");
    expect(JSON.stringify(leaveErr)).toContain("1.5 ngày");
    expect(JSON.stringify(leaveErr)).toContain("2026-03-12");
    expect(collectButtons(leaveErr).map((b) => (b.behaviors as Array<{ value: unknown }>)[0].value)).toEqual([
      { action: "edit", request_id: "req-err-1" },
      { action: "cancel_draft", request_id: "req-err-1" },
    ]);

    const remoteErr = buildPolicyErrorCard({
      requestId: "req-err-2",
      req: { type: "remote", start: "2026-11-27", startPart: "full", end: "2026-11-27", endPart: "full" },
      totalDays: 1,
      violation: { kind: "remote", year: 2026, month: 11, approved: 4.5, requested: 1, cap: 5 },
    });
    expect(JSON.stringify(remoteErr)).toContain("11/2026");
    expect(JSON.stringify(remoteErr)).toContain("4.5/5");
  });

  it("builds (4) result notification card for approved, rejected (with comment), and canceled", () => {
    const rejected = buildResultCard({
      status: "rejected",
      type: "leave",
      startDate: "2026-11-27",
      endDate: "2026-11-27",
      startPart: "full",
      endPart: "full",
      totalDays: 1,
      instanceCode: "INST-2",
      comment: "Trùng lịch release",
    });
    expect(rejected.schema).toBe("2.0");
    expect(rejected.header.template).toBe("red");
    expect(JSON.stringify(rejected)).toContain("Trùng lịch release");
    expect(JSON.stringify(rejected)).toContain("INST-2");

    const approved = buildResultCard({
      status: "approved",
      type: "remote",
      startDate: "2026-11-27",
      endDate: "2026-11-27",
      startPart: "morning",
      endPart: "morning",
      totalDays: 0.5,
      instanceCode: "INST-3",
    });
    expect(approved.header.template).toBe("green");
    expect(JSON.stringify(approved)).toContain("buổi sáng");
  });

  it("builds (5) /phep balance card with and without carryover", () => {
    const card = buildBalanceCard({
      year: 2026,
      month: 11,
      balance: {
        quota: 12,
        accrued: 12,
        used: 2.5,
        pending: 1,
        carryIn: 0,
        carryUsed: 0,
        carryRemaining: 0,
        carryExpires: "2026-03-31",
        remaining: 9.5,
        annualQuota: 12,
      },
      remote: { approved: 1.5, pending: 0.5 },
      remoteCap: 5,
    });
    expect(card.schema).toBe("2.0");
    const raw = JSON.stringify(card);
    expect(raw).toContain("Phép năm 2026: 12 ngày");
    expect(raw).toContain("9.5 ngày");
    expect(raw).toContain("1.5 / 5 ngày");
    expect(raw).toContain("Còn lại: 3.5 ngày");
    expect(raw).not.toContain("tích lũy");
    expect(raw).not.toContain("Đã tích");
    expect(raw).not.toContain("Phép chuyển từ");

    const carryCard = buildBalanceCard({
      year: 2027,
      month: 2,
      balance: {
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
      },
      remote: { approved: 0, pending: 0 },
      remoteCap: 5,
    });
    const carryRaw = JSON.stringify(carryCard);
    expect(carryRaw).toContain("Phép năm 2027: 12 ngày");
    expect(carryRaw).toContain("Phép chuyển từ 2026: còn 1 ngày (hết hạn 31/03/2027)");
    expect(carryRaw).toContain("13 ngày");
  });

  it("builds (6) /don requests card showing cancel button only for pending requests", () => {
    const records: LeaveRequestRecord[] = [
      {
        recordId: "r1",
        requestId: "req-pending",
        openId: "ou_1",
        type: "leave",
        startDate: "2026-12-01",
        endDate: "2026-12-01",
        startPart: "full",
        endPart: "full",
        totalDays: 1,
        reason: "Nghỉ",
        status: "pending",
        approvalInstanceCode: "INST-P",
        source: "rule",
        createdAt: 200,
        updatedAt: 200,
      },
      {
        recordId: "r2",
        requestId: "req-approved",
        openId: "ou_1",
        type: "remote",
        startDate: "2026-11-20",
        endDate: "2026-11-20",
        startPart: "afternoon",
        endPart: "afternoon",
        totalDays: 0.5,
        reason: "",
        status: "approved",
        approvalInstanceCode: "INST-A",
        source: "form",
        createdAt: 100,
        updatedAt: 100,
      },
    ];

    const card = buildRequestsCard({ requests: records });
    expect(card.schema).toBe("2.0");
    const buttons = collectButtons(card);
    expect(buttons).toHaveLength(1);
    expect((buttons[0].behaviors as Array<{ value: unknown }>)[0].value).toEqual({
      action: "cancel_request",
      request_id: "req-pending",
    });

    const empty = buildRequestsCard({ requests: [] });
    expect(collectButtons(empty)).toHaveLength(0);
  });
});
