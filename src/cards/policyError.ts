import type { ParsedRequest } from "../domain/types";
import {
  buttonRow,
  callbackButton,
  createCard,
  divider,
  formatRangeVi,
  formatTypeVi,
  type LarkCard,
  markdown,
} from "./shared";

export type PolicyViolation =
  | { kind: "leave"; date: string; shortBy: number }
  | { kind: "remote"; year: number; month: number; approved: number; requested: number; cap: number }
  | { kind: "zero_days" };

export interface PolicyErrorCardProps {
  requestId: string;
  req: ParsedRequest;
  totalDays: number;
  violation: PolicyViolation;
}

export function buildPolicyErrorCard(props: PolicyErrorCardProps): LarkCard {
  let detail: string;
  let suggestion: string;

  if (props.violation.kind === "leave") {
    detail = `Không đủ phép năm: thiếu **${props.violation.shortBy} ngày** tại ngày **${props.violation.date}** (chính sách không ứng phép).`;
    suggestion = "Gợi ý: rút ngắn khoảng ngày nghỉ, chọn nửa ngày, hoặc dời sang tháng sau.";
  } else if (props.violation.kind === "remote") {
    detail = `Vượt hạn mức remote tháng **${props.violation.month}/${props.violation.year}**: đã duyệt **${props.violation.approved}/${props.violation.cap} ngày**, đơn mới **${props.violation.requested} ngày**.`;
    suggestion = "Gợi ý: giảm số ngày remote trong tháng này hoặc chuyển sang buổi nửa ngày.";
  } else {
    detail = "Khoảng ngày chọn không có ngày làm việc nào (chỉ rơi vào cuối tuần hoặc ngày lễ).";
    suggestion = "Gợi ý: chọn lại ngày làm việc trong tuần.";
  }

  const summaryLines = [
    detail,
    "",
    `**Loại:** ${formatTypeVi(props.req.type)}`,
    `**Thời gian:** ${formatRangeVi(props.req.start, props.req.startPart, props.req.end, props.req.endPart)}`,
    `**Số ngày tính:** ${props.totalDays} ngày`,
    "",
    suggestion,
  ];

  return createCard("Không thể tạo đơn", "red", [
    markdown(summaryLines.join("\n")),
    divider(),
    buttonRow([
      callbackButton({
        text: "Sửa đơn",
        action: "edit",
        requestId: props.requestId,
        type: "primary",
      }),
      callbackButton({
        text: "Hủy",
        action: "cancel_draft",
        requestId: props.requestId,
        type: "default",
      }),
    ]),
  ]);
}
