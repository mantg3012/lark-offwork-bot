# Brief: sửa parser — "thứ X đầu tiên của tháng N"

Lỗi thật: `parseMessage("Remote vào ngày thứ 2 đầu tiên của tháng 12", "2026-11-26")` trả `start = 2026-11-30` (thứ 2 gần nhất) và `reason = "đầu tiên của tháng 12"`. Đúng phải là `2026-12-07`, không có reason.

Được sửa: `src/parser/rules.ts`, `src/parser/dates.ts`, test parser. Không sửa `src/domain/`, không đổi kiểu `ParseResult`.

## 1. Thứ thứ N trong tháng
Trong `findRawDateAtoms` (bước weekday, `rules.ts` ~dòng 239), cho phép sau weekday một hậu tố (text đã bỏ dấu):
`(dau tien|thu nhat|thu hai|thu ba|thu tu|cuoi cung|cuoi) (cua |trong )?thang (\d{1,2}|nay|sau|toi)`
- Ví dụ: "thứ 2 đầu tiên của tháng 12", "t6 cuối cùng tháng này", "thứ 3 thứ hai của tháng sau", "chủ nhật cuối tháng 1".
- Thêm hàm thuần trong `dates.ts`: `resolveNthWeekdayOfMonth(weekday, n | "last", month, today)`. Tháng số: năm hiện tại, nếu tháng đó đã qua hẳn thì năm sau (giống `resolveAbsoluteDate`). "này/sau/tới" theo `today`. Ngày không tồn tại (thứ 5 thứ năm…) → không claim.
- Atom bao trọn cả hậu tố để không lọt vào reason. Kết hợp được với sáng/chiều như weekday hiện có.

## 2. Chặn đoán sai
Trong `hasAmbiguousPhrases`: nếu còn cụm `thang \d{1,2}`, `dau tien`, `cuoi cung`, `dau thang`, `cuoi thang`, `giua thang` **nằm ngoài mọi atom** → coi là mơ hồ (`ok: false`) để rơi về AI fallback thay vì ra ngày sai.

## Test (today = 2026-11-26, thứ 5)
- "Remote vào ngày thứ 2 đầu tiên của tháng 12" → remote, 2026-12-07 full, không reason.
- "nghỉ t6 cuối cùng tháng này" → 2026-11-27. "nghỉ sáng thứ 2 đầu tiên tháng sau" → 2026-12-07 morning.
- "nghỉ thứ 3 thứ hai của tháng 1" → 2027-01-12.
- "remote đầu tháng 12" → ok:false. "remote thứ 2 tháng 12" → ok:false.
- Các test parser hiện có vẫn pass.

## Không làm
Không commit, không deploy, không chạy script gọi API thật.

## Xong khi
`npm test` + `npm run typecheck` pass. Trả lời ngắn: file sửa, số test.
