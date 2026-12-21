# Brief: "ở nhà" là Remote, "nửa ngày" chưa rõ buổi → hỏi lại bằng form

Lỗi thật (today = 2026-11-26): "mai cho em ở nhà nửa ngày nhé" → bot trả câu gợi ý /help chung chung.
- `parseMessage` trả `no_type` vì `REMOTE_PATTERNS` (`src/parser/rules.ts` ~dòng 52) chỉ có "làm (việc) ở/tại nhà"; `looksLikeRequest` = false nên AI cũng không được gọi.
- Có "nửa ngày" mà không có sáng/chiều → `ambiguous`; AI cũng chỉ trả unclear.

Được sửa: `src/parser/rules.ts`, `src/handlers/message.ts`, test tương ứng. Không sửa `src/domain/`.

## 1. Từ khóa Remote
Thêm vào `REMOTE_PATTERNS` (text đã bỏ dấu): `o nha`, `o nha lam (viec)?`, `lam (viec)? (o|tai) nha` (đã có), `tai nha`. Nếu câu **đã có từ khóa nghỉ** (LEAVE_PATTERNS) thì bỏ qua match "ở/tại nhà" (ví dụ "nghỉ ốm ở nhà" vẫn là leave, không thành xung đột).

## 2. Nửa ngày chưa rõ buổi
- Mở rộng `ParseResult`: thêm nhánh `{ ok: false; reason: "half_unspecified"; partial: { type: RequestType; date: string } }`. Chỉ trả nhánh này khi: xác định được đúng **một** loại và **một** ngày, có "nửa ngày" (hoặc "nửa buổi") mà không có sáng/chiều. Các trường hợp mơ hồ khác giữ `ambiguous`.
- `src/handlers/message.ts`: với `half_unspecified` → **không gọi AI**; gửi card form giống nhánh `/nghi`, `/remote` (dòng ~172, dùng cùng cách tạo `requestId`/nháp), `initial = { type, start: date, end: date, startPart: "morning", endPart: "morning" }`, `errorMessage = "Bạn muốn nghỉ/remote buổi sáng hay buổi chiều? Chọn buổi rồi bấm Xem lại nhé."` (dùng "nghỉ" hoặc "remote" theo type).

## Test (today = 2026-11-26)
- "mai cho em ở nhà nửa ngày nhé" → half_unspecified, remote, 2026-11-27.
- "mai cho em ở nhà nhé" → ok remote 2026-11-27 full. "sáng mai em ở nhà" → remote morning.
- "chiều mai em làm ở nhà" → remote afternoon. "nghỉ ốm ở nhà ngày mai" → leave 2026-11-27.
- "mai em nghỉ nửa ngày" → half_unspecified, leave. "mai nghỉ nửa ngày sáng" (đã có buổi) → ok morning.
- Handler: half_unspecified → gửi form card, không gọi fetch tới Anthropic.
- Test hiện có vẫn pass.

## Không làm
Không commit, không deploy, không chạy script gọi API thật.

## Xong khi
`npm test` + `npm run typecheck` pass. Trả lời ngắn: file sửa, số test.
