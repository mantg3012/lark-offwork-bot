import type { DayPart, ParsedRequest, RequestType } from "../domain/types";
import {
  buttonRow,
  callbackButton,
  createCard,
  type LarkCard,
  markdown,
  plainText,
} from "./shared";

export interface FormCardProps {
  requestId: string;
  today: string;
  initial?: Partial<ParsedRequest>;
  errorMessage?: string;
}

const TYPE_OPTIONS: Array<{ value: RequestType; label: string }> = [
  { value: "leave", label: "Nghỉ phép năm" },
  { value: "remote", label: "Remote" },
];

const PART_OPTIONS: Array<{ value: DayPart; label: string }> = [
  { value: "full", label: "Cả ngày" },
  { value: "morning", label: "Buổi sáng" },
  { value: "afternoon", label: "Buổi chiều" },
];

export function buildFormCard(props: FormCardProps): LarkCard {
  const initialType: RequestType = props.initial?.type ?? "leave";
  const initialStart = props.initial?.start ?? props.today;
  const initialEnd = props.initial?.end ?? initialStart;
  const initialStartPart: DayPart = props.initial?.startPart ?? "full";
  const initialEndPart: DayPart = props.initial?.endPart ?? initialStartPart;
  const initialReason = props.initial?.reason ?? "";

  const elements: Record<string, unknown>[] = [];
  if (props.errorMessage) {
    elements.push(markdown(`**Vui lòng kiểm tra lại:** ${props.errorMessage}`));
  }

  const formElements: Record<string, unknown>[] = [
    markdown("**Loại đơn**"),
    {
      tag: "select_static",
      name: "type",
      required: true,
      initial_option: initialType,
      placeholder: plainText("Chọn loại đơn"),
      options: TYPE_OPTIONS.map((opt) => ({
        text: plainText(opt.label),
        value: opt.value,
      })),
    },
    markdown("**Ngày bắt đầu & buổi**"),
    {
      tag: "date_picker",
      name: "start_date",
      required: true,
      initial_date: initialStart,
      placeholder: plainText("Chọn ngày bắt đầu"),
    },
    {
      tag: "select_static",
      name: "start_part",
      required: true,
      initial_option: initialStartPart,
      placeholder: plainText("Phần ngày bắt đầu"),
      options: PART_OPTIONS.map((opt) => ({
        text: plainText(opt.label),
        value: opt.value,
      })),
    },
    markdown("**Ngày kết thúc & buổi**"),
    {
      tag: "date_picker",
      name: "end_date",
      required: true,
      initial_date: initialEnd,
      placeholder: plainText("Chọn ngày kết thúc"),
    },
    {
      tag: "select_static",
      name: "end_part",
      required: true,
      initial_option: initialEndPart,
      placeholder: plainText("Phần ngày kết thúc"),
      options: PART_OPTIONS.map((opt) => ({
        text: plainText(opt.label),
        value: opt.value,
      })),
    },
    markdown("**Lý do (không bắt buộc)**"),
    {
      tag: "input",
      name: "reason",
      required: false,
      default_value: initialReason,
      placeholder: plainText("Nhập lý do..."),
    },
    buttonRow([
      callbackButton({
        text: "Xem lại",
        action: "review",
        requestId: props.requestId,
        type: "primary",
        name: "btn_review",
        formActionType: "submit",
      }),
      callbackButton({
        text: "Hủy",
        action: "cancel_draft",
        requestId: props.requestId,
        type: "default",
        name: "btn_cancel",
      }),
    ]),
  ];

  elements.push({
    tag: "form",
    name: "request_form",
    direction: "vertical",
    elements: formElements,
  });

  const title = initialType === "remote" ? "Tạo đơn Remote" : "Tạo đơn Nghỉ phép";
  return createCard(title, "blue", elements);
}
