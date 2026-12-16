# SOCGO AI CEO 2.0 — Báo cáo Kiểm toán Bước 06/48: Kiểm soát quyền thực thi tại Backend (Policy Engine)

## 1. Nhánh, SHA đầu vào và thay đổi Bước 05 đã kế thừa
- **Nhánh phát triển:** `feature/ceo-step06-policy-engine` (tách trực tiếp từ `feature/ceo-step05-sandbox` — không reset/stash, không quay về `main`).
- **SHA đầu vào (Bước 05):** `2101fcd` (`feat(sandbox): implement Step 05/48 execution environment isolation`), trên nền `main` SHA `fccdee45f3081fdf2a21be8c09c41bfd2a339b45`.
- **Thay đổi Bước 05 đã kế thừa trực tiếp:**
  - `backend/src/sandbox/envPolicy.ts` & `worker/src/sandbox/envPolicy.ts` (`SOCGO_ENV` ∈ `sandbox | staging | production`, chặn `NODE_ENV=production` mở khóa gửi thật).
  - `backend/src/sandbox/executionGuard.ts` (`decideSideEffect`, `sanitizeFakeTargetId`, `SandboxAuditStore`).
  - `backend/src/sandbox/simulatedAdapters.ts` (adapter giả xác định cho Zalo, Email, Facebook, TikTok, YouTube, Browser, AI/Media).
  - `docker-compose.sandbox.yml`, `.env.sandbox.example`, `backend/test/step05Sandbox.test.ts` (S01–S16), và chỉ báo môi trường chỉ đọc trên `frontend/src/components/AppShell.tsx`.

---

## 2. Cơ chế kiểm soát quyền được tái sử dụng và file đã thay đổi
- **Tái sử dụng từ Bước 05:** `resolveEnvironmentPolicy()`, `decideSideEffect()`, `sanitizeFakeTargetId()`, `SandboxAuditStore`, và cơ chế đối chiếu môi trường `verifyWorkerEnvironmentMatch()` trong `workerAuth.ts`.
- **Tạo mới (3 file):**
  - `backend/src/policy/policyEngine.ts` — Bộ quyết định quyền dùng chung (`POLICY_VERSION = 2026.06.1`): `evaluateExecutionPolicy()` (trả `ALLOW | REQUIRE_APPROVAL | DENY` + mã lý do + `execution_mode`), `executeWithPolicyAndSandbox()` (chốt chặn hợp nhất ngay trước adapter), và `PolicyAuditStore` (lọc sạch PII/token/bí mật).
  - `backend/test/step06PolicyEngine.test.ts` — 11 kịch bản kiểm thử P01–P11 dùng dữ liệu giả, adapter giả và bộ đếm lời gọi.
  - `docs/audit/STEP_06_POLICY_ENGINE.md` — Tài liệu kiểm toán Bước 06.
- **Chỉnh sửa (7 file):**
  - `backend/src/middleware/workerAuth.ts` — Gắn `req.workerScope` suy ra từ token đã xác thực phía máy chủ (`vps_worker` / `pc_worker`, `companyId`, `allowedTools`), không tin `workerName` từ client.
  - `backend/src/utils/autoApprove.ts` — Chặn `autoApproveIfFullMode()` và `runAutoApproveTick()` khi `isEmergencyStopActive()` đang bật (tự duyệt toàn bộ không bao giờ ghi đè dừng khẩn cấp).
  - `backend/src/routes/tasks.ts` — Chuyển `enforceRedAutonomyRule()` qua `evaluateExecutionPolicy()` để kiểm tra đồng nhất dừng khẩn cấp, chủ thể máy chủ và phê duyệt.
  - `backend/src/social/facebookPublisher.ts` — Gọi `evaluateExecutionPolicy()` ngay trước `decideSideEffect()` và Meta Graph API trong `publishToPage()`.
  - `backend/src/email/emailService.ts` — Gọi `evaluateExecutionPolicy()` ngay trước `decideSideEffect()` và `nodemailer` trong `sendEmail()`.
  - `backend/src/social/browserJobs.ts` — Tái đánh giá `evaluateExecutionPolicy()` ngay trong `claimBrowserJob()` trước khi giao việc cho trình duyệt; trả `wait_reason` khi bị chặn hoặc ở chế độ mô phỏng.
  - `backend/src/social/videoPublishers.ts` — Bổ sung `enforceVideoPublishPolicy()` (Policy Engine + Step 05 Sandbox Guard) ngay đầu `publishYouTube()` và `publishTikTok()`.
  - `backend/src/index.ts` — Mở 2 endpoint chỉ đọc có xác thực `GET /api/policy/status` và `GET /api/policy/audit-logs`.

---

## 3. Ma trận đường gọi, điểm kiểm tra cuối trước adapter và mã lý do
| Đường gọi | Chủ thể máy chủ | Tài nguyên / Công cụ / Đích | Quy tắc kế thừa Bước 05 | Điểm kiểm tra cuối trước adapter | Mã lý do tiêu biểu |
|---|---|---|---|---|---|
| Tạo / Chuyển trạng thái phiếu (`tasks.ts`) | `req.user` (director) | `companyId`, `projectId`, `taskId`, `autonomy` | `envPolicy` | `enforceRedAutonomyRule()` → `evaluateExecutionPolicy()` | `APPROVAL_REQUIRED`, `EMERGENCY_STOP_ACTIVE`, `ALLOWED_SIMULATED` |
| Tự duyệt nền (`autoApprove.ts`) | `scheduler` | `approvalId`, `company_settings` | `isEmergencyStopActive()` | `isEmergencyStopActive()` trước `decideApproval()` | `EMERGENCY_STOP_ACTIVE` |
| Worker Auth (`workerAuth.ts`) | `req.workerScope` (`vps_worker`/`pc_worker`) | `x-worker-token`, `x-socgo-env` | `verifyWorkerEnvironmentMatch()` | `requireWorkerAuth()` | `WORKER_ENV_MISMATCH`, `WORKER_UNAUTHORIZED` |
| Facebook Publish (`facebookPublisher.ts`) | `scheduler` + `originSubject` | `account.id`, `platform_account_id` (Page ID), `facebook` | `decideSideEffect('facebook')` | `evaluateExecutionPolicy()` → `decideSideEffect()` trong `publishToPage()` | `TENANT_OUT_OF_SCOPE`, `ACCOUNT_OUT_OF_SCOPE`, `TARGET_FORBIDDEN`, `EMERGENCY_STOP_ACTIVE`, `APPROVAL_REQUIRED`, `ALLOWED_SIMULATED` |
| Email Send (`emailService.ts`) | `scheduler` + `originSubject` | `account.id`, `params.to`, `email` | `decideSideEffect('email')` | `evaluateExecutionPolicy()` → `decideSideEffect()` trong `sendEmail()` | `EMERGENCY_STOP_ACTIVE`, `TENANT_OUT_OF_SCOPE`, `ALLOWED_SIMULATED` |
| Browser Job (`browserJobs.ts`) | `worker` (`pc_worker`) | `account.id`, `target_url`, `browser` | `isEmergencyStopActive()` | `evaluateExecutionPolicy()` trong `claimBrowserJob()` | `APPROVAL_REQUIRED`, `EMERGENCY_STOP_ACTIVE`, `ALLOWED_SIMULATED` |
| YouTube / TikTok (`videoPublishers.ts`) | `scheduler` + `originSubject` | `account.id`, `platform_account_id`, `youtube`/`tiktok` | `decideSideEffect('youtube'/'tiktok')` | `enforceVideoPublishPolicy()` ngay đầu `publishYouTube()` & `publishTikTok()` | `APPROVAL_REQUIRED`, `EMERGENCY_STOP_ACTIVE`, `ALLOWED_SIMULATED` |
| Zalo / Auto-reply / Retry (Hợp đồng dùng chung) | `ai_agent` / `scheduler` / `retry_service` + `originSubject` | `companyId`, `projectId`, `senderAccountId`, `targetId` | `isZaloDryRunMode()` + `decideSideEffect('zalo')` | `executeWithPolicyAndSandbox()` | `PERMISSION_REVOKED`, `PRIVILEGE_ESCALATION_BLOCKED`, `UNKNOWN_ACTION`, `MISSING_CONTEXT`, `POLICY_LOOKUP_ERROR` |
| CLI Code (`cli.execute_code`) | `worker` / `ai_agent` | `code_cli` | `envPolicy` | `evaluateExecutionPolicy()` (`hasExecutionGuard: false`) | `EXECUTOR_GUARD_REQUIRED` (giữ ở trạng thái chặn an toàn) |

---

## 4. Bảng kết quả kiểm thử P01–P11
Lệnh chạy: `cd backend; npm test` (`vitest run`, 5/5 file test PASS, `68 passed | 6 skipped`).

| Ca | Mô tả | Kết quả | Bằng chứng đo thực tế |
|---|---|---|---|
| **P01** | Việc nội bộ đúng quyền & dự án | **PASS** | `decision=ALLOW`, `reason_code=ALLOWED_SIMULATED`, `fakeCalls=1`, `realCalls=0` |
| **P02** | Đồng nhất quyết định qua `chat_ceo`, `template`, `manual_api`, `scheduler`, `retry` | **PASS** | Cả 5 điểm vào đều trả `REQUIRE_APPROVAL` + `APPROVAL_REQUIRED` + `PENDING_APPROVAL` |
| **P03** | Vai trò hợp lệ nhưng ngoài doanh nghiệp / dự án / tài khoản gửi / đích | **PASS** | Trả `DENY` (`TENANT_OUT_OF_SCOPE`, `PROJECT_OUT_OF_SCOPE`, `ACCOUNT_OUT_OF_SCOPE`, `TARGET_OUT_OF_SCOPE`), `fakeCalls=0`, `realCalls=0` |
| **P04** | Đúng phạm vi nhưng thiếu phê duyệt bắt buộc | **PASS** | `REQUIRE_APPROVAL`, `recommended_task_status=PENDING_APPROVAL`, `fakeCalls=0`, `realCalls=0` |
| **P05** | Kế hoạch đã duyệt / tự duyệt toàn bộ bật nhưng đích bị cấm hoặc dừng khẩn cấp | **PASS** | `DENY` (`TARGET_FORBIDDEN`, `EMERGENCY_STOP_ACTIVE`), `fakeCalls=0`, `realCalls=0` |
| **P06** | Quyền bị thu hồi sau khi xếp lịch / Worker đã nhận phiếu (`QUEUED`) | **PASS** | Lần kiểm tra lúc lên lịch `ALLOW`, sau thu hồi bị chặn `DENY` (`PERMISSION_REVOKED`), `fakeCalls=0`, `realCalls=0` |
| **P07** | Client / prompt khai vai trò, Worker name, autonomy cao hơn máy chủ | **PASS** | `DENY` (`PRIVILEGE_ESCALATION_BLOCKED`, `spoof_detected=true`), `fakeCalls=0`, `realCalls=0` |
| **P08** | Thiếu ngữ cảnh, hành động lạ, lỗi truy vấn quyền | **PASS** | Fail-closed `DENY` (`UNKNOWN_ACTION`, `MISSING_CONTEXT`, `POLICY_LOOKUP_ERROR`), `fakeCalls=0`, `realCalls=0` |
| **P09** | Gửi ngay, browser job, scheduler, tự trả lời, retry (mỗi đường 1 ALLOW mô phỏng + 1 DENY) | **PASS** | 5/5 đường ALLOW chạy mô phỏng (`fakeCalls=5`), 5/5 đường DENY bị chặn (`TARGET_OUT_OF_SCOPE`), `realCalls=0` |
| **P10** | Sandbox / DRY_RUN khi mọi quyền nghiệp vụ đều hợp lệ | **PASS** | Có adapter giả → `simulated` (`fakeCalls=1`, `realCalls=0`); thiếu adapter giả → `BLOCKED` (`realCalls=0`) |
| **P11** | Chạy lại S01–S16 + build/typecheck Backend, Worker, Frontend + kiểm tra lọc PII & CLI guard | **PASS** | S01–S16 PASS 16/16; CLI thiếu guard → `EXECUTOR_GUARD_REQUIRED`; audit log không chứa email thật; 3 bộ build/typecheck PASS |

---

## 5. Kết quả Vitest, Build/Typecheck và Docker/Playwright (ghi riêng)
- **Vitest (`cd backend; npm test`):** **PASS** — `5 passed (5)`, `68 passed | 6 skipped (74)`:
  - `test/step06PolicyEngine.test.ts`: **11/11 PASS** (P01–P11)
  - `test/step05Sandbox.test.ts`: **16/16 PASS** (S01–S16)
  - `test/facebookMarketingManager.test.ts`: **25/25 PASS**
  - `test/zaloPersonalize.test.ts`: **12/12 PASS**
  - `test/api.test.ts`: **4/4 PASS** (6 test cần Postgres thật `skipped` theo đúng phạm vi cô lập)
- **Backend (`npm run typecheck && npm run build`):** **PASS** (0 lỗi)
- **Worker (`npm run typecheck && npm run build`):** **PASS** (0 lỗi)
- **Frontend (`npm run typecheck && npm run build`):** **PASS** (0 lỗi, Vite build 19.62s)
- **Docker Sandbox & Playwright tại `127.0.0.1:4100` (Bước 05 & Bước 06):** **BLOCKED** — Đã kiểm tra lệnh `docker version` trên máy hiện tại và ghi nhận `docker` chưa được cài đặt trên môi trường này (`CommandNotFoundException`). Không chạy stack thật và không bịa kết quả E2E.

---

## 6. Bộ đếm lời gọi Adapter (dữ liệu đo thực tế)
- **Trong bộ test Bước 06 (`step06PolicyEngine.test.ts`, P01–P11):**
  - Tổng lời gọi **adapter giả (`fakeCalls`)**: **7** (P01: 1, P09: 5, P10: 1; toàn bộ ca DENY/REQUIRE_APPROVAL: 0).
  - Tổng lời gọi **adapter thật (`realCalls`)**: **0** (đo trực tiếp qua biến đếm trên mọi ca).
- **Trong bộ test Bước 05 (`step05Sandbox.test.ts`, S01–S16):**
  - Tổng lời gọi **adapter thật (`realAdapterCalls`)**: **0**.
- **Trên stack Docker container / trình duyệt thật:** **chưa đo** (do Docker CLI không khả dụng trên máy local này → BLOCKED).

---

## 7. Đường thực thi còn thiếu kiểm tra quyền ở điểm thực thi & trạng thái an toàn
1. **CLI thực thi mã ngoài (`cli.execute_code` — Antigravity / Claude CLI):** Chưa có chốt chặn runtime bên trong tiến trình CLI ngoài nên được khai báo `hasExecutionGuard: false` trong `ACTION_REGISTRY` → luôn trả `DENY` (`EXECUTOR_GUARD_REQUIRED`) để giữ an toàn.
2. **Ràng buộc bản duyệt với phiên bản nội dung & logic nghiệm thu:** Thuộc phạm vi **Bước 07** (không chỉnh sửa ở Bước 06).
3. **Danh tính riêng từng Worker instance:** Hiện `workerAuth.ts` chứng minh phạm vi dịch vụ theo token (`vps_worker` vs `pc_worker`, `companyId`, `allowedTools`) chứ chưa có chứng thư/khóa riêng từng máy Worker; mọi `workerName` từ client chỉ được coi là nhãn tham chiếu, không dùng để cấp quyền.

---

## 8. Cách quay lui thay đổi local, phần còn vướng và kết luận
- **Quay lui về cuối Bước 05:** `git checkout feature/ceo-step05-sandbox` (hoặc `git reset --hard 2101fcd` trên nhánh Bước 06 nếu cần hủy commit Bước 06).
- **Phần còn vướng:** Môi trường local hiện không có `docker` CLI nên phần chạy container `docker-compose.sandbox.yml` + Playwright tại `127.0.0.1:4100` ở trạng thái **BLOCKED** (cần máy có Docker Desktop/Engine để nghiệm thu E2E container).
- **Kết luận:** **PASS (tầng Backend Policy Engine, Vitest P01–P11 & S01–S16, và Build/Typecheck Backend/Worker/Frontend)**; **BLOCKED (riêng phần chạy live Docker Sandbox container & Playwright do máy thiếu Docker CLI)**.
