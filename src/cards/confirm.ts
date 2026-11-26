import type { ParsedRequest } from "../domain/types";
import {
  buttonRow,
  callbackButton,
  type CardHeaderTemplate,
  createCard,
  divider,
  formatRangeVi,
  formatTypeVi,
  type LarkCard,
  markdown,
} from "./shared";

export type ConfirmPolicySummary =
  | {
      kind: "leave";
      remainingBefore: number;
      remainingAfter: number;
      pending: number;
      accrued: number;
      annualQuota: number;
    }
  | {
      kind: "remote";
      year: number;
      month: number;
      approved: number;
      pending: number;
      cap: number;
    };

export type ConfirmCardState = "active" | "submitting" | "submitted" | "canceled" | "error";

export interface ConfirmCardProps {
  requestId: string;
  req: ParsedRequest;
  totalDays?: number;
  summary?: ConfirmPolicySummary;
  state?: ConfirmCardState;
  instanceCode?: string;
  errorMessage?: string;
}

function headerForState(
  req: ParsedRequest,
  state: ConfirmCardState,
): { title: string; template: CardHeaderTemplate } {
  const typeLabel = formatTypeVi(req.type);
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

export function buildConfirmCard(props: ConfirmCardProps): LarkCard {
  const state = props.state ?? "active";
  const { title, template } = headerForState(props.req, state);

  const lines = [
    `**Loại:** ${formatTypeVi(props.req.type)}`,
    `**Thời gian:** ${formatRangeVi(props.req.start, props.req.startPart, props.req.end, props.req.endPart)}`,
  ];

  if (props.totalDays !== undefined) {
    lines.push(`**Số ngày tính:** ${props.totalDays} ngày`);
  }

  if (props.req.reason) {
    lines.push(`**Lý do:** ${props.req.reason}`);
  }

  if (props.summary) {
    if (props.summary.kind === "leave") {
      lines.push(
        `**Phép sau khi trừ:** ${props.summary.remainingAfter} ngày (hiện còn ${props.summary.remainingBefore}, đã tích ${props.summary.accrued}/${props.summary.annualQuota}, đang chờ ${props.summary.pending})`,
      );
    } else {
      lines.push(
        `**Remote tháng ${props.summary.month}/${props.summary.year}:** đã duyệt ${props.summary.approved}/${props.summary.cap} ngày, đang chờ ${props.summary.pending} ngày`,
      );
    }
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
