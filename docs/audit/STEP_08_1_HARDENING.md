# SOCGO AI CEO 2.0 — B08.1 HARDENING AUDIT REPORT

- **Bước:** B08.1/48 — Hardening Chống Trùng, Đối Soát Có Bằng Chứng, Hạn Mức Chính Xác, Worker Fencing & Bảo Mật Browser/API
- **Nhánh:** `feature/ceo-step08-incident-control-idempotency`
- **Base Commit (B08.0):** `ba9b52cc14c39f4ecfa86a3aadd09322a0d9b712`
- **Cumulative Base (B06 Final):** `482ff11618b9d77338e85a72218e9b8e0b8edb7c`
- **Nguyên tắc cô lập:** Chỉ chạy local với dữ liệu tổng hợp, PGlite WASM và mock adapter; không gọi AI thật, không gửi Email/Zalo/Facebook/YouTube/TikTok/Browser thật, không thêm Redis/BullMQ, không push/merge/deploy.

---

## 1. Tóm tắt các lỗ hổng P0/P1 đã tái hiện (RED) và khắc phục triệt để (GREEN)

Trước khi chỉnh sửa production code, bộ kiểm thử `backend/test/step08_1Hardening.test.ts` (18 ca bao phủ đầy đủ 19 kịch bản `R01–R19`) đã chạy trực tiếp trên mã nguồn B08 (`ba9b52cc`) và ghi nhận **17 FAILED (RED) / 1 PASSED (R02)**. Sau khi triển khai hardening và migration `069_step08_1_hardening.sql`, toàn bộ **18/18 ca (R01–R19) chuyển GREEN (100%)**.

| Nhóm | Lỗ hổng B08 đã tái hiện (RED) | Khắc phục triển khai ở B08.1 | Kiểm chứng (GREEN) |
|---|---|---|---|
| **Sec 2 — Single-Use Retry & Provider Reconciliation** | Attempt 1 `UNKNOWN` → cấp retry → Attempt 2 tiếp tục `UNKNOWN` → cờ `retry_authorized_at` cũ vẫn cho chạy Attempt 3; incident Attempt 1 có thể sửa ledger Attempt 2; đối soát chỉ bằng ghi chú không có bằng chứng; client có thể truyền `allowAuthorizedRetry`; `cancelled` có thể bị thao tác lại; `authorize-retry` chỉ đối chiếu lại snapshot cũ thay vì rebuild live entity. | Bảng `public.execution_retry_grants` với partial unique index `uq_exec_retry_grant_active`; consume nguyên tử `UPDATE ... WHERE status='active'` ngay trong transaction `acquireExecutionSlot`; mỗi attempt mới vô hiệu hóa toàn bộ grant cũ và xóa cờ retry cũ; ràng buộc `attempt_no` khi đối soát (`STALE_INCIDENT_ATTEMPT_MISMATCH`); bắt buộc bằng chứng cấu trúc (`RECONCILIATION_EVIDENCE_TYPES`) cho `confirmed_sent` & `confirmed_not_sent`; `is_cancelled=TRUE` bất biến vĩnh viễn (`EXECUTION_CANCELLED`); rebuild live snapshot từ entity thực tế + kiểm tra live pause/Emergency/Policy trước retry; bổ sung đường thực thi retry server-side `POST /api/incidents/:id/execute-retry` không nhận cờ bypass từ client. | `R01`, `R02`, `R03`, `R18`, `R19` |
| **Sec 3 — Exact Scoped Quota Reservations & Cross-Midnight Cooldown** | Request A trừ channel quota + thành công, Request B chỉ trừ account quota rồi lỗi → refund của B giảm nhầm channel quota của A làm Request C vượt hạn mức; cooldown lưu theo `window_key` ngày nên bị reset lúc 00:00 giờ VN; `limit = 0` bị bỏ qua; một số nhánh manual/scheduler/Browser chưa đi qua hạn mức nhất quán. | Bảng `public.execution_quota_reservations` lưu chính xác từng `(company_id, idempotency_key, attempt_no, scope_type, scope_key, window_key, count_delta, cost_delta_vnd, status)`; chỉ hoàn lại đúng các dòng `status='reserved'` của chính attempt đó (`FOR UPDATE`, 1 lần duy nhất); `unknown_result` giữ nguyên reservation tới khi đối soát `confirmed_not_sent` có bằng chứng; cooldown dùng `scope_type='cooldown', window_key='global'` hoạt động xuyên 00:00 VN theo đồng hồ PostgreSQL (`NOW()`); hỗ trợ đồng thời `company`/`channel`/`account`/`campaign`/`budget` kể cả `limit = 0`; gắn hạn mức thống nhất trên Email, Zalo, Facebook, YouTube, TikTok, Browser. | `R04`, `R05`, `R06` |
| **Sec 4 — Worker Lease, Post-Acquire Fencing & Periodic Recovery** | `runControlledExternalExecution` bỏ qua `completeExecutionSlot.applied === false` nên stale Worker vẫn trả kết quả thành công; bật Emergency Stop / thu hồi approval / đổi nội dung / tạm dừng kênh *sau khi* acquire slot nhưng *trước khi* gọi adapter vẫn gọi adapter; server crash + restart *trước* `lease_expires_at` không được thu hồi lại sau khi lease quá hạn. | Bắt buộc kiểm tra `complete.applied` (`EXECUTION_COMPLETION_REJECTED_STALE`) và lỗi DB sau gọi adapter (`EXECUTION_COMPLETION_UNCONFIRMED_UNKNOWN`) — tuyệt đối không trả thành công nếu không ghi chắc chắn vào ledger; bổ sung post-acquire live fencing ngay trước adapter (`readEmergencyStopState`, `verifyActiveExecutionLease`, `reverifyBeforeSend`); bổ sung `startExecutionRecoverySweeper()` chạy định kỳ đa tenant (`companyId = undefined`) trong `backend/src/index.ts`. | `R07`, `R09`, `R10`, `R15` |
| **Sec 5 — Strict Transport Failure Classification** | Lỗi `HTTP 400/401/403` hoặc chuỗi regex chung chung bị hạ thành `failed_no_side_effect` và tự hoàn hạn mức/cho chạy lại dù không chắc nhà cung cấp chưa xử lý. | Siết `classifyTransportFailure`: CHỈ trả `failed_no_side_effect` khi có cờ cấu trúc xác minh `preSendNoSideEffect === true` (qua `createVerifiedPreSendError`) hoặc `providerConfirmedNoSideEffect === true`; mọi lỗi mạng/HTTP/exception khác mặc định `unknown_result` + mở incident đối soát. | `R08` |
| **Sec 6 — Browser Ledger, Full CAS, Fail-Closed Expiry & Outbox** | Browser chưa tham gia PostgreSQL idempotency ledger & quota; `authorize`/`finish` chưa kiểm đủ `(company, owner, claim_token_hash, attempt, lease_generation, digest, lease_state, lease_expires_at > now())`; lỗi đọc DB khi kiểm tra lease hết hạn trả `expired=false`; lỗi trước authorize có thể đè job đã `AUTHORIZED`; lỗi ghi incident bị nuốt bởi `.catch(() => undefined)`. | Tích hợp `acquireExecutionSlot` (kèm quota) tại `authorizeBrowserJob` và `completeExecutionSlot` tại `finishBrowserJob`/expiry; CAS đầy đủ mọi trường định danh + `lease_generation` + `lease_expires_at > NOW()`; lỗi DB đọc lease trả `503 EXECUTION_DB_ERROR` (fail-closed); chặn pre-authorize ghi đè trạng thái `AUTHORIZED`; thêm bảng `public.execution_incident_outbox` lưu bền vững sự cố khi ghi trực tiếp lỗi và xử lý trong recovery sweep. | `R11`, `R12`, `R13 & R14` |
| **Sec 7 — Security, Canonical Keys & Redaction** | `buildServerIdempotencyKey` đưa `senderAccountId` vào hash nên đổi tài khoản gửi cùng occurrence có thể bypass ledger; fallback RAM lặng lẽ khi production thiếu `DATABASE_URL`; `/api/incidents` trả thẳng bản ghi chứa `execution_token` hoặc chuỗi chứa token/secret. | Chuẩn hóa đích + `logicalOccurrenceKey` trên cả 6 kênh, tách `senderAccountId` khỏi hash chống trùng logic (lưu riêng để audit/quota); cấm tuyệt đối fallback RAM ngoài môi trường test (`assertStorageAvailable` ném `503 EXECUTION_DB_REQUIRED`); tạo `backend/src/execution/redaction.ts` + DTO whitelist (`toPublicIdempotencyDto`, `toPublicIncidentDto`, `toPublicAuditDto`) loại bỏ `execution_token`, `claim_token`, `grant_token` và che chuỗi nhạy cảm ở payload/error/URL/audit. | `R16`, `R17` |

---

## 2. Danh sách Migration & File thay đổi (chỉ thuộc B08.1)

### File tạo mới (4 file)
1. `backend/db/069_step08_1_hardening.sql` — Tạo bảng `execution_retry_grants` (kèm partial unique index `uq_exec_retry_grant_active`), `execution_quota_reservations`, `execution_incident_outbox`; mở rộng constraint `execution_quota_counters` (`company`, `channel`, `account`, `campaign`, `budget`, `cooldown`); bổ sung cột `execution_generation`, `is_cancelled`, `logical_occurrence_key`, `retry_context_json` trên `execution_idempotency_records`, cột bằng chứng đối soát + unique index theo attempt trên `execution_incidents`, và `lease_generation`/`execution_token` trên `social_browser_jobs`.
2. `backend/src/execution/redaction.ts` — Bộ chuẩn hóa và che thông tin nhạy cảm (`redactSensitiveString`, `redactSensitiveValue`, `redactRecord`).
3. `backend/test/step08_1Hardening.test.ts` — 18 ca kiểm thử tích hợp trên PGlite + mock adapter bao phủ toàn bộ 19 kịch bản `R01–R19`.
4. `docs/audit/STEP_08_1_HARDENING.md` — Tài liệu nghiệm thu B08.1 này.

### File chỉnh sửa (18 file)
- **Execution Engine & Incident Control:**
  - `backend/src/execution/idempotencyEngine.ts`
  - `backend/src/execution/incidentService.ts`
  - `backend/src/execution/incidentRouter.ts`
  - `backend/src/index.ts`
- **6 Kênh thực thi ngoài:**
  - `backend/src/email/emailService.ts`, `backend/src/email/emailScheduler.ts`, `backend/src/email/emailRouter.ts`
  - `backend/src/zalo/zaloPersonalService.ts`, `backend/src/zalo/zaloScheduler.ts`, `backend/src/zalo/zaloRouter.ts`
  - `backend/src/social/facebookPublisher.ts`, `backend/src/social/socialRouter.ts`
  - `backend/src/social/videoPublishers.ts`
  - `backend/src/social/browserJobs.ts`
- **Tests (đồng bộ migration 069 & hợp đồng nghiêm ngặt B08.1):**
  - `backend/test/step08IncidentControl.test.ts`
- **Frontend (Giám đốc đối soát có bằng chứng & chạy lại server-side):**
  - `frontend/src/types/index.ts`
  - `frontend/src/lib/api.ts`
  - `frontend/src/components/settings/ExecutionIncidentsPanel.tsx`

### File ngoài phạm vi được bảo toàn nguyên vẹn (KHÔNG stage/commit/diff)
- `frontend/src/v2.css`
- `PROMPT_CHAY_VA_PUSH.md`

---

## 3. Kết quả kiểm thử, build & phân loại trung thực

### 3.1 Build & Typecheck (3 khối)
| Khối | `npm run typecheck` | `npm run build` | Trạng thái |
|---|---|---|---|
| `backend` | `tsc --noEmit` (exit 0) | `tsc` (exit 0) | **PASS** |
| `worker` | `tsc --noEmit` (exit 0) | `tsc` (exit 0) | **PASS** |
| `frontend` | `tsc -b --noEmit` (exit 0) | `tsc -b && vite build` (1806 modules, exit 0) | **PASS** |

### 3.2 Kết quả Vitest toàn diện (B05–B08.1)
Tổng cộng: **13/13 test files PASS — 178 passed | 6 skipped | 0 failed**.

| Test File | Kết quả | Loại môi trường |
|---|---|---|
| `test/step08_1Hardening.test.ts` | **18 passed** (R01–R19) | **PASS (PGlite WASM SQL + Mock Adapters)** |
| `test/step08IncidentControl.test.ts` | **10 passed** | **PASS (PGlite WASM SQL + Mock Adapters)** |
| `test/step07_4aHotfix.test.ts` | **7 passed** | **PASS (PGlite WASM + Mock)** |
| `test/step07_4Hardening.test.ts` | **15 passed** | **PASS (PGlite WASM + Mock)** |
| `test/step07_3Hardening.test.ts` | **15 passed** | **PASS (PGlite WASM + Mock)** |
| `test/step07_2IntegrationAndVerification.test.ts` | **8 passed** | **PASS (PGlite WASM + Mock)** |
| `test/step07_1ReviewFixes.test.ts` | **20 passed** | **PASS (Mock/Unit)** |
| `test/step07ApprovalAndVerification.test.ts` | **7 passed** | **PASS (Mock/Unit)** |
| `test/step06PolicyEngine.test.ts` | **21 passed** | **PASS (Mock/Unit)** |
| `test/step05Sandbox.test.ts` | **16 passed** | **PASS (Mock/Unit)** |
| `test/facebookMarketingManager.test.ts` | **25 passed** | **PASS (Mock/Unit)** |
| `test/zaloPersonalize.test.ts` | **12 passed** | **PASS (Unit)** |
| `test/api.test.ts` | **4 passed, 6 skipped** | **PASS / SKIPPED** (6 ca yêu cầu PostgreSQL ngoài) |

### 3.3 Phân loại trung thực PASS / MOCK / SKIPPED / BLOCKED / NOT APPLICABLE
- **PASS (Local PGlite WASM SQL + Express/Service Integration):** 178/178 ca đã chạy; xác minh SQL constraints, partial unique index, transaction rollback, CAS `FOR UPDATE`, restart durability (đóng/mở lại PGlite + xóa sạch RAM).
- **MOCK:** Toàn bộ transport ngoài (SMTP, Zalo zca-js, Meta Graph API, YouTube, TikTok, Browser CLI) đều sử dụng mock/override cô lập — 0 gói tin gửi ra ngoài.
- **SKIPPED:** 6 ca tích hợp DB ngoài có sẵn từ trước trong `backend/test/api.test.ts`.
- **BLOCKED:**
  1. **PostgreSQL 16 TCP thật đa tiến trình (multi-process concurrency / true row-lock contention across OS processes):** Máy local Windows hiện không cài đặt `psql`/`postgres`. PGlite WASM chỉ xác minh ngữ nghĩa SQL và transaction nối tiếp trên 1 tiến trình, **KHÔNG** thay thế bài test lock contention thật giữa nhiều process Node.js kết nối tới PostgreSQL 16 TCP.
  2. **Docker Sandbox & Playwright E2E tại `127.0.0.1:4100`:** Máy local hiện không có Docker Engine (`docker` CLI không tồn tại).
- **NOT APPLICABLE:**
  - **Hạn mức chi phí VNĐ theo từng tin nhắn/bài đăng trên 6 kênh (Email/Zalo/Facebook/YouTube/TikTok/Browser):** Hiện bảng `company_settings.monthly_budget` tồn tại trong schema và cơ chế trừ/hoàn ngân sách tháng nguyên tử đã được triển khai + kiểm thử (`R06`, `B08.5 #5`) khi có `monthlyBudgetVnd` & `estimatedCostVnd`, **nhưng hệ thống chưa có bảng đơn giá VNĐ cho từng lượt gửi/đăng của 6 kênh** nên chưa áp đơn giá VNĐ tự động cho từng lần gửi tin nhắn/bài đăng.

---

## 4. Giới hạn kiến trúc & Rủi ro còn tồn tại (báo cáo thẳng thắn)

1. **Không tuyên bố provider-side exactly-once:** Khi mất kết nối/timeout *sau* khi request đã rời Backend tới SMTP, Zalo, Meta Graph, YouTube, TikTok hoặc trình duyệt — những nhà cung cấp không hỗ trợ idempotency key — hệ thống **không thể** ngăn khả năng nhà cung cấp đã xử lý xong. Cơ chế B08.1 bảo đảm **cấm tự động gửi lại mù**, lưu `unknown_result` + giữ reservation + mở incident chờ đối soát có bằng chứng nhà cung cấp trước khi cho phép cấp 1 grant chạy lại duy nhất.
2. **Đường thực thi retry server-side (`POST /api/incidents/:id/execute-retry`):** Đã nối trực tiếp thực thi lại cho `facebook`, `youtube`, `tiktok`, `browser` (mở lại hàng đợi có kiểm soát gắn grant), và trả mã rõ ràng (`RETRY_CONTEXT_REQUIRED`) nếu bản ghi Email/Zalo cũ thiếu ngữ cảnh payload nội dung an toàn để tái tạo.
3. **Kiểm thử PostgreSQL 16 TCP đa tiến trình & Docker/Playwright:** Cần chạy thêm trên môi trường staging có PostgreSQL 16 thật + Docker trước khi nghiệm thu triển khai production.
4. **Hạn chế phân biệt nhiều công ty ở lớp JWT:** `verifyJwt` hiện hoạt động theo mô hình một doanh nghiệp (`config.defaultCompanyId`); lớp service `assertDirectorActor` vẫn kiểm chặt `role === 'director'` và `companyId === config.defaultCompanyId`.
