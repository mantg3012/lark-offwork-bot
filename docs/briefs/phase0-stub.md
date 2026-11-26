# Brief: Phase 0 — scaffold repo + stub Worker

Context: `lark-leave-bot-plan.md` (mục 3.1, 9, 12.1, 13.1 bước 3). Đọc các mục đó, không cần đọc hết.

Mục tiêu duy nhất: một Cloudflare Worker trả lời được challenge `url_verification` của Lark (có Encrypt Key) ở 2 URL, để người dùng gắn URL vào Lark console. **Chưa** làm logic bot.

## Làm

1. Scaffold trong repo này (`/Users/man/Personal PJ/lark-offwork-bot`), theo đúng cấu hình của repo mẫu `/Users/man/Personal PJ/lark-status-notification`:
   - `package.json` (name `lark-leave-bot`, `"type": "module"`, scripts `dev`, `deploy`, `test`, `typecheck` như repo mẫu, devDependencies y hệt repo mẫu, bỏ những gì không dùng).
   - `tsconfig.json`, `scripts/tsconfig.json`, `vitest.config.ts`, `.gitignore` copy từ repo mẫu.
   - `wrangler.toml`:
     ```toml
     name = "lark-leave-bot"
     main = "src/index.ts"
     compatibility_date = "2026-11-01"

     [vars]
     LARK_DOMAIN = "https://open.larksuite.com"
     TIMEZONE = "Asia/Ho_Chi_Minh"

     [observability]
     enabled = true
     ```
     Không thêm KV, cron, APPROVAL_MAPPING.
   - `.dev.vars.example` với 4 key rỗng: `LARK_APP_ID`, `LARK_APP_SECRET`, `LARK_VERIFICATION_TOKEN`, `LARK_ENCRYPT_KEY`.
2. Copy nguyên văn (không sửa logic) từ repo mẫu: `src/lark/client.ts`, `src/lark/auth.ts`, `src/lark/event.ts`, `scripts/env.ts` và test tương ứng `test/client.test.ts`, `test/event.test.ts` (nếu có test cho auth thì copy luôn). Chỉnh import/`ScriptEnv` trong `scripts/env.ts` cho khớp nếu nó phụ thuộc file không copy (bỏ phần `APPROVAL_MAPPING`, giữ cơ chế đọc `.dev.vars` **ghi đè** `process.env`).
3. `src/index.ts` — fetch handler thuần (cùng phong cách `src/index.ts` của repo mẫu, không thêm Hono):
   - `POST /lark/events` và `POST /lark/card`: gọi `parseLarkEvent(raw, req.headers, { encryptKey: env.LARK_ENCRYPT_KEY, verificationToken: env.LARK_VERIFICATION_TOKEN })`.
     - `EventAuthError` → 401, `EventFormatError` → 400 (như repo mẫu).
     - `kind === "challenge"` → `Response.json({ challenge })`.
     - Còn lại → `console.log(JSON.stringify({ action: "event_received", route, kind, eventType }))` rồi `Response.json({})`. **Không log body/event** (có thể chứa nội dung tin nhắn, lý do nghỉ).
   - Route khác → 404.
   - Type `Env` khai báo 4 secret + 2 var ở trên, đặt trong `src/config.ts`.
4. `test/index.test.ts`: challenge ở cả 2 route (payload mã hóa bằng encrypt key test, tạo giống cách `test/event.test.ts` làm), token sai → 401, route lạ → 404, event thường → 200 `{}`.

## Không làm

- Không chạy `wrangler deploy`, `wrangler secret put`, `wrangler kv ...`, `wrangler login` hay bất cứ lệnh nào ghi lên Cloudflare. Người dùng tự làm.
- Không đọc, tạo hay in `.dev.vars` thật; không dùng biến `LARK_APP_ID`/`LARK_APP_SECRET` trong shell.
- Không commit, không push.
- Không viết chuỗi giống credential trong test (pre-commit hook chặn) — dùng hằng số kiểu `const VERIFY = "test-verification"` như repo mẫu.

## Xong khi

`npm install`, `npm test`, `npm run typecheck` đều pass, và `npx wrangler deploy --dry-run` chạy không lỗi.
Trả lời ngắn: danh sách file đã tạo, kết quả 4 lệnh trên (chỉ dòng tổng kết).
