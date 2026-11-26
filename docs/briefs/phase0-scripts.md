# Brief: script spike Approval + setup Base

Context: `lark-leave-bot-plan.md` mục 4 (schema Base), 10 Phase 0, 12.2, 12.4, 12.7.
Dùng lại `scripts/env.ts` (`loadScriptEnv`), `src/lark/auth.ts`, `src/lark/client.ts`. Thêm script vào `package.json` (`"spike": "tsx scripts/spike-approval.ts"`, `"setup-base": "tsx scripts/setup-base.ts"`), thêm `tsx` vào devDependencies nếu thiếu.

## 1. `scripts/spike-approval.ts`

Approval codes (12.4): Remote `72FA0E8B-4446-4E4B-8D05-66F151CE604C`, Off `72A5FBFF-7F4C-4233-A0E5-E421E1E6276D`.

- Mặc định (không cờ): với mỗi code, `GET /approval/v4/approvals/:code`, parse `data.form` (chuỗi JSON), in **chỉ** `{ id, type, name, required }` của từng widget; với widget `leaveGroupV2` in thêm danh sách tên loại nghỉ nếu có trong định nghĩa. Không in gì khác của response.
- `--create remote|off --open-id <id> --date YYYY-MM-DD`: tạo 1 đơn test 1 ngày nguyên cho open_id đó qua `POST /approval/v4/instances` (`approval_code`, `open_id`, `form` là **chuỗi JSON**). Value theo đúng định dạng mục 12.4:
  - remote: widget `dateInterval` `widget17804706081600001` = `{ start, end, interval: 1, timezoneOffset: -420 }` (00:00 → 00:00 hôm sau giờ VN, đổi ra ISO UTC); textarea `widget17939523781130001` = `"[TEST bot] xin hủy"`.
  - off: widget `widgetLeaveGroupV2` = `{ start, end, interval: 1, unit: "DAY", name: "Annual leave", reason: "[TEST bot] xin hủy", timezoneOffset: -420 }`.
  - In `instance_code` hoặc nguyên `code` + `msg` lỗi từ Lark (không in body request).
- `--cancel <instance_code> --approval <remote|off> --open-id <id>`: `POST /approval/v4/instances/cancel` (`approval_code`, `instance_code`, `user_id` = open_id, query `user_id_type=open_id`). In kết quả.
- Thiếu tham số → in usage và exit 1.

## 2. `scripts/setup-base.ts`

Đọc thêm `BASE_APP_TOKEN` từ env (sau `loadScriptEnv`). Tạo 6 bảng theo **đúng tên và field ở mục 4.1–4.6** bằng `POST /bitable/v1/apps/:app_token/tables` (kèm `table.fields`). Map kiểu: Text=1, Number=2, SingleSelect=3 (kèm `property.options`), Date/DateTime=5, Checkbox=7. Field đầu tiên của mỗi bảng là field chính (primary).

- Idempotent: trước khi tạo, `GET .../tables` (phân trang); bảng nào đã có tên trùng thì bỏ qua.
- Seed bảng `Config` với các key/value ở mục 4.5 (chỉ khi bảng vừa được tạo).
- Cuối cùng in khối dán được vào `wrangler.toml`:
  ```
  TABLE_EMPLOYEES = "tbl..."
  ...
  ```

## Không làm

- **Không chạy** 2 script này (cần secret thật, tạo dữ liệu thật). Chỉ `npm run typecheck` và `npm test`.
- Không đọc/in `.dev.vars`. Không commit, không deploy.

## Xong khi

Typecheck + test pass. Trả lời ngắn: file đã tạo, cách gọi từng script (1 dòng mỗi lệnh).
