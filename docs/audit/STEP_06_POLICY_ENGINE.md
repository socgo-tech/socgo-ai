# SOCGO AI CEO 2.0 — Báo cáo Kiểm toán Bước 06/48: Kiểm soát quyền thực thi tại Backend (Policy Engine)

## 1. Nhánh, SHA mốc và kế thừa Bước 05
- **Nhánh phát triển:** `feature/ceo-step06-policy-engine` (tách từ `feature/ceo-step05-sandbox`; giữ nguyên trạng thái ở local, chưa push/merge/deploy).
- **SHA mốc Bước 05:** `2101fcde20f801f1a4f6d52793290f4ea90bd84a` (trên nền `main` SHA `fccdee45f3081fdf2a21be8c09c41bfd2a339b45`).
- **Chuỗi commit Bước 06:** `35b4437` → `b0990b2` → `37524f2` → commit sửa 3 điểm còn mở mới nhất.
- **Kế thừa trực tiếp từ Bước 05:** `envPolicy.ts` (Backend & Worker), `executionGuard.ts`, `simulatedAdapters.ts`, `docker-compose.sandbox.yml`, `.env.sandbox.example`, `step05Sandbox.test.ts` (S01–S16), `AppShell.tsx`.

---

## 2. Chi tiết 3 điểm đã đóng kín sau commit `37524f2`

### 2.1. Quyền người giao việc / ủy quyền lịch-chiến dịch, tách kiểm tra tài khoản độc lập & bỏ mặc định `approved`
- **Hàm dựng ngữ cảnh phía máy chủ (`backend/src/policy/policyEngine.ts`):**
  - `buildDirectorSubject(req.user)`: dựng chủ thể từ JWT đã xác thực (`req.user`) tại route thủ công.
  - `buildScheduledDelegationSubject(...)`: dựng chủ thể ủy quyền hẹp từ bản ghi chiến dịch/lịch/bài đăng (`delegationRecordId`, `tool`, `allowedSenderAccountIds`, `allowedTargetIds`, `active`).
  - `isServerApprovalExempt(action, subject, entryPoint)`: chính sách miễn duyệt đặt tập trung tại máy chủ — chỉ miễn cho luồng tự trả lời (`email.auto_reply`, `zalo.auto_reply` ở `entryPoint='auto_reply'`) và gửi tương tác trực tiếp bởi Giám đốc đã xác thực (`manual_api` + `director`). **Không còn mặc định `approvalStatus='approved'` ở bất kỳ adapter nào** (mặc định chặt `'none'`).
- **Truyền ngữ cảnh từ Route/Scheduler tới Adapter & kiểm tra tài khoản độc lập:**
  - **Email:** `emailRouter.ts` truyền `buildDirectorSubject(req.user)`; `emailScheduler.ts` truyền `buildScheduledDelegationSubject` kèm `approvalStatus` từ bản ghi chiến dịch (`camp.status === 'running' && camp.approval_id ? 'approved' : 'none'`). Trong `emailService.ts` (`sendAccountEmail`), kiểm tra độc lập `account.company_id` & trạng thái tài khoản (`ACCOUNT_OUT_OF_SCOPE` / `PERMISSION_REVOKED`) và yêu cầu `policyContext.subject` (thiếu → `ACTOR_UNVERIFIED`).
  - **Zalo:** `zaloRouter.ts` & `zaloRadarService.ts` truyền `buildDirectorSubject(req.user)`; `approvals.ts` truyền delegation từ bản ghi phê duyệt; `zaloScheduler.ts` truyền `buildScheduledDelegationSubject` + `approvalStatus` từ `camp.approval_id` vào `sendMessage`, `sendVideoFile`, `sendFriendRequest`. Trong `zaloPersonalService.ts`, kiểm tra độc lập tài khoản từ `zaloRepo.getAccount(accountId)` và quyền người giao `params.subject`.
  - **Facebook & Video:** `socialRouter.ts` truyền `requester: req.user` vào `executeLockedFacebookPublish`; `facebookPublisher.ts` và `videoPublishers.ts` truyền `buildDirectorSubject` hoặc `buildScheduledDelegationSubject` + kiểm tra độc lập `acc.company_id`, `acc.enabled`, `platform_account_id` và quyền người giao trước `publishToPage`, `publishYouTube`, `publishTikTok`.

### 2.2. Ràng buộc `claim` và `authorize` Browser Worker bằng lượt giao job (`claim_token`) do máy chủ cấp
- **`backend/src/social/browserJobs.ts` & `backend/src/routes/worker.ts`:**
  - `claimBrowserJob(workerName, req.workerScope)` kiểm tra `workerScope.allowedTools.includes('browser')` và `readEmergencyStopState()`, rồi cấp `claim_token` ngẫu nhiên mật mã (`issueBrowserJobLease(job.id, workerScope)`) gắn với `{ jobId, serviceScope, companyId }` và thu hồi khi hoàn tất (`finishBrowserJob` → `revokeBrowserJobLease`).
  - `POST /api/worker/social/browser/jobs/:id/authorize` bắt buộc khớp cả `req.workerScope` (`pc_worker` có `'browser'`) lẫn `claim_token` (so sánh `crypto.timingSafeEqual`). Nếu 2 PC Worker dùng chung phạm vi `pc_worker`, **chỉ Worker giữ đúng `claim_token`** mới qua được cổng; Worker còn lại hoặc thiếu/sai `claim_token` bị chặn ngay (`JOB_LEASE_MISMATCH`).
- **`worker/src/fbBrowserGate.ts` & `worker/src/fbBrowser.ts`:**
  - Tách `executeBrowserJobWithGate()` sang module thuần không side-effect (`fbBrowserGate.ts`) để kiểm thử trực tiếp và giữ `fbBrowser.ts` gọi `main()` chỉ khi chạy trực tiếp. Truyền `c.claim_token` lên `/authorize` trước khi mở `runCli`.

### 2.3. Dừng khẩn cấp 3 trạng thái: chỉ trả `inactive` khi có bản ghi xác nhận `emergency_stop === false`
- **`backend/src/emergency/emergencyService.ts`:** `readEmergencyStopState()` truy vấn trực tiếp `SELECT emergency_stop FROM public.company_settings` (bỏ `COALESCE(..., false)`). Nếu `rows.length === 0` (thiếu bản ghi), `typeof emergency_stop !== 'boolean'`, hoặc lỗi DB → trả **`{ state: 'unverified' }`** và **không cache `inactive`**. Chỉ trả `'inactive'` khi bản ghi tồn tại và `emergency_stop === false`.

---

## 3. Kết quả kiểm thử đúng theo phạm vi đã chạy

### A. Ca gọi trực tiếp hàm Policy (`step06PolicyEngine.test.ts`: P01–P11 — **11/11 PASS**)
- **P01–P10:** Đủ các ca `ALLOW`, `REQUIRE_APPROVAL`, `DENY`, đồng nhất 5 điểm vào, ngoài phạm vi, tự duyệt không ghi đè đích cấm & dừng khẩn cấp, thu hồi quyền sau xếp lịch, chặn khai khống vai trò/autonomy, fail-closed khi lỗi lookup, Sandbox `realCalls = 0`.
- **P11 (checklist gốc):** Chạy lại S01–S16 (`step05Sandbox.test.ts`: **16/16 PASS**) + build/typecheck Backend, Worker, Frontend (**3/3 PASS**) + kiểm tra `cli.execute_code` (`EXECUTOR_GUARD_REQUIRED`) & lọc PII trong audit log.

### B. Ca chạy qua Service / Route / Worker Gate với adapter giả (**10/10 PASS**)
| Ca kiểm thử | Phạm vi thực tế đã chạy | Kết quả & Bằng chứng đo |
|---|---|---|
| **INT-ZALO** | `zaloPersonalService.sendMessage` & `sendFriendRequest` + spy `getSession` | Thiếu subject → `ACTOR_UNVERIFIED`; Director `manual_api` → miễn duyệt & `simulated: true`; chiến dịch thiếu duyệt → `APPROVAL_REQUIRED`; chiến dịch đã duyệt → `simulated: true`; thiếu quyền `zalo` → `TOOL_NOT_ALLOWED`; thiếu tài khoản → `ACCOUNT_OUT_OF_SCOPE`; **`sdkSendMessage=0`, `sdkSendFriendRequest=0`** |
| **INT-ZALO-VIDEO** | `zaloPersonalService.sendVideoFile` + spy `uploadAttachment`/`sendVideo` | Hợp lệ → `simulated: true`; thiếu tài khoản → `ACCOUNT_OUT_OF_SCOPE`; `emergency=unverified` → `EMERGENCY_STATE_UNVERIFIED`; **`sdkUploadAttachment=0`, `sdkSendVideo=0`** |
| **INT-EMAIL** | `sendAccountEmail` | Thiếu subject → `ACTOR_UNVERIFIED`; chiến dịch không truyền `approvalStatus` → `APPROVAL_REQUIRED` (chứng minh đã bỏ mặc định `approved`); thiếu `company_id` → `ACCOUNT_OUT_OF_SCOPE`; Director `manual_send` & `email.auto_reply` → miễn duyệt theo chính sách máy chủ & `<sim_email_*>`; chiến dịch đã duyệt → `<sim_email_*>`; **0 lời gọi SMTP** |
| **INT-EMERGENCY-TRI-STATE** | `readEmergencyStopState()` thật + spy `pgClient.getPool()` | Đủ 4 ca: thiếu bản ghi (`rows: []`) → `'unverified'`; `emergency_stop=true` → `'active'`; `emergency_stop=false` → `'inactive'`; lỗi DB → `'unverified'` |
| **INT-EMERGENCY-UNVERIFIED** | `sendAccountEmail`, `zaloPersonalService.sendMessage`, `publishToPage` khi `readEmergencyStopState()` = `'unverified'` | Cả 3 ném `EMERGENCY_STATE_UNVERIFIED`; **0 lời gọi SMTP, Zalo SDK, Meta API** |
| **INT-FACEBOOK** | `publishToPage` + spy `FacebookGraphClient` | Thiếu subject → `ACTOR_UNVERIFIED`; thiếu quyền `facebook` → `TOOL_NOT_ALLOWED`; bài nháp → `APPROVAL_REQUIRED`; bài đã duyệt ở Sandbox → `sim_fb_post_*` (`permalink_url=''`); **`publishText=0`** |
| **INT-BROWSER** | Luồng `claim` → thu hồi quyền → pre-post gate | `DENY` (`PERMISSION_REVOKED`), **`browserPostCalls=0`** |
| **INT-BROWSER-ENDPOINT** | Supertest `POST /api/worker/social/browser/jobs/:id/authorize` với **2 PC Worker cùng phạm vi `pc_worker`** + `vps_worker` + DB fixture | Unclaimed `queued` → `PERMISSION_REVOKED`; PC Worker B sai `claim_token` → **`JOB_LEASE_MISMATCH`**; chỉ PC Worker A giữ đúng `claim_token` qua được kiểm tra lease (Sandbox giữ `allowed: false` / `ALLOWED_SIMULATED`); `vps_worker` → `TOOL_NOT_ALLOWED`; tài khoản thu hồi → `PERMISSION_REVOKED`; `emergency=unverified` → `EMERGENCY_STATE_UNVERIFIED` |
| **INT-BROWSER-GATE-DIRECT** | Gọi trực tiếp **`executeBrowserJobWithGate()`** (`worker/src/fbBrowserGate.ts`) với adapter giả | Ca hợp lệ → **`runBrowserCli = 1`**; ca bị từ chối (`JOB_LEASE_MISMATCH`) → **`runBrowserCli = 0`**; ca lỗi mạng (`ECONNREFUSED`) → **`runBrowserCli = 0`** (fail-closed) |
| **INT-ROUTES** | Supertest `GET /api/policy/status`, `GET /api/policy/audit-logs`, `POST /api/worker/social/browser/jobs/:id/authorize` | Kiểm tra `401` khi thiếu token và single-tenant `companyId` binding trên `req.user` (lọc bỏ log của `comp_other_tenant_999`) |

### C. Build/Typecheck, Vitest, 6 ca DB bỏ qua & Docker/Playwright
- **Backend (`npm run typecheck && npm run build`):** **PASS** (0 lỗi).
- **Worker (`npm run typecheck && npm run build`):** **PASS** (0 lỗi).
- **Frontend (`npm run typecheck && npm run build`):** **PASS** (0 lỗi, Vite build 14.52s).
- **Vitest (`cd backend; npm test`):** **PASS** — `5 passed (5)`, **`78 passed | 6 skipped (84)`** (`step06PolicyEngine.test.ts`: **21/21**, `step05Sandbox.test.ts`: **16/16**, `facebookMarketingManager.test.ts`: **25/25**, `zaloPersonalize.test.ts`: **12/12**, `api.test.ts`: **4/4** + **6 ca DB bỏ qua** do không nối Postgres thật).
- **Docker Sandbox & Playwright tại `127.0.0.1:4100`:** **BLOCKED (chưa chạy)** — máy local không cài Docker CLI (`CommandNotFoundException`). Số lần gọi adapter trên container thật: **chưa đo**.

---

## 4. Hướng dẫn quay lui an toàn (bảo toàn `frontend/src/v2.css` đang sửa) & Kết luận
- **Quay lui an toàn các commit Bước 06 (không dùng lệnh phá hủy working tree):**
  - Hoàn tác từng commit mới nhất mà giữ nguyên mọi thay đổi chưa commit (`frontend/src/v2.css`): `git revert --no-commit <SHA>` hoặc tạo nhánh mới từ mốc Bước 05 sau khi sao lưu file làm việc. **Không chạy `git reset --hard`** để tránh làm mất chỉnh sửa đang có trong `frontend/src/v2.css`.
- **Phạm vi Bước 07:** Ràng buộc bản duyệt với phiên bản nội dung & logic nghiệm thu giữ nguyên cho Bước 07.
- **Kết luận:** **PASS** (Backend Policy Engine, quyền người giao/ủy quyền qua route & scheduler, bỏ mặc định `approved`, ràng buộc `claim_token` cho Browser Worker, dừng khẩn cấp 3 trạng thái chặn cả khi thiếu bản ghi, Vitest **78/78** ca chạy thực tế & build/typecheck 3 khối); **BLOCKED** (riêng phần Docker Sandbox & Playwright E2E do máy thiếu Docker CLI).
