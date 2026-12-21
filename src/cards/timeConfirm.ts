import type { TimeKind } from "../domain/timeRequest";
import type { ConfirmCardState } from "./confirm";
import {
  buttonRow,
  callbackButton,
  type CardHeaderTemplate,
  createCard,
  divider,
  formatDateDdMmYyyy,
  formatTimeMinutesVi,
  formatTypeVi,
  type LarkCard,
  markdown,
} from "./shared";

export interface TimeConfirmRequestView {
  kind: TimeKind;
  date: string;
  time?: string;
  minutes?: number;
  reason?: string;
}

export interface TimeConfirmCardProps {
  requestId: string;
  req: TimeConfirmRequestView;
  state?: ConfirmCardState;
  instanceCode?: string;
  errorMessage?: string;
}

function headerForState(
  kind: TimeKind,
  state: ConfirmCardState,
): { title: string; template: CardHeaderTemplate } {
  const typeLabel = formatTypeVi(kind);
  switch (state) {
    case "submitting":
      return { title: `Đang gửi đơn ${typeLabel}...`, template: "blue" };
    case "submitted":
      return { title: `Đã gửi đơn ${typeLabel}, chờ duyệt`, template: "green" };
    case "canceled":
      return { title: `Đã hủy nháp đơn ${typeLabel}`, template: "grey" };
    case "error":
      return { title: `Lỗi gửi đơn ${typeLabel}`, template: "orange" };
    case "active":
    default:
      return { title: `Xác nhận đơn ${typeLabel}`, template: "blue" };
  }
}

export function buildTimeConfirmCard(props: TimeConfirmCardProps): LarkCard {
  const state = props.state ?? "active";
  const { title, template } = headerForState(props.req.kind, state);
  const timeLabel = props.req.kind === "late" ? "Giờ đến dự kiến" : "Giờ về dự kiến";

  const lines: string[] = [`**Ngày:** ${formatDateDdMmYyyy(props.req.date)}`];
  if (props.req.time) {
    lines.push(`**${timeLabel}:** ${props.req.time}`);
  }
  if (props.req.minutes !== undefined) {
    lines.push(`**Số phút:** ${formatTimeMinutesVi(props.req.kind, props.req.minutes)}`);
  }
  if (props.req.reason) {
    lines.push(`**Lý do:** ${props.req.reason}`);
  }
  if (state === "submitted" && props.instanceCode) {
    lines.push(`**Mã đơn Approval:** \`${props.instanceCode}\``);
  }

  const elements: Record<string, unknown>[] = [markdown(lines.join("\n"))];

  if (state === "error" && props.errorMessage) {
    elements.push(markdown(`**Lỗi:** ${props.errorMessage}\nBạn có thể thử bấm **Gửi đơn** lại.`));
  }

  const disabled = state === "submitting" || state === "submitted" || state === "canceled";
  elements.push(
    divider(),
    buttonRow([
      callbackButton({
        text: state === "submitted" ? "Đã gửi" : "Gửi đơn",
        action: "submit",
        requestId: props.requestId,
        type: "primary",
        disabled,
      }),
      callbackButton({
        text: "Sửa",
        action: "edit",
        requestId: props.requestId,
        type: "default",
        disabled,
      }),
      callbackButton({
        text: state === "canceled" ? "Đã hủy" : "Hủy",
        action: "cancel_draft",
        requestId: props.requestId,
        type: "danger",
        disabled,
      }),
    ]),
  );

  return createCard(title, template, elements);
}
