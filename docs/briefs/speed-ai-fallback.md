# Brief: trả lời nhanh hơn + AI fallback cho mọi câu parse thất bại

Đo thực tế: rule parser ~0.015 ms/câu (không phải nút thắt). Mỗi lần gọi Base ~550–780 ms. Luồng tin nhắn tự do trong `src/handlers/message.ts` đang tuần tự: `employeesRepo.getByOpenId` (~700 ms) → parse/AI → `saveDraft` → `evaluateRequest` (config → [holidays ‖ ledger] ~650 ms) → `sendCard`. Tổng ~2 s, +1–2 s khi gọi AI.

Được sửa: `src/handlers/message.ts`, `src/handlers/requestFlow.ts`, `src/repo/employees.ts`, `src/repo/holidays.ts`, test. Không sửa `src/domain/`, `src/parser/`, `src/ai/` (trừ nếu cần export type).

## 1. AI fallback cho mọi câu thất bại
Hiện chỉ gọi `aiParse` khi `looksLikeRequest(text)`. Đổi: gọi AI khi rule parse `ok: false` với **mọi** reason **trừ** `half_unspecified` (giữ luồng form hỏi buổi), và text không phải lệnh `/…`, độ dài 2–300 ký tự. AI trả null/unclear → giữ câu trả lời gợi ý hiện tại + ParseLog như cũ.

## 2. Chạy song song
Với tin nhắn tự do (sau khi đã có `msg.openId`, `today`, kết quả rule parse — parse là đồng bộ, làm trước):
- Khởi động **cùng lúc** bằng `Promise.all`: `employeesRepo.getByOpenId`, `configRepo.getPolicyConfig`, holidays, ledger, và `aiParse` (nếu cần theo mục 1).
- Năm cần đọc ledger/holidays: nếu rule ok → các năm của đơn (+ năm `carryoverBaseYear`.. như `ledgerYearsToFetch` hiện có); nếu đang chờ AI → đoán trước năm hiện tại và năm sau (cùng quy tắc carryover), sau khi AI trả về mà cần năm khác thì đọc bổ sung.
- Refactor `evaluateRequest` (requestFlow.ts) để nhận dữ liệu đã prefetch (config, holidays, ledger) thay vì tự đọc; luồng callback card (submit/review) vẫn tự đọc như cũ (dùng chung một hàm load).
- Gate active giữ nguyên: nhân viên không có / `active=false` → trả câu inactive, bỏ kết quả AI.
- `saveDraft` chạy song song với `sendCard` (draft phải được ghi xong trước khi hàm kết thúc; card dùng requestId đã tạo sẵn).

## 3. Cache KV ngắn
- Nhân viên: key `emp:<openId>`, TTL **300 s** nếu `active=true`, **60 s** nếu không có/không active (để bật active có hiệu lực nhanh). Lưu JSON đủ field `Employee`.
- Holidays: key `holidays:<year>`, TTL **6 giờ**.
- Script (`import-opening`, `seed-holidays`) không cần xóa cache; ghi chú `shortcut:` về độ trễ cập nhật tối đa ở đầu mỗi chỗ cache.

## Test
- AI được gọi khi `no_type` (vd "mai cho em ở với con nhé") và `ambiguous`; **không** gọi khi `half_unspecified`, lệnh `/phep`, text > 300 ký tự.
- Employee cache: lần 2 không gọi Base; inactive TTL 60 s.
- Holidays cache theo năm.
- Luồng rule ok: số lần fetch Base không tăng so với hiện tại (ghi số đếm subrequest vào comment đầu `message.ts`, ≤ ~20).
- Toàn bộ test hiện có vẫn pass.

## Không làm
Không commit, không deploy, không chạy script gọi API thật, không đọc `.dev.vars`.

## Xong khi
`npm test` + `npm run typecheck` + `npx wrangler deploy --dry-run` pass. Trả lời ngắn: file sửa, số test, số subrequest mỗi luồng.
