# Brief: tính năng xin đi trễ / về sớm

Chốt với chủ sản phẩm: dùng 2 form Approval có sẵn; **không trừ phép**, không giới hạn, chỉ ghi nhận; giờ làm **8:30–17:30**, nghỉ trưa 12:00–13:00. Luồng giống Off/Remote: tin nhắn → card xác nhận (Gửi đơn / Sửa / Hủy) → tạo đơn Approval → event duyệt → DM kết quả. Không log `form`/`reason`/nội dung tin nhắn (12.7).

## Form Approval (đã đọc thật)
| | Đi trễ | Về sớm |
|---|---|---|
| code | `B7D5CDAA-2BA8-4885-925D-F0AE035CE922` | `715C9766-AAFE-499A-9182-A415ECA818D9` |
| widget giờ (`type: "date"`, bắt buộc) | `widget17954133631310001` "Giờ đến dự kiến" | `widget17954170805770001` "Giờ về dự kiến" |
| widget lý do (`textarea`, bắt buộc) | `widget17954133742090001` | `widget17954170899630001` |
Giá trị thật trong đơn cũ: `"2026-11-26T02:45:00Z"` (= 9:45 giờ VN). Khi tạo đơn ghi ISO UTC cùng dạng đó (`...T02:45:00Z`). Toàn bộ dựng/đọc form late/early nằm trong `src/lark/approvalForm.ts` (cạnh hàm hiện có), có test.
`wrangler.toml` [vars]: `APPROVAL_CODE_LATE`, `APPROVAL_CODE_EARLY` + `Env`. `scripts/subscribe-approval.ts` subscribe thêm 2 code.

## Domain/parser (không sửa `parseMessage`, không đổi `RequestType` ngày)
- `src/domain/timeRequest.ts` (thuần, có test): `type TimeKind = "late" | "early"`; `interface TimeRequest { kind; date: "YYYY-MM-DD"; time: "HH:mm"; minutes: number; reason?: string }`; hằng `WORK_START = "08:30"`, `WORK_END = "17:30"`, `LUNCH = ["12:00","13:00"]`. Hàm: late `minutes = time − 08:30`, `time = 08:30 + minutes`; early `minutes = 17:30 − time`, `time = 17:30 − minutes`; khoảng đi qua giờ trưa thì trừ phần trưa (vd về sớm lúc 11:00 → 330 − 60 = 270 phút). Giờ ngoài 08:30–17:30 hoặc minutes ≤ 0 → không hợp lệ.
- `src/parser/timeRequest.ts`: `parseTimeMessage(text, today) → { ok: true; data: TimeRequest } | { ok: false; reason: "not_time" | "time_unspecified" | "ambiguous"; partial?: { kind; date } }`. Dùng lại normalize + date atoms của `rules.ts`/`dates.ts` (export helper nếu cần, không đổi hành vi cũ).
  - Từ khóa (đã bỏ dấu, kiểm dấu gốc khi cần): late = `di tre|den tre|vao tre|tre|di muon|den muon|muon`; early = `ve som|ve truoc|tan som`. Không có → `not_time`.
  - Thời lượng: `20ph|20 phut|20p|20'|20m|20 min`, `1 tieng|1h|1 gio`, `1 tieng ruoi|1.5h|1,5 tieng` (=90), `nua tieng` (=30).
  - Giờ: `luc 9h15|9h15|9:15|9h|16h30|16 gio`; với về sớm giờ < 8 hiểu là chiều (`4h` → 16:00).
  - Ngày: dùng atom ngày hiện có (mai, thứ X, dd/mm…); không có → `today`.
  - Có loại + ngày nhưng thiếu giờ/thời lượng → `time_unspecified` (+ partial).
  - Reason: phần còn lại như `extractReason` hiện có.

## Handler / card / repo
- `message.ts`: tin nhắn tự do → chạy `parseTimeMessage` **trước**; `not_time` → luồng cũ không đổi. `ok` → card xác nhận late/early; `time_unspecified` hoặc thiếu lý do → card form late/early điền sẵn kèm `errorMessage` ("Bạn đến lúc mấy giờ / về lúc mấy giờ?" hoặc "Bạn nhập lý do nhé" — lý do bắt buộc vì form bắt buộc). `ambiguous` → AI fallback.
- Lệnh mới: `/tre`, `/vesom` → card form (date_picker ngày, `picker_time` hoặc `select_static` giờ theo bước 5 phút trong 08:30–17:30, input lý do, nút Xem lại). Cập nhật `HELP_TEXT` với ví dụ: "mai em đi trễ 20ph vì kẹt xe", "về sớm lúc 16h hôm nay đón con".
- Card xác nhận: tiêu đề "Xác nhận đơn Đi trễ"/"Về sớm"; dòng Ngày, Giờ đến (về) dự kiến, Số phút (vd "trễ 20 phút"), Lý do. Không có dòng phép/cảnh báo. Draft KV + submit idempotent + `createInstance` y như luồng hiện có (tách chung nếu được).
- `src/ai/fallback.ts`: mở rộng schema: thêm biến thể `{"type":"late"|"early","date":"YYYY-MM-DD","time":"HH:mm","reason"?}`; prompt nêu giờ làm 8:30–17:30. Kết quả late/early → tính minutes bằng domain.
- Base `Requests`: thêm field `time` (text, "HH:mm") và `minutes` (number); `type` single-select thêm option `late`, `early`. Late/early **không** ghi Ledger; `start_date = end_date = date`, `total_days = 0`, `start_part/end_part` để trống. `requests.ts` map đủ field; `/don` hiển thị late/early ("Đi trễ 27/11 – đến 8:50, 20 phút") và Hủy cho pending.
- Script `scripts/migrate-base.ts` (npm `migrate-base`, mặc định dry-run, `--write`): thêm field/option còn thiếu vào Requests (và `leave_exempt` Employees nếu thiếu); idempotent. Cập nhật `setup-base.ts` cho Base mới.
- `src/handlers/approval.ts`: nhận event của 2 code mới; có trong Requests → cập nhật status + DM (card kết quả ghi đúng loại); không có (tạo thẳng trên Approval) → `getInstance` → parse form late/early → tạo Requests `source: "form"`, không DM.
- `scripts/backfill.ts`: thêm 2 code (đếm riêng trong báo cáo, không tính vào phép/remote).

## Test (today = 2026-11-27, thứ 6)
Parser: "mai em đi trễ 20ph vì kẹt xe" → late 2026-11-28? (thứ 7 — vẫn trả ngày, card cảnh báo nhẹ không cần) ; "đi trễ 20 phút" → late today 08:50/20; "em đến muộn 1 tiếng rưỡi sáng thứ 2" → 2026-11-30 10:00/90; "đi trễ lúc 9h15 thứ 2 tuần sau" → 2026-11-30 09:15/45; "về sớm lúc 16h đón con" → early today 16:00/90, reason "đón con"; "xin về sớm 4h chiều mai" → 2026-11-28 16:00; "về sớm lúc 11h" → 270; "em đi trễ" → time_unspecified; "nghỉ mai" → not_time; "remote thứ tư" → not_time; "đi trễ 20ph" không làm thay đổi kết quả `parseMessage` cũ. approvalForm build/parse late/early (UTC đúng). Handler: luồng card, submit idempotent, event duyệt cập nhật đúng, event đơn ngoài bot tạo Requests. Toàn bộ test cũ pass.

## Không làm
**Không chạy** `migrate-base`, `subscribe`, `backfill`, `spike` hay gọi API thật. Không commit, không deploy, không đọc `.dev.vars`.

## Xong khi
`npm test` + `npm run typecheck` + `npx wrangler deploy --dry-run` pass. Trả lời ngắn: file tạo/sửa, số test, chỗ nào tự quyết hoặc chưa chắc (đặc biệt `picker_time` của card JSON 2.0).
