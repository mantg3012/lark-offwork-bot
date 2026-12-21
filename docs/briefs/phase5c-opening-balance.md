# Brief: Phase 5c — nhập số dư đầu kỳ + leader không tính phép

Context: HR gửi số phép đã dùng năm 2026. Người dùng ghép tên vào `opening-balance.csv` (gốc repo, gitignored, **không sửa, không commit**). Cột:
`team,hr_name,role,lark_name,open_id,quota_hr,used_hr,approval_leave_2026,opening_used,probation_pass_date,leave_exempt,note`
- `opening_used`: số ngày phép năm đã dùng **trước** các đơn có trên Approval (số lẻ được, vd 7.4).
- `probation_pass_date`: `YYYY-MM-DD` hoặc trống (chưa pass → bot tính 0 phép, đúng rule).
- `leave_exempt`: `TRUE`/`FALSE` — leader, không tính phép.

Dùng lại: `scripts/env.ts` (`loadScriptEnv`, `loadWranglerVars`, `requireConfigVar`), `src/lark/bitable.ts`, `src/repo/*`, `src/repo/fields.ts`. Không sửa `src/domain/`, `src/parser/`.

## 1. Cờ `leave_exempt`
- `src/repo/employees.ts`: `Employee.leaveExempt: boolean` (đọc checkbox `leave_exempt`, thiếu = false). Thêm `update(recordId, patch: { name?, probationPassDate?: string | null, leaveExempt? })` dùng `batchUpdate`.
- `scripts/setup-base.ts`: thêm `checkboxField("leave_exempt")` vào spec Employees (cho Base tạo mới).
- `src/handlers/requestFlow.ts` (~dòng 148): đơn `leave` của employee `leaveExempt` → **bỏ qua** `checkLeave` (coi như hợp lệ), vẫn tạo đơn Approval + Requests + Ledger bình thường. Remote vẫn kiểm tra cap như cũ. Chỗ dòng ~168 (tóm tắt số dư trên card): với exempt hiển thị "Không tính phép năm" thay cho số dư.
- `src/handlers/message.ts` `/phep` (~dòng 206): exempt → card/text "Bạn thuộc diện không tính phép năm." (remote vẫn hiện như cũ).

## 2. `scripts/import-opening.ts` (npm script `import-opening`)
Cờ: `--file` (mặc định `opening-balance.csv`), `--write` (mặc định **dry-run**). Parse CSV có ngoặc kép (dùng parser nhỏ tự viết hoặc lib đã cài; không thêm dependency). Bỏ dòng không có `open_id`, liệt kê tên các dòng đó.
1. **Field**: nếu bảng Employees chưa có field `leave_exempt` → (khi `--write`) tạo checkbox qua `POST /bitable/v1/apps/:app/tables/:table/fields` `{ field_name: "leave_exempt", type: 7 }`. Dry-run: chỉ báo.
2. **Employees** theo `open_id`: chưa có → tạo (`name = hr_name`, `probation_pass_date`, `leave_exempt`, `active = false`). Đã có → cập nhật `name = hr_name`, `probation_pass_date`, `leave_exempt`; **không đụng `active`**.
3. **Ledger số dư đầu kỳ**: với `opening_used > 0` và không exempt: 1 dòng `request_id = "opening-2026"`, `type leave`, `status approved`, `date 2026-01-01`, `amount = opening_used`. Idempotent: nếu Ledger đã có dòng `request_id = "opening-2026"` của open_id đó → cập nhật `amount` nếu khác, không tạo thêm. Thêm vào `LedgerRepo` hàm cần thiết (vd `listByRequestId`, `updateAmount`).
4. Validate: `open_id` dạng `ou_…`, ngày hợp lệ, số ≥ 0, trùng `open_id` trong file → lỗi và dừng **trước** khi ghi.
5. Báo cáo: bảng theo người (hr_name, open_id rút gọn 10 ký tự, pass date, exempt, opening_used, hành động: create/update/skip) + tổng. Không in cột `note`.

## Test
Mock fetch/KV: requestFlow exempt bỏ qua checkLeave nhưng vẫn tạo đơn; non-exempt giữ hành vi cũ; `/phep` exempt; employees map `leave_exempt`; hàm parse CSV (ngoặc kép, dấu phẩy trong ô, BOM); logic quyết định create/update/skip của import (tách thành hàm thuần để test).

## Không làm
**Không chạy** `import-opening`, `backfill`, `seed-holidays` (gọi API thật). Không sửa/commit `opening-balance.csv`. Không commit, không deploy, không đọc `.dev.vars`.

## Xong khi
`npm test` + `npm run typecheck` pass. Trả lời ngắn: file tạo/sửa, số test, cách gọi.
