# Brief: `src/parser/` — rule parser tiếng Việt (hàm thuần)

Context: `lark-leave-bot-plan.md` mục 6.1, 6.3. Dùng type `ParsedRequest`, `DayPart`, `RequestType` từ `src/domain/types.ts` (đã có, **không sửa** file đó).

## API

```ts
// src/parser/rules.ts
export type ParseResult =
  | { ok: true; data: ParsedRequest }
  | { ok: false; reason: "no_type" | "no_date" | "ambiguous" | "invalid_range" };
export function parseMessage(text: string, today: string /* YYYY-MM-DD giờ VN */): ParseResult;
export function looksLikeRequest(text: string): boolean; // có từ khóa loại → dùng để quyết định gọi AI dự phòng
```
`src/parser/dates.ts`: chuẩn hóa (lowercase, bỏ dấu, gộp khoảng trắng), ngày tương đối, thứ, ngày tuyệt đối — hàm nội bộ, export để test.

Luật đúng theo 6.1. Bổ sung cho rõ:
- `today` là tham số (không đọc đồng hồ) để test xác định.
- "thứ X" không bổ ngữ = ngày đó **sắp tới, sau hôm nay** (hôm nay là thứ 6 thì "thứ 6" = thứ 6 tuần sau). "tuần này"/"tuần sau"/"tuần tới" tính theo tuần bắt đầu thứ 2.
- `15/12` không có năm → năm gần nhất mà ngày đó ≥ today.
- Một ngày có "sáng"/"chiều" → `startPart = endPart = morning/afternoon`. Khoảng nhiều ngày: "chiều X đến sáng Y" → startPart afternoon, endPart morning.
- "nửa ngày" không nói sáng/chiều → `ok:false, ambiguous`.
- Từ mơ hồ ("đầu tuần", "cuối tháng", "mấy hôm", "tuần sau" đứng một mình không kèm thứ) → `ambiguous`.
- start > end → `invalid_range`.
- Lý do: phần chữ còn lại sau khi bỏ token đã nhận diện, lấy từ **bản gốc có dấu**, trim; rỗng → bỏ field.

## Test (`test/parser/*.test.ts`)

≥ 30 câu tiếng Việt thật (có dấu, không dấu, viết tắt `t2`, `wfh`, `off`), cố định `today` (vd `2026-11-26`, thứ 5). Bao gồm: hôm nay/mai/mốt, thứ trong tuần này/sau, ngày tuyệt đối có/không năm, xuyên năm (`30/12 - 2/1`), nửa ngày, khoảng nhiều ngày, câu có lý do, các câu mơ hồ phải trả `ok:false`, câu không phải đơn (`looksLikeRequest` = false).

## Không làm

Không sửa file ngoài `src/parser/` và `test/parser/`. Không gọi AI. Không commit.

## Xong khi

`npm test` và `npm run typecheck` pass. Trả lời ngắn: số test, các luật bạn tự quyết thêm (nếu có).
