import type { DayPart, RequestType } from "../domain/types";
import {
  type CardHeaderTemplate,
  createCard,
  formatRangeVi,
  formatTypeVi,
  type LarkCard,
  markdown,
} from "./shared";

export type ResultCardStatus = "submitted" | "approved" | "rejected" | "canceled";

export interface ResultCardProps {
  status: ResultCardStatus;
  type: RequestType;
  startDate: string;
  endDate: string;
  startPart: DayPart;
  endPart: DayPart;
  totalDays: number;
  instanceCode?: string;
  comment?: string;
  approvalUrl?: string;
}

const STATUS_META: Record<ResultCardStatus, { title: string; template: CardHeaderTemplate }> = {
  submitted: { title: "Đã gửi đơn, chờ duyệt", template: "blue" },
  approved: { title: "Đơn đã được duyệt", template: "green" },
  rejected: { title: "Đơn bị từ chối", template: "red" },
  canceled: { title: "Đơn đã được hủy", template: "grey" },
};

export function buildResultCard(props: ResultCardProps): LarkCard {
  const { title, template } = STATUS_META[props.status];

  const lines = [
    `**Loại:** ${formatTypeVi(props.type)}`,
    `**Thời gian:** ${formatRangeVi(props.startDate, props.startPart, props.endDate, props.endPart)}`,
    `**Số ngày tính:** ${props.totalDays} ngày`,
  ];

  if (props.instanceCode) {
    lines.push(
      props.approvalUrl
        ? `**Mã đơn Approval:** [${props.instanceCode}](${props.approvalUrl})`
        : `**Mã đơn Approval:** \`${props.instanceCode}\``,
    );
  }

  if (props.status === "rejected" && props.comment?.trim()) {
    lines.push(`**Nhận xét:** ${props.comment.trim()}`);
  }

  return createCard(title, template, [markdown(lines.join("\n"))]);
}
