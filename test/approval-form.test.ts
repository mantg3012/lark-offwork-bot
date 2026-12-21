import { describe, expect, it, vi } from "vitest";
import { expandDays } from "../src/domain/days";
import type { ParsedRequest } from "../src/domain/types";
import {
  cancelInstance,
  createInstance,
  getInstance,
  isAlreadySubscribedError,
  subscribe,
} from "../src/lark/approval";
import {
  ANNUAL_LEAVE_ID,
  ANNUAL_LEAVE_NAME,
  buildForm,
  buildTimeForm,
  DEFAULT_LEAVE_REASON,
  DEFAULT_REMOTE_REASON,
  HALF_DAY_LEAVE_ID,
  HALF_DAY_LEAVE_NAME,
  parseApprovalForm,
  parseTimeApprovalForm,
  VN_TIMEZONE_OFFSET,
  WIDGET_EARLY_REASON,
  WIDGET_EARLY_TIME,
  WIDGET_LATE_REASON,
  WIDGET_LATE_TIME,
  WIDGET_LEAVE_GROUP,
  WIDGET_REMOTE_DATE_INTERVAL,
  WIDGET_REMOTE_REASON,
} from "../src/lark/approvalForm";
import { createLarkClient, LarkApiError } from "../src/lark/client";

function leaveChildren(req: ParsedRequest, totalDays: number): unknown[] {
  const [group] = JSON.parse(buildForm(req, totalDays));
  expect(group).toMatchObject({ id: WIDGET_LEAVE_GROUP, type: "leaveGroupV2" });
  expect(group.value.map((w: { id: string; type: string }) => [w.id, w.type])).toEqual([
    ["widgetLeaveGroupType", "radioV2"],
    ["widgetLeaveGroupStartTime", "date"],
    ["widgetLeaveGroupEndTime", "date"],
    ["widgetLeaveGroupReason", "textarea"],
  ]);
  return group.value.map((w: { value: unknown }) => w.value);
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("approvalForm.buildForm", () => {
  it("builds Remote full day with default reason when reason is omitted", () => {
    const req: ParsedRequest = {
      type: "remote",
      start: "2026-11-25",
      startPart: "full",
      end: "2026-11-25",
      endPart: "full",
    };
    const widgets = JSON.parse(buildForm(req, 1));
    expect(widgets).toEqual([
      {
        id: WIDGET_REMOTE_DATE_INTERVAL,
        type: "dateInterval",
        value: {
          start: "2026-11-24T17:00:00Z",
          end: "2026-11-25T17:00:00Z",
          interval: 1,
          timezoneOffset: VN_TIMEZONE_OFFSET,
        },
      },
      {
        id: WIDGET_REMOTE_REASON,
        type: "textarea",
        value: DEFAULT_REMOTE_REASON,
      },
    ]);
  });

  it("builds Remote half-day morning (08:30-12:00 VN) and afternoon (13:00-17:00 VN)", () => {
    const morning: ParsedRequest = {
      type: "remote",
      start: "2026-11-25",
      startPart: "morning",
      end: "2026-11-25",
      endPart: "morning",
      reason: "Chờ giao hàng",
    };
    const morningWidgets = JSON.parse(buildForm(morning, 0.5));
    expect(morningWidgets[0].value).toEqual({
      start: "2026-11-25T01:30:00Z",
      end: "2026-11-25T05:00:00Z",
      interval: 3.5,
      timezoneOffset: -420,
    });
    expect(morningWidgets[1].value).toBe("Chờ giao hàng");

    const afternoon: ParsedRequest = {
      type: "remote",
      start: "2026-11-25",
      startPart: "afternoon",
      end: "2026-11-25",
      endPart: "afternoon",
    };
    const afternoonWidgets = JSON.parse(buildForm(afternoon, 0.5));
    expect(afternoonWidgets[0].value).toEqual({
      start: "2026-11-25T06:00:00Z",
      end: "2026-11-25T10:00:00Z",
      interval: 4,
      timezoneOffset: -420,
    });
  });

  it("builds Leave full day, half-day morning (00:00-12:00), and afternoon (12:00-24:00)", () => {
    const full: ParsedRequest = {
      type: "leave",
      start: "2026-11-25",
      startPart: "full",
      end: "2026-11-25",
      endPart: "full",
      reason: "Việc gia đình",
    };
    expect(leaveChildren(full, 1)).toEqual([ANNUAL_LEAVE_ID, "2026-11-25T00:00:00+07:00", "2026-11-25T23:59:00+07:00", "Việc gia đình"]);

    const morning: ParsedRequest = {
      type: "leave",
      start: "2026-11-25",
      startPart: "morning",
      end: "2026-11-25",
      endPart: "morning",
    };
    expect(leaveChildren(morning, 0.5)).toEqual([HALF_DAY_LEAVE_ID, "2026-11-25T00:00:00+07:00", "2026-11-25T11:59:00+07:00", DEFAULT_LEAVE_REASON]);

    const afternoon: ParsedRequest = {
      type: "leave",
      start: "2026-11-25",
      startPart: "afternoon",
      end: "2026-11-25",
      endPart: "afternoon",
    };
    expect(leaveChildren(afternoon, 0.5)).toEqual([HALF_DAY_LEAVE_ID, "2026-11-25T12:00:00+07:00", "2026-11-25T23:59:00+07:00", DEFAULT_LEAVE_REASON]);
  });

  it("builds multi-day requests across a weekend and across a year boundary using working totalDays", () => {
    // Fri 2026-11-27 -> Mon 2026-11-30 (Sat/Sun excluded => totalDays = 2)
    const acrossWeekend: ParsedRequest = {
      type: "leave",
      start: "2026-11-27",
      startPart: "full",
      end: "2026-11-30",
      endPart: "full",
      reason: "Du lịch",
    };
    const weekendDays = expandDays(acrossWeekend, new Set());
    expect(weekendDays).toHaveLength(2);
    expect(leaveChildren(acrossWeekend, 2)).toEqual([ANNUAL_LEAVE_ID, "2026-11-27T00:00:00+07:00", "2026-11-30T23:59:00+07:00", "Du lịch"]);

    // Cross-year: Wed 2026-12-30 afternoon -> Mon 2027-01-04 morning, with 2027-01-01 holiday
    // Working days: 12-30 (0.5), 12-31 (1), 01-04 (0.5) => totalDays = 2
    const crossYear: ParsedRequest = {
      type: "leave",
      start: "2026-12-30",
      startPart: "afternoon",
      end: "2027-01-04",
      endPart: "morning",
    };
    const crossDays = expandDays(crossYear, new Set(["2027-01-01"]));
    const totalCross = crossDays.reduce((s, d) => s + d.amount, 0);
    expect(totalCross).toBe(2);

    expect(leaveChildren(crossYear, totalCross)).toEqual([HALF_DAY_LEAVE_ID, "2026-12-30T12:00:00+07:00", "2027-01-04T11:59:00+07:00", DEFAULT_LEAVE_REASON]);

    // Remote cross-year full days
    const remoteCrossYear: ParsedRequest = {
      type: "remote",
      start: "2026-12-31",
      startPart: "full",
      end: "2027-01-04",
      endPart: "full",
    };
    const remoteCrossWidgets = JSON.parse(buildForm(remoteCrossYear, 2));
    expect(remoteCrossWidgets[0].value).toMatchObject({
      start: "2026-12-30T17:00:00Z",
      end: "2027-01-04T17:00:00Z",
      interval: 2,
    });
  });

  it("round-trips Remote forms, parses stored counted leave and skips other leave types", () => {
    const cases: Array<{ req: ParsedRequest; totalDays: number }> = [
      {
        req: { type: "remote", start: "2026-11-25", startPart: "full", end: "2026-11-25", endPart: "full", reason: "WFH" },
        totalDays: 1,
      },
      {
        req: { type: "remote", start: "2026-11-25", startPart: "morning", end: "2026-11-25", endPart: "morning", reason: "Sáng" },
        totalDays: 0.5,
      },
      {
        req: { type: "remote", start: "2026-11-25", startPart: "afternoon", end: "2026-11-25", endPart: "afternoon", reason: "Chiều" },
        totalDays: 0.5,
      },
    ];

    for (const c of cases) {
      const form = buildForm(c.req, c.totalDays);
      expect(parseApprovalForm(c.req.type, form)).toEqual(c.req);
    }

    // Shapes as returned by Lark for existing instances.
    const stored = (name: string, start: string, end: string, interval: string) =>
      JSON.stringify([
        { id: WIDGET_LEAVE_GROUP, type: "leaveGroupV2", value: { start, end, interval, unit: "DAY", name, timezoneOffset: -420 } },
      ]);
    expect(
      parseApprovalForm("leave", stored(HALF_DAY_LEAVE_NAME, "2026-12-08T17:00:00Z", "2026-12-09T05:00:00Z", "0.5")),
    ).toEqual({ type: "leave", start: "2026-12-09", startPart: "morning", end: "2026-12-09", endPart: "morning" });
    expect(
      parseApprovalForm("leave", stored(HALF_DAY_LEAVE_NAME, "2026-12-09T05:00:00Z", "2026-12-09T17:00:00Z", "0.5")),
    ).toEqual({ type: "leave", start: "2026-12-09", startPart: "afternoon", end: "2026-12-09", endPart: "afternoon" });
    expect(
      parseApprovalForm("leave", stored(ANNUAL_LEAVE_NAME, "2026-12-24T17:00:00Z", "2026-12-25T17:00:00Z", "1")),
    ).toEqual({ type: "leave", start: "2026-12-25", startPart: "full", end: "2026-12-25", endPart: "full" });

    const sickForm = JSON.stringify([
      {
        id: WIDGET_LEAVE_GROUP,
        type: "leaveGroupV2",
        value: {
          start: "2026-11-24T17:00:00Z",
          end: "2026-11-25T17:00:00Z",
          interval: "1",
          unit: "DAY",
          name: "Sick leaves",
          reason: "Ốm",
          timezoneOffset: -420,
        },
      },
    ]);
    expect(parseApprovalForm("leave", sickForm)).toBeNull();
  });

  it("parses 1-day remote forms from Approval app where end === start as full day", () => {
    const midnightVnForm = JSON.stringify([
      {
        id: WIDGET_REMOTE_DATE_INTERVAL,
        type: "dateInterval",
        value: {
          start: "2026-06-03T17:00:00Z",
          end: "2026-06-03T17:00:00Z",
          interval: 1,
        },
      },
      {
        id: WIDGET_REMOTE_REASON,
        type: "textarea",
        value: "WFH",
      },
    ]);
    expect(parseApprovalForm("remote", midnightVnForm)).toEqual({
      type: "remote",
      start: "2026-06-04",
      startPart: "full",
      end: "2026-06-04",
      endPart: "full",
      reason: "WFH",
    });

    const morningHoursForm = JSON.stringify([
      {
        id: WIDGET_REMOTE_DATE_INTERVAL,
        type: "dateInterval",
        value: {
          start: "2026-11-23T01:41:00Z",
          end: "2026-11-23T01:41:00Z",
          interval: 8,
        },
      },
    ]);
    expect(parseApprovalForm("remote", morningHoursForm)).toEqual({
      type: "remote",
      start: "2026-11-23",
      startPart: "full",
      end: "2026-11-23",
      endPart: "full",
    });

    const invalidOrderForm = JSON.stringify([
      {
        id: WIDGET_REMOTE_DATE_INTERVAL,
        type: "dateInterval",
        value: {
          start: "2026-11-23T05:00:00Z",
          end: "2026-11-23T01:00:00Z",
          interval: 1,
        },
      },
    ]);
    expect(parseApprovalForm("remote", invalidOrderForm)).toBeNull();
  });

  it("builds and parses Late and Early Approval forms with exact UTC ISO timestamps", () => {
    const lateReq = {
      kind: "late" as const,
      date: "2026-11-26",
      time: "09:45",
      minutes: 75,
      reason: "Kẹt xe",
    };
    const lateForm = buildTimeForm(lateReq);
    expect(JSON.parse(lateForm)).toEqual([
      {
        id: WIDGET_LATE_TIME,
        type: "date",
        value: "2026-11-26T02:45:00Z",
      },
      {
        id: WIDGET_LATE_REASON,
        type: "textarea",
        value: "Kẹt xe",
      },
    ]);
    expect(parseTimeApprovalForm("late", lateForm)).toEqual(lateReq);

    const earlyReq = {
      kind: "early" as const,
      date: "2026-11-27",
      time: "16:00",
      minutes: 90,
      reason: "Đón con",
    };
    const earlyForm = buildTimeForm(earlyReq);
    expect(JSON.parse(earlyForm)).toEqual([
      {
        id: WIDGET_EARLY_TIME,
        type: "date",
        value: "2026-11-27T09:00:00Z",
      },
      {
        id: WIDGET_EARLY_REASON,
        type: "textarea",
        value: "Đón con",
      },
    ]);
    expect(parseTimeApprovalForm("early", earlyForm)).toEqual(earlyReq);

    // Out of working hours returns null
    const outOfHoursForm = JSON.stringify([
      { id: WIDGET_LATE_TIME, type: "date", value: "2026-11-26T00:30:00Z" }, // 07:30 VN
      { id: WIDGET_LATE_REASON, type: "textarea", value: "Sớm" },
    ]);
    expect(parseTimeApprovalForm("late", outOfHoursForm)).toBeNull();
  });
});

describe("approval API helpers", () => {
  it("calls createInstance, cancelInstance, getInstance, and subscribe with expected endpoints", async () => {
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.endsWith("/approval/v4/instances")) {
        return jsonResponse({ code: 0, data: { instance_code: "INST-001" } });
      }
      if (url.includes("/approval/v4/instances/cancel")) {
        return jsonResponse({ code: 0, data: {} });
      }
      if (url.includes("/approval/v4/instances/INST-001")) {
        return jsonResponse({
          code: 0,
          data: {
            approval_code: "CODE_R",
            status: "APPROVED",
            open_id: "ou_1",
            form: "[]",
          },
        });
      }
      if (url.includes("/approval/v4/approvals/CODE_R/subscribe")) {
        return jsonResponse({ code: 0, data: {} });
      }
      throw new Error(`Unexpected URL: ${url}`);
    });
    const client = createLarkClient("https://open.larksuite.com", "tok", fetchMock);

    const code = await createInstance(client, "CODE_R", "ou_1", "[]");
    expect(code).toBe("INST-001");

    await cancelInstance(client, "CODE_R", "INST-001", "ou_1");
    expect(String(fetchMock.mock.calls[1][0])).toContain("user_id_type=open_id");
    expect(JSON.parse(fetchMock.mock.calls[1][1]?.body as string)).toEqual({
      approval_code: "CODE_R",
      instance_code: "INST-001",
      user_id: "ou_1",
    });

    const inst = await getInstance(client, "INST-001");
    expect(inst).toEqual({
      approval_code: "CODE_R",
      status: "APPROVED",
      open_id: "ou_1",
      form: "[]",
    });
    expect(String(fetchMock.mock.calls[2][0])).toContain("user_id_type=open_id");

    await subscribe(client, "CODE_R");
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it("identifies already-subscribed errors cleanly", () => {
    expect(isAlreadySubscribedError(new LarkApiError(60007, "subscription existed", 400, "/x"))).toBe(
      true,
    );
    expect(isAlreadySubscribedError(new LarkApiError(1390007, "already subscribed", 400, "/x"))).toBe(
      true,
    );
    expect(isAlreadySubscribedError(new LarkApiError(99991672, "no permission", 403, "/x"))).toBe(
      false,
    );
  });
});
