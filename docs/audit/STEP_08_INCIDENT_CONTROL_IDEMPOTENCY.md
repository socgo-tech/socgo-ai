# SOCGO AI CEO 2.0 — BƯỚC 08/48: CHỐNG GỬI TRÙNG, KIỂM SOÁT SỰ CỐ, HẠN MỨC & ĐỐI SOÁT

- **Branch:** `feature/ceo-step08-incident-control-idempotency`
- **Base SHA (B07.4a):** `be926020d42fc40c1a825a4ac2a6f72441736380`
- **Cumulative Base SHA (B06 Final):** `482ff11618b9d77338e85a72218e9b8e0b8edb7c`
- **Kiến trúc lưu trữ:** Thuần PostgreSQL (tái sử dụng `pgClient` & transaction hiện có — **không bổ sung Redis/BullMQ**).
- **Trạng thái môi trường:** Chạy hoàn toàn local cô lập; **0** cuộc gọi mạng/API/SMTP/Zalo/Meta/YouTube/TikTok/Browser thật; chưa push GitHub, chưa merge `main`, chưa deploy production.

---

## 1. Tóm tắt triển khai theo từng hạng mục (B08.0 – B08.5)

### B08.0 — Khắc phục lỗi tồn đọng (`draft_only` fail-closed khi DB lỗi đọc manifest)
- **Nguyên nhân gốc:** `verifyTaskCompletionEvidence` trước đây chỉ kiểm tra `opts.evidenceLookupError` trong nhánh `publish_real` và `schedule_only`, nên phiếu `draft_only` khi DB ném lỗi lúc truy vấn `task_execution_manifests` vẫn rơi qua và trả `PASS`.
- **Khắc phục:**
  - [backend/src/policy/taskVerification.ts](../../backend/src/policy/taskVerification.ts): Kiểm tra `if (opts?.evidenceLookupError)` **vô điều kiện trước khi phân nhánh `mode`** -> mọi cổng nghiệm thu (`verifyTaskCompletionEvidence`, `POST /api/tasks/:id/review`, `POST /api/worker/tasks/:id/review`, `POST /api/worker/ceo-review/submit`, `assetRepo.saveFromApprovedTask`) đều bắt buộc `BLOCKED` (`EVIDENCE_LOOKUP_ERROR`).
  - [backend/src/policy/taskEvidenceLoader.ts](../../backend/src/policy/taskEvidenceLoader.ts): Bổ sung trường tường minh `manifestLookupState: 'verified_none' | 'verified_present' | 'db_error'`. Khi truy vấn DB thành công và không có manifest (`verified_none`), `lookupError = false` nên phiếu nháp hợp lệ vẫn `PASS` bình thường.

### B08.1 — Idempotency Engine (Thuần PostgreSQL)
- [backend/db/068_idempotency_quota_incidents.sql](../../backend/db/068_idempotency_quota_incidents.sql): Tạo bảng `public.execution_idempotency_records` với khóa duy nhất `UNIQUE (company_id, idempotency_key)`, phân biệt đầy đủ 6 trạng thái vòng đời (`not_executed`, `executing`, `succeeded`, `failed_no_side_effect`, `unknown_result`, `pending_reconciliation`), cùng `execution_token` chống ghi đè bởi Worker cũ.
- [backend/src/execution/idempotencyEngine.ts](../../backend/src/execution/idempotencyEngine.ts):
  - `buildServerIdempotencyKey`: Do server sinh bằng SHA-256 gắn chặt `(companyId, action, channel, senderAccountId, targetId, approvalId, approvalDigest, businessRunKey)` — **không đổi khi retry hoặc đổi Worker**.
  - `acquireExecutionSlot`: Transaction PostgreSQL `BEGIN` -> `INSERT ... ON CONFLICT DO NOTHING` -> `SELECT ... FOR UPDATE` -> đặt giữ hạn mức trong cùng giao dịch -> `COMMIT`. Hai Worker cạnh tranh chỉ tối đa **1 Worker** được gọi adapter; yêu cầu trùng đang chạy trả `IDEMPOTENT_IN_FLIGHT`, đã xong trả nguyên kết quả đã ghi nhận (`DUPLICATE_SUCCEEDED`, **0** lần gọi lại adapter).
  - **Fail-closed:** Khi `DATABASE_URL` được cấu hình mà PostgreSQL lỗi/mất kết nối, tuyệt đối không fallback RAM, ném ngay `EXECUTION_DB_ERROR` (HTTP 503).

### B08.2 — Kiểm soát thực thi trên đủ 6 kênh (Email, Zalo, Facebook, YouTube, TikTok, Browser)
- Áp dụng đồng bộ `runControlledExternalExecution` + truyền `businessRunKey` và `quota` xác định từ scheduler/adapter:
  - Email: [backend/src/email/emailService.ts](../../backend/src/email/emailService.ts), [backend/src/email/emailScheduler.ts](../../backend/src/email/emailScheduler.ts).
  - Zalo: [backend/src/zalo/zaloPersonalService.ts](../../backend/src/zalo/zaloPersonalService.ts) (`sendMessage`, `sendVideoFile`, `sendFriendRequest`), [backend/src/zalo/zaloScheduler.ts](../../backend/src/zalo/zaloScheduler.ts).
  - Facebook: [backend/src/social/facebookPublisher.ts](../../backend/src/social/facebookPublisher.ts) (`publishToPage`, `executeLockedFacebookPublish`).
  - YouTube & TikTok: [backend/src/social/videoPublishers.ts](../../backend/src/social/videoPublishers.ts) (`publishYouTube`, `publishTikTok`, `publishDue`).
  - Browser Worker: [backend/src/social/browserJobs.ts](../../backend/src/social/browserJobs.ts).
- **Emergency Stop tại điểm gửi:** Kiểm tra trực tiếp `readEmergencyStopState()` (tri-state: `active` / `unverified` -> chặn ngay `0` lần gọi adapter, `0` lần trừ hạn mức).
- **Hạn mức nguyên tử (`public.execution_quota_counters`):** Khóa hàng `SELECT ... FOR UPDATE` trong cùng transaction với idempotency -> kiểm soát đồng thời hạn mức ngày theo tài khoản (`ACCOUNT_DAILY_QUOTA_EXCEEDED`), hạn mức ngày theo kênh (`CHANNEL_DAILY_QUOTA_EXCEEDED`), khoảng giãn cách cooldown (`ACCOUNT_COOLDOWN_ACTIVE`) và ngân sách tháng (`MONTHLY_BUDGET_EXCEEDED`). Không bao giờ vượt hạn mức khi nhiều Worker chạy song song và không bao giờ trừ hạn mức 2 lần cho yêu cầu trùng. Hoàn hạn mức chỉ khi lỗi chắc chắn xảy ra trước khi gây tác động (`failed_no_side_effect`).

### B08.3 — Quản lý sự cố, Đối soát & Browser Lease bền vững trên PostgreSQL
- `classifyTransportFailure` + `completeExecutionSlot`:
  - Lỗi mạng/timeout/rớt kết nối sau khi gọi API -> lưu `unknown_result`, giữ nguyên hạn mức đã đặt, tự động mở sự cố trong `public.execution_incidents` + ghi audit log khởi tạo, **cấm tự động gửi lại** (`RECONCILIATION_REQUIRED`).
  - `completeExecutionSlot` ràng buộc `WHERE idempotency_key=$2 AND execution_token=$3` -> Worker cũ quay lại muộn bị từ chối (`staleWorkerRejected: true`), không thể ghi đè kết quả lượt mới hơn.
  - `recoverStaleExecutingSlots` chạy khi khởi động Backend ([backend/src/index.ts](../../backend/src/index.ts)): mọi slot `executing` bị quá hạn lease sau restart tự động chuyển `unknown_result` + mở sự cố đối soát.
- **Browser Worker bền vững đa Backend & qua restart ([backend/src/social/browserJobs.ts](../../backend/src/social/browserJobs.ts)):**
  - Lưu bền vững trên `public.social_browser_jobs`: `claim_token_hash` (chỉ lưu SHA-256, không lưu plaintext token), `lease_owner_scope`, `lease_company_id`, `lease_attempt`, `lease_state`, `lease_expires_at` (tính theo đồng hồ PostgreSQL `now()` tránh lệch đồng hồ giữa các Backend), `lease_denied_reason`, `idempotency_key`.
  - Chuyển trạng thái nguyên tử trên PostgreSQL: `CLAIMED -> AUTHORIZING -> AUTHORIZED -> CONSUMED` (hoặc `DENIED` / `EXPIRED`). Khi mất RAM hoặc chạy nhiều Backend, `/authorize` và `/result` vẫn xác minh chính xác từ PostgreSQL; hết hạn lease / kết quả bất định tự động mở bản ghi sự cố đối soát.

### B08.4 — Giao diện & API Quản lý sự cố cho Giám đốc
- Backend API ([backend/src/execution/incidentService.ts](../../backend/src/execution/incidentService.ts), [backend/src/execution/incidentRouter.ts](../../backend/src/execution/incidentRouter.ts), gắn tại `/api/incidents` trong [backend/src/index.ts](../../backend/src/index.ts)):
  - `GET /api/incidents` & `GET /api/incidents/:id`: Chỉ Giám đốc thuộc đúng `companyId` mới được truy cập; hiển thị nguyên nhân, nhiệm vụ, kênh, tài khoản, đích, lượt thực thi, trạng thái idempotency, bằng chứng JSON và toàn bộ lịch sử audit log bất biến (`public.execution_incident_audit_logs`).
  - `POST /api/incidents/:id/reconcile`: Đối soát `confirmed_sent` (đóng sự cố, đánh dấu `succeeded`, không gửi lại), `confirmed_not_sent` (xác nhận chưa gửi, mở bước xem xét chạy lại) hoặc `cancel` — bắt buộc ghi chú và lưu audit log.
  - `POST /api/incidents/:id/authorize-retry`: Bắt buộc đồng thời: (1) Đã đối soát `confirmed_not_sent`, (2) Emergency Stop ở trạng thái `inactive`, (3) Policy Engine `ALLOW` + bản phê duyệt vẫn còn hiệu lực -> cấp phép chạy lại đúng 1 lượt và ghi audit log.
- Frontend UI (tái sử dụng màn hình **Cài đặt → Kiểm tra hệ thống**, không viết lại giao diện):
  - [frontend/src/types/index.ts](../../frontend/src/types/index.ts), [frontend/src/lib/api.ts](../../frontend/src/lib/api.ts).
  - [frontend/src/components/settings/ExecutionIncidentsPanel.tsx](../../frontend/src/components/settings/ExecutionIncidentsPanel.tsx) nhúng trực tiếp trong [frontend/src/components/settings/SystemHealthPanel.tsx](../../frontend/src/components/settings/SystemHealthPanel.tsx).

---

## 2. Kết quả kiểm thử, Build & Typecheck (Trung thực PASS / MOCK / SKIPPED / BLOCKED)

### 2.1 Kiểm thử tự động Backend (`npm test` — Vitest)
- **Tổng hợp:** **12/12 file test PASS · 160 passed · 0 failed · 6 skipped**.
- **Bộ test mới Bước 08** ([backend/test/step08IncidentControl.test.ts](../../backend/test/step08IncidentControl.test.ts)) — **10/10 PASS** (chạy trên **embedded PostgreSQL PGlite WASM** áp dụng thật migration `067` + `068`, kết hợp **mock adapters** không gọi mạng ngoài):
  1. `B08.0-1`: DB lỗi khi đọc manifest phiếu `draft_only` -> `BLOCKED` (`EVIDENCE_LOOKUP_ERROR`) trên cả 5 cổng (Verifier, `POST /api/tasks/:id/review`, `POST /api/worker/tasks/:id/review`, `POST /api/worker/ceo-review/submit`, `assetRepo.saveFromApprovedTask`).
  2. `B08.0-2`: Truy vấn DB sạch không có manifest (`verified_none`) -> phiếu `draft_only` hợp lệ vẫn `PASS`.
  3. `B08.5 #1`: Hai Worker cạnh tranh (`Promise.all`) trên Email, Zalo, Facebook, YouTube, TikTok -> đúng **1** lần gọi mock adapter, trùng trả `IDEMPOTENT_IN_FLIGHT` hoặc kết quả đã lưu.
  4. `B08.5 #2`: Mô phỏng restart (đóng PGlite, xóa sạch toàn bộ RAM caches, mở lại cùng thư mục dữ liệu PGlite) -> lịch sử thành công còn nguyên (0 lần gửi lại), slot đang chạy bị đứt khôi phục thành `unknown_result` + mở sự cố (`SERVER_RESTART_OR_LEASE_EXPIRED`).
  5. `B08.5 #3`: Timeout/rớt mạng lưu `unknown_result`, giữ hạn mức, mở sự cố và chặn tự gửi lại (`RECONCILIATION_REQUIRED`); lỗi trước khi gửi (`HTTP 400`) lưu `failed_no_side_effect` và hoàn hạn mức (`used_count = 0`).
  6. `B08.5 #4`: Worker cũ quay lại muộn với `execution_token` cũ bị từ chối (`staleWorkerRejected = true`), không ghi đè kết quả `succeeded` lượt #2.
  7. `B08.5 #5`: 5 Worker song song tranh hạn mức ngày 2 -> đúng 2 thành công, 3 bị chặn `ACCOUNT_DAILY_QUOTA_EXCEEDED`; gửi trùng không trừ hạn mức lần 2; kiểm soát `ACCOUNT_COOLDOWN_ACTIVE`, `MONTHLY_BUDGET_EXCEEDED`; mất DB fail-closed `EXECUTION_DB_ERROR` (`0` lần gọi adapter).
  8. `B08.5 #6`: Emergency Stop (`active` và `unverified`) chặn ngay tại điểm gửi trên đủ 6 kênh (Email, Zalo, Facebook, YouTube, TikTok, Browser) — `0` lần gọi adapter.
  9. `B08.5 #7`: `/api/incidents` chặn 401 chưa đăng nhập, dịch vụ chặn 403 sai vai trò/sai doanh nghiệp, chặn `authorize-retry` trước đối soát (409), chặn khi đang Emergency Stop (409), đối soát `confirmed_not_sent` -> cấp phép chạy lại ghi đủ 3 dòng audit log -> chạy lại thành công đúng 1 lần; đối soát `confirmed_sent` đóng sự cố và trả kết quả xác minh mà không gửi lại.
  10. `B08.3`: Browser `claim -> wipe RAM -> wrong scope rejected -> concurrent double authorize (chỉ 1 thắng) -> wipe RAM -> finish` chạy bền vững qua PostgreSQL `claim_token_hash` & `lease_state`.
- **Full regression B05–B07.4a:** Toàn bộ 11 file test cũ (`step05Sandbox`, `step06PolicyEngine`, `step07ApprovalAndVerification`, `step07_1ReviewFixes`, `step07_2IntegrationAndVerification`, `step07_3Hardening`, `step07_4Hardening`, `step07_4aHotfix`, `facebookMarketingManager`, `zaloPersonalize`, `api`) **PASS 150/150** (0 hồi quy).

### 2.2 Phân tách trung thực MOCK / SKIPPED / BLOCKED
- **MOCK:**
  - Tất cả adapter gửi ra ngoài (SMTP, Zalo SDK, Meta Graph API, YouTube Data API, TikTok API, Playwright Browser) đều dùng mock/override trong bộ test cô lập — **0** cuộc gọi mạng ngoài.
  - Database kiểm thử B08 chạy SQL thật trên **embedded PGlite WASM**, **chưa chạy trên máy chủ PostgreSQL 16 TCP độc lập** (`DATABASE_URL` ngoài).
- **SKIPPED (6 test):**
  - 6 ca tích hợp DB trong `backend/test/api.test.ts` bị bỏ qua có chủ đích khi biến `DATABASE_URL` chưa trỏ tới PostgreSQL server ngoài (tương tự B05–B07.4a).
- **BLOCKED:**
  - Docker Sandbox & Playwright E2E trên `127.0.0.1:4100`: **BLOCKED** do máy local Windows hiện chưa cài đặt `docker` CLI.

### 2.3 Build & Typecheck 3 khối
- **Backend (`backend`):** `npm run typecheck` **PASS**, `npm run build` **PASS**.
- **Worker (`worker`):** `npm run typecheck` **PASS**, `npm run build` **PASS**.
- **Frontend (`frontend`):** `npm run typecheck` **PASS**, `npm run build` **PASS** (xác minh ngay trước khi commit).

---

## 3. Ràng buộc bảo toàn & Chưa thực hiện
- Giữ nguyên ngoài phạm vi commit và diff: `frontend/src/v2.css` và `PROMPT_CHAY_VA_PUSH.md`.
- Chỉ commit cục bộ trên nhánh `feature/ceo-step08-incident-control-idempotency`. **Không** push GitHub, **không** merge `main`, **không** deploy production, **không** triển khai B09 trước khi có kết quả review.
