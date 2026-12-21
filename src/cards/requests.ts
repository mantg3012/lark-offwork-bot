import { isTimeRequestType, type LeaveRequestRecord } from "../repo/requests";
import {
  buttonRow,
  callbackButton,
  createCard,
  divider,
  formatDateDdMm,
  formatRangeVi,
  formatStatusVi,
  formatTimeShort,
  formatTypeVi,
  type LarkCard,
  markdown,
} from "./shared";

export interface RequestsCardProps {
  requests: readonly LeaveRequestRecord[];
}

const MAX_DISPLAY_REQUESTS = 20;

export function buildRequestsCard(props: RequestsCardProps): LarkCard {
  if (props.requests.length === 0) {
    return createCard("Danh sách đơn của bạn", "blue", [
      markdown("Bạn chưa có đơn nào trong 30 ngày gần nhất hoặc sắp tới."),
    ]);
  }

  const displayed = props.requests.slice(0, MAX_DISPLAY_REQUESTS);
  const elements: Record<string, unknown>[] = [];

  displayed.forEach((req, idx) => {
    const detailLine = isTimeRequestType(req.type)
      ? `${formatTypeVi(req.type)} ${formatDateDdMm(req.startDate)} – ${req.type === "late" ? "đến" : "về"} ${formatTimeShort(req.time ?? "")}, ${req.minutes ?? 0} phút`
      : `${formatRangeVi(req.startDate, req.startPart ?? "full", req.endDate, req.endPart ?? "full")} (${req.totalDays} ngày)`;
    const lines = [
      `**${formatTypeVi(req.type)}** · ${formatStatusVi(req.status)}`,
      detailLine,
    ];
    if (req.reason) {
      lines.push(`Lý do: ${req.reason}`);
    }
    elements.push(markdown(lines.join("\n")));

    if (req.status === "pending") {
      elements.push(
        buttonRow([
          callbackButton({
            text: "Hủy đơn",
            action: "cancel_request",
            requestId: req.requestId,
            type: "danger",
            size: "small",
          }),
        ]),
      );
    }

    if (idx < displayed.length - 1) {
      elements.push(divider());
    }
  });

  if (props.requests.length > MAX_DISPLAY_REQUESTS) {
    elements.push(
      divider(),
      markdown(`Hiển thị ${MAX_DISPLAY_REQUESTS}/${props.requests.length} đơn gần nhất.`),
    );
  }

  elements.push(
    divider(),
    markdown(
      "Chỉ có thể hủy đơn đang chờ duyệt. Đơn đã duyệt cần rút trực tiếp trong Lark Approval.",
    ),
  );

  return createCard("Danh sách đơn của bạn", "blue", elements);
}
