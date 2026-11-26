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
  ANNUAL_LEAVE_NAME,
  buildForm,
  DEFAULT_REMOTE_REASON,
  parseApprovalForm,
  VN_TIMEZONE_OFFSET,
  WIDGET_LEAVE_GROUP,
  WIDGET_REMOTE_DATE_INTERVAL,
  WIDGET_REMOTE_REASON,
} from "../src/lark/approvalForm";
import { createLarkClient, LarkApiError } from "../src/lark/client";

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
    expect(JSON.parse(buildForm(full, 1))).toEqual([
      {
        id: WIDGET_LEAVE_GROUP,
        type: "leaveGroupV2",
        value: {
          start: "2026-11-24T17:00:00Z",
          end: "2026-11-25T17:00:00Z",
          interval: "1",
          unit: "DAY",
          name: ANNUAL_LEAVE_NAME,
          reason: "Việc gia đình",
          timezoneOffset: -420,
        },
      },
    ]);

    const morning: ParsedRequest = {
      type: "leave",
      start: "2026-11-25",
      startPart: "morning",
      end: "2026-11-25",
      endPart: "morning",
    };
    expect(JSON.parse(buildForm(morning, 0.5))[0].value).toMatchObject({
      start: "2026-11-24T17:00:00Z",
      end: "2026-11-25T05:00:00Z",
      interval: "0.5",
      unit: "DAY",
      name: ANNUAL_LEAVE_NAME,
    });

    const afternoon: ParsedRequest = {
      type: "leave",
      start: "2026-11-25",
      startPart: "afternoon",
      end: "2026-11-25",
      endPart: "afternoon",
    };
    expect(JSON.parse(buildForm(afternoon, 0.5))[0].value).toMatchObject({
      start: "2026-11-25T05:00:00Z",
      end: "2026-11-25T17:00:00Z",
      interval: "0.5",
      unit: "DAY",
      name: ANNUAL_LEAVE_NAME,
    });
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
    const weekendWidgets = JSON.parse(buildForm(acrossWeekend, 2));
    expect(weekendWidgets[0].value).toMatchObject({
      start: "2026-11-26T17:00:00Z",
      end: "2026-11-30T17:00:00Z",
      interval: "2",
    });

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

    const crossWidgets = JSON.parse(buildForm(crossYear, totalCross));
    expect(crossWidgets[0].value).toMatchObject({
      start: "2026-12-30T05:00:00Z",
      end: "2027-01-04T05:00:00Z",
      interval: "2",
      unit: "DAY",
      name: ANNUAL_LEAVE_NAME,
    });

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

  it("round-trips Remote and Annual Leave forms via parseApprovalForm and skips non-Annual leave", () => {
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
      {
        req: { type: "leave", start: "2026-11-25", startPart: "morning", end: "2026-11-25", endPart: "morning" },
        totalDays: 0.5,
      },
      {
        req: { type: "leave", start: "2026-11-25", startPart: "afternoon", end: "2026-11-25", endPart: "afternoon" },
        totalDays: 0.5,
      },
      {
        req: { type: "leave", start: "2026-12-30", startPart: "afternoon", end: "2027-01-04", endPart: "morning", reason: "Tết" },
        totalDays: 2,
      },
    ];

    for (const c of cases) {
      const form = buildForm(c.req, c.totalDays);
      expect(parseApprovalForm(c.req.type, form)).toEqual(c.req);
    }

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
