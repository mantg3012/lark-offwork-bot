import type { DayPart, RequestStatus, RequestType } from "../domain/types";

export type CardActionName =
  | "submit"
  | "edit"
  | "review"
  | "cancel_draft"
  | "cancel_request";

export type CardHeaderTemplate =
  | "blue"
  | "green"
  | "red"
  | "orange"
  | "grey"
  | "turquoise"
  | "wathet";

export interface CardButtonValue {
  action: CardActionName;
  request_id: string;
}

export interface PlainText {
  tag: "plain_text";
  content: string;
}

export interface LarkCard {
  schema: "2.0";
  config: {
    update_multi: boolean;
  };
  header: {
    title: PlainText;
    template: CardHeaderTemplate;
  };
  body: {
    elements: Record<string, unknown>[];
  };
}

export function plainText(content: string): PlainText {
  return { tag: "plain_text", content };
}

export function markdown(content: string): Record<string, unknown> {
  return { tag: "markdown", content };
}

export function divider(): Record<string, unknown> {
  return { tag: "hr" };
}

export interface CallbackButtonOpts {
  text: string;
  action: CardActionName;
  requestId: string;
  type?: "primary" | "default" | "danger";
  disabled?: boolean;
  name?: string;
  formActionType?: "submit" | "reset";
  size?: "small" | "medium" | "large";
}

export function callbackButton(opts: CallbackButtonOpts): Record<string, unknown> {
  const value: CardButtonValue = {
    action: opts.action,
    request_id: opts.requestId,
  };
  const btn: Record<string, unknown> = {
    tag: "button",
    text: plainText(opts.text),
    type: opts.type ?? "default",
    behaviors: [
      {
        type: "callback",
        value,
      },
    ],
  };
  if (opts.name) btn.name = opts.name;
  if (opts.formActionType) btn.form_action_type = opts.formActionType;
  if (opts.size) btn.size = opts.size;
  if (opts.disabled) btn.disabled = true;
  return btn;
}

export function buttonRow(buttons: Record<string, unknown>[]): Record<string, unknown> {
  return {
    tag: "column_set",
    flex_mode: "none",
    horizontal_spacing: "8px",
    columns: buttons.map((btn) => ({
      tag: "column",
      width: "auto",
      elements: [btn],
    })),
  };
}

export function createCard(
  title: string,
  template: CardHeaderTemplate,
  elements: Record<string, unknown>[],
): LarkCard {
  return {
    schema: "2.0",
    config: {
      update_multi: true,
    },
    header: {
      title: plainText(title),
      template,
    },
    body: {
      elements,
    },
  };
}

export function formatTypeVi(type: RequestType): string {
  return type === "leave" ? "Nghỉ phép năm" : "Remote";
}

export function formatPartVi(part: DayPart): string {
  if (part === "morning") return "buổi sáng";
  if (part === "afternoon") return "buổi chiều";
  return "cả ngày";
}

export function formatRangeVi(
  startDate: string,
  startPart: DayPart,
  endDate: string,
  endPart: DayPart,
): string {
  if (startDate === endDate) {
    return `${startDate} (${formatPartVi(startPart)})`;
  }
  return `${startDate} (${formatPartVi(startPart)}) → ${endDate} (${formatPartVi(endPart)})`;
}

export function formatStatusVi(status: RequestStatus): string {
  switch (status) {
    case "pending":
      return "Chờ duyệt";
    case "approved":
      return "Đã duyệt";
    case "rejected":
      return "Từ chối";
    case "canceled":
      return "Đã hủy";
  }
}
