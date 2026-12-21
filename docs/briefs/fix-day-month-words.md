# Brief: ngày viết "ngày D tháng M" + log kết quả AI

Lỗi thật (today = 2026-11-27): các câu sau trả `ambiguous` (đúng: remote 2026-12-01 full, không reason):
- "ngày 1 tháng 12 tôi muốn remote"
- "Tôi muốn remote ngày 1 tháng 12"
- "remote 1 tháng 12", "remote mùng 1 tháng 12"
"remote ngày 1/12" thì đúng. Có thể nguyên nhân là guard ambiguous cho `thang \d+` (thêm khi làm "thứ 2 đầu tiên của tháng 12").

Được sửa: `src/parser/rules.ts`, `src/parser/dates.ts`, `src/handlers/message.ts` (chỉ phần log), test. Không sửa `src/domain/`.

## 1. Atom ngày tuyệt đối dạng chữ
Nhận `(ngay|mung|mong)? D thang M( nam YYYY)?` (D 1–31, M 1–12; kiểm dấu gốc như các chỗ khác nếu cần) như `D/M[/YYYY]`: cùng quy tắc chọn năm (không có năm → năm gần nhất không ở quá khứ như D/M hiện có), cùng hành vi range ("từ 1 tháng 12 đến 3 tháng 12", "từ ngày 1 đến ngày 3 tháng 12" → 2026-12-01..03), buổi sáng/chiều, gộp với thứ đứng sát (brief fix-weekday-words). Ngày không tồn tại (31 tháng 11) → ambiguous.
Cụm này **không** được kích hoạt guard `thang \d+`; guard và các hậu tố "thứ X đầu tiên/cuối cùng (của) tháng M", "đầu/cuối tháng" giữ nguyên hành vi.
`parseTimeMessage` cũng dùng được atom này ("đi trễ 20ph ngày 1 tháng 12").

## 2. Log AI fallback (không log text)
Mỗi lần gọi `aiParse` trong `message.ts`, log 1 dòng JSON: `{ action: "ai_fallback", ruleReason, result: "ok" | "null" | "unclear" | "error", type?, ms }` (không có text/reason/date của người dùng). Nếu `aiParse` nuốt lỗi HTTP bên trong, cho nó trả thêm thông tin trạng thái (vd status code) để log được — không đổi kết quả trả về hiện tại của caller.

## Test (today = 2026-11-27)
- 4 câu ở trên → remote 2026-12-01 full, không reason.
- "nghỉ sáng ngày 1 tháng 12" → leave morning. "nghỉ từ 1 tháng 12 đến 3 tháng 12" và "nghỉ từ ngày 1 đến ngày 3 tháng 12" → 2026-12-01..03.
- "nghỉ ngày 15 tháng 1" → 2027-01-15. "remote 2 tháng 12 năm 2027" → 2027-12-02.
- "remote thứ 3 1 tháng 12" → 2026-12-01; "remote thứ 4 1 tháng 12" → ambiguous.
- "nghỉ 31 tháng 11" → ambiguous.
- Giữ nguyên: "Remote vào ngày thứ 2 đầu tiên của tháng 12" → 2026-12-07; "remote đầu tháng 12" → ambiguous; "nghỉ thứ 3 thứ hai của tháng 1" → 2027-01-12.
- Log ai_fallback có đủ field, không chứa text.
- Toàn bộ test hiện có vẫn pass.

## Không làm
Không commit, không deploy, không chạy script gọi API thật, không đọc `.dev.vars`.

## Xong khi
`npm test` + `npm run typecheck` pass. Trả lời ngắn: file sửa, số test, nguyên nhân gốc.
