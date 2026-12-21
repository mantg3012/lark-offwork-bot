import { type TimeKind, WORK_END, WORK_START } from "../domain/timeRequest";
import {
  buttonRow,
  callbackButton,
  createCard,
  type LarkCard,
  markdown,
  plainText,
} from "./shared";

export interface TimeFormInitial {
  kind?: TimeKind;
  date?: string;
  time?: string;
  reason?: string;
}

export interface TimeFormCardProps {
  requestId: string;
  today: string;
  initial?: TimeFormInitial;
  errorMessage?: string;
}

const KIND_OPTIONS: Array<{ value: TimeKind; label: string }> = [
  { value: "late", label: "Đi trễ" },
  { value: "early", label: "Về sớm" },
];

export function buildTimeFormCard(props: TimeFormCardProps): LarkCard {
  const initialKind: TimeKind = props.initial?.kind ?? "late";
  const initialDate = props.initial?.date ?? props.today;
  const initialTime = props.initial?.time;
  const initialReason = props.initial?.reason ?? "";

  const elements: Record<string, unknown>[] = [];
  if (props.errorMessage) {
    elements.push(markdown(`**Vui lòng kiểm tra lại:** ${props.errorMessage}`));
  }

  const timeFieldLabel =
    initialKind === "early"
      ? `**Giờ về dự kiến (${WORK_START}–${WORK_END})**`
      : `**Giờ đến dự kiến (${WORK_START}–${WORK_END})**`;

  const timePicker: Record<string, unknown> = {
    tag: "picker_time",
    name: "time",
    required: true,
    placeholder: plainText(`Chọn giờ (${WORK_START}–${WORK_END})`),
  };
  if (initialTime) {
    timePicker.initial_time = initialTime;
  }

  const formElements: Record<string, unknown>[] = [
    markdown("**Loại đơn**"),
    {
      tag: "select_static",
      name: "kind",
      required: true,
      initial_option: initialKind,
      placeholder: plainText("Chọn loại đơn"),
      options: KIND_OPTIONS.map((opt) => ({
        text: plainText(opt.label),
        value: opt.value,
      })),
    },
    markdown("**Ngày**"),
    {
      tag: "date_picker",
      name: "date",
      required: true,
      initial_date: initialDate,
      placeholder: plainText("Chọn ngày"),
    },
    markdown(timeFieldLabel),
    timePicker,
    markdown("**Lý do (bắt buộc)**"),
    {
      tag: "input",
      name: "reason",
      required: true,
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
    name: "time_request_form",
    direction: "vertical",
    elements: formElements,
  });

  const title = initialKind === "early" ? "Tạo đơn Về sớm" : "Tạo đơn Đi trễ";
  return createCard(title, "blue", elements);
}
