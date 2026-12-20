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

## 6. Quay lui an toàn & Kết luận
- **Quay lui an toàn (bảo toàn `frontend/src/v2.css` và `PROMPT_CHAY_VA_PUSH.md`):** Dùng `git revert --no-commit <SHA>` hoặc tạo nhánh từ mốc Bước 06 (`482ff11618b9d77338e85a72218e9b8e0b8edb7c`). Tuyệt đối không dùng `git reset --hard`.
- **Kết luận Bước 07.1/48:** **PASS** toàn bộ khắc phục F01–F07, hồi quy Vitest **105/105** ca thực thi, typecheck & build 3 khối Backend/Worker/Frontend; **BLOCKED** riêng phần tích hợp PostgreSQL thật (`6 skipped` trong `api.test.ts`) và Docker Sandbox/Playwright E2E do thiếu Docker CLI trên máy local.
