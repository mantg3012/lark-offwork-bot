# Brief: quy định phép mới — ứng phép cả năm + chuyển phép sang năm sau

Quy định công ty (đã chốt):
1. 12 ngày/năm (1 tháng = 1 ngày), tính 01/01–31/12. Nhân sự mới: số phép năm đầu = số tháng làm việc từ tháng ký hợp đồng đến hết năm (ví dụ ký 01/11/2026 → 2 ngày). Field `probation_pass_date` trong Base = ngày ký HĐ; giữ quy tắc `probationCutoffDay` (ký ≤ ngày 15 thì tính tháng đó) như `accrued` hiện có.
2. **Ứng phép**: được dùng trước phép của các tháng chưa làm → số phép khả dụng của năm Y = **toàn bộ** phép năm Y (không phải tích lũy tới tháng hiện tại).
3. **Chuyển phép**: phép chưa dùng của năm Y-1 cộng vào năm Y, **hết hạn 31/03/Y**. Từ 01/04/Y phần chuyển còn lại bị hủy.
4. Số phép chỉ để tham khảo: vượt thì **cảnh báo**, không chặn (đã làm, giữ nguyên).

Được sửa: `src/domain/` (accrual, balance, policy, types), `src/repo/config.ts`, `src/handlers/requestFlow.ts`, `src/handlers/message.ts` (/phep), `src/cards/` (confirm, balance), test. Không sửa `src/parser/`.

## Domain
- `PolicyConfig` thêm: `advanceLeave: boolean` (mặc định `true`), `carryoverExpiry: string` dạng `"MM-DD"` (mặc định `"03-31"`), `carryoverBaseYear: number` (mặc định `2026` — năm đầu có dữ liệu, carry-in = 0). `config.ts` đọc key Base `ADVANCE_LEAVE`, `CARRYOVER_EXPIRY`, `CARRYOVER_BASE_YEAR` (thiếu → mặc định).
- `accrual.ts`: thêm `entitlement(passDate, year, cfg) = accrued(passDate, year, 12, cfg)`. Giữ `accrued` cho `advanceLeave = false`.
- Gọi `quota(Y)` = `advanceLeave ? entitlement(Y) : accrued(Y, tháng hiện tại)`.
- Dùng phép năm Y = leave `approved` (+ `pending` nếu `reservePendingLeave`) có ngày trong năm Y.
- `carryIn(Y)` (đệ quy từ `carryoverBaseYear`, `carryIn(base) = 0`):
  - `q1Used(Y)` = phép dùng có ngày ≤ `Y-MM-DD` expiry; `carryUsed(Y) = min(carryIn(Y), q1Used(Y))`
  - `fromQuota(Y) = used(Y) − carryUsed(Y)`
  - `carryIn(Y+1) = max(0, entitlement(Y) − fromQuota(Y))` (dùng lố không chuyển âm sang năm sau).
- `leaveBalance(passDate, existing, today, cfg)` (existing phải gồm các năm từ `carryoverBaseYear` tới năm của today) trả thêm: `quota`, `carryIn`, `carryUsed`, `carryRemaining` (= `carryIn − carryUsed` nếu today ≤ expiry, ngược lại 0), `carryExpires` (`"Y-MM-DD"`). `remaining = quota − fromQuota + carryRemaining` (có thể âm). Giữ `accrued` field cho tương thích (= quota) nếu cần, `used`/`pending` như cũ.
- `checkLeave`: với mỗi năm Y chạm tới, duyệt ngày tăng dần (existing tính + new), áp cùng công thức; ngày đầu tiên làm `fromQuota > quota` → `{ ok: false, date, shortBy }`. Trước expiry, ngày dùng trừ carry trước.

## Caller
- `requestFlow.ts` và `/phep`: lấy ledger các năm từ `carryoverBaseYear` tới năm lớn nhất cần (song song, ≤ 4 năm; ghi chú `shortcut:` nếu giới hạn).
- Card xác nhận + `/phep`: dòng **"Phép năm {Y}: {quota} ngày"**; nếu `carryRemaining > 0`: **"Phép chuyển từ {Y-1}: còn {carryRemaining} ngày (hết hạn {dd/MM/yyyy})"**; "Đã dùng", "Đang chờ", "Còn lại" như cũ. Bỏ chữ "tích lũy" ở các chỗ hiển thị.

## Test (domain, thuần)
- Người cũ (pass 2025-12-31), today 2026-11-26, đã dùng 7.4 → quota 12, remaining 4.6.
- Ký 2026-11-01 → quota 2026 = 2; ký 2026-11-20 → 1; ký 2026-08-01 → 5.
- Carry: 2026 quota 12, dùng 9 → carryIn 2027 = 3. Today 2027-02-10, dùng 2 ngày trong tháng 1 → carryUsed 2, carryRemaining 1, remaining = 12 + 1. Today 2027-04-02 → carryRemaining 0, remaining = 12 − 0 = 12. Dùng 5 ngày trong Q1/2027 với carry 3 → fromQuota 2.
- Dùng lố 2026 (quota 12, dùng 14) → carryIn 2027 = 0.
- checkLeave: vượt quota+carry → ok:false đúng ngày/shortBy; dùng carry trước expiry không cảnh báo.
- `advanceLeave = false` → hành vi cũ (test hiện có vẫn pass).

## Không làm
Không commit, không deploy, không chạy script gọi API thật, không đọc `.dev.vars`, không sửa `opening-balance.csv`.

## Xong khi
`npm test` + `npm run typecheck` pass. Trả lời ngắn: file sửa, số test, chỗ nào tự quyết.
