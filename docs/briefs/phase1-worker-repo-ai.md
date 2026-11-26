# Brief: Worker Phase 1 + repo Base + AI fallback

Context: `lark-leave-bot-plan.md` mục 3.1, 3.2, 4, 6.2, 6.3, 7.1, 9, 11, 12.6, 13.3 (P1). Code đã có: `src/lark/*` (client, auth, event), `src/domain/*`, `src/parser/*`, `src/index.ts` (stub). **Không sửa** `src/domain/` và `src/parser/`, **không sửa logic** `src/lark/event.ts`.

## 1. Lark helpers
- `LarkClient` hiện chỉ có GET/POST → thêm `PATCH`, `PUT` (giữ retry 429/5xx + test hiện có).
- `src/lark/token.ts`: lấy `tenant_access_token` qua `auth.ts`, cache trong KV key `lark:token` (TTL = expire − 300s).
- `src/lark/im.ts`: `sendText(openId, text)`, `sendCard(openId, card)`, `updateCard(messageId, card)` theo endpoint mục 3.3.
- `src/lark/bitable.ts`: `searchRecords(table, filter, pageToken?)` (tự lặp phân trang), `batchCreate`, `batchUpdate` (chia lô ≤ 500).

## 2. `src/repo/`
Một file cho mỗi bảng mục 4: `employees.ts` (`getByOpenId`), `requests.ts` (`create`, `getByInstanceCode`, `listByOpenId(from)`, `updateStatus`), `ledger.ts` (`listByOpenIdYear`, `createForRequest(DayEntry[])`, `updateStatusByRequestId`), `holidays.ts` (`listYears(years) → Set<string>`), `config.ts` (`getPolicyConfig()` → `PolicyConfig`, cache KV 10 phút, thiếu key thì dùng `DEFAULT_CONFIG`). Map record ⇄ type domain ở đây, ngày Base (ms) ⇄ `"YYYY-MM-DD"` theo `Asia/Ho_Chi_Minh`.

## 3. `src/ai/fallback.ts`
`aiParse(text, today, env) → ParsedRequest | null` theo 6.2: gọi `POST https://api.anthropic.com/v1/messages` bằng `fetch` (header `x-api-key`, `anthropic-version: 2023-06-01`), model `claude-haiku-5-5`, `max_tokens` 200, timeout 5s (`AbortController`). Chỉ gửi nội dung câu + ngày hôm nay/thứ. Validate bằng **zod** (thêm dependency `zod`). Lỗi/timeout/`unclear`/sai schema → `null`. Không log nội dung câu.

## 4. Worker (`src/index.ts` + `src/handlers/`)
- `/lark/events`: sau `parseLarkEvent`, dedupe `event_id` (header `event_id` của schema 2.0) trong KV key `evt:<id>` TTL 24h → trả 200 ngay, xử lý trong `ctx.waitUntil`. Cần mở rộng nhận diện `im.message.receive_v1` → **tạo hàm parse riêng trong `src/handlers/message.ts`** đọc `event.sender.sender_id.open_id`, `event.message.chat_type` (chỉ `p2p`), `message_type` (chỉ `text`), `content` (JSON `{text}`).
- Gate P1: open_id không có trong `Employees` hoặc `active=false` → trả 1 câu "Bot đang thử nghiệm, chưa mở cho bạn." rồi dừng.
- Lệnh `/phep`: dùng `repo` + `leaveBalance`, `remoteUsage` → trả **text** (card làm ở Phase 4). `/help`: text hướng dẫn + ví dụ câu.
- Tin tự do: `parseMessage` → nếu `ok:false` và `looksLikeRequest` → `aiParse` → trả text tóm tắt kết quả parse (loại, ngày, nửa ngày, số ngày theo `expandDays`), kèm "(card xác nhận sẽ có ở Phase 4)". Không tạo đơn. Nếu parse thất bại → ghi `ParseLog` (không lưu open_id) và gợi ý `/help`.
- `/lark/card`: giữ như stub.
- `wrangler.toml`: thêm `[[kv_namespaces]] binding = "KV"` với `id = "REPLACE_ME"`, các var `BASE_APP_TOKEN`, `TABLE_*` để trống (người dùng điền). `Env` thêm `KV`, `ANTHROPIC_API_KEY`, các var trên. `.dev.vars.example` thêm `ANTHROPIC_API_KEY`, `BASE_APP_TOKEN`.

## Test
Mock `fetch`/KV: dedupe (event lặp chỉ xử lý 1 lần), gate active, `/phep` ra đúng số từ record mock, AI fallback (JSON hợp lệ, JSON sai, timeout, unclear), repo map ngày ms ⇄ YYYY-MM-DD đúng timezone.

## Không làm
Không chạy `wrangler deploy`/`secret`/`kv`, không gọi API thật, không đọc `.dev.vars`, không commit. Chú ý 12.6: một lần xử lý tin nhắn phải ≤ ~20 subrequest.

## Xong khi
`npm test` + `npm run typecheck` + `npx wrangler deploy --dry-run` pass. Trả lời ngắn: file tạo/sửa, số test, những gì người dùng phải điền trong `wrangler.toml`.
