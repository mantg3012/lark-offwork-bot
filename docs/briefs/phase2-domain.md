# Brief: `src/domain/` — logic tính phép (hàm thuần)

Context: `lark-leave-bot-plan.md` mục 2.2, 2.3, 5 (toàn bộ). Không gọi API, không import gì từ `src/lark/`.

Ngày luôn là chuỗi `"YYYY-MM-DD"` (đã ở giờ VN) — **không dùng `Date` theo timezone máy**; nếu cần tính thứ trong tuần, dùng `Date.UTC`.

## Hợp đồng type — `src/domain/types.ts` (parser cũng dùng file này, giữ đúng tên)

```ts
export type RequestType = "leave" | "remote";
export type DayPart = "full" | "morning" | "afternoon";
export type RequestStatus = "pending" | "approved" | "rejected" | "canceled";

export interface DayEntry { date: string; amount: number }            // 1 | 0.5
export interface LedgerEntry extends DayEntry { type: RequestType; status: RequestStatus }

export interface ParsedRequest {
  type: RequestType;
  start: string; startPart: DayPart;
  end: string;   endPart: DayPart;
  reason?: string;
}

export interface PolicyConfig {
  annualQuota: number;          // 12
  monthlyAccrual: number;       // 1
  remoteMonthlyCap: number;     // 5
  accrualTiming: "start" | "end";
  probationCutoffDay: number;   // 15
  reservePendingLeave: boolean; // true
}
export const DEFAULT_CONFIG: PolicyConfig;
```

## Hàm

- `days.ts` — `expandDays(req: Pick<ParsedRequest,"start"|"startPart"|"end"|"endPart">, holidays: ReadonlySet<string>): DayEntry[]` theo 5.1. Một ngày (start = end): `startPart` quyết định (full=1, morning/afternoon=0.5), `endPart` phải bằng `startPart` nếu không thì throw. Nhiều ngày: ngày đầu `afternoon` → 0.5, `morning` → throw (vô nghĩa); ngày cuối `morning` → 0.5, `afternoon` → throw. `start > end` → throw. Bỏ T7, CN, ngày lễ.
- `accrual.ts` — `accrued(passDate: string | null, year: number, month: number, cfg): number` theo 5.2.
- `policy.ts`:
  - `checkLeave(passDate, existing: LedgerEntry[], newDays: DayEntry[], cfg)` → `{ ok: true } | { ok: false; date: string; shortBy: number }` theo 5.3 (đếm `approved`, + `pending` nếu `reservePendingLeave`; chỉ entry `type === "leave"`).
  - `checkRemote(existing, newDays, cfg)` → `{ ok: true } | { ok: false; year; month; approved: number; requested: number; cap: number }` theo 5.4 (chỉ `approved`).
- `balance.ts` — `leaveBalance(passDate, existing, today, cfg)` → `{ accrued, used, pending, remaining, annualQuota }`; `remoteUsage(existing, year, month)` → `{ approved, pending }`. Theo 5.5.

## Test (`test/domain/*.test.ts`)

Tất cả case ở mục 5.6, cộng: start > end, nửa ngày sai vị trí (throw), pass thử việc năm trước, chưa pass (0), ngày lễ trùng cuối tuần.

## Không làm

Không sửa file ngoài `src/domain/` và `test/domain/`. Không commit.

## Xong khi

`npm test` và `npm run typecheck` pass. Trả lời ngắn: số test, các quyết định bạn tự đưa ra ở chỗ plan chưa nói rõ (nếu có).
