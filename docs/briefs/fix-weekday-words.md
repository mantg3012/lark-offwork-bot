# Brief: thứ viết bằng chữ + thứ đi kèm ngày cụ thể

Lỗi thật (today = 2026-11-26, thứ 5):
- "remote sáng thứ tư 2/12" → `ambiguous` (đúng: remote 2026-12-02 morning).
- "remote sáng thứ 4 2/12" → `ambiguous` (đúng: như trên).
- "remote thứ hai 7/12" → ok nhưng `reason: "thứ hai"` (đúng: không reason).
- "remote thứ tư" → `no_date`; "nghỉ thứ năm tuần sau" → `ambiguous`.

Được sửa: `src/parser/rules.ts`, `src/parser/dates.ts`, test parser. Không sửa `src/domain/`.

## 1. Thứ bằng chữ
Trong bước weekday của `findRawDateAtoms`, ngoài số 2–7 nhận thêm `thu (hai|ba|tu|nam|sau|bay)` → 2..7. Vì text đã bỏ dấu, phải kiểm tra **dấu gốc** (dùng `getOriginalSlice`/map như `isValidNghiMatch`): `tư` (không phải `từ`), `năm`, `sáu`, `bảy`; `hai`, `ba` không cần. Giữ nguyên hậu tố `tuần này/sau/tới` và hậu tố "đầu tiên/thứ N/cuối cùng (của) tháng …" đã có. Cụm ordinal trong hậu tố (vd "thứ 3 **thứ hai** của tháng 1") phải vẫn là ordinal, không bị nhận thành weekday thứ hai.

## 2. Thứ + ngày cụ thể
Khi một atom weekday (không có `tuần …` / hậu tố tháng) đứng **sát** một atom ngày tuyệt đối (trước hoặc sau, chỉ cách bởi khoảng trắng, dấu phẩy, `ngày`, `(`/`)`), gộp thành **một** atom:
- weekday khớp thứ của ngày → dùng ngày tuyệt đối, bỏ atom weekday.
- không khớp → `ok: false, reason: "ambiguous"` (để AI / người dùng xử lý).
Áp dụng cho cả range: "từ thứ 2 7/12 đến thứ 4 9/12" → 2026-12-07..2026-12-09.

## Test (today = 2026-11-26)
- "remote sáng thứ tư 2/12" → remote 2026-12-02 morning, không reason.
- "remote sáng thứ 4 2/12", "remote sáng 2/12 (thứ 4)", "remote thứ tư, ngày 2/12" → như trên (full với câu không có sáng).
- "remote thứ hai 7/12" → 2026-12-07 full, không reason.
- "remote thứ tư" → 2026-12-02. "nghỉ thứ năm tuần sau" → 2026-12-03. "nghỉ thứ sáu" → 2026-11-27. "nghỉ thứ bảy" → 2026-11-28.
- "nghỉ từ thứ 2 7/12 đến thứ 4 9/12" → 2026-12-07..2026-12-09.
- "remote thứ 5 2/12" (sai thứ) → ambiguous.
- "nghỉ từ 30/11 đến 2/12" vẫn đúng ("từ" không bị nhận là "tư").
- "nghỉ thứ 3 thứ hai của tháng 1" → 2027-01-12 (ordinal giữ nguyên).
- Toàn bộ test hiện có vẫn pass.

## Không làm
Không commit, không deploy, không chạy script gọi API thật.

## Xong khi
`npm test` + `npm run typecheck` pass. Trả lời ngắn: file sửa, số test.
