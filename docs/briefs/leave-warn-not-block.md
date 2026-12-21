# Brief: số phép năm chỉ để tham khảo — cảnh báo, không chặn

Quyết định của chủ sản phẩm: số dư phép trong bot chỉ để người dùng tham khảo. Xin nghỉ vượt số phép **vẫn gửi được đơn**; HR tự quyết trên Approval.

Được sửa: `src/handlers/requestFlow.ts`, `src/cards/confirm.ts` (+ type liên quan trong `src/cards/`), test. **Không sửa `src/domain/`** (giữ `checkLeave` như cũ, chỉ đổi cách dùng kết quả). Remote cap giữ nguyên hành vi chặn.

## Thay đổi
- `requestFlow.ts` ~dòng 159: khi `checkLeave` trả `ok: false` → **không** trả card lỗi nữa. Vẫn tính `balance`/`summary` như nhánh ok, thêm vào `ConfirmPolicySummary` (kind `leave`) trường tùy chọn `warning?: { date: string; shortBy: number }`, trả `ok: true` + card xác nhận (nút Gửi đơn vẫn bấm được). Lần kiểm tra lại khi bấm Gửi đơn (đi qua cùng hàm) vì vậy cũng không chặn.
- `confirm.ts`: nếu có `warning` → thêm 1 dòng nổi bật (màu cam/đỏ, theo cách card đang làm): `⚠️ Vượt số phép đã tích lũy {shortBy} ngày (tính đến {dd/MM/yyyy}). Bạn vẫn gửi đơn được, HR sẽ xem xét.` `remainingAfter` âm vẫn hiển thị số âm.
- Nhánh `zero_days`, remote cap, `leave_exempt` giữ nguyên.
- Nếu `PolicyViolation` kind `leave` / `buildPolicyErrorCard` không còn ai dùng cho leave thì để nguyên (không xóa), chỉ đảm bảo typecheck.

## Test
- Đơn leave vượt phép → `ok: true`, card xác nhận có dòng cảnh báo và nút Gửi đơn; submit tạo đơn Approval + Requests + Ledger như bình thường.
- Đơn leave đủ phép → không có dòng cảnh báo (snapshot cũ không đổi ngoài phần cần thiết).
- Remote vượt cap vẫn ra card lỗi như cũ.
- Cập nhật các test đang kỳ vọng card lỗi cho leave.

## Không làm
Không commit, không deploy, không chạy script gọi API thật, không đọc `.dev.vars`.

## Xong khi
`npm test` + `npm run typecheck` pass. Trả lời ngắn: file sửa, số test.
