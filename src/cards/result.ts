import type { DayPart } from "../domain/types";
import { isTimeRequestType, type StoredRequestType } from "../repo/requests";
import {
  type CardHeaderTemplate,
  createCard,
  formatRangeVi,
  formatTimeMinutesVi,
  formatTypeVi,
  type LarkCard,
  markdown,
} from "./shared";

export type ResultCardStatus = "submitted" | "approved" | "rejected" | "canceled";

export interface ResultCardProps {
  status: ResultCardStatus;
  type: StoredRequestType;
  startDate: string;
  endDate: string;
  startPart?: DayPart;
  endPart?: DayPart;
  totalDays?: number;
  time?: string;
  minutes?: number;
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

  const lines: string[] = [`**Loại:** ${formatTypeVi(props.type)}`];
  if (isTimeRequestType(props.type)) {
    const timeLabel = props.type === "late" ? "Giờ đến dự kiến" : "Giờ về dự kiến";
    lines.push(`**Ngày:** ${props.startDate}`);
    if (props.time) {
      lines.push(`**${timeLabel}:** ${props.time}`);
    }
    if (props.minutes !== undefined) {
      lines.push(`**Số phút:** ${formatTimeMinutesVi(props.type, props.minutes)}`);
    }
  } else {
    lines.push(
      `**Thời gian:** ${formatRangeVi(props.startDate, props.startPart ?? "full", props.endDate, props.endPart ?? "full")}`,
      `**Số ngày tính:** ${props.totalDays ?? 0} ngày`,
    );
  }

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
