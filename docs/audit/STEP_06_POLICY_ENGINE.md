# SOCGO AI CEO 2.0 — Báo cáo Kiểm toán Bước 06/48: Kiểm soát quyền thực thi tại Backend (Policy Engine)

## 1. Nhánh, SHA mốc và thay đổi Bước 05 đã kế thừa
- **Nhánh phát triển:** `feature/ceo-step06-policy-engine` (tách trực tiếp từ `feature/ceo-step05-sandbox`; giữ nguyên trạng thái ở local, chưa push/merge/deploy).
- **SHA mốc Bước 05:** `2101fcde20f801f1a4f6d52793290f4ea90bd84a` (trên nền `main` SHA `fccdee45f3081fdf2a21be8c09c41bfd2a339b45`).
- **SHA review trước đó:** `b0990b2c4a28d2e9f83e5930c1d5703656bfef8b`.
- **Thay đổi Bước 05 kế thừa trực tiếp:** `envPolicy.ts` (Backend & Worker), `executionGuard.ts`, `simulatedAdapters.ts`, `docker-compose.sandbox.yml`, `.env.sandbox.example`, `step05Sandbox.test.ts` (S01–S16), `AppShell.tsx`.

---

## 2. Sửa các điểm review trọng tâm (từ `b0990b2` → commit mới nhất)

### 2.1. Quyền người giao việc & phạm vi ủy quyền dịch vụ hẹp (bỏ hoàn toàn `director` quyền `'*'` tự gán)
- **Email (`backend/src/email/emailService.ts` — `sendAccountEmail`):**
  - Bỏ fallback `director` / `allowedTools: ['*']`. Ủy quyền hẹp `allowedTools: ['email']`, `allowedSenderAccountIds: [account.id]`, xác minh `account.company_id` và trạng thái tài khoản (`!['disabled','error','paused']`). Thiếu `company_id` hoặc tài khoản không xác minh được → `DENY` (`ACTOR_UNVERIFIED`).
  - Kiểm tra cả quyết định `REQUIRE_APPROVAL` ngay trước bước lấy credentials/SMTP: khi chưa có phê duyệt (`approvalStatus: 'pending'`, `requiresApproval: true`) → ném lỗi `APPROVAL_REQUIRED`, **0 lần gọi SMTP**.
- **Zalo (`backend/src/zalo/zaloPersonalService.ts` — `enforceZaloSdkPolicy` trước `sendMessage`, `sendVideoFile`, `sendFriendRequest`):**
  - Bỏ fallback `director` / `'*'`. Tra tài khoản gửi từ `zaloRepo.getAccount(accountId)` (hoặc fixture xác minh trong test). Tài khoản không xác minh được (`null` hoặc thiếu `company_id`) → `DENY` (`ACTOR_UNVERIFIED`), **0 lần gọi `zca-js` SDK**.
  - Ủy quyền hẹp `allowedTools: ['zalo']`, `allowedSenderAccountIds: [acc.id]`.
- **Facebook (`backend/src/social/facebookPublisher.ts` — `publishToPage`) & Video (`backend/src/social/videoPublishers.ts` — `enforceVideoPublishPolicy`):**
  - Bỏ fallback `director` / `'*'`. Ủy quyền hẹp theo từng nền tảng (`['facebook']` / `['youtube']` / `['tiktok']`) kèm `allowedSenderAccountIds: [acc.id]` và `allowedTargetIds: [pageId/channelId]`. Thiếu `company_id` hoặc `platform_account_id` → `DENY` (`ACTOR_UNVERIFIED`).

### 2.2. Dừng khẩn cấp 3 trạng thái (`active` / `inactive` / `unverified`) — Fail-Closed
- **`backend/src/emergency/emergencyService.ts`:** Bổ sung `readEmergencyStopState(): Promise<{ state: 'active' | 'inactive' | 'unverified'; error?: string }>`. Khi truy vấn DB lỗi → trả `state: 'unverified'` thay vì `false` (và `isEmergencyStopActive()` cũng fail-closed trả `true` khi `state !== 'inactive'`).
- **`backend/src/policy/policyEngine.ts`:** Bổ sung mã lý do `EMERGENCY_STATE_UNVERIFIED` và trường `emergencyStopState`. Mọi hành động thuộc phạm vi dừng khẩn cấp khi `emergencyStopState === 'unverified'` đều trả `DENY` (`EMERGENCY_STATE_UNVERIFIED`).
- **Tất cả chốt trước adapter** (`emailService.ts`, `zaloPersonalService.ts`, `facebookPublisher.ts`, `videoPublishers.ts`, `browserJobs.ts`) đều gọi `readEmergencyStopState()` và chặn tác động ngoài khi `unverified`.

### 2.3. Browser Worker: dùng `req.workerScope` đã xác thực, chặn job chưa nhận/ngoài phạm vi/thu hồi
- **`backend/src/routes/worker.ts`:** `POST /api/worker/social/browser/jobs/:id/authorize` truyền trực tiếp `req.workerScope` từ `requireWorkerAuth` (được chứng minh bằng `x-worker-token`), không dựa vào `workerName` từ request body để cấp quyền.
- **`backend/src/social/browserJobs.ts` — `authorizeBrowserJob(jobId, workerScope)`:**
  - Chặn nếu thiếu `workerScope` (`ACTOR_UNVERIFIED`) hoặc Worker không có quyền công cụ `'browser'` (VD: `vps_worker` → `TOOL_NOT_ALLOWED`).
  - Chặn nếu `job.status !== 'running'` (job chưa nhận `queued`, đã xong, hoặc đã thu hồi → `PERMISSION_REVOKED`).
  - Dùng `readEmergencyStopState()` (lỗi DB → `EMERGENCY_STATE_UNVERIFIED`).
- **`worker/src/fbBrowser.ts`:** Tách hàm `executeBrowserJobWithGate()` dùng chung cho `runJob()`, gọi `/worker/social/browser/jobs/:id/authorize` ngay trước `runCli`; khi bị từ chối hoặc lỗi mạng → **0 lần gọi `runCli`**.

### 2.4. Phạm vi API Audit (`/api/policy/status`, `/api/policy/audit-logs`)
- **Kiến trúc hiện tại:** Bản SocGO AI hiện tại vận hành theo mô hình **một doanh nghiệp (single-tenant)** gắn cố định với `config.defaultCompanyId`.
- **Ràng buộc tại lớp xác thực & kiểm tra quyền:** `verifyJwt()` trong `backend/src/middleware/auth.ts` gắn rõ `companyId: config.defaultCompanyId` vào `req.user` (`AuthUser.companyId`). Cả `/api/policy/status` và `/api/policy/audit-logs` trong `backend/src/index.ts` đều xác minh `req.user.role === 'director'` VÀ `req.user.companyId === config.defaultCompanyId` (sai → `403 FORBIDDEN / TENANT_OUT_OF_SCOPE`) và lọc `policyAuditStore.list(limit, scopedCompanyId)`.

---

## 3. Phân loại kết quả kiểm thử: Gọi hàm Policy vs Service/Route/Worker vs Docker/Playwright

### A. Ca gọi trực tiếp hàm Policy (`step06PolicyEngine.test.ts`: P01–P11 — **11/11 PASS**)
- **P01–P10:** Xác minh đầy đủ quyết định `ALLOW`, `REQUIRE_APPROVAL`, `DENY`, đồng nhất 5 điểm vào (`chat_ceo`, `template`, `manual_api`, `scheduler`, `retry`), phạm vi tenant/project/account/target, tự duyệt không ghi đè đích cấm & dừng khẩn cấp, thu hồi quyền sau xếp lịch, chặn khai khống vai trò/autonomy, fail-closed khi lỗi lookup, và Sandbox `realCalls = 0`.
- **P11 (đối chiếu checklist gốc):** Chạy lại toàn bộ **S01–S16** (`step05Sandbox.test.ts`: **16/16 PASS**) + build/typecheck **Backend, Worker, Frontend** (3/3 PASS) + kiểm tra `cli.execute_code` (`EXECUTOR_GUARD_REQUIRED`) và lọc PII trong audit log.

### B. Ca tích hợp đi qua Service thật, Express Route (Supertest) & Worker Gate (**8/8 PASS**)
| Ca tích hợp | Đường thực thi thực tế | Bằng chứng đo |
|---|---|---|
| **INT-ZALO** | `zaloPersonalService.sendMessage` & `sendFriendRequest` + spy `getSession` | Sandbox `simulated: true`; tài khoản chưa xác minh → `ACTOR_UNVERIFIED`; thu hồi → `PERMISSION_REVOKED`; dừng khẩn cấp → `EMERGENCY_STOP_ACTIVE`; **`sdkSendMessage=0`, `sdkSendFriendRequest=0`** |
| **INT-ZALO-VIDEO** | `zaloPersonalService.sendVideoFile` + spy `uploadAttachment`/`sendVideo` | Sandbox `simulated: true`; tài khoản chưa xác minh → `ACTOR_UNVERIFIED`; dừng khẩn cấp `unverified` → `EMERGENCY_STATE_UNVERIFIED`; **`sdkUploadAttachment=0`, `sdkSendVideo=0`** |
| **INT-EMAIL** | `sendAccountEmail` | Thiếu duyệt → `APPROVAL_REQUIRED`; thiếu `company_id` → `ACTOR_UNVERIFIED`; đã duyệt trong Sandbox → `<sim_email_*>`; **0 lời gọi SMTP** |
| **INT-EMERGENCY-UNVERIFIED** | `sendAccountEmail`, `zaloPersonalService.sendMessage`, `publishToPage` khi `readEmergencyStopState()` trả `'unverified'` | Tất cả ném `EMERGENCY_STATE_UNVERIFIED`; **0 lời gọi SMTP, Zalo SDK, Meta API** |
| **INT-FACEBOOK** | `publishToPage` + spy `FacebookGraphClient` | Bài nháp → `APPROVAL_REQUIRED`; bài đã duyệt trong Sandbox → `sim_fb_post_*` (`permalink_url=''`); **`publishText=0`** |
| **INT-BROWSER** | Luồng `claim` → thu hồi quyền → pre-post gate | `DENY` (`PERMISSION_REVOKED`), **`browserPostCalls=0`** |
| **INT-BROWSER-ENDPOINT** | Supertest `POST /api/worker/social/browser/jobs/:id/authorize` với `x-worker-token` (`pc_worker` & `vps_worker`) + DB fixture | Job `queued` chưa nhận → `PERMISSION_REVOKED`; `vps_worker` thiếu `browser` → `TOOL_NOT_ALLOWED`; tài khoản bị thu hồi → `PERMISSION_REVOKED`; `emergency=unverified` → `EMERGENCY_STATE_UNVERIFIED`; **`fakeRunCli=0`** |
| **INT-ROUTES** | Supertest `GET /api/policy/status`, `GET /api/policy/audit-logs`, `POST /api/worker/social/browser/jobs/:id/authorize` | Không token → `401` (worker route `401/503`); Director JWT → `200`, chỉ trả log thuộc `company_id` hiện tại (lọc bỏ `comp_other_tenant_999`) |

### C. Tổng hợp Build/Typecheck, Vitest, 6 ca DB bỏ qua & Docker/Playwright
- **Backend (`npm run typecheck && npm run build`):** **PASS** (0 lỗi).
- **Worker (`npm run typecheck && npm run build`):** **PASS** (0 lỗi).
- **Frontend (`npm run typecheck && npm run build`):** **PASS** (0 lỗi, Vite build 8.89s).
- **Vitest (`cd backend; npm test`):** **PASS** — `5 passed (5)`, **`76 passed | 6 skipped (82)`** (`step06PolicyEngine.test.ts`: 19/19, `step05Sandbox.test.ts`: 16/16, `facebookMarketingManager.test.ts`: 25/25, `zaloPersonalize.test.ts`: 12/12, `api.test.ts`: 4/4 + **6 ca DB bỏ qua** do chạy cô lập không nối Postgres thật).
- **Docker Sandbox & Playwright tại `127.0.0.1:4100`:** **BLOCKED (chưa chạy)** — máy local không cài Docker CLI (`docker version` báo `CommandNotFoundException`). Số lần gọi adapter trên container thật: **chưa đo**.

---

## 4. Quay lui & Kết luận
- **Quay lui về commit trước đợt sửa này:** `git reset --hard b0990b2` (hoặc quay về mốc Bước 05: `git checkout feature/ceo-step05-sandbox`).
- **Ràng buộc duyệt theo phiên bản nội dung & logic nghiệm thu:** Giữ nguyên cho **Bước 07**.
- **Kết luận:** **PASS** (tầng Backend Policy Engine, tri-state Emergency Stop, quyền dịch vụ hẹp không fallback `director/'*'`, Browser Worker pre-post authorize, Vitest 76/76 ca chạy thực tế & build/typecheck 3 khối); **BLOCKED** (riêng Docker Sandbox & Playwright E2E do máy thiếu Docker CLI).
