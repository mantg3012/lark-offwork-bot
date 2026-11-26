# Brief: Phase 5 — script backfill từ Approval

Context: `lark-leave-bot-plan.md` mục 4, 8.2, 10 Phase 5, 11 ("Nhập số dư đầu kỳ"), 12.4 (`GET /approval/v4/instances`: `start_time`/`end_time` ms theo **thời điểm tạo đơn**, trả `{ has_more, instance_code_list, page_token }`), 12.7.
Dùng lại: `scripts/env.ts`, `src/lark/client.ts`, `src/lark/auth.ts`, `src/lark/approval.ts` (`getInstance`), `src/lark/approvalForm.ts` (`parseApprovalForm`), `src/domain/days.ts` (`expandDays`), `src/repo/*`. Mẫu list instance: `/Users/man/Personal PJ/lark-status-notification/src/lark/approval.ts` (chỉ đọc).

## `scripts/backfill.ts` (npm script `backfill`)

Cờ: `--from YYYY-MM-DD` (mặc định `2026-01-01`), `--write` (mặc định **dry-run**, không ghi gì).

1. Thêm `listInstanceCodes(client, approvalCode, startMs, endMs)` vào `src/lark/approval.ts` (phân trang, `page_size` 100), có test.
2. Với 2 code trong `wrangler.toml` (đọc `APPROVAL_CODE_REMOTE`, `APPROVAL_CODE_LEAVE`, `BASE_APP_TOKEN`, `TABLE_*` từ `.dev.vars` hoặc parse `wrangler.toml`): list instance tạo từ `--from` đến nay → `getInstance` từng cái (tuần tự, nghỉ 100ms giữa các lần gọi).
3. Chỉ giữ `APPROVED` và `PENDING`. Parse form bằng `parseApprovalForm`; Off chỉ giữ `name === "Annual leave"`, loại nghỉ khác đếm riêng để báo cáo. Đơn parse lỗi → đếm, in `instance_code` + lý do kỹ thuật (không in form/reason).
4. `expandDays` với holidays đọc từ bảng `Holidays`.
5. **Dry-run**: in bảng tổng hợp theo `open_id`: tên (lấy qua `GET /contact/v3/users/:open_id?user_id_type=open_id`, field `name`; lỗi thì để trống), số ngày phép năm đã duyệt trong năm nay, đang chờ, remote đã duyệt tháng này; và tổng: số đơn, số bị bỏ qua theo lý do. Ghi thêm CSV `backfill-report.csv` (đã có trong `.gitignore` chưa → thêm vào).
6. **`--write`**: bỏ qua instance đã có trong `Requests` (`getByInstanceCode`) → idempotent. Tạo `Requests` (`source: "form"`, status map như `src/handlers/approval.ts`) + `Ledger`. Với mỗi `open_id` chưa có trong `Employees`: tạo dòng `open_id`, `name`, `active = false`, `probation_pass_date` trống. Không sửa dòng Employees đã có. In số dòng đã tạo mỗi bảng.

## Không làm
Không log/in `form`, `reason`, nội dung đơn (12.7). **Không chạy** script (gọi API thật). Không sửa `src/domain/`, `src/parser/`. Không commit, không deploy.

## Xong khi
`npm test` + `npm run typecheck` pass. Trả lời ngắn: file tạo/sửa, cách gọi.
