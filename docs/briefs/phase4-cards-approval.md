# Brief: Phase 4 — card, tạo đơn Approval, event duyệt

Context: `lark-leave-bot-plan.md` mục 3.1, 5.3–5.5, 7, 8, 11, 12.4, 12.6, 12.7. Code hiện có: `src/lark/*`, `src/domain/*`, `src/parser/*`, `src/repo/*`, `src/ai/*`, `src/handlers/message.ts`, `src/index.ts` (cả `/lark/events` và `/lark/card` đi chung một logic, phân loại theo payload — giữ nguyên). **Không sửa** `src/domain/`, `src/parser/`, logic `src/lark/event.ts`.

**Giả định hướng A (chưa kiểm chứng):** dùng luôn 2 form Approval hiện có. Toàn bộ chỗ dựng `form` phải nằm gọn trong **một file** `src/lark/approvalForm.ts` để nếu tạo đơn Off thất bại thì chỉ thay file đó (hướng B).

## 1. Approval
- `wrangler.toml` [vars]: `APPROVAL_CODE_REMOTE = "72FA0E8B-4446-4E4B-8D05-66F151CE604C"`, `APPROVAL_CODE_LEAVE = "72A5FBFF-7F4C-4233-A0E5-E421E1E6276D"`; thêm vào `Env`.
- `src/lark/approvalForm.ts` — hàm thuần, có test:
  - `buildForm(req: ParsedRequest, totalDays: number) → string` (chuỗi JSON mảng `[{id, type, value}]`).
  - Remote: `widget17804706081600001` (`dateInterval`) `{ start, end, interval, timezoneOffset: -420 }` + `widget17939523781130001` (`textarea`, bắt buộc) = reason hoặc `"Remote"`. Cả ngày: 00:00 ngày đầu → 00:00 sau ngày cuối (giờ VN, ghi ISO UTC). Nửa ngày (theo 12.4 là **khoảng giờ**): sáng 08:30–12:00, chiều 13:00–17:00 (hằng số đầu file, comment `shortcut:` chưa kiểm chứng giờ sáng).
  - Off: `widgetLeaveGroupV2` (`leaveGroupV2`) `{ start, end, interval, unit: "DAY", name: "Annual leave", reason, timezoneOffset: -420 }`. `end` là 00:00 **sau** ngày cuối (12.4). Nửa ngày: `interval: "0.5"`, sáng 00:00→12:00, chiều 12:00→24:00. `interval` = `totalDays` (đã trừ cuối tuần/lễ).
- `src/lark/approval.ts`: `createInstance(code, openId, form) → instance_code`, `cancelInstance(code, instanceCode, openId)`, `getInstance(instanceCode)` (trả `{ approval_code, status, open_id, form }`), `subscribe(code)`. Endpoint mục 3.3, query `user_id_type=open_id` khi cần.
- `scripts/subscribe-approval.ts` + npm script `subscribe`: gọi `subscribe` cho 2 code, in kết quả (lỗi "đã subscribe" coi như ok).

## 2. Card (JSON 2.0) — `src/cards/`
Builder thuần, có test snapshot nhẹ: (1) xác nhận, (2) form, (3) lỗi chính sách, (4) thông báo kết quả, (5) `/phep`, (6) `/don`. Nội dung đúng mục 7.2. Mọi nút có `value` `{ action, request_id }`. Card form dùng `form` container với `date_picker` start/end, `select_static` loại + phần ngày đầu/cuối, `input` lý do, nút submit "Xem lại".

## 3. Luồng
- Tin nhắn (thay đoạn "card xác nhận sẽ có ở Phase 4" trong `message.ts`): parse → `expandDays` (holidays từ repo) → `checkLeave`/`checkRemote` (existing từ `ledger`) → gửi card xác nhận hoặc card lỗi. Lưu nháp `draft:<request_id>` trong KV (TTL 24h): `{ openId, req, source }`. `request_id` = `crypto.randomUUID()`.
- `/nghi`, `/remote` → card form. `/phep` → card 5. `/don` → card 6 (đơn 30 ngày gần nhất + sắp tới, nút Hủy cho `pending`).
- `src/handlers/card.ts` — callback `card.action.trigger` (schema 2.0: `event.operator.open_id`, `event.action.value`, `event.action.form_value`, `event.context.open_message_id`). **Trả lời trong 3s**: `{ toast: {...}, card: { type: "raw", data } }`; việc nặng trong `ctx.waitUntil`. Chỉ người tạo nháp mới bấm được (so `operator.open_id`).
  - `submit`: khóa idempotency KV `submit:<request_id>` (đặt trước khi gọi API) → **kiểm tra lại** chính sách → `createInstance` → `requests.create` + `ledger.createForRequest` (status `pending`) → cập nhật card "Đã gửi, chờ duyệt". `createInstance` lỗi → xóa khóa, không ghi Base, card báo lỗi + giữ nút.
  - `edit` → card form điền sẵn. `review` (từ form) → validate → như tin nhắn. `cancel_draft` → card "Đã hủy" (disable nút).
  - `cancel_request` (từ `/don`): chỉ đơn `pending` của chính người bấm → `cancelInstance` → `requests.updateStatus` + `ledger.updateStatusByRequestId` = `canceled`.
- `src/handlers/approval.ts` — event `approval_instance` (đã có trong `parseLarkEvent`), chỉ 2 code trên: map status `APPROVED→approved`, `REJECTED→rejected`, `CANCELED|REVERTED|DELETED→canceled`, `PENDING` bỏ qua. Tìm `requests.getByInstanceCode` → cập nhật Requests + Ledger → DM người gửi (card 4). **Không có trong Requests** (đơn tạo thẳng trong app Approval, mục 8.2): `getInstance` → parse `form` (`dateInterval` / `leaveGroupV2`, ngày cuối = `dateIn(end − 1ms)`) → chỉ ghi nếu là Remote hoặc Off có `name` = `"Annual leave"`; tạo Requests + Ledger (`source: "form"`) với status hiện tại; không DM. Không log `form`/`reason`.

## Test
Mock fetch/KV: approvalForm (cả ngày, nửa sáng/chiều, nhiều ngày qua cuối tuần, xuyên năm), submit idempotent (bấm 2 lần chỉ tạo 1 đơn), submit khi chính sách vừa đổi → card lỗi, createInstance lỗi → không ghi Base, người khác bấm nút → từ chối, event duyệt cập nhật đúng, event đơn ngoài bot tạo dòng mới, cancel chỉ cho pending của chính mình. Đếm subrequest mỗi luồng ≤ ~25 (ghi số đếm vào comment đầu `card.ts`).

## Không làm
Không chạy deploy/secret/kv, không chạy script gọi API thật (kể cả `subscribe`), không đọc `.dev.vars`, không commit.

## Xong khi
`npm test`, `npm run typecheck`, `npx wrangler deploy --dry-run` pass. Trả lời ngắn: file tạo/sửa, số test, chỗ nào bạn tự quyết hoặc chưa chắc theo tài liệu Lark (đặc biệt schema card JSON 2.0 và response callback).
