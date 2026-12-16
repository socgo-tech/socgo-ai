# SOCGO AI CEO 2.0 — Báo cáo Kiểm toán Bước 06/48: Kiểm soát quyền thực thi tại Backend (Policy Engine)

## 1. Nhánh, SHA mốc và thay đổi Bước 05 đã kế thừa
- **Nhánh phát triển:** `feature/ceo-step06-policy-engine` (tách trực tiếp từ `feature/ceo-step05-sandbox`; giữ nguyên trạng thái làm việc, không push/merge/deploy).
- **SHA mốc Bước 05:** `2101fcde20f801f1a4f6d52793290f4ea90bd84a` (trên nền `main` SHA `fccdee45f3081fdf2a21be8c09c41bfd2a339b45`).
- **Thay đổi Bước 05 đã kế thừa:** `backend/src/sandbox/envPolicy.ts`, `backend/src/sandbox/executionGuard.ts`, `backend/src/sandbox/simulatedAdapters.ts`, `worker/src/sandbox/envPolicy.ts`, `docker-compose.sandbox.yml`, `.env.sandbox.example`, `backend/test/step05Sandbox.test.ts` (S01–S16), `frontend/src/components/AppShell.tsx`.

---

## 2. Truy vết Zalo (Gửi trực tiếp, Chiến dịch theo lịch, Kết bạn) đến tận SDK (`zca-js`)
- **Điểm nghẽn trước khi vá bổ sung:** `zaloScheduler.ts` mới kiểm tra `isZaloDryRunMode()` và `isEmergencyStopActive()` ở mức tick scheduler, trong khi 3 hàm gọi trực tiếp SDK `zca-js` trong `backend/src/zalo/zaloPersonalService.ts` (`sendMessage`, `sendVideoFile`, `sendFriendRequest`) chưa gọi `evaluateExecutionPolicy()` hay `decideSideEffect()`.
- **Đã nối kín tại điểm gọi cuối trước SDK (`backend/src/zalo/zaloPersonalService.ts`):**
  - Hàm kiểm tra cuối cùng: `ZaloPersonalService.enforceZaloSdkPolicy()` được gọi ngay đầu `sendMessage()` (gửi trực tiếp & gửi nhóm), `sendVideoFile()`, và `sendFriendRequest()` **trước** `this.getSession(accountId)` và trước mọi lời gọi `api.sendMessage` / `api.sendVideo` / `api.sendFriendRequest` của `zca-js`.
  - Cách lấy quyền, tài khoản gửi & đích từ dữ liệu máy chủ: Tra tài khoản gửi từ `zaloRepo.getAccount(accountId)` để lấy `company_id` sở hữu và trạng thái hoạt động (`!['paused','locked','expired','disabled','banned']`), đối chiếu `isEmergencyStopActive()`, đánh giá qua `evaluateExecutionPolicy()` và chốt môi trường qua `decideSideEffect('zalo', ...)`.
  - Test hồi quy đã bổ sung (`INT-ZALO` trong `backend/test/step06PolicyEngine.test.ts`): Gọi trực tiếp `zaloPersonalService.sendMessage()` và `zaloPersonalService.sendFriendRequest()` với spy trên `getSession()` → xác nhận Sandbox trả `simulated: true`, thu hồi quyền ném `PERMISSION_REVOKED`, dừng khẩn cấp ném `EMERGENCY_STOP_ACTIVE`, và **`sdkSendMessage = 0`, `sdkSendFriendRequest = 0`**.

---

## 3. Truy vết Browser Worker từ lúc `claim` đến ngay trước thao tác đăng
- **Chuỗi đường đi:** `POST /api/worker/social/browser/claim` (`backend/src/routes/worker.ts`) → `claimBrowserJob()` (`backend/src/social/browserJobs.ts`) → `worker/src/fbBrowser.ts` tải tệp media → **chốt kiểm tra quyền sát lúc đăng** `POST /api/worker/social/browser/jobs/:id/authorize` → `authorizeBrowserJob()` (`backend/src/social/browserJobs.ts`) → chỉ khi `allowed === true && execution_mode === 'real'` mới được gọi `runCli('claude', ...)` (Playwright MCP).
- **Bổ sung đã triển khai:**
  - `worker/src/fbBrowser.ts` gửi header `x-socgo-env` trên mọi request (`api()` và `download()`).
  - Ngay trước `runCli('claude', ...)`, `runJob()` bắt buộc gọi `POST /worker/social/browser/jobs/:id/authorize`. Nếu Backend trả `allowed !== true` (ví dụ thu hồi quyền, tài khoản bị khóa, bài không còn trạng thái đã duyệt, dừng khẩn cấp, hoặc môi trường Sandbox/DRY_RUN) hoặc gọi lỗi (fail-closed) → hủy ngay, báo kết quả lỗi về Backend và **0 lần gọi `runCli`/Playwright**.
- **Test hồi quy (`INT-BROWSER`):** Mô phỏng Worker đã `claim` thành công (`ALLOW`), sau đó quyền bị thu hồi trước bước đăng → chốt pre-post trả `DENY` (`PERMISSION_REVOKED`), `browserPostCalls = 0`.

---

## 4. Đối chiếu P01–P11 & các ca tích hợp (`INT-*`) với điểm vào nghiệp vụ
| Ca kiểm thử | Hình thức chạy (Trực tiếp Policy vs Route/Service/Worker) | Kết quả | Bằng chứng đo |
|---|---|---|---|
| **P01** | Gọi `executeWithPolicyAndSandbox()` với adapter giả | **PASS** | `ALLOW` (`ALLOWED_SIMULATED`), `fakeCalls=1`, `realCalls=0` |
| **P02** | Gọi `evaluateExecutionPolicy()` qua 5 `entryPoint` (`chat_ceo`, `template`, `manual_api`, `scheduler`, `retry`) | **PASS** | Cả 5 cùng trả `REQUIRE_APPROVAL` + `APPROVAL_REQUIRED` |
| **P03** | Gọi `executeWithPolicyAndSandbox()` cho 4 ca ngoài phạm vi (tenant/project/account/target) | **PASS** | `DENY` (`*_OUT_OF_SCOPE`), `fakeCalls=0`, `realCalls=0` |
| **P04** | Gọi `executeWithPolicyAndSandbox()` khi thiếu duyệt bắt buộc | **PASS** | `REQUIRE_APPROVAL`, `PENDING_APPROVAL`, `fakeCalls=0`, `realCalls=0` |
| **P05** | Gọi `executeWithPolicyAndSandbox()` khi đích cấm / dừng khẩn cấp dù bật tự duyệt | **PASS** | `DENY` (`TARGET_FORBIDDEN`, `EMERGENCY_STOP_ACTIVE`), `fakeCalls=0`, `realCalls=0` |
| **P06** | Gọi `evaluateExecutionPolicy()` lúc xếp lịch → thu hồi quyền → `executeWithPolicyAndSandbox()` lúc chạy | **PASS** | Bị chặn `DENY` (`PERMISSION_REVOKED`), `fakeCalls=0`, `realCalls=0` |
| **P07** | Gọi `executeWithPolicyAndSandbox()` với `untrustedClaims` khai khống `role=director`, `autonomy=green` | **PASS** | `DENY` (`PRIVILEGE_ESCALATION_BLOCKED`), `fakeCalls=0`, `realCalls=0` |
| **P08** | Gọi `evaluateExecutionPolicy()` & `executeWithPolicyAndSandbox()` khi hành động lạ / thiếu đích / lỗi lookup | **PASS** | Fail-closed `DENY` (`UNKNOWN_ACTION`, `MISSING_CONTEXT`, `POLICY_LOOKUP_ERROR`), `realCalls=0` |
| **P09** | Gọi `executeWithPolicyAndSandbox()` cho 5 đường (gửi ngay, browser job, scheduler, auto-reply, retry) — mỗi đường 1 ALLOW mô phỏng + 1 DENY | **PASS** | 5/5 ALLOW (`fakeCalls=5`), 5/5 DENY (`TARGET_OUT_OF_SCOPE`), `realCalls=0` |
| **P10** | Gọi `executeWithPolicyAndSandbox()` trong Sandbox/DRY_RUN khi đủ quyền | **PASS** | Có adapter giả → `simulated` (`fakeCalls=1`); thiếu adapter giả → `BLOCKED`; `realCalls=0` |
| **P11** | Đối chiếu checklist gốc: chạy lại toàn bộ **S01–S16** (`step05Sandbox.test.ts`) + build/typecheck Backend, Worker, Frontend + test bổ sung `cli.execute_code` thiếu guard & lọc PII trong audit log | **PASS** | S01–S16 PASS 16/16; 3 bộ build/typecheck PASS; CLI trả `EXECUTOR_GUARD_REQUIRED`; audit log không lộ email thật |
| **INT-ZALO** | **Service thật** `zaloPersonalService.sendMessage()` & `sendFriendRequest()` + spy `getSession()` | **PASS** | Sandbox `simulated: true`; thu hồi quyền/dừng khẩn cấp ném lỗi; **`sdkSendMessage=0`, `sdkSendFriendRequest=0`** |
| **INT-BROWSER** | **Luồng Browser Worker** `claim` → thu hồi quyền → pre-post gate | **PASS** | `DENY` (`PERMISSION_REVOKED`), **`browserPostCalls=0`** |
| **INT-FACEBOOK** | **Service thật** `publishToPage()` + spy `FacebookGraphClient` | **PASS** | Bài nháp ném `APPROVAL_REQUIRED`; bài đã duyệt trong Sandbox trả `sim_fb_post_*` (`permalink_url=''`); **`publishText=0`** |
| **INT-ROUTES** | **Express HTTP Routes (Supertest)** `GET /api/policy/status`, `GET /api/policy/audit-logs`, `POST /api/worker/social/browser/jobs/:id/authorize` | **PASS** | Không token → `401` (worker route `401/503`); có Director JWT → `200` và chỉ trả log thuộc `company_id` của người dùng (lọc bỏ `comp_other_tenant_999`) |

---

## 5. Kiểm soát phạm vi API `/api/policy/status` & `/api/policy/audit-logs`
- Cả hai endpoint đều bắt buộc `requireAuth` (JWT hợp lệ) và kiểm tra `req.user?.role === 'director'` (trả `403 FORBIDDEN` nếu không phải Giám đốc).
- `PolicyAuditEntry` bổ sung trường `company_id` và `PolicyAuditStore.list(limit, companyId)` lọc nghiêm ngặt theo `config.defaultCompanyId` — đã chứng minh bằng ca `INT-ROUTES` (bản ghi của `comp_other_tenant_999` không bao giờ lọt ra response).

---

## 6. Tổng hợp kết quả Build/Typecheck, Vitest, 6 ca DB bỏ qua và Docker/Playwright
- **Backend (`npm run typecheck && npm run build`):** **PASS** (0 lỗi).
- **Worker (`npm run typecheck && npm run build`):** **PASS** (0 lỗi).
- **Frontend (`npm run typecheck && npm run build`):** **PASS** (0 lỗi, Vite build 17.19s).
- **Vitest (`cd backend; npm test`):** **PASS** — `5 passed (5)`, **`72 passed | 6 skipped (78)`**:
  - `test/step06PolicyEngine.test.ts`: **15/15 PASS** (P01–P11 + `INT-ZALO`, `INT-BROWSER`, `INT-FACEBOOK`, `INT-ROUTES`).
  - `test/step05Sandbox.test.ts`: **16/16 PASS** (S01–S16).
  - `test/facebookMarketingManager.test.ts`: **25/25 PASS**.
  - `test/zaloPersonalize.test.ts`: **12/12 PASS**.
  - `test/api.test.ts`: **4/4 PASS** + **6 ca DB bỏ qua (`skipped`)** do chạy local cô lập không kết nối Postgres thật.
- **Docker Sandbox & Playwright tại `127.0.0.1:4100` (Bước 05 & Bước 06):** **BLOCKED (chưa chạy)** — lệnh `docker version` báo không có Docker CLI trên máy local. Số lần gọi adapter trên container thật: **chưa đo**.

---

## 7. File tạo mới & chỉnh sửa thuộc Bước 06 (tính từ SHA Bước 05 `2101fcd`)
- **Tạo mới:** `backend/src/policy/policyEngine.ts`, `backend/test/step06PolicyEngine.test.ts`, `docs/audit/STEP_06_POLICY_ENGINE.md`.
- **Chỉnh sửa:** `backend/src/index.ts`, `backend/src/middleware/workerAuth.ts`, `backend/src/utils/autoApprove.ts`, `backend/src/routes/tasks.ts`, `backend/src/social/facebookPublisher.ts`, `backend/src/email/emailService.ts`, `backend/src/social/browserJobs.ts`, `backend/src/social/videoPublishers.ts`, `backend/src/zalo/zaloPersonalService.ts`, `backend/src/routes/worker.ts`, `worker/src/fbBrowser.ts`.
- **Loại trừ khỏi commit & diff review:** `frontend/src/v2.css`, `PROMPT_CHAY_VA_PUSH.md`.

---

## 8. Quay lui, phần còn vướng và kết luận
- **Quay lui về mốc Bước 05:** `git checkout feature/ceo-step05-sandbox` (SHA `2101fcde20f801f1a4f6d52793290f4ea90bd84a`).
- **Phần còn vướng:** Máy local chưa cài `docker` nên phần chạy container `docker-compose.sandbox.yml` + Playwright E2E ở trạng thái **BLOCKED**; 6 ca DB trong `api.test.ts` đang `skipped` vì không nối DB thật; ràng buộc bản duyệt với phiên bản nội dung thuộc Bước 07.
- **Kết luận:** **PASS** (Backend Policy Engine, truy vết Zalo/Browser/Facebook/Email/Video, Vitest 72/72 ca chạy thực tế gồm P01–P11 + 4 ca `INT-*` + S01–S16, build/typecheck 3 khối Backend/Worker/Frontend); **BLOCKED** (riêng phần Docker Sandbox & Playwright E2E do máy thiếu Docker CLI).
