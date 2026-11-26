# Plan: Lark Bot quản lý nghỉ phép & remote

> Tài liệu này là bản giao việc cho Claude Cowork. Đọc hết trước khi bắt đầu, làm theo từng Phase, dừng lại hỏi khi gặp mục **[CẦN XÁC NHẬN]** hoặc khi một bước cần thao tác của người dùng (tạo app, nhập secret, publish).
>
> **Đọc mục 12 trước** — dữ liệu và bài học đã kiểm chứng trên tenant thật từ dự án `lark-status-notification`; mục 12 đúng hơn các giả định ở mục 3.3 và Phase 0.

---

## 1. Mục tiêu

Một bot trong Lark nhận tin nhắn riêng (DM) từ nhân viên để:

- Tạo đơn **nghỉ phép** hoặc **remote** từ tin nhắn tự nhiên (VD: "mai mình remote", "nghỉ chiều thứ 6") hoặc từ form.
- Gửi đơn vào **Lark Approval** để manager duyệt.
- Trả lời **số ngày phép còn lại**, số ngày remote đã dùng trong tháng, danh sách đơn của mình.

Phạm vi: người dùng (dev) dùng thử trước, sau đó áp dụng toàn công ty (quy mô nhỏ).

**Không làm trong MVP:** bản tóm tắt buổi sáng, tạo event Out of Office trên Calendar, đồng bộ với Google Sheets, phân quyền admin (quyết định sau).

---

## 2. Quyết định đã chốt

### 2.1 Hệ thống

| Thành phần | Vai trò |
|---|---|
| **Lark Approval** | Luồng duyệt (manager duyệt cả nghỉ phép lẫn remote). Bot tạo đơn qua API, Lark tự route tới manager. |
| **Lark Base (Bitable)** | Nguồn dữ liệu để **tính số phép** và hạn mức remote. Lý do: API số dư phép của Lark chỉ có ở bản Lark HR (Feishu People) Enterprise. |
| **Google Sheets** | HR đối chiếu thủ công. Bot **không** đụng vào. |
| **Cloudflare Workers** | Hosting. Dùng **webhook** (Workers không giữ được long connection). |
| **Claude API** | Chỉ dùng làm **dự phòng** khi rule-based parser không hiểu tin nhắn. |

### 2.2 Chính sách

- Quỹ phép: **12 ngày/năm**, cộng **1 ngày/tháng**.
- Chỉ bắt đầu tích phép **từ khi pass thử việc**.
- **Không ứng phép**: đơn nghỉ vượt số phép đã tích → chặn ngay khi tạo.
- **Không có phép tồn** sang năm sau (đầu năm về 0).
- Có **nghỉ nửa ngày** (sáng/chiều) = 0.5.
- **Remote tối đa 5 ngày/tháng**, chỉ đếm **đơn đã duyệt**, nửa ngày = 0.5.
- Không quy định phải báo trước.
- **Đơn xuyên tháng / xuyên năm: tách theo từng ngày thực tế.** VD 30/12 → 2/1: ngày 30–31/12 trừ vào tháng 12 năm cũ, 1–2/1 trừ vào tháng 1 năm mới. Áp dụng cho cả phép năm và hạn mức remote.
- **Cuối tuần (T7, CN) và ngày lễ** trong khoảng nghỉ không bị trừ.
- Người dùng tự bảo trì bảng ngày lễ hằng năm.

### 2.3 Các điểm **[CẦN XÁC NHẬN]** — đang dùng giá trị mặc định

Code phải để các giá trị này trong bảng `Config` để đổi không cần deploy lại.

| # | Câu hỏi | Mặc định đang dùng |
|---|---|---|
| Q1 | Phép tháng được cộng **đầu tháng** hay **cuối tháng**? | Đầu tháng (`ACCRUAL_TIMING=start`) |
| Q2 | Pass thử việc giữa tháng thì tháng đó có được tính không? | Có, nếu pass trước hoặc đúng ngày 15 (`PROBATION_CUTOFF_DAY=15`) |
| Q3 | Đơn nghỉ **đang chờ duyệt** có giữ chỗ quỹ phép không? (Nếu không, gửi nhiều đơn chờ cùng lúc có thể vượt quỹ.) | Có, đơn chờ duyệt được trừ tạm khi kiểm tra |
| Q4 | "Không ứng phép" so với phép tích **đến tháng của ngày nghỉ** hay **đến thời điểm gửi đơn**? | Đến tháng của ngày nghỉ (xin trước cho tháng 6 thì được tính phép tích đến tháng 6) |
| Q5 | Ngoài phép năm có loại nghỉ nào khác (không lương, ốm, cưới, tang…)? | MVP chỉ có: Nghỉ phép năm, Remote. Thiết kế để thêm loại sau. |

---

## 3. Kiến trúc

```
Nhân viên ──DM──▶ Lark ──webhook──▶ Cloudflare Worker (Hono, TypeScript)
                                         │
              ┌──────────────────────────┼─────────────────────────┐
              ▼                          ▼                         ▼
     Rule parser ──(fail)──▶ Claude API   Lark Base (Bitable)   Lark Approval API
              │                                                     │
              └── Card xác nhận ◀───────────────────────────────────┘
                                         ▲
             Lark ──event approval status ┘  (duyệt / từ chối / hủy)
```

### 3.1 Nguyên tắc xử lý webhook

- Lark yêu cầu trả lời trong khoảng **3 giây**, nếu không sẽ gửi lại. Worker phải **trả 200 ngay**, xử lý nặng (parse, gọi AI, gọi API) trong `ctx.waitUntil()` (hoặc Cloudflare Queues nếu cần retry).
- **Chống trùng**: lưu `event_id` (header/payload) vào KV, TTL 24h, gặp lại thì bỏ qua.
- Bật **Encrypt Key** và **Verification Token**. Giải mã AES-256-CBC bằng Web Crypto.
- Xử lý `url_verification` (challenge) khi đăng ký URL.
- Card callback (bấm nút) cũng phải trả lời trong 3 giây: trả card cập nhật / toast ngay, việc nặng đẩy vào `waitUntil`.

### 3.2 Stack

- TypeScript, **Hono**, `wrangler`, **zod** (validate payload và JSON từ AI), `vitest` (test logic thuần).
- Gọi Lark REST API trực tiếp bằng `fetch`. **Không** dùng SDK Node chính chủ của Lark (phụ thuộc Node API, không hợp Workers).
- **KV**: cache `tenant_access_token` (hạn ~2h, refresh sớm 5 phút), dedupe `event_id`, state tạm của card.
- Domain API để cấu hình được: `https://open.larksuite.com` (Lark quốc tế) hoặc `https://open.feishu.cn`.

### 3.3 API Lark dự kiến dùng

> Kiểm tra lại từng endpoint với tài liệu Lark Open Platform trước khi code; tên trường có thể khác.

| Việc | Endpoint |
|---|---|
| Lấy token | `POST /open-apis/auth/v3/tenant_access_token/internal` |
| Gửi tin / card | `POST /open-apis/im/v1/messages?receive_id_type=open_id` |
| Cập nhật card | `PATCH /open-apis/im/v1/messages/:message_id` |
| Nhận tin nhắn | Event `im.message.receive_v1` |
| Bấm nút card | Callback `card.action.trigger` |
| Xem định nghĩa đơn | `GET /open-apis/approval/v4/approvals/:approval_code` |
| Tạo đơn | `POST /open-apis/approval/v4/instances` |
| Hủy đơn | `POST /open-apis/approval/v4/instances/cancel` |
| Đăng ký nhận event đơn | `POST /open-apis/approval/v4/approvals/:approval_code/subscribe` |
| Event trạng thái đơn | Event approval instance status change |
| Đọc/ghi Base | `/open-apis/bitable/v1/apps/:app_token/tables/:table_id/records` (+ `/search`, `/batch_create`, `/batch_update`) |
| Thông tin user | `GET /open-apis/contact/v3/users/:user_id` |

---

## 4. Lark Base — schema

Một Base riêng, ví dụ tên `Leave Bot`. ID các bảng lưu trong biến môi trường.

### 4.1 `Employees`

| Field | Kiểu | Ghi chú |
|---|---|---|
| `open_id` | Text (khóa) | |
| `name` | Text | |
| `probation_pass_date` | Date | Rỗng = chưa pass, phép = 0 |
| `active` | Checkbox | |

### 4.2 `Requests` — mỗi đơn một dòng

| Field | Kiểu | Ghi chú |
|---|---|---|
| `request_id` | Text | UUID do bot sinh |
| `open_id` | Text | |
| `type` | Single select | `leave` / `remote` |
| `start_date`, `end_date` | Date | |
| `start_part`, `end_part` | Single select | `full` / `morning` / `afternoon` |
| `total_days` | Number | Đã loại cuối tuần + lễ |
| `reason` | Text | |
| `status` | Single select | `pending` / `approved` / `rejected` / `canceled` |
| `approval_instance_code` | Text | |
| `source` | Single select | `rule` / `ai` / `form` |
| `created_at`, `updated_at` | DateTime | |

### 4.3 `Ledger` — mỗi ngày làm việc của mỗi đơn một dòng

Dùng để tính theo tháng/năm đơn giản, và để xử lý đơn xuyên tháng/năm.

| Field | Kiểu | Ghi chú |
|---|---|---|
| `request_id` | Text | |
| `open_id` | Text | |
| `type` | Single select | `leave` / `remote` |
| `date` | Date | |
| `amount` | Number | `1` hoặc `0.5` |
| `year`, `month` | Number | Để filter nhanh |
| `status` | Single select | Đồng bộ với đơn |

### 4.4 `Holidays`

| Field | Kiểu |
|---|---|
| `date` | Date |
| `name` | Text |

### 4.5 `Config` (key / value)

`ANNUAL_QUOTA=12`, `MONTHLY_ACCRUAL=1`, `REMOTE_MONTHLY_CAP=5`, `ACCRUAL_TIMING=start`, `PROBATION_CUTOFF_DAY=15`, `RESERVE_PENDING_LEAVE=true`, `TIMEZONE=Asia/Ho_Chi_Minh`. Cache trong KV 10 phút.

### 4.6 `ParseLog` (tùy chọn, để cải thiện parser)

Lưu những tin nhắn mà rule parser không hiểu: `text`, `ai_result`, `final_result`, `created_at`. **Không** lưu tên người gửi. Xem lại sau 1–2 tháng để bổ sung rule.

---

## 5. Logic tính toán (hàm thuần, phải có unit test)

Toàn bộ logic ở `src/domain/`, không gọi API, để test bằng vitest.

### 5.1 Tách đơn thành các ngày

`expandDays(start, startPart, end, endPart, holidays) → {date, amount}[]`

- Bỏ T7, CN, ngày lễ.
- Ngày đầu: `morning`/`afternoon` → 0.5. Ngày cuối tương tự. Nếu start = end thì chỉ một ngày, part quyết định 0.5 hay 1.
- Không cho `start > end`.

### 5.2 Phép đã tích

`accrued(passDate, year, month, config) → number`

- Chưa pass hoặc pass sau tháng đang xét → 0.
- Tháng bắt đầu tích = tháng pass (nếu ngày pass ≤ `PROBATION_CUTOFF_DAY`), ngược lại tháng kế tiếp. Nếu pass từ năm trước → tháng 1.
- `ACCRUAL_TIMING=start`: tích luôn tháng đang xét. `end`: chỉ tính đến tháng trước.
- Kết quả = số tháng × `MONTHLY_ACCRUAL`, tối đa `ANNUAL_QUOTA`.

### 5.3 Kiểm tra đơn nghỉ (không ứng phép)

Với từng **năm** mà đơn chạm tới, gộp các ngày nghỉ đã duyệt (+ đang chờ nếu `RESERVE_PENDING_LEAVE`) với các ngày của đơn mới, sắp theo ngày. Đi lần lượt: tại mỗi ngày `d`, tổng đã dùng từ đầu năm đến `d` phải ≤ `accrued(..., năm(d), tháng(d))`. Vi phạm ở ngày nào thì báo rõ ngày đó và số phép thiếu.

### 5.4 Kiểm tra remote

Với từng **tháng** đơn chạm tới: (remote đã duyệt trong tháng) + (ngày remote của đơn mới trong tháng) ≤ `REMOTE_MONTHLY_CAP`. Đơn chờ duyệt **không** tính vào hạn mức, nhưng hiển thị trên card ("đã duyệt X, đang chờ Y") cho người gửi và manager.

### 5.5 Số phép còn lại

`remaining(today) = accrued(năm nay, tháng nay) − tổng leave approved trong năm nay`. Hiển thị kèm: đang chờ duyệt, đã tích, quỹ cả năm.

### 5.6 Test cases bắt buộc

- Đơn 1 ngày, nửa ngày sáng/chiều.
- Đơn chạm cuối tuần, chạm ngày lễ.
- Đơn xuyên tháng, xuyên năm (30/12 → 2/1) — tách đúng năm, đúng tháng.
- Người pass thử việc ngày 10 và ngày 20 của tháng.
- Vượt phép ở giữa đơn (chặn đúng ngày).
- Remote đúng 5 ngày (được), 5.5 ngày (chặn), có đơn chờ duyệt (không tính).
- `ACCRUAL_TIMING` start vs end.

---

## 6. Hiểu tin nhắn: rule trước, AI dự phòng

### 6.1 Rule parser (`src/parser/`)

Chuẩn hóa: lowercase, bỏ dấu (giữ bản gốc để log), gộp khoảng trắng.

- **Loại**: `nghỉ`, `xin nghỉ`, `off`, `nghỉ phép` → `leave`. `remote`, `wfh`, `làm ở nhà`, `làm online` → `remote`.
- **Ngày tương đối**: `hôm nay`, `nay`, `mai`, `ngày mai`, `mốt`, `ngày kia`.
- **Thứ**: `thứ 2`…`thứ 7`, `t2`…`t7`, `cn`, `chủ nhật`, kèm `tuần này` / `tuần sau` / `tuần tới`. Không có bổ ngữ → ngày gần nhất **sắp tới** (không tính hôm nay nếu đã qua giờ làm — đơn giản: luôn là ngày sắp tới).
- **Ngày tuyệt đối**: `15/12`, `15/12/2026`, `15-12`. Không có năm → năm gần nhất **không ở quá khứ**.
- **Khoảng**: `từ X đến Y`, `X - Y`, `X → Y`, `X tới Y`.
- **Nửa ngày**: `sáng`, `buổi sáng`, `chiều`, `buổi chiều`, `nửa ngày` (mặc định sáng → hỏi lại).
- **Lý do**: phần còn lại sau khi bỏ các token đã nhận diện (tùy chọn).

Trả về `{ ok: true, data }` hoặc `{ ok: false, reason }`. Chỉ trả `ok` khi **chắc chắn** (có loại + ít nhất một ngày rõ ràng). Có từ mơ hồ ("đầu tuần", "cuối tháng", "mấy hôm") → `ok: false`.

Viết ít nhất 30 câu mẫu tiếng Việt làm test.

### 6.2 AI dự phòng (`src/ai/`)

- Chỉ gọi khi rule parser trả `ok: false` và tin nhắn có vẻ là đơn (có từ khóa loại).
- Model: `claude-haiku-5-5`. `max_tokens` nhỏ (~200).
- System prompt gồm: ngày hôm nay, thứ, timezone, schema JSON đầu ra, yêu cầu **chỉ trả JSON**. Trả `{"unclear": true}` nếu không chắc.
- Chỉ gửi **nội dung câu**, **không** gửi tên, email hay open_id.
- Validate bằng zod. Sai schema / timeout (5s) / `unclear` → chuyển sang card form.
- Đặt **giới hạn chi tiêu hằng tháng** trong Anthropic Console (người dùng làm).

### 6.3 Mọi đường đều qua card xác nhận

Kể cả rule parser chắc chắn, bot **luôn** gửi card xác nhận trước khi tạo đơn.

---

## 7. Lệnh và card

### 7.1 Lệnh (DM)

| Lệnh | Việc |
|---|---|
| `/nghi` | Mở card form nghỉ phép |
| `/remote` | Mở card form remote |
| `/phep` | Số phép còn lại, đã dùng, đang chờ; remote tháng này (đã duyệt / đang chờ / còn lại) |
| `/don` | Danh sách đơn của mình (30 ngày gần nhất + sắp tới), nút **Hủy** cho đơn đang chờ |
| `/help` | Hướng dẫn, ví dụ câu nhắn |
| Tin nhắn tự do | Parse → card xác nhận |

### 7.2 Card

1. **Card xác nhận**: loại, khoảng ngày, nửa ngày, số ngày tính, lý do; số phép sau khi trừ (nghỉ) hoặc remote tháng này đã duyệt/đang chờ (remote). Nút: **Gửi đơn** / **Sửa** (mở form điền sẵn) / **Hủy**.
2. **Card form**: chọn loại, date picker bắt đầu/kết thúc, chọn phần ngày đầu/cuối, ô lý do, nút **Xem lại** (→ card xác nhận).
3. **Card lỗi chính sách**: nói rõ lý do (thiếu X ngày phép tại ngày Y / vượt hạn mức remote tháng M), gợi ý chỉnh.
4. **Thông báo kết quả**: đã gửi (kèm link đơn), được duyệt, bị từ chối (kèm nhận xét nếu có), đã hủy.
5. **Card /phep**.

Sau khi bấm nút, cập nhật card cũ (disable nút) để tránh bấm hai lần. Thêm khóa idempotency theo `request_id`.

---

## 8. Luồng chính

### 8.1 Tạo đơn

1. Nhận tin → dedupe → trả 200.
2. Lệnh → xử lý lệnh. Tin tự do → rule parser → (AI) → (form).
3. Tính ngày (`expandDays`) → kiểm tra chính sách → gửi card xác nhận hoặc card lỗi.
4. Bấm **Gửi đơn** → **kiểm tra lại** chính sách (dữ liệu có thể đã đổi) → tạo đơn Approval → ghi `Requests` + `Ledger` (status `pending`) → cập nhật card "Đã gửi, chờ duyệt".
5. Nếu tạo đơn Approval thất bại → không ghi Base, báo lỗi, giữ nút cho thử lại.

### 8.2 Nhận kết quả duyệt

Event trạng thái đơn → tìm `Requests` theo `approval_instance_code` → cập nhật `status` ở `Requests` và tất cả dòng `Ledger` liên quan → DM người gửi.

Đơn tạo **trực tiếp trong app Approval** (không qua bot) — **[CẦN XÁC NHẬN]**: có ghi nhận vào Base không? Đề xuất: có. Khi nhận event của đơn không có trong `Requests`, lấy chi tiết đơn qua API rồi tạo dòng, để số phép không bị lệch.

### 8.3 Hủy

`/don` → **Hủy** (chỉ đơn `pending`) → gọi API hủy đơn → cập nhật Base. Đơn đã duyệt thì hướng dẫn rút đơn trong Approval (event sẽ cập nhật Base).

---

## 9. Cấu trúc project

```
lark-leave-bot/
├── src/
│   ├── index.ts              # Hono app, routes
│   ├── routes/
│   │   ├── events.ts         # /lark/events (tin nhắn + approval events)
│   │   └── card.ts           # /lark/card (callback card)
│   ├── lark/
│   │   ├── client.ts         # fetch wrapper, token, retry 429/5xx
│   │   ├── crypto.ts         # giải mã AES, verify token
│   │   ├── im.ts
│   │   ├── approval.ts
│   │   └── bitable.ts
│   ├── domain/
│   │   ├── days.ts           # expandDays
│   │   ├── accrual.ts
│   │   ├── policy.ts         # check leave / remote
│   │   └── balance.ts
│   ├── parser/
│   │   ├── rules.ts
│   │   └── dates.ts
│   ├── ai/fallback.ts
│   ├── cards/                # builder JSON card
│   ├── handlers/             # command, message, approval event
│   ├── repo/                 # đọc/ghi Base theo bảng
│   └── config.ts
├── test/                     # vitest
├── scripts/
│   └── spike-approval.ts     # Phase 0
├── wrangler.toml
├── .dev.vars.example
└── README.md
```

### 9.1 Biến môi trường

Secret (người dùng tự nhập bằng `wrangler secret put`, **Cowork không tự nhập giá trị thật**):
`LARK_APP_ID`, `LARK_APP_SECRET`, `LARK_VERIFICATION_TOKEN`, `LARK_ENCRYPT_KEY`, `ANTHROPIC_API_KEY`.

Var: `LARK_DOMAIN`, `BASE_APP_TOKEN`, `TABLE_EMPLOYEES`, `TABLE_REQUESTS`, `TABLE_LEDGER`, `TABLE_HOLIDAYS`, `TABLE_CONFIG`, `TABLE_PARSELOG`, `APPROVAL_CODE_LEAVE`, `APPROVAL_CODE_REMOTE`.

KV binding: `KV`.

---

## 10. Các phase

### Phase 0 — Spike Approval (làm đầu tiên, quyết định kiến trúc)

**Bước 0-prep — xin quyền MỘT lần:** làm đúng thứ tự ở **mục 13** (stub Worker phải có URL trước khi submit version). Spike bên dưới chỉ chạy được **sau khi admin duyệt** version đó.

**Cowork làm:** `scripts/spike-approval.ts`:
1. Lấy token.
2. `GET` định nghĩa đơn, in ra danh sách widget (id, type, required).
3. Thử tạo một đơn test cho chính người dùng.

**Kết quả cần:**
- **A.** Tạo được bằng form hiện tại → dùng form đó, ghi lại mapping widget.
- **B.** Không tạo được (thường do widget "Nghỉ phép" có sẵn của Lark) → đề xuất tạo **loại đơn tùy chỉnh** riêng cho bot (các field: loại, ngày bắt đầu, phần, ngày kết thúc, phần, số ngày, lý do) và báo người dùng tạo trong admin Approval.

Dừng, báo kết quả, chờ người dùng chọn trước khi sang Phase 1.

### Phase 1 — Khung Worker

Mở rộng stub Worker ở 0-prep: verify, dedupe KV, token cache, chỉ phục vụ user `Employees.active` (mục 13.3 P1), bot trả lời echo. URL đã gắn từ 0-prep → **không submit version mới**, chỉ `wrangler deploy` lại.
**Xong khi:** nhắn bot, bot echo lại; gửi lại event trùng không bị xử lý hai lần.

### Phase 2 — Base + logic tính

Tạo các bảng mục 4 (có thể làm bằng Lark MCP / API, hoặc viết script `scripts/setup-base.ts`), repo layer, toàn bộ `domain/` + test mục 5.6.
**Xong khi:** tất cả test domain pass; `/phep` trả đúng số từ dữ liệu nhập tay.

### Phase 3 — Parser + AI

Rule parser + ≥30 test câu tiếng Việt; AI fallback; ghi `ParseLog`.
**Xong khi:** test parser pass; tin mơ hồ đi qua AI hoặc ra form, không bao giờ tạo đơn mà không xác nhận.

### Phase 4 — Card + tạo đơn + event duyệt

Card mục 7.2, luồng 8.1–8.3, đăng ký event approval.
**Xong khi:** tạo đơn từ tin nhắn → manager thấy trong Approval → duyệt/từ chối → Base cập nhật, người gửi nhận DM; hủy đơn chờ hoạt động.

### Phase 5 — Thử nghiệm và rollout

Người dùng dùng thử vài ngày; sửa lỗi; nhập dữ liệu `Employees` (ngày pass thử việc) và `Holidays` năm hiện tại + năm sau; đối chiếu số phép với Sheet của HR cho vài người; mở cho toàn công ty.
**Xong khi:** số phép khớp Sheet của HR cho ít nhất 3 nhân viên mẫu.

---

## 11. Rủi ro và lưu ý

- **Ngày mơ hồ** là nguồn lỗi chính → luôn có card xác nhận.
- **Timezone**: mọi tính toán ngày theo `Asia/Ho_Chi_Minh`; Workers chạy UTC.
- **Nhập số dư đầu kỳ**: nhân viên đã nghỉ trong năm nay trước khi có bot → cần nhập các đơn cũ vào `Ledger` (status `approved`, `source=form`) để số phép đúng. Hỏi người dùng cách lấy dữ liệu (từ Sheet HR hoặc lịch sử Approval).
- **Rate limit** Bitable/Approval: dùng batch API, retry có backoff khi 429.
- **Quyền riêng tư**: lý do nghỉ có thể nhạy cảm; không gửi danh tính sang AI; `ParseLog` không lưu người gửi.
- **Lỗi một phần**: nếu tạo đơn Approval thành công nhưng ghi Base lỗi → retry; event duyệt sau đó vẫn tạo được dòng (mục 8.2) nên dữ liệu tự lành.
- Không tự thực hiện các thao tác cần quyền người dùng: tạo app, publish app, nhập secret, thay đổi cài đặt admin Approval.

---

## 12. Bài học từ dự án `lark-status-notification` (đã chạy thật, 25/11/2026)

Repo: `/Users/man/Personal PJ/lark-status-notification` (GitHub `mantg3012/lark-status-notification`). Worker bật status Remote/Off khi đơn được duyệt. Các điểm dưới đây **đã kiểm chứng trên tenant thật**, ưu tiên hơn giả định trong plan này.

### 12.1 Quan hệ với Worker đang chạy
- Làm **repo riêng + Lark app riêng**. Mỗi Lark app chỉ có **một** Request URL cho event; app riêng thì cả hai Worker đều nhận event approval độc lập.
- Nếu Phase 0 ra **kết quả B** (tạo loại đơn mới cho bot) → approval_code mới phải được thêm vào `APPROVAL_MAPPING` trong `wrangler.toml` của `lark-status-notification`, nếu không đơn tạo qua bot sẽ không bật status.
- Về sau có thể gộp tính năng bật status vào bot (bot đã có `Ledger` từng ngày) rồi tắt Worker cũ.
- Code dùng lại được (copy, đã có test): `src/lark/client.ts` (retry 429/5xx), `auth.ts`, `event.ts` (giải mã AES-256-CBC bằng Web Crypto, đã pass test vector chính thức của Lark: key `"test key"`, `"P37w+VZImNgPEO1RBhJ6RtKl7n6zymIbEG1pReEzghk="` → `"hello world"`), `approval.ts`, `status.ts`, `date.ts`, `scripts/env.ts`.

### 12.2 Môi trường máy dev — **quan trọng**
- Shell của người dùng **export sẵn `LARK_APP_ID` / `LARK_APP_SECRET` của app khác** (`cli_aa797dea66b8df1f`, bot "Đầy tớ của Orion", dùng cho lark-mcp). `process.loadEnvFile` **không ghi đè** biến có sẵn → script lấy token của app sai, mọi API trả `99991672` dù scope đã đủ. Mất ~3 giờ debug vì chuyện này.
  - Script phải đọc `.dev.vars` và **ghi đè**: `Object.assign(process.env, parseEnv(readFileSync(".dev.vars","utf8")))` (xem `scripts/env.ts`).
  - Chẩn đoán nhanh token thuộc app nào: `GET /open-apis/bot/v3/info` (trả `app_name`; app không bật Bot trả `11205`).
- `wrangler dev` và Worker trên Cloudflare không bị ảnh hưởng (đọc `.dev.vars` / secrets riêng).
- Cloudflare: account **cá nhân**, gói **Free**, wrangler đã login, subdomain `mantruong-91d.workers.dev`.
- Git push repo của `mantg3012` phải dùng SSH alias `git@github-mantg3012:...` (key mặc định của `github.com` là tài khoản `Mann312`).
- Có hook pre-commit chặn chuỗi giống credential (vd gán chuỗi giả cho biến tên token trong test) → dùng hằng số (`const VERIFY = "test-verification"`).

### 12.3 Lark app, scope, publish
- Tenant: **Lark quốc tế**, domain `https://open.larksuite.com`.
- Mọi thay đổi scope / event / availability đều cần **tạo version mới + admin duyệt** mới có hiệu lực (mỗi lần mất vài phút đến vài giờ). Gom thay đổi lại trước khi submit.
- Scope đã dùng thật:
  - `approval:approval:readonly` (hoặc `approval:approval` / `approval:instance`) — list + get instance. `approval:approval.list:readonly` **không** cần cho các API này.
  - `approval:approval` — subscribe.
  - `personal_settings:status:system_status_update` — chỉ list/tạo status. **Bật/tắt status cho user cần thêm `personal_settings:status:system_status_operate`** (thiếu trong spec ban đầu).
- **Availability không giới hạn** việc bật status cho user (bật được cho người ngoài danh sách).
- Event mode phải là **"Send events to developer server"** (Workers không giữ được persistent connection). Webhook đã verify URL + nhận event `approval_instance` thành công với code `event.ts`; Lark gửi **1 event cho mỗi lần duyệt**.
- API Explorer (open.larksuite.com) rất hữu ích để kiểm tra scope độc lập với code — nhưng nhớ chọn đúng app.
- Lark trả lại cùng `tenant_access_token` cho đến khi còn < 30 phút; reset App Secret **không** làm đổi token. Đừng đổ lỗi cho cache trước khi kiểm tra token thuộc app nào.

### 12.4 Dữ liệu Approval thật
- Approval codes: **Remote** `72FA0E8B-4446-4E4B-8D05-66F151CE604C`, **Off** (tên `OFF_Office Leave`) `72A5FBFF-7F4C-4233-A0E5-E421E1E6276D` — 2 form riêng.
- Form Remote: 1 widget `dateInterval` id `widget17804706081600001` + `textarea` lý do (`widget17939523781130001`).
  `value = { start: "2026-11-25T06:00:00Z", end: "2026-11-25T10:00:00Z", interval: 4, timezoneOffset: -420 }` — nửa ngày là **khoảng giờ** (13:00–17:00 VN), không có field sáng/chiều.
- Form Off: widget nghỉ phép có sẵn **`leaveGroupV2`** id `widgetLeaveGroupV2`, `value = { start, end, interval, unit: "DAY"|"HOUR", name: "Annual leave"|"Sick leaves"|"Office leave (Half day)"…, reason, timezoneOffset }`.
  - Nghỉ theo ngày: `end` là **00:00 ngày hôm sau** (mốc *ngoài* khoảng). 1 ngày 25/11 → `start 24T17:00Z`, `end 25T17:00Z`. Ngày cuối = `dateIn(end - 1ms)`.
  - Nửa ngày: `unit DAY, interval "0.5"`, vd 00:00 → 12:00. Theo giờ: `unit HOUR`, vd 08:30 → 17:30.
  - Có nhiều loại nghỉ (Annual, Sick, Office leave half day…) → Q5 trong plan: loại nghỉ đã tồn tại trong form, cần quyết định loại nào trừ phép năm.
  - **Đây chính là widget plan dự đoán ở Phase 0-B** → khả năng cao không tạo đơn qua API được với form Off; chạy spike sớm.
- Instance: `form` là **chuỗi JSON**; `start_time`/`end_time` ở cấp instance là thời điểm **tạo/kết thúc đơn** (ms), không phải ngày nghỉ. Có field `reverted` (boolean), `open_id`, `user_id`, `task_list`, `timeline`.
- `GET /approval/v4/instances`: `start_time`/`end_time` tính bằng **ms**, lọc theo thời điểm tạo đơn; trả `{ has_more, instance_code_list, page_token }`. Cả công ty ~49 đơn Remote + ~20 đơn Off / 25 ngày.
- Status thấy được: `PENDING`, `APPROVED`. Mã trạng thái khi **hủy/thu hồi chưa kiểm chứng** (giả định `CANCELED` / `REVERTED` / `DELETED`).

### 12.5 System status (nếu bot cần)
- Status đã tạo: **Remote** `7711992053000834827` (icon `GeneralWorkFromHome`), **Off** `7711992098240630546` (icon `GeneralVacation`).
- `batch_open` nhận `end_time` dạng string Unix giây, response trả number; `result: "success_show"`. List status rỗng trả `data: {}` (không có `items`).

### 12.6 Cloudflare Free
- Giới hạn **50 subrequest / lần chạy** (cả cron). Không quét toàn bộ đơn mỗi lần; tính số lời gọi API cho mỗi request (token + Bitable + Approval + IM). Nếu không đủ → gói Paid ($5/tháng, 1000 subrequest) hoặc cache token trong KV như plan đã định.
- `wrangler tail` không giữ log; bật `[observability] enabled = true` để xem log trong dashboard.

### 12.7 Quyền riêng tư
- Response approval chứa lý do nghỉ của đồng nghiệp → không lưu file mẫu lâu dài, không log `value`/`reason`; chỉ log `{id, type}` của widget khi cần debug.

---

## 13. Xin quyền Lark MỘT lần + thứ tự phase

Mỗi lần đổi scope / event / callback / availability = 1 version mới + chờ admin duyệt (mục 12.3). Mục tiêu: **chỉ submit 1 version** cho toàn bộ MVP.

### 13.1 Thứ tự bắt buộc (vì Request URL cũng nằm trong version)

| # | Ai | Việc |
|---|---|---|
| 1 | Người dùng | Tạo custom app mới (không dùng app "Đầy tớ của Orion"). Bật **Bot**. Lấy App ID, App Secret; vào *Events & Callbacks → Encryption* lấy **Encrypt Key**, **Verification Token**. **Chưa submit version.** |
| 2 | Người dùng | `wrangler secret put` 4 giá trị trên (Cowork không tự nhập). Ghi `.dev.vars` cho script (nhớ mục 12.2: script phải ghi đè env). |
| 3 | Cowork | Scaffold repo + **stub Worker**: copy `client.ts`, `auth.ts`, `event.ts` từ `lark-status-notification`; `/lark/events` giải mã + trả `challenge`; `/lark/card` trả `challenge` + 200 rỗng. `wrangler deploy`. |
| 4 | Người dùng | Trong console, cấu hình **tất cả** mục 13.2 trong một lượt (scope, event, callback URL, availability), rồi **Create version → submit**. |
| 5 | Người dùng | Tạo Base `Leave Bot` trên UI → `…` → *Add document app* → chọn **bot app mới** (quyền sửa). Không phải scope nên không cần version. |
| 6 | Cả hai | **Trong lúc chờ admin duyệt**: làm Phase 2 phần `domain/` + test (mục 5) và Phase 3 parser (mục 6). Đây là code thuần, không cần Lark. |
| 7 | Cowork | Sau khi version được duyệt → Phase 0 spike → dừng chờ chọn A/B → Phase 1, 2 (repo/Base), 4, 5. |

Kết quả spike A hay B **không cần scope mới**: B chỉ là tạo loại đơn trong admin Approval.

### 13.2 Checklist cấu hình trong version duy nhất

**Scope** — đã kiểm chứng (12.3): `approval:approval`, `approval:approval:readonly`, `approval:instance`.
Chưa kiểm chứng trên tenant: lấy đúng tên ở mục *Required scopes* trong trang tài liệu của từng endpoint (hoặc API Explorer, **chọn đúng app**), tick hết trong một lượt:

| Nhóm | Dùng cho (mục 3.3) |
|---|---|
| IM | nhận tin DM của user (`im.message.receive_v1`), gửi tin/card với tư cách bot, cập nhật card (`PATCH messages`) |
| Approval | get định nghĩa, tạo đơn, **hủy đơn** (cả để dọn đơn test của spike), subscribe, get instance |
| Bitable | đọc/ghi/search/batch record (và tạo bảng nếu chạy `scripts/setup-base.ts`) |
| Contact | đọc thông tin cơ bản user (tên) |

**Event** (mode *Send events to developer server*, URL `https://<worker>/lark/events`): `im.message.receive_v1`, `approval_instance` (trạng thái đơn).
**Callback** (URL `https://<worker>/lark/card`): `card.action.trigger`.

### 13.3 Đã chốt (26/11/2026)

| # | Quyết định |
|---|---|
| P1 | **Availability = toàn bộ nhân viên** ngay trong version đầu. Bù lại, handler tin nhắn và card callback **chỉ xử lý user có `Employees.active = true`**; người khác nhận một câu trả lời ngắn kiểu "bot đang thử nghiệm". Làm check này từ Phase 1. Rollout ở Phase 5 = tick `active` trong Base, không đụng tới console. |
| P2 | **Không** gộp tính năng bật status → không xin scope `personal_settings:status:*`. Nếu sau này cần gộp thì chấp nhận submit thêm 1 version. |

### 13.4 Phân công agent (Claude Code / Antigravity)

Nguyên tắc: **Antigravity chỉ nhận phần code thuần, có spec + test rõ, không cần tenant Lark, secret hay `.dev.vars`** (tránh bẫy mục 12.2). Phần nào đụng tới Lark thật thì Claude Code làm.

| Phase | Ai code | Lý do |
|---|---|---|
| 0-prep stub Worker | Claude Code | Copy code đã kiểm chứng từ `lark-status-notification`, cần deploy + secret |
| 0 spike Approval | Claude Code | Gọi API tenant thật, dữ liệu nhạy cảm (12.7) |
| 1 Khung Worker | Claude Code | Crypto, KV, token, deploy |
| 2a `src/domain/` + test (mục 5) | **Antigravity** | Hàm thuần, test case có sẵn ở 5.6 |
| 2b Base + `src/repo/` | Claude Code | Cần Base thật |
| 3a `src/parser/` + ≥30 test (mục 6.1) | **Antigravity** | Hàm thuần |
| 3b `src/ai/fallback.ts` | Claude Code | Prompt, zod, gọi API |
| 4a `src/cards/` builder JSON (mục 7.2) | **Antigravity** (tùy chọn) | Chỉ dựng JSON; cần chốt schema card JSON 2.0 trước |
| 4b handlers, luồng 8.1–8.3, event | Claude Code | Tích hợp + test trên tenant |
| 5 Rollout | Người dùng + Claude Code | |

**Trước khi giao cho Antigravity**, Claude Code commit `src/domain/types.ts` (các type `DayPart`, `RequestType`, `DayEntry`, `ParsedRequest`, `Config`) + `package.json`/`vitest` để hai bên dùng chung một hợp đồng. Mỗi agent chỉ sửa thư mục của mình (`src/domain/` + `test/domain/`, `src/parser/` + `test/parser/`), làm trên **branch/worktree riêng**, merge sau khi `vitest` pass.
