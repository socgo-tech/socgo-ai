# SOCGO AI CEO 2.0 — Báo cáo Kiểm toán Bước 07/48: Phê duyệt đúng phiên bản & Nghiệm thu có bằng chứng

## 1. Nhánh, SHA mốc và kế thừa Bước 05–06
- **Nhánh phát triển:** `feature/ceo-step07-approval-and-verification` (tách trực tiếp từ `feature/ceo-step06-policy-engine`, giữ nguyên ở local, chưa push/merge/deploy).
- **SHA mốc đầu vào (Bước 06):** `482ff11618b9d77338e85a72218e9b8e0b8edb7c` (trên nền Bước 05 `2101fcde20f801f1a4f6d52793290f4ea90bd84a` và `main` `fccdee45f3081fdf2a21be8c09c41bfd2a339b45`).
- **Bảo toàn ngoài phạm vi:** Giữ nguyên `frontend/src/v2.css` và `PROMPT_CHAY_VA_PUSH.md` (không đưa vào commit hay diff).
- **Kế thừa từ Bước 05–06:** `envPolicy.ts`, `executionGuard.ts`, `policyEngine.ts`, `emergencyService.ts` (3 trạng thái fail-closed), `claim_token` lease của Browser Worker, và các miễn duyệt xác định phía máy chủ (`isServerApprovalExempt`).

---

## 2. Kiến trúc triển khai Bước 07/48

### 2.1. Ràng buộc phê duyệt với đúng phiên bản thực thi (`backend/src/policy/approvalBinding.ts`)
- **Ảnh chụp phiên bản chuẩn (`ApprovalExecutionSnapshot`, schema `2026.07.1`):**
  - Ghi cố định: `action`, `channel`, `sender_account_id`, `target_ids` (đã sắp xếp), `content_text`, `media_refs` (đã sắp xếp), `scheduled_at`, và băm SHA-256 chuẩn (`computeExecutionSnapshotDigest()` → `snap_<hex>`).
- **Hiển thị đủ nội dung trên màn hình duyệt (`backend/src/routes/approvals.ts`):**
  - `POST /api/approvals` nhận `execution_snapshot`, chặn ngay nếu phát hiện chỉ dẫn làm việc nội bộ (`INTERNAL_INSTRUCTIONS_LEAKED`), tự định dạng đầy đủ hành động/kênh/tài khoản gửi/đích/lịch/tệp/toàn bộ nội dung/mã phiên bản duyệt (`formatApprovalExecutionPreview`) vào nội dung phê duyệt, và đồng bộ trạng thái vào `approvalSnapshotStore` trong `decideApproval()`.
- **Đối chiếu ngay trước khi gọi adapter (`verifyExecutionApprovalBinding` + `policyEngine.ts`):**
  - Nối vào `emailService.ts`, `zaloPersonalService.ts` (`sendMessage`, `sendVideoFile`, `sendFriendRequest`), `facebookPublisher.ts`, `videoPublishers.ts` (`publishYouTube`, `publishTikTok`), và `browserJobs.ts` (`claimBrowserJob`, `authorizeBrowserJob`).
  - Thay đổi bất kỳ trường nào (caption/nội dung, tệp/ảnh, tài khoản gửi, đích, lịch) sau khi duyệt → trả `REQUIRE_APPROVAL` (`APPROVAL_VERSION_MISMATCH` kèm danh sách `changed_fields`), **0 lần gọi adapter** (kể cả khi bật tự duyệt toàn bộ).
  - Bản duyệt kế hoạch (`kind: 'plan'`) → `PLAN_APPROVAL_NOT_EXECUTION_APPROVAL`; bản ghi cũ thiếu snapshot (`kind: 'legacy'`) hoặc không có bản ghi → `APPROVAL_SNAPSHOT_MISSING`. Không suy ra đã duyệt chỉ từ `approval_id` tồn tại hay trạng thái `scheduled`/`publishing`.
- **Chặn lộ chỉ dẫn làm việc nội bộ (`detectInternalInstructionsInContent`):**
  - Kiểm tra cả trước khi trình duyệt (`POST /api/approvals`), trước khi xuất bản (`publishToPage`, `enforceVideoPublishPolicy`, `authorizeBrowserJob`), và trước khi lưu Kho tài sản (`assetRepo.saveFromApprovedTask`).

### 2.2. Chỉ nhận kết quả từ đúng lượt Browser Worker (`browserJobs.ts`, `worker.ts`, `fbBrowser.ts`)
- `claimBrowserJob` gắn thêm `claimedDigest` (băm đúng `text`, `media`, `account.id`, `target_url` giao cho Worker) vào `BrowserJobLease` và trả kèm `claim_token` + `payload_digest`.
- `authorizeBrowserJob` đối chiếu lại dữ liệu bài hiện hành với `claimedDigest` & `payload_digest`; nếu đã thay đổi sau khi claim → `APPROVAL_VERSION_MISMATCH` và đánh dấu `lease.denied = true`.
- `POST /api/worker/social/browser/jobs/:id/result` (`finishBrowserJob`) bắt buộc xác thực `req.workerScope` (`pc_worker` có `'browser'`) + `claim_token`:
  - Worker khác hoặc `claim_token` sai → `403 JOB_LEASE_MISMATCH` (giữ nguyên trạng thái job & phiếu, không thu hồi lease của Worker thật).
  - Job đã kết thúc (`done`/`failed`/`pending_review`) → `409 JOB_RESULT_REJECTED`, giữ nguyên.
  - Job đã bị từ chối quyền (`lease.denied === true`) mà báo `ok: true` → `403 JOB_RESULT_REJECTED` (không được ghi thành đăng thành công; vẫn cho ghi nhận lỗi khi `ok: false`).
  - Mất lease sau khi server khởi động lại (job ở DB đang `running` nhưng lease trong bộ nhớ không còn) → `409 RECONCILIATION_REQUIRED`, chuyển `pending_review` chờ đối soát, **không ghi `done`**.
  - Tuyệt đối **không ghi `claim_token` vào log**.

### 2.3. Nghiệm thu bằng kết quả thật (`backend/src/policy/taskVerification.ts`, `worker.ts`, `tasks.ts`, `assetRepo.ts`, `worker/src/index.ts`)
- **Bỏ hoàn toàn mặc định ĐẠT:**
  - `worker/src/index.ts`: Reviewer thiếu boolean `pass` hoặc JSON lỗi → `pass = false` (không fallback `revRes.ok`); AI CEO thiếu quyết định hoặc JSON lỗi → không tự `'approve'`.
  - `backend/src/routes/worker.ts` (`/ceo-review/submit`): dùng `resolveCeoTaskDecision()` — thiếu quyết định (`CEO_VERDICT_MISSING`) hoặc yêu cầu làm lại khi đã hết lượt (`CEO_REWORK_LIMIT_EXCEEDED`) → chuyển `BLOCKED` + tạo phê duyệt vàng cho Giám đốc, **KHÔNG `COMPLETED`** và **KHÔNG lưu Kho tài sản**.
- **Kiểm tra bằng chứng đầu ra (`verifyTaskCompletionEvidence`):**
  - Phiếu yêu cầu video/MP4 mà chỉ có prompt text (thiếu tệp `.mp4/.mov/.webm/.mkv`) → `MISSING_VIDEO_MP4_EVIDENCE` (`REWORK`).
  - Phiếu yêu cầu đăng thật mà kênh mới ở trạng thái `scheduled` → `SCHEDULE_NOT_PUBLISHED`; hoặc `unknown_result` / thiếu xác minh kênh → `PUBLISH_UNVERIFIED_RECONCILIATION` (giữ `BLOCKED` chờ đối soát, không tự đăng lại).
  - Nội dung đăng lẫn chỉ dẫn nội bộ → `INTERNAL_INSTRUCTIONS_LEAKED`.
  - Áp dụng tại `/worker/tasks/:id/review`, `/worker/ceo-review/submit`, `/tasks/:id/review`, và `assetRepo.saveFromApprovedTask()`.

---

## 3. Danh sách file tạo mới và chỉnh sửa (từ SHA Bước 06 `482ff11`)
- **Tạo mới (4 file):**
  - `backend/src/policy/approvalBinding.ts`
  - `backend/src/policy/taskVerification.ts`
  - `backend/test/step07ApprovalAndVerification.test.ts`
  - `docs/audit/STEP_07_APPROVAL_AND_VERIFICATION.md`
- **Chỉnh sửa (10 file):**
  - `backend/src/policy/policyEngine.ts`
  - `backend/src/routes/approvals.ts`
  - `backend/src/email/emailService.ts`
  - `backend/src/zalo/zaloPersonalService.ts`
  - `backend/src/social/facebookPublisher.ts`
  - `backend/src/social/videoPublishers.ts`
  - `backend/src/social/browserJobs.ts`
  - `backend/src/routes/worker.ts`
  - `backend/src/routes/tasks.ts`
  - `backend/src/assets/assetRepo.ts`
  - `worker/src/fbBrowser.ts`
  - `worker/src/index.ts`

---

## 4. Kết quả kiểm thử, hồi quy Bước 05–06 & Build/Typecheck

### A. Bộ test Bước 07 (`backend/test/step07ApprovalAndVerification.test.ts` — **7/7 PASS**)
| Ca | Nội dung kiểm chứng | Kết quả | Bằng chứng đo |
|---|---|---|---|
| **V01** | Luồng hợp lệ duyệt đúng phiên bản qua Facebook, Email, Zalo + preview đủ nội dung | **PASS** | Adapter giả chạy đúng nội dung & đích; `fbSpyClient.publishText=0`, `zaloSdkSend=0`, 0 SMTP thật |
| **V02** | Đổi caption, ảnh/tệp, tài khoản gửi, đích, lịch sau duyệt (kể cả khi bật `fullAutoApproveEnabled`) | **PASS** | Cả 5 biến đổi trả `REQUIRE_APPROVAL` (`APPROVAL_VERSION_MISMATCH`), `fakeCalls=0`, `realCalls=0` |
| **V03** | Bản duyệt kế hoạch (`plan`) & bản ghi cũ thiếu snapshot (`legacy`) | **PASS** | `PLAN_APPROVAL_NOT_EXECUTION_APPROVAL`, `APPROVAL_SNAPSHOT_MISSING`, 0 gọi adapter |
| **V04** | Caption lẫn chỉ dẫn nội bộ tại `POST /api/approvals`, `publishToPage`, `assetRepo.saveFromApprovedTask` | **PASS** | HTTP `400 INTERNAL_INSTRUCTIONS_LEAKED`; `publishText=0`; `savedAssets=[]` |
| **V05** | Browser Worker `/authorize` & `/result` (Supertest): đổi dữ liệu sau claim, Worker khác/sai token, báo `ok:true` sau khi bị chặn, báo lại sau khi xong, mất lease sau restart, Worker đúng lượt | **PASS** | Đổi nội dung → `APPROVAL_VERSION_MISMATCH`; Worker khác → `403 JOB_LEASE_MISMATCH` (`dbMutations=0`); báo `ok:true` sau chặn → `403 JOB_RESULT_REJECTED`; sau khi xong → `409 JOB_RESULT_REJECTED`; mất lease sau restart → `409 RECONCILIATION_REQUIRED` (`pending_review`); đúng lượt → `200` (`done`) |
| **V06** | Nghiệm thu thật: Reviewer thiếu kết luận, AI CEO hết lượt sửa, thiếu MP4, hẹn lịch/chưa xác minh đăng + Supertest `POST /api/worker/ceo-review/submit` | **PASS** | `REVIEWER_VERDICT_INVALID`, `CEO_VERDICT_MISSING`, `CEO_REWORK_LIMIT_EXCEEDED` → `BLOCKED`; thiếu MP4 → `MISSING_VIDEO_MP4_EVIDENCE` (`REWORK`); lịch/chưa xác minh → `SCHEDULE_NOT_PUBLISHED` / `PUBLISH_UNVERIFIED_RECONCILIATION`; `approvedCount=0`, `saveFromApprovedTask=0` |
| **V07** | Sandbox & Dừng khẩn cấp dù bản duyệt khớp 100% phiên bản | **PASS** | Emergency active → `DENY` (`EMERGENCY_STOP_ACTIVE`); Sandbox → `simulated` (`fakeCalls=1`, `realCalls=0`) |

### B. Hồi quy Bước 05–06 & toàn bộ Vitest (`cd backend; npm test`)
- **Tổng kết Vitest:** **PASS** — `6 passed (6)`, **`85 passed | 6 skipped (91)`**:
  - `test/step07ApprovalAndVerification.test.ts`: **7/7 PASS**
  - `test/step06PolicyEngine.test.ts`: **21/21 PASS** (P01–P11 + 10 ca `INT-*`)
  - `test/step05Sandbox.test.ts`: **16/16 PASS** (S01–S16)
  - `test/facebookMarketingManager.test.ts`: **25/25 PASS**
  - `test/zaloPersonalize.test.ts`: **12/12 PASS**
  - `test/api.test.ts`: **4/4 PASS** + **6 ca DB bỏ qua (`skipped`)** do chạy local cô lập không nối Postgres thật.

### C. Build & Typecheck + Docker/Playwright
- **Backend (`npm run typecheck && npm run build`):** **PASS** (0 lỗi).
- **Worker (`npm run typecheck && npm run build`):** **PASS** (0 lỗi).
- **Frontend (`npm run typecheck && npm run build`):** **PASS** (0 lỗi, Vite build 11.56s).
- **Docker Sandbox & Playwright (`127.0.0.1:4100`):** **BLOCKED (chưa chạy)** — máy local hiện không cài Docker CLI (`CommandNotFoundException`). Số lần gọi adapter trên container thật: **chưa đo**.

---

## 5. Khắc phục Independent Code Review — Bước 07.1/48 (F01–F07)

Sau review độc lập trên commit Bước 07 đầu tiên (`47e5cf36f96813a363d95928c339d8951127c32a`), toàn bộ 7 phát hiện **F01–F07** đã được khắc phục theo quy trình TDD (viết bộ kiểm thử hồi quy `T01–T18` thất bại trước: **16 failed / 2 passed**, sửa triệt để mã nguồn, bổ sung thêm `T19–T20`, chạy lại đạt **20/20 PASS** và toàn bộ bộ test **105/105 PASS**):

### 5.1. Tóm tắt khắc phục F01–F07
- **F01 (P0 — Bắt buộc Version-Bound Approval trên mọi hành động gửi/đăng ra ngoài):**
  - Xóa hoàn toàn cơ chế opt-in (`enforceVersionBinding`) tại `policyEngine.ts`, `emailService.ts`, `zaloPersonalService.ts`, `facebookPublisher.ts`, `videoPublishers.ts`, `browserJobs.ts`.
  - Mọi hành động `isExternal` cần duyệt thiếu `currentSnapshot` hoặc thiếu bản ghi duyệt thực thi hợp lệ đều trả `REQUIRE_APPROVAL` (`APPROVAL_SNAPSHOT_MISSING`); `requiresApproval: false` không thể nới lỏng chính sách cho hành động đỏ; `fullAutoApproveEnabled` không thể vượt qua thiếu snapshot/sai phiên bản/Dừng khẩn cấp; bỏ suy luận đã duyệt từ trạng thái `scheduled`/`publishing`/`approved`/`running` trên Facebook, Video, Email, Zalo, Browser.
  - Giữ nguyên ngoại lệ miễn duyệt xác định phía máy chủ của B06 (`isServerApprovalExempt`), đồng thời chạy kiểm tra rò rỉ chỉ dẫn nội bộ (`detectInternalInstructionsInSnapshot`) trên **tất cả** adapter kể cả luồng miễn duyệt.
  - Nối đầy đủ tạo & lưu `execution_snapshot` ở `POST /api/approvals`, `emailRouter.ts`, `socialRouter.ts`, `zaloRouter.ts` (`POST /campaigns`, `PATCH /campaigns/:id` duyệt lại kèm diff, `POST /inbox/:id/reply`).
- **F02 (P0 — Máy trạng thái Lease của Browser Worker & Atomic Consume):**
  - `browserJobs.ts` chuyển sang máy trạng thái rõ ràng `CLAIMED -> AUTHORIZED -> CONSUMED` (cùng `DENIED` / `EXPIRED` kèm TTL).
  - Sau `claim`, Worker **không được** báo `ok: true` (`403 JOB_RESULT_REJECTED`, 0 DB mutations). Chỉ `/authorize` thành công với `execution_mode === 'real'` mới chuyển lease sang `AUTHORIZED` và khóa `authorizedDigest`.
  - `payload_digest` là **bắt buộc** ở cả `/authorize` (`MISSING_CONTEXT` nếu thiếu) và `/result` (`APPROVAL_VERSION_MISMATCH` nếu thiếu/sai).
  - Worker (`worker/src/fbBrowserGate.ts` `computeWorkerBrowserPayloadDigest` + `worker/src/fbBrowser.ts`) tự tính SHA-256 trực tiếp từ nội dung văn bản và **tệp thực tế đã tải xuống trên đĩa** (khớp bit-for-bit với Backend và phát hiện ngay nếu file đổi 1 byte).
  - Chuyển `lease.state = 'CONSUMED'` đồng bộ trước khi `await` + SQL `WHERE id=$1 AND status='running' RETURNING *` bảo đảm 2 lệnh `/result` đồng thời chỉ tối đa 1 lệnh thành công (`200` + `409`).
  - Tình huống nghi ngờ side-effect sau `AUTHORIZED` (timeout / `need_login` sau khi mở trình duyệt) chuyển `pending_review` chờ đối soát, không tự requeue; đã sửa test `V05` mục 7 kiểm chứng đúng máy trạng thái mới.
- **F03 (P0 — Nghiệm thu đăng bài thật dựa trên bằng chứng máy chủ):**
  - `taskVerification.ts` tuyệt đối không trả `passed=true` khi `channelEvidence` rỗng/`null` trên phiếu yêu cầu đăng thật (chặn AI tự báo `"Đã đăng thành công"`).
  - Chặn mã giả lập (`sim_*` → `SIMULATED_NOT_REAL_PUBLISH`), kiểm tra **tất cả** đích/bài đăng liên kết (`loadServerTaskChannelEvidences` dùng `.filter()`, không dùng `.find()` đầu tiên), xác minh theo từng kênh (Facebook bắt buộc `published` + `external_id` thật + Facebook `permalink_url` + `visibility_verified=true`; YouTube/TikTok bắt buộc `published` + `external_id` thật + URL hợp lệ; Browser bắt buộc `done` + `result_url`/`screenshot_url`).
  - Lỗi truy vấn DB bằng chứng → `EVIDENCE_LOOKUP_ERROR` (`BLOCKED`, chờ đối soát, không tự đăng lại). Phân biệt rõ `draft_only`, `schedule_only`, `publish_real`.
  - Dùng chung cùng một `loadServerTaskChannelEvidences` + `verifyTaskCompletionEvidence` tại `/worker/tasks/:id/review`, `/worker/ceo-review/submit`, `/tasks/:id/review`, và `assetRepo.saveFromApprovedTask`.
- **F04 (P0 — Kiểm tra nhị phân tệp Video/MP4 thật & Toàn vẹn kết luận Reviewer/AI CEO):**
  - `inspectRealVideoFile()` kiểm tra tệp tồn tại thực tế bên trong `config.uploadsDir`, chặn URL giả, chặn leo thư mục (`..`), kiểm tra `size > 0`, và đọc header magic bytes nhị phân (ISO BMFF `ftyp` cho MP4; EBML cho WebM/MKV chỉ khi không yêu cầu đích danh MP4) → chặn tệp không tồn tại, 0 byte, tệp `.txt` đổi đuôi `.mp4`, hoặc container không phải MP4 khi phiếu yêu cầu MP4.
  - `resolveReviewerVerdict` & `resolveCeoTaskDecision` (và `worker/src/index.ts`) chặn nghiệm thu đạt khi lượt chạy CLI/API lỗi (`runOk=false`), quá thời gian (`timedOut=true`), hoặc sai mã băm phiên bản đầu ra (`OUTPUT_VERSION_MISMATCH`).
- **F05 (P1 — Snapshot có cấu trúc đầy đủ, bất biến):**
  - Nâng cấp schema lên `2026.07.2`: Email tách riêng `email_subject`, `email_text`, `email_html` (bỏ `text || html`); Social/Video tách riêng `title`, `caption`, `hashtags`, `publish_options`; `media_items` giữ nguyên thứ tự và tính SHA-256 nội dung tệp trên đĩa (đổi thứ tự ảnh hoặc ghi đè byte tệp cùng đường dẫn đều đổi digest).
- **F06 (P1 — Lưu trữ chính trên PostgreSQL & Danh tính người duyệt thực tế):**
  - Tạo migration `backend/db/067_approval_execution_snapshots.sql` (bảng `public.approval_execution_snapshots` + chỉ mục + bổ sung cột lease trên `social_browser_jobs`).
  - `persistApprovalSnapshotInDb()` dùng transaction tường minh `BEGIN/COMMIT/ROLLBACK`, không nuốt lỗi ghi DB; `resolveStoredApprovalRecord()` đọc từ PostgreSQL làm nguồn chính khi có `DATABASE_URL`; `approve()` yêu cầu danh tính người duyệt thực tế (`actor.id`, `actor.name`, bỏ hardcode `'director'`).
- **F07 (P1 — Màn hình xem trước Phê duyệt đầy đủ, không cắt bớt):**
  - `formatApprovalExecutionPreview()` hiển thị đủ 100% danh sách đích nhận (bỏ cắt 5 đích), đầy đủ plain text + HTML Email, danh sách media theo thứ tự kèm SHA-256, phiên bản, digest và diff trường thay đổi.
  - `GET /api/approvals` trả kèm `execution_snapshot`; `frontend/src/types/index.ts` và `frontend/src/pages/ApprovalsPage.tsx` (không đụng `frontend/src/v2.css`) hiển thị trực quan đầy đủ danh sách người nhận (có lọc & mở rộng đủ 100%), tiêu đề/plain text/HTML Email, media có thứ tự + SHA-256, phiên bản/digest và diff khi duyệt lại.

### 5.2. Kết quả kiểm thử Bước 07.1/48
- **TDD trước khi sửa (`test/step07_1ReviewFixes.test.ts`):** `16 failed | 2 passed (18)` (tái hiện đầy đủ lỗi F01–F07).
- **Sau khi sửa — Toàn bộ Vitest (`cd backend; npm test`):** **7/7 file PASS — `105 passed | 6 skipped (111)`, 0 failed**:
  - `test/step07_1ReviewFixes.test.ts`: **20/20 PASS** (`T01–T20`)
  - `test/step07ApprovalAndVerification.test.ts`: **7/7 PASS** (`V01–V07`, đã sửa `V05` mục 7 theo F02)
  - `test/step06PolicyEngine.test.ts`: **21/21 PASS** (`P01–P11` + `INT-*`)
  - `test/step05Sandbox.test.ts`: **16/16 PASS** (`S01–S16`)
  - `test/facebookMarketingManager.test.ts`: **25/25 PASS**
  - `test/zaloPersonalize.test.ts`: **12/12 PASS**
  - `test/api.test.ts`: **4/4 PASS** + **6 skipped** (test PostgreSQL thật bỏ qua do môi trường local cô lập không đặt `DATABASE_URL`).
- **Build & Typecheck:** Backend **PASS**, Worker **PASS**, Frontend **PASS** (0 lỗi).
- **PostgreSQL thực tế / Docker Sandbox / Playwright E2E:** **CHƯA CHẠY / BLOCKED** (máy local không có Docker CLI và không nối PostgreSQL trực tiếp trong môi trường cô lập; migration `067_approval_execution_snapshots.sql` đã kiểm tra cú pháp SQL và kiểm thử mock transaction `BEGIN/ROLLBACK` trong `T20`, cần chạy thực tế khi có PostgreSQL/Docker).

---

## 6. Khắc phục Independent Code Review vòng 2 — Bước 07.2/48 (R01–R06)

Sau review độc lập trên commit Bước 07.1 (`a03be6c74ba6effb409d7aa7472ad981e5b733bf`), toàn bộ 6 hạng mục **R01–R06** đã được xử lý triệt để bằng tích hợp thực tế end-to-end (**IT-01..IT-08**), bao gồm **PostgreSQL thật cô lập trên đĩa (`@electric-sql/pglite` — PostgreSQL 19.0 WASM)** và **`ffprobe` thật (`ffprobe-static` 4.0.2)**, không nới lỏng Policy Engine và không bỏ qua bước xác minh nào:

### 6.1. Tóm tắt khắc phục R01–R06
- **R01 — Hoàn thiện luồng phê duyệt đến thực thi bằng Shared Canonical Builders (`executionSnapshotBuilders.ts`):**
  - Tạo module dùng chung `backend/src/policy/executionSnapshotBuilders.ts` giữa Router, Scheduler, Adapter và Browser (schema `2026.07.3`), hỗ trợ snapshot cha (`ApprovalExecutionSnapshot`) kèm tập `child_payloads` định danh tường minh (`child_id` + `digest` tính bằng đúng `computeExecutionSnapshotDigest`) và `allowed_sender_account_ids`.
  - **Email:** `buildEmailCampaignApprovalSnapshot` phủ đủ **mọi** tài khoản gửi, **mọi** người nhận và **mọi** bước (`step_order`) cùng token theo dõi xác định (`deterministicEmailTrackingToken` bằng HMAC-SHA256) dùng chung giữa `emailRouter.ts` và `emailScheduler.ts`; sửa lỗi `campaign.approval_id` không trả về trong HTTP 201.
  - **Zalo:** `buildZaloCampaignApprovalSnapshot` phủ đủ **mọi** tài khoản, **mọi** đích (cá nhân/nhóm/kết bạn), biến thể A/B, tin tách phần (`splitZaloMessageParts`), đính kèm ảnh/video/tệp; chuẩn hóa đường dẫn media về dạng `/uploads/...` dùng `fs.realpathSync` để Router và Scheduler/Adapter khớp 100% SHA-256 trên cả Windows và Linux; sửa lỗi `campaign.approval_id` không trả về trong HTTP 201.
  - **Social đa kênh & Browser:** `buildSocialBatchApprovalSnapshot`, `buildFacebookPostExecutionSnapshot`, `buildVideoPostExecutionSnapshot`, `buildBrowserJobExecutionSnapshot` phủ đồng thời **tất cả** `platforms` (`facebook`, `youtube`, `tiktok`) và **tất cả** `target_ids` Browser trên 1 lượt phê duyệt lô duy nhất; đồng bộ `postId` (`entity_type: 'social_post'`, `entity_id: post.id`) giữa `browserJobs.ts` và `worker/src/fbBrowserGate.ts` / `worker/src/fbBrowser.ts`.
  - Hợp lệ chạy sạch 100% ở chế độ mô phỏng Sandbox mà không hỏi duyệt lại oan; sửa bất kỳ nội dung/tài khoản/đích/bước/tệp nào lập tức chặn (`APPROVAL_VERSION_MISMATCH`, 0 gọi adapter).
- **R02 — Đồng nhất PostgreSQL (UUID, Transaction nguyên tử, Bất biến, Cấm fallback RAM, Danh tính người duyệt thật):**
  - Sửa `ANY($1::text[])` → `ANY($1::uuid[])` và `$1::uuid` trên cột UUID `approval_id` trong `approvalBinding.ts`; nối `LEFT JOIN public.approvals` xác minh trạng thái đồng bộ.
  - Cập nhật `backend/db/067_approval_execution_snapshots.sql`: thêm trạng thái `'revoked'` + cột `revoked_by_id`, `revoked_by_name`, `revoked_at`, `tasks.output_mode`, `social_browser_jobs.lease_expires_at`.
  - `decideApprovalAndSnapshotInDb` và `revokeApprovalAndSnapshotInDb` chạy trong **1 transaction PostgreSQL duy nhất (`BEGIN ... COMMIT / ROLLBACK`)** cập nhật đồng thời `approvals` và `approval_execution_snapshots`.
  - Snapshot đã duyệt (`status = 'approved'`) là **bất biến** (`SELECT ... FOR UPDATE` trong transaction; ghi đè digest khác trả lỗi `IMMUTABLE_APPROVED_SNAPSHOT`, buộc tạo phiên bản duyệt mới).
  - Bỏ hoàn toàn actor mặc định `'director_verified'` trong `routes/approvals.ts` (bắt buộc actor đã xác thực `{ id, name }`); bổ sung endpoint `POST /api/approvals/:id/revoke`.
  - Khi `DATABASE_URL` được cấu hình: **tuyệt đối không fallback RAM cache** khi thu hồi duyệt, DB lỗi, hoặc mất kết nối (`APPROVAL_DB_UNVERIFIED` / `APPROVAL_REVOKED`, 0 gọi adapter).
- **R03 — Nghiệm thu xuất bản có bằng chứng có cấu trúc (`taskVerification.ts`, `taskEvidenceLoader.ts`):**
  - Bổ sung trường có cấu trúc `tasks.output_mode: 'draft_only' | 'schedule_only' | 'publish_real'` (`backend/src/types.ts` + migration 067) và `resolveTaskOutputMode()` (khắc phục lỗi `"Đăng bài Facebook"` PASS sai khi chỉ dựa regex).
  - Đối chiếu **đủ toàn bộ** đích bắt buộc (`expectedTargets` & `expectedTargetCount`), khớp `task_id`, `post_id`, `run_id`, `channel`, `account_id`, `target_id` và `content_digest` (không chỉ kiểm tra các bản ghi có trong DB).
  - Ảnh chụp màn hình bằng chứng Browser (`inspectRealScreenshotFile`) bắt buộc tồn tại thực tế trong `uploadsDir` (qua `fs.realpathSync`), `size > 0`, đúng magic bytes nhị phân PNG/JPEG/WebP — từ chối đường dẫn rỗng/giả/tệp text đổi đuôi.
  - Gắn kết luận Reviewer/AI CEO với mã băm phiên bản đầu ra (`computeTaskOutputHash`); dùng chung đúng 1 bộ `loadServerTaskChannelEvidences` + `verifyTaskCompletionEvidence` ở `routes/worker.ts`, `routes/tasks.ts` và `assets/assetRepo.ts`; chưa xác minh → `BLOCKED` / `pending_review`, không tự đăng lại.
- **R04 — Xác minh video phát được bằng `ffprobe` thật (`taskVerification.ts`, `ffprobe-static`, `backend/Dockerfile`):**
  - Tích hợp `ffprobe-static` (v4.0.2) chạy thực tế lệnh `ffprobe -v error -count_frames -show_format -show_streams -of json` (kèm cài Alpine `ffmpeg` trong `backend/Dockerfile`).
  - Xác nhận: `codec_type === 'video'`, `width > 0`, `height > 0`, `duration > 0`, `nb_read_frames > 0`, container hợp lệ (MP4 khi phiếu yêu cầu MP4), **0 lỗi decode stderr**.
  - Chặn tệp 32-byte header-only `ftyp/mp42` (`moov atom not found`), tệp cắt cụt/hỏng, 0 byte, text đổi đuôi `.mp4`, URL giả, và symlink trỏ ra ngoài `uploadsDir` (`fs.realpathSync`).
  - Khi thiếu binary `ffprobe` → fail-closed `BLOCKED` (`VIDEO_VERIFIER_UNAVAILABLE`), **tuyệt đối không PASS**.
  - Bổ sung fixture video MP4 H.264 phát được thật 1.054 byte (`backend/test/fixtures/valid-sample.mp4`, kiểm chứng 0 lỗi decode qua `ffprobe`).
- **R05 — Immutable File Snapshots & Khóa tái sử dụng Approval chéo thực thể:**
  - Xóa hoàn toàn fallback `ref_hash` khi không đọc được tệp trên đĩa → chặn ngay với `MEDIA_FILE_UNVERIFIABLE` (0 gọi adapter).
  - Chuẩn hóa mọi tệp media cục bộ trong `uploadsDir` qua `fs.realpathSync` (chặn symlink thoát thư mục) + `verifyLocalFilesMatchSnapshot()` kiểm chứng đúng byte SHA-256 trước khi mở tệp gửi.
  - Khóa `entity_type` + `entity_id` giữa bản duyệt và thực thể chạy → tái sử dụng `approval_id` của bài/chiến dịch khác bị chặn ngay với `APPROVAL_ENTITY_MISMATCH`.
- **R06 — Gia cố Race Condition cho Browser Worker Lease (`browserJobs.ts`):**
  - Thêm trạng thái khóa đồng bộ trước `await` (`'AUTHORIZING'`) ngăn 2 lệnh `/authorize` song song cùng chạy đồng thời; chỉ 1 lệnh đi qua kiểm tra và khóa `authorizedDigest`.
  - Gắn số lượt `attempt` vào `BrowserJobLease`; kiểm tra lại lease, TTL, đúng `attempt` và trạng thái ngay sau mỗi `await` trước khi chuyển `AUTHORIZED` hoặc `CONSUMED`.
  - Trạng thái kết thúc (`CONSUMED`, `DENIED`, `EXPIRED`) không bao giờ bị hồi sinh; token sai gây **0 lần sửa DB** và giữ nguyên lease của Worker hợp lệ; timeout/restart/nghi ngờ side-effect → `pending_review` (`RECONCILIATION_REQUIRED`), không tự requeue.

### 6.2. Bộ kiểm thử tích hợp Bước 07.2 (`backend/test/step07_2IntegrationAndVerification.test.ts` — **8/8 PASS**)
| Ca | Hạng mục | Nội dung kiểm chứng thực tế | Kết quả |
|---|---|---|---|
| **IT-01** | **R01** | Email đa tài khoản (2), đa bước (2), đa người nhận (2) đi từ `POST /api/email/campaigns` → `POST /api/approvals/:id/decide` → `sendAccountEmail` đủ 4 lượt gửi mô phỏng; sửa HTML/tài khoản bị chặn `0` lần gọi | **PASS** |
| **IT-02** | **R01** | Zalo đa tài khoản (2), đa người nhận (2), tách tin + đính kèm ảnh thật đi từ `POST /api/zalo/campaigns` → duyệt 1 lần → `zaloPersonalService.sendMessage` mô phỏng đủ lượt; sửa nội dung/tài khoản bị chặn `0` SDK | **PASS** |
| **IT-03** | **R01** | Social đa kênh (Facebook API + YouTube + TikTok + Browser 2 nhóm) từ `POST /api/social/posts` → duyệt 1 lần → chạy đúng mọi kênh qua adapter/Browser `/authorize`; sửa 1 kênh bị chặn | **PASS** |
| **IT-04** | **R02** | **PostgreSQL thật cô lập trên đĩa (`@electric-sql/pglite` — PostgreSQL 19.0 WASM)**: chạy migration `067_approval_execution_snapshots.sql`, truy vấn `ANY($1::uuid[])`, transaction nguyên tử + rollback khi lỗi DB, bất biến bản đã duyệt (`IMMUTABLE_APPROVED_SNAPSHOT`), thu hồi `POST /api/approvals/:id/revoke`, **restart mô phỏng xóa sạch RAM** đọc lại từ đĩa Postgres, cấm fallback RAM khi DB ngắt | **PASS** |
| **IT-05** | **R03** | `output_mode` có cấu trúc (`draft_only`/`schedule_only`/`publish_real`), sửa lỗi `"Đăng bài Facebook"` PASS sai, kiểm tra đủ 100% đích (`expectedTargets` 2 nhóm thiếu 1 → FAIL), ảnh chụp Browser thật vs giả/thiếu/text đổi đuôi, lệch `content_digest`/`run_id`, đồng nhất bằng chứng giữa Reviewer/AI CEO/manual/Asset Library | **PASS** |
| **IT-06** | **R04** | Chạy **`ffprobe` thật**: `valid-sample.mp4` (H.264 16×16 1s) → PASS; 32-byte header-only `ftyp/mp42`, file cắt cụt, 0 byte, text đổi đuôi `.mp4`, URL giả, symlink thoát `uploadsDir` → FAIL; thiếu `ffprobe` → `BLOCKED` (`VIDEO_VERIFIER_UNAVAILABLE`) | **PASS** |
| **IT-07** | **R05** | Thiếu tệp trên đĩa → `MEDIA_FILE_UNVERIFIABLE` (bỏ `ref_hash` fallback), symlink thoát `uploadsDir` bị chặn, sửa 1 byte trên đĩa giữa duyệt & gửi bị chặn 0 adapter, tái sử dụng `approval_id` chéo thực thể → `APPROVAL_ENTITY_MISMATCH` | **PASS** |
| **IT-08** | **R06** | Race condition Browser Worker: 2 `/authorize` song song (chỉ 1 lệnh chạy), 2 `/result` song song (`200` + `409`), Worker sai token (`0` DB mutations, không làm hỏng lease Worker thật), `DENIED`/`CONSUMED`/`EXPIRED` không hồi sinh, restart/mất lease → `pending_review` (`RECONCILIATION_REQUIRED`) | **PASS** |

### 6.3. Tổng kết Hồi quy Vitest & Build/Typecheck (Bước 07.2)
- **Vitest toàn bộ Backend (`cd backend; npm test`):** **8/8 file PASS — `113 passed | 6 skipped (119)`, 0 failed**:
  - `test/step07_2IntegrationAndVerification.test.ts`: **8/8 PASS** (`IT-01..IT-08`, gồm PGlite PostgreSQL 19.0 WASM trên đĩa & `ffprobe` 4.0.2 thật)
  - `test/step07_1ReviewFixes.test.ts`: **20/20 PASS** (`T01–T20`, đã cập nhật `T12` dùng MP4 thật và xác nhận 32-byte `ftyp/mp42` FAIL)
  - `test/step07ApprovalAndVerification.test.ts`: **7/7 PASS** (`V01–V07`)
  - `test/step06PolicyEngine.test.ts`: **21/21 PASS** (`P01–P11` + 10 `INT-*`)
  - `test/step05Sandbox.test.ts`: **16/16 PASS** (`S01–S16`)
  - `test/facebookMarketingManager.test.ts`: **25/25 PASS**
  - `test/zaloPersonalize.test.ts`: **12/12 PASS**
  - `test/api.test.ts`: **4/4 PASS** + **6 skipped** (6 ca cần TCP PostgreSQL server ngoài đặt qua `DATABASE_URL` — chưa chạy trên máy local cô lập)
- **Typecheck & Build cả 3 gói:**
  - Backend (`npm run typecheck && npm run build`): **PASS** (0 lỗi)
  - Worker (`npm run typecheck && npm run build`): **PASS** (0 lỗi)
  - Frontend (`npm run typecheck && npm run build`): **PASS** (0 lỗi, Vite build 10.06s)
- **Mục chưa chạy / BLOCKED ghi nhận trung thực:**
  - **PostgreSQL server TCP ngoài (`api.test.ts` 6 ca):** `skipped` (môi trường cô lập không cấu hình `DATABASE_URL` ngoài; riêng toàn bộ SQL/UUID/migration 067/transaction/rollback/restart của R02 đã chạy thực tế trên **PostgreSQL 19.0 WASM nhúng `@electric-sql/pglite`** trong `IT-04`).
  - **Docker Sandbox & Playwright E2E (`127.0.0.1:4100`):** **BLOCKED** — máy local không cài Docker CLI.

---

## 7. Gia cố Review Độc lập vòng 3 — Bước 07.3/48 (C01–C04)

Tiếp tục từ commit Bước 07.2 (`33a2c036e4f1ee147f8f82d6962ee459056c08f3`), thực hiện theo đúng quy trình TDD (**15/15 ca tái hiện lỗi thất bại trước** → sửa triệt để C01–C04 → **15/15 PASS** và toàn bộ hồi quy B05–B07.3 **128/128 PASS**):

### 7.1. Tóm tắt khắc phục C01–C04
- **C01 — Bằng chứng xác minh bất biến:**
  - Migration `067_approval_execution_snapshots.sql` bổ sung cột bất biến trên `social_posts` (`published_digest`, `published_approval_id`, `published_attempt`, `published_account_id`, `published_target_id`) và trên `social_browser_jobs` (`authorized_digest`, `approval_id`, cùng `claimed_digest`, `lease_state`, `lease_expires_at`).
  - `facebookPublisher.ts`, `videoPublishers.ts` và `browserJobs.ts` (`claimBrowserJob`, `authorizeBrowserJob`, `finishBrowserJob`) lưu trực tiếp các bằng chứng bất biến này ngay tại thời điểm thực thi/claim/authorize.
  - `taskEvidenceLoader.ts` **tuyệt đối không tính lại digest từ `post.caption` hiện hành**: đọc duy nhất `published_digest` / `claimed_digest` / `authorized_digest` đã lưu và dựng danh sách đích bắt buộc `expectedTargets` trực tiếp từ **manifest đã duyệt** (`approval_execution_snapshots`).
  - `taskVerification.ts`: Browser thiếu `claimed_digest` → `BLOCKED` (`MISSING_EXECUTION_DIGEST`); thêm `isValidFacebookPostUrl()` từ chối tuyệt đối URL trang chủ Facebook (`https://www.facebook.com/`, `/home.php`) và root trang/nhóm; phân biệt rõ 3 chế độ `draft_only`, `schedule_only` (bắt buộc có bản ghi `scheduled` kèm `scheduled_at` lưu trên máy chủ, từ chối chỉ lời AI báo — `MISSING_SCHEDULE_EVIDENCE`), và `publish_real`.
- **C02 — Xác minh đầu ra thực tế:**
  - Tích hợp `output_hash` xuyên suốt luồng thật: `POST /api/worker/tasks/:id/submit` trả `output_hash`; `POST /api/worker/tasks/:id/review` & `POST /api/worker/ceo-review/claim` & `POST /api/worker/ceo-review/submit` bắt buộc khớp `output_hash` hiện hành (thiếu hash → `OUTPUT_HASH_MISSING`, phiên bản cũ → `OUTPUT_VERSION_MISMATCH`, không chấp nhận verdict đạt); đồng bộ ở `worker/src/api.ts` và tất cả call sites trong `worker/src/index.ts` (đồng thời bỏ nhánh mặc định `pass=true` còn sót trong `executeGeminiTextAndFinish`).
  - `verifyTaskCompletionEvidence` kiểm tra **toàn bộ** tệp video bằng `ffprobe` và **toàn bộ** tệp đính kèm trong `output_files` (bỏ `.some()` — 1 MP4 đạt + 1 MP4 hỏng/thiếu phải FAIL).
  - `zaloScheduler.ts` & `campaignMedia.ts`: **cấm tự hạ cấp sang gửi text-only** khi tệp đính kèm đã duyệt bị thiếu/hỏng (`MEDIA_FILE_UNVERIFIABLE`, 0 tin gửi đi) và đối chiếu byte tệp trước khi gửi phần tin đầu tiên; đồng thời sửa lỗi thật ở `campaignMedia.ts` (`resolveMediaRef`) khi nhận đường dẫn `/uploads/zalo/...`.
- **C03 — Kiểm thử Scheduler thực tế & Khớp tuyệt đối `approval_id`:**
  - Khóa cấu hình lịch, điều kiện gửi và phiên bản chiến dịch (`start_time`, `end_time`, `daily_limit`, `stop_on_reply`, `steps_schedule`, `min_delay_sec`, `max_delay_sec`, `distribution_mode`, `approved_version`) vào `publish_options` của snapshot cha ở `executionSnapshotBuilders.ts`, `emailRouter.ts`, `zaloRouter.ts`.
  - Chạy trực tiếp tick Scheduler thật (`triggerEmailSchedulerTick`, `triggerZaloSchedulerTick`, `publishDuePosts`, `publishDue('youtube')`) với transport mô phỏng trong Sandbox (`0` gửi thật) cho đa tài khoản, đa người nhận, đa bước và đa kênh; sửa lịch/điều kiện/phiên bản sau duyệt lập tức tạm dừng về `pending_approval` với `0` lần gửi.
  - `verifyExecutionApprovalBinding()` kiểm tra khớp tuyệt đối `params.approvalId === rec.approval_id` (`APPROVAL_ID_MISMATCH`).
- **C04 — Khắc phục hồi quy bộ lọc chỉ dẫn nội bộ:**
  - Khôi phục đầy đủ toàn bộ quy tắc từ Bước 07 + 07.1 + 07.2 trong `approvalBinding.ts` với ranh giới Unicode tiếng Việt an toàn: chặn `SYSTEM INSTRUCTION`, `SYSTEM PROMPT`, `QUY TẮC BẮT BUỘC`, `CHỈ DẪN NỘI BỘ`, `INTERNAL NOTE`, `[TODO]`, `[PLACEHOLDER]`, `[Tên Doanh Nghiệp]`, `[Điền link]`, `[Chèn ảnh]`, `AI Reviewer`, `AI Designer`, `AI Content`, `AI CEO giao`, `giao phòng Marketing`, `Đầu ra kỳ vọng`, `Tiêu chí nghiệm thu`, `Mục tiêu phiếu`, `Nhiệm vụ của bạn`, `KET_QUA:` (0 dương tính giả trên văn bản sạch), kiểm chứng trên Email, Zalo, Facebook, Browser, `POST /api/approvals` và Kho tài sản.

### 7.2. Kết quả kiểm thử trung thực (PASS / MOCK / SKIPPED / BLOCKED)
- **TDD trước sửa (`test/step07_3Hardening.test.ts`):** **15 failed / 15** (tái hiện 100% lỗi C01–C04).
- **Sau sửa — Full Regression B05–B07.3 (`cd backend; npm test`):** **9/9 file PASS — `128 passed | 6 skipped (134)`, 0 failed**:
  - **PASS (thực thi thật trên local):**
    - `test/step07_3Hardening.test.ts`: **15/15 PASS** (`C01-1..C04-2`, gồm tick thật của Email/Zalo/Facebook/Video schedulers với transport mô phỏng & `ffprobe` 4.0.2 thật)
    - `test/step07_2IntegrationAndVerification.test.ts`: **8/8 PASS** (gồm **PGlite** — PostgreSQL 19.0 WASM lưu đĩa kiểm thử SQL/UUID/migration 067/transaction/rollback/restart & **`ffprobe` 4.0.2 thật**)
    - `test/step07_1ReviewFixes.test.ts`: **20/20 PASS**
    - `test/step07ApprovalAndVerification.test.ts`: **7/7 PASS**
    - `test/step06PolicyEngine.test.ts`: **21/21 PASS**
    - `test/step05Sandbox.test.ts`: **16/16 PASS**
    - `test/facebookMarketingManager.test.ts`: **25/25 PASS**
    - `test/zaloPersonalize.test.ts`: **12/12 PASS**
    - `test/api.test.ts`: **4/4 PASS** (Express & auth layer)
  - **MOCK (có dùng transport/repo giả cô lập để không phát tác động ngoài):**
    - Toàn bộ lời gọi SMTP, `zca-js`, Meta Graph API, YouTube Data API, TikTok API, Playwright CLI trong B05–B07.3 chạy qua Sandbox guard / adapter giả (`0` lời gọi thật ra ngoài); repo trong các ca scheduler/route unit dùng `vi.spyOn` trong bộ nhớ (riêng SQL/UUID/migration 067/transaction/rollback/restart chạy trực tiếp trên PGlite lưu đĩa).
  - **SKIPPED:**
    - `test/api.test.ts` **6 ca `skipped`** — yêu cầu **PostgreSQL 16 TCP server thực tế** cấu hình qua `DATABASE_URL` (phân biệt rõ: PGlite WASM đã kiểm chứng thực tế SQL/UUID/migration 067/transaction, nhưng chưa chạy trên daemon PostgreSQL 16 TCP server ngoài).
  - **BLOCKED:**
    - **Docker Sandbox & Playwright E2E tại `127.0.0.1:4100`:** `BLOCKED` do máy local không cài Docker CLI.
- **Typecheck & Build cả 3 khối:** Backend **PASS**, Worker **PASS**, Frontend **PASS** (`vite build` 38.78s, 0 lỗi).

---

## 8. Gia cố Bước 07.4/48 (D01–D03 — Phê duyệt & Manifest bất biến, Giải mã Ảnh/Permalink/Run Binding, Scheduler & File Integrity)

Sau đánh giá độc lập bản B07.3 (`36069f97716bfb9267c3071111da125e89a8e5b1`), toàn bộ 3 nhóm lỗi mở **D01–D03** đã được xử lý theo đúng quy trình TDD (viết bộ hồi quy `backend/test/step07_4Hardening.test.ts` tái hiện **`12 failed | 2 passed`** trước khi sửa, sau đó sửa production và chạy lại **`15 passed (15)`**):

### D01 — Phê duyệt và bằng chứng bắt buộc
- **Cấm tuyệt đối fallback sang PASS khi thiếu phê duyệt hoặc thiếu digest (`backend/src/policy/taskVerification.ts`, `backend/src/policy/taskEvidenceLoader.ts`):**
  - Gỡ điều kiện `requireImmutableDigest = requiredTargets.some(...)` vốn tự hạ thành `false` khi bài đăng không có manifest duyệt. Trên `publish_real`, mọi bằng chứng bắt buộc phải có `approval_id`, `attempt >= 1`, `account_id`, `target_id` và `content_digest` bất biến (`published_digest` cho API / `authorized_digest` cho Browser); thiếu bất kỳ trường nào hoặc thiếu manifest duyệt (`missingApprovalManifest: true`) → `BLOCKED` (`MISSING_EXECUTION_MANIFEST` / `MISSING_EXECUTION_DIGEST` / `EVIDENCE_MISMATCH`).
- **Lưu manifest thực thi bất biến gắn với phiên bản phiếu (`backend/db/067_approval_execution_snapshots.sql`, `backend/src/policy/taskEvidenceLoader.ts`, `backend/src/social/socialRouter.ts`, `backend/src/routes/approvals.ts`):**
  - Bổ sung bảng `public.task_execution_manifests` với ràng buộc `UNIQUE (company_id, task_id, approval_id)` và `INSERT ... ON CONFLICT DO NOTHING` bất biến (ZERO fallback RAM khi `DATABASE_URL` được cấu hình).
  - Cả `POST /api/social/posts` (khi `submit_for_approval && source_task_id`) và `POST /api/approvals` (khi `task_id && execution_snapshot`) đều lưu danh sách đích đầy đủ từ snapshot đã trình duyệt.
  - `loadServerTaskChannelEvidences` ưu tiên nạp `expectedTargets` từ `task_execution_manifests` đã được duyệt trước — xóa 1 bài đăng hoặc 1 đích khỏi `social_posts` sau duyệt **không thể làm giảm số lượng bằng chứng bắt buộc** (`D01-2`, `D01-6`).
- **Tích hợp `output_mode` vào luồng tạo/cập nhật phiếu thực tế (`backend/src/types.ts`, `backend/src/db/postgresRepo.ts`, `backend/src/routes/tasks.ts`, `backend/src/routes/approvals.ts`, `backend/src/routes/worker.ts`):**
  - Hỗ trợ `output_mode` (`draft_only | schedule_only | publish_real`) xuyên suốt `POST /api/tasks`, `PATCH /api/tasks/:id`, `PlanTaskSpec` / `planTaskSchema`, `decideApproval` tạo phiếu từ kế hoạch, và tự giải quyết + lưu cột `tasks.output_mode` trong `PostgresRepository.createTask`.
- **Siết chặt nghiệm thu `schedule_only` (`backend/src/policy/taskVerification.ts`):**
  - Bắt buộc bản ghi lịch trên máy chủ khớp đầy đủ `task_id`, `approval_id`, `account_id`, `target_id`, `content_digest` và đúng mốc thời gian `scheduled_at` đã duyệt (so sánh epoch chuẩn hóa UTC, `D01-5`).

### D02 — Chất lượng bằng chứng đầu ra
- **Giải mã ảnh thật (không chỉ magic bytes) (`backend/src/policy/taskVerification.ts`):**
  - Nâng cấp `inspectRealScreenshotFile`: kiểm tra cấu trúc nhị phân đầy đủ (PNG chunk/CRC32/IHDR/`zlib.inflateSync(IDAT)`/IEND; JPEG SOI/SOF/SOS/EOI; WebP RIFF/VP8) **kết hợp** chạy bộ giải mã `ffprobe -v error -count_frames` (`width > 0`, `height > 0`, `nb_read_frames >= 1`, `stderr === ''`; fail-closed `IMAGE_VERIFIER_UNAVAILABLE` nếu thiếu `ffprobe`). Ảnh PNG giả 32 byte & JPEG cắt cụt đều FAIL; PNG thật 1x1 PASS đúng `width=1, height=1` (`D02-1`).
- **Browser không nghiệm thu chỉ bằng screenshot; bắt buộc `authorized_digest` & lưu DB fail-closed (`backend/src/policy/taskVerification.ts`, `backend/src/policy/taskEvidenceLoader.ts`, `backend/src/social/browserJobs.ts`):**
  - `verifySingleChannelEvidence` yêu cầu Browser có đồng thời `authorized_digest` bất biến (không fallback sang `claimed_digest`), `approval_id`, `attempt >= 1`, `account_id`, `target_id` VÀ permalink bài viết Facebook hợp lệ (cấm PASS chỉ bằng screenshot bất kỳ, `D02-2`).
  - Gỡ `.catch(() => undefined)` trong `authorizeBrowserJob`: nếu `UPDATE social_browser_jobs SET authorized_digest=... RETURNING id` lỗi DB hoặc trả `rowCount === 0`, đánh dấu lease `DENIED` (`AUTHORIZATION_PERSIST_FAILED`) và trả `allowed: false, decision: 'DENY', execution_mode: 'blocked'` (`D02-3`).
- **Kiểm tra permalink chuẩn cho cả Facebook, YouTube và TikTok (`backend/src/policy/taskVerification.ts`):**
  - Bổ sung `isValidYouTubeVideoUrl(url, externalId)`, `isValidTikTokVideoUrl(url, externalId)` và siết `isValidFacebookPostUrl(url, externalId)` đối chiếu chéo ID bài/video thật — chặn URL trang chủ (`/`), root kênh/profile (`/@socgo`), mã chờ `tt:*`, mã `sim_*` và lệch ID (`D02-4`).
- **Gắn verdict Reviewer & CEO với `output_hash`, `runOk=true` và đúng lượt xử lý (`run_id`/`attempt`) (`backend/src/policy/taskVerification.ts`, `backend/src/routes/worker.ts`, `worker/src/api.ts`, `worker/src/index.ts`):**
  - `POST /api/worker/tasks/:id/submit` trả thêm `run_id`, `attempt`; `POST /api/worker/ceo-review/claim` gắn `latest_run_id`, `latest_attempt`; `POST /api/worker/tasks/:id/review` & `POST /api/worker/ceo-review/submit` bắt buộc `runOk === true` (`requireRunOk: true`) và đối chiếu đúng lượt `succeeded` mới nhất từ `repo.listTaskRuns(task.id)` (lệch lượt hoặc thiếu `runOk` → `RUN_ATTEMPT_MISMATCH` / `REVIEWER_RUN_FAILED`, `D02-5`).
- **Không tự đăng lại khi kết quả chưa xác minh (`backend/src/social/browserJobs.ts`, `backend/src/social/videoPublishers.ts`):**
  - Job Browser quá thời gian (`RUNNING_TIMEOUT_MS`) chuyển sang `'pending_review'` (thay vì `'failed'`), và `retryBrowserJob` từ chối rõ ràng trạng thái `'pending_review'`.
  - Lỗi mất kết nối / timeout trong `videoPublishers.publishDue` chuyển trạng thái bài sang `'unknown_result'` để chờ đối soát, không tự chuyển lại `'scheduled'` (`D02-6`).

### D03 — Bảo toàn Scheduler và Policy Engine
- **Không bỏ qua trường lịch/điều kiện bắt buộc bị thiếu trong `publish_options` (`backend/src/email/emailScheduler.ts`, `backend/src/zalo/zaloScheduler.ts`):**
  - Gỡ nhánh bỏ qua khi thiếu `publish_options` hoặc `approvedOpts[k] === undefined` — thiếu bất kỳ khóa lịch/điều kiện bắt buộc nào đều tạm dừng về `pending_approval` với `0` lượt gửi (`D03-1`).
- **Kiểm tra đúng phiên bản tệp trước khi gửi (`backend/src/zalo/zaloScheduler.ts`, `facebookPublisher.ts`, `videoPublishers.ts`):**
  - `sendCampaignContent` fail-closed khi có tệp đính kèm nhưng thiếu `approvalId` hoặc thiếu snapshot duyệt hợp lệ; đổi 1 byte tệp trên đĩa sau duyệt bị chặn `APPROVAL_VERSION_MISMATCH` (`0` lần gọi API/SDK, `D03-2`).
- **Bảo toàn 100% quy tắc lọc chỉ dẫn nội bộ C04, Sandbox, Emergency Stop, Policy Engine và version binding (`D03-3`).**

### Bằng chứng kiểm thử B07.4 (Phân tách trung thực PASS / MOCK / SKIPPED / BLOCKED)
- **TDD RED → GREEN (`backend/test/step07_4Hardening.test.ts`):**
  - Trước khi sửa production: **`12 failed | 2 passed (14)`** (tái hiện đầy đủ lỗi D01–D03).
  - Sau khi sửa production + bổ sung PGlite SQL `D01-6`: **`15 passed (15)`** (`D01-1..D01-6`, `D02-1..D02-6`, `D03-1..D03-3`).
- **Full Regression B05–B07.4 (`npm test` trong `backend/`):**
  - **PASS (10/10 file, `143 passed | 6 skipped (149)`, 0 failed):**
    - `test/step07_4Hardening.test.ts`: **15/15 PASS** (gồm PGlite SQL thật trên đĩa `D01-6` + `ffprobe` giải mã PNG/JPEG thật `D02-1`)
    - `test/step07_3Hardening.test.ts`: **15/15 PASS**
    - `test/step07_2IntegrationAndVerification.test.ts`: **8/8 PASS** (gồm PGlite SQL thật trên đĩa `IT-04` + `ffprobe` MP4 thật `IT-06`)
    - `test/step07_1ReviewFixes.test.ts`: **18/18 PASS**
    - `test/step07ApprovalAndVerification.test.ts`: **9/9 PASS**
    - `test/step06PolicyEngine.test.ts`: **21/21 PASS**
    - `test/step05Sandbox.test.ts`: **16/16 PASS**
    - `test/facebookMarketingManager.test.ts`: **25/25 PASS**
    - `test/zaloPersonalize.test.ts`: **12/12 PASS**
    - `test/api.test.ts`: **4/4 PASS** (6 ca còn lại SKIPPED)
  - **MOCK (cô lập không phát tác động ngoài):**
    - Toàn bộ lời gọi SMTP, `zca-js`, Meta Graph API, YouTube Data API, TikTok API, Playwright CLI trong B05–B07.4 chạy qua Sandbox guard / transport giả (`0` lời gọi thật ra ngoài); các ca unit/route dùng `vi.spyOn` cho repo (riêng SQL/UUID/migration 067/`task_execution_manifests`/transaction/rollback/restart chạy trực tiếp trên PGlite WASM lưu đĩa trong `IT-04` & `D01-6`).
  - **SKIPPED:**
    - `test/api.test.ts`: **6 ca `skipped`** — yêu cầu **PostgreSQL 16 TCP server thực tế** cấu hình qua `DATABASE_URL` (phân biệt rõ với PGlite WASM nhúng đã PASS ở `IT-04` và `D01-6`).
  - **BLOCKED:**
    - **Docker Sandbox & Playwright E2E tại `127.0.0.1:4100`:** `BLOCKED` do máy local không cài Docker CLI.
- **Typecheck & Build cả 3 khối:** Backend **PASS** (`tsc --noEmit` + `tsc`), Worker **PASS** (`tsc --noEmit` + `tsc`), Frontend **PASS** (`tsc -b --noEmit` + `vite build` 11.67s, 0 lỗi).

---

## 9. Hotfix Bước 07.4a/48 (4 điểm lỗi ChatGPT tái hiện từ commit `76c5cbc`)

Tiếp tục trực tiếp từ commit `76c5cbcf81bf8158be7201c67cbc2179093354d7`, không mở rộng phạm vi và không thay đổi kiến trúc B07.4, xử lý trọn vẹn 4 lỗi theo TDD (`backend/test/step07_4aHotfix.test.ts`: **7 failed → 7 passed**):

1. **Xác minh lịch đăng (`H01-1`, `H01-2`):**
   - Bổ sung 4 cột bằng chứng đặt lịch bất biến `scheduled_digest`, `scheduled_approval_id`, `scheduled_account_id`, `scheduled_target_id` trên `public.social_posts` ([067_approval_execution_snapshots.sql](file:///d:/SocgoAI/socgo-ai/backend/db/067_approval_execution_snapshots.sql), `social/types.ts`).
   - Lưu ngay `scheduled_digest` đúng phiên bản khi bài chuyển `scheduled` sau phê duyệt (`approvals.ts` `decideApproval`, `socialRouter.ts` `POST /posts/:id/approve`) và xóa sạch khi bài bị sửa nội dung/lịch đăng (`PATCH /posts/:id`), từ chối hoặc hủy.
   - Tách bạch tuyệt đối `scheduled_digest` vs `published_digest` trong `taskEvidenceLoader.ts` và `taskVerification.ts` — cấm dùng `published_digest` để nghiệm thu bài `status='scheduled'` chưa đăng. Đã kiểm thử xuyên suốt `POST /api/social/posts` → `decideApproval` → **PGlite SQL DB** → `loadServerTaskChannelEvidences` → `verifyTaskCompletionEvidence` (`H01-1`).
2. **Kiểm soát `output_mode` (`H02-1`, `H02-2`):**
   - `resolveTaskOutputMode` nhận diện chính xác `"Lên lịch bài Fanpage"`, `"Lên lịch đăng bài"`, `"Đặt lịch..."`, `"Hẹn giờ..."` → `'schedule_only'`.
   - Không tự chuyển về `'draft_only'` khi thiếu/trống dữ liệu phiếu hoặc khi phiếu có công cụ đăng bài (`facebook`/`tiktok`/`youtube`/`browser`/`social`/`fanpage`).
   - Khóa chống hạ `output_mode` sau phê duyệt ở cả 2 lớp: `PATCH /api/tasks/:id` trả `409 OUTPUT_MODE_LOCKED_BY_APPROVAL`, và mọi cổng nghiệm thu (`tasks.ts`, `worker.ts`, `assetRepo.ts`) đều gọi `loadTaskChannelEvidencesForGate` + `stricterOutputMode(..., manifestOutputMode)` nên kể cả khi DB bị sửa trực tiếp về `draft_only`, manifest đã duyệt vẫn buộc nghiệm thu đủ điều kiện.
3. **Xác minh đúng đích đăng Browser (`H03-1`, `H03-2`):**
   - Bổ sung `doesFacebookPermalinkMatchTarget` đối chiếu chính xác nhóm (`/groups/<id>`), trang (`/<page>`), tài khoản (`profile.php?id=...`) hoặc ID đích.
   - Manifest duyệt nhóm A nhưng permalink thuộc nhóm B (hoặc URL mờ `/share/p/...` không xác minh được đích) bị chặn `BLOCKED` (`EVIDENCE_MISMATCH`, `needs_reconciliation: true`) ở verifier VÀ bị chặn ngay trong `finishBrowserJob` (chuyển `'pending_review'`, `RECONCILIATION_REQUIRED`, cấm đánh dấu `'done'` và bị chặn bởi `retryBrowserJob`).
4. **Xử lý lỗi truy vấn lượt thực thi (`H04-1`):**
   - Chuyển `resolveLatestTaskRunBinding` sang `taskEvidenceLoader.ts` với cơ chế fail-closed tuyệt đối: lỗi DB từ `repo.listTaskRuns` trả `ok: false, lookupError: true, reason_code: 'RUN_LOOKUP_ERROR'`; danh sách rỗng hoặc lượt mới nhất không phải `succeeded` (hoặc thiếu `id`/`attempt >= 1`) trả `ok: false, reason_code: 'MISSING_VALID_TASK_RUN'`.
   - Cả 3 cổng Reviewer (`POST /api/worker/tasks/:id/review`), AI CEO (`POST /api/worker/ceo-review/submit`) và Kho tài sản (`assetRepo.saveFromApprovedTask`) đều chặn `BLOCKED` / `0` tài sản lưu khi chưa xác minh được `run_id` và `attempt`.

### Bằng chứng kiểm thử B07.4a (PASS / MOCK / SKIPPED / BLOCKED)
- **TDD RED → GREEN (`backend/test/step07_4aHotfix.test.ts`):** `7 failed (7)` trước khi sửa → **`7 passed (7)`** sau khi sửa.
- **Full Regression B05–B07.4a (`backend`: `npm test`):** **`11/11` test files PASS — `150 passed | 6 skipped (156)` — `0 failed`** (`44.73s`):
  - **PASS (`150` ca):** `step07_4aHotfix` (7, gồm PGlite SQL E2E `H01-1`), `step07_4Hardening` (15, gồm PGlite SQL `D01-6` + `ffprobe` ảnh `D02-1`), `step07_3Hardening` (15), `step07_2IntegrationAndVerification` (8, gồm PGlite SQL `IT-04` + `ffprobe` MP4 `IT-06`), `step07_1ReviewFixes` (20), `step07ApprovalAndVerification` (7), `step06PolicyEngine` (21), `step05Sandbox` (16), `facebookMarketingManager` (25), `zaloPersonalize` (12), `api.test.ts` (4).
  - **MOCK:** Toàn bộ transport ngoài chạy qua Sandbox guard / adapter giả (`0` tác động thật ra ngoài); SQL thật chạy trên PGlite WASM lưu đĩa (`IT-04`, `D01-6`, `H01-1`).
  - **SKIPPED (`6` ca):** `api.test.ts` yêu cầu PostgreSQL 16 TCP server thực tế (`DATABASE_URL`).
  - **BLOCKED:** Docker Sandbox & Playwright E2E tại `127.0.0.1:4100` (máy local thiếu Docker CLI).
- **Build & Typecheck 3 khối:** Backend **PASS** · Worker **PASS** · Frontend **PASS** (`vite build` 10.96s, 0 lỗi).

---

## 10. Quay lui an toàn & Kết luận
- **Quay lui an toàn (bảo toàn `frontend/src/v2.css` và `PROMPT_CHAY_VA_PUSH.md`):** Dùng `git revert --no-commit <SHA>` hoặc tách nhánh từ mốc Bước 07.4 (`76c5cbcf81bf8158be7201c67cbc2179093354d7`) hoặc Bước 06 (`482ff11618b9d77338e85a72218e9b8e0b8edb7c`). Tuyệt đối không dùng `git reset --hard`.
- **Kết luận Hotfix Bước 07.4a/48:** **PASS** toàn bộ 4 lỗi (TDD `7 failed` → `7 passed`), full regression B05–B07.4a **150/150** ca thực thi, typecheck & build 3 khối Backend/Worker/Frontend; ghi nhận trung thực **MOCK**, **6 ca `SKIPPED`** (PostgreSQL 16 TCP server) và **Docker Sandbox/Playwright `BLOCKED`**. Dừng tại local chờ ChatGPT review độc lập.
