# Brief: Phase 5b — seed ngày lễ VN, tắt thinking cho AI fallback, đổi tên bot

## 1. `scripts/seed-holidays.ts` (npm script `seed-holidays`)
- Đọc `data/holidays-vn.json` (mảng `{ date: "YYYY-MM-DD", name }`, đã có sẵn, **không sửa**). Validate từng `date` bằng `parseDate` (`src/domain/date.ts`), trùng ngày trong file → lỗi.
- Env như `scripts/backfill.ts`: `loadScriptEnv()` + đọc `BASE_APP_TOKEN`, `TABLE_HOLIDAYS`, `TIMEZONE` từ `.dev.vars` hoặc `[vars]` của `wrangler.toml`. Nếu được thì tách `loadWranglerVars`/`requireConfigVar` trong `scripts/backfill.ts` ra `scripts/env.ts` để dùng chung (giữ hành vi).
- Lấy ngày đã có bằng `createHolidaysRepo(...).listYears(years trong file)` → chỉ thêm ngày **chưa có** (idempotent).
- Mặc định **dry-run**: in danh sách ngày sẽ thêm + số ngày đã có. `--write`: ghi bằng `batchCreate` (`src/lark/bitable.ts`), field `date` = `dateStrToMs(date, timeZone)`, `name`. In số dòng đã tạo.

## 2. `src/ai/fallback.ts`
Model `claude-haiku-5-5` bật thinking mặc định, ăn vào `max_tokens` 200 → câu trả lời bị cắt. Thêm vào body request: `thinking: { type: "disabled" }` và `output_config: { effort: "low" }`. Giữ model, `max_tokens`. Cập nhật `test/ai-fallback.test.ts` kiểm tra 2 field này.

## 3. Tên bot
`src/handlers/message.ts` dòng `HELP_TEXT` "Hướng dẫn sử dụng bot nghỉ phép & remote:" → "Hướng dẫn sử dụng HR Bot (nghỉ phép & remote):". Sửa test nếu có so chuỗi.

## Không làm
**Không chạy** `seed-holidays`/`backfill` (gọi API thật). Không sửa `src/domain/`, `src/parser/`, `data/holidays-vn.json`. Không commit, không deploy, không đọc `.dev.vars`.

## Xong khi
`npm test` + `npm run typecheck` pass. Trả lời ngắn: file tạo/sửa, số test.
