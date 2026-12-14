# CHECKLIST KHẮC PHỤC & NÂNG CẤP SOCGO AI OFFICIAL (DÀNH CHO CLAUDE)

> **Hướng dẫn dành cho Claude:**
> Tài liệu này tổng hợp toàn bộ các vấn đề cần xử lý sau đợt kiểm toán ngày 11/12/2026 (chi tiết tại thư mục `docs/audit/`).
> *(Cập nhật 14/12/2026: CI/CD đã chuyển sang tự động build & deploy trực tiếp trên VPS aaPanel qua `scripts/vps-deploy.sh`.)*
> Hãy thực hiện **tuần tự theo mức độ ưu tiên `P0 → P1 → P2 → P3`**.
> **Nguyên tắc bắt buộc khi thực hiện:**
> - Không viết lại toàn bộ hệ thống; tận dụng tối đa kiến trúc React + Express + PostgreSQL + Approval/Task/SSE hiện có.
> - Không commit bất kỳ file `.env`, API Key, mật khẩu hoặc token nào lên Git.
> - Sau mỗi hạng mục, bắt buộc chạy `npm run typecheck` và `npm run build` cho cả `backend`, `frontend`, `worker`, đồng thời đánh dấu `[x]` vào checklist này.
> - Không tự ý triển khai production khi chưa có phê duyệt của Giám đốc.

---

## PHASE 0 — P0: VÁ LỖ HỔNG BẢO MẬT NGHIÊM TRỌNG & LỖI CHẠY TRÊN VPS (LÀM NGAY ĐẦU TIÊN)

### 0.1. Bảo mật & Validation Backend
- [ ] **SEC-03 — Bỏ fallback encryption key hardcode**
  - **File:** `backend/src/zalo/crypto.ts:5-8`
  - **Vấn đề:** Đang fallback về chuỗi cứng `'socgo-zalo-fallback-key'` khi thiếu `ZALO_SESSION_SECRET` và `JWT_SECRET`.
  - **Yêu cầu sửa:** Yêu cầu bắt buộc có `ZALO_SESSION_SECRET` (hoặc `CREDENTIALS_ENCRYPTION_KEY` ≥ 32 ký tự) trong production; fail-fast khi khởi động nếu thiếu.
  - **Nghiệm thu:** Khởi động production không có key sẽ báo lỗi rõ ràng và dừng tiến trình; không còn chuỗi key hardcode trong code.

- [ ] **SEC-04 — Thêm Zod validation chống Mass Assignment cho Social Router (và rà soát các router khác)**
  - **File:** `backend/src/social/socialRouter.ts:115-120, 168-174, 271-277`
  - **Vấn đề:** Các route `PATCH /accounts/:id`, `PATCH /targets/:id`, `PATCH /posts/:id` truyền thẳng `req.body` vào DB, có thể ghi đè `company_id`, `approval_id`, `status: 'published'` (bỏ qua phê duyệt mức đỏ).
  - **Yêu cầu sửa:** Tạo Zod schema whitelist chỉ các trường được phép sửa; không cho phép sửa `status` thành `published`/`scheduled` nếu bài viết chưa được duyệt (`approval_id` phải `approved`). Rà soát tương tự với `zaloRouter.ts`, `emailRouter.ts`, `crmRouter.ts`.
  - **Nghiệm thu:** Gửi field lạ hoặc cố tình set `status: 'published'` trên bài chưa duyệt bị trả HTTP 400.

- [ ] **SEC-08 — Siết chặt CORS khi chạy Production**
  - **File:** `backend/src/index.ts:50-55`
  - **Vấn đề:** Luôn cho phép `http://localhost:5175` và `http://127.0.0.1:5175` kể cả khi `NODE_ENV=production`.
  - **Yêu cầu sửa:** Chỉ cho phép localhost origin khi `NODE_ENV !== 'production'`.

- [ ] **Lỗi AI Email Auto-Reply trong Docker Backend**
  - **File:** `backend/src/email/emailAiReply.ts:13-54`
  - **Vấn đề:** Backend gọi trực tiếp `spawn('claude', ...)` nhưng container `node:22-alpine` không cài `claude` CLI → luôn rơi về template cứng.
  - **Yêu cầu sửa:** Chuyển sang gọi **AI Provider Gateway** (HTTP/SDK chính thức) thay vì `spawn('claude')`, đồng thời thêm guard chống Prompt Injection cho nội dung email khách gửi tới.

### 0.2. Cô lập Execution Worker & Chống rò rỉ Secret
- [ ] **SEC-09 — Loại bỏ `WORKER_TOKEN` và secrets khỏi `env` của tiến trình con CLI**
  - **File:** `worker/src/cliRunner.ts:177-188`
  - **Vấn đề:** `env: { ...process.env }` truyền thẳng `WORKER_TOKEN` vào tiến trình AI CLI; sử dụng `shell: true`.
  - **Yêu cầu sửa:** Chỉ truyền whitelist biến môi trường tối thiểu (`PATH`, `HOME`, `USERPROFILE`, `LANG`, `CI`, `NO_COLOR`, `TERM`); loại bỏ hoàn toàn `WORKER_TOKEN`; bỏ `shell: true` khi spawn trực tiếp binary.

- [ ] **SEC-01 — Đóng gói Worker chạy trong Docker Sandbox trên VPS (Chấm dứt phụ thuộc máy Windows cá nhân)**
  - **File:** `worker/Dockerfile` (tạo mới), `docker-compose.yml`, `worker/src/cliRunner.ts`
  - **Vấn đề:** Worker hiện chạy trực tiếp trên máy Windows cá nhân (`May-Anh-Hai`, `start-worker.bat`) với `--permission-mode bypassPermissions`, `--full-auto`, `--approval-mode yolo` không có hộp cát. Tắt máy cá nhân là toàn bộ AI ngừng chạy.
  - **Yêu cầu sửa:**
    - Tạo `worker/Dockerfile` (user non-root, không quyền sudo).
    - Chạy từng tác vụ thực thi trong container cô lập (`--cap-drop=ALL`, giới hạn `--cpus`, `--memory`, chỉ mount duy nhất thư mục workspace của task).
    - Tạo `frontend/Dockerfile` (Nginx) và cấu hình Reverse Proxy (Caddy/Nginx + TLS).
    - Cài đặt đầy đủ `worker/node_modules` và đảm bảo `npm --prefix worker run typecheck` đạt 0 lỗi.
  - **Nghiệm thu:** Tắt máy tính cá nhân của Giám đốc, toàn bộ Frontend + Backend + PostgreSQL + Worker vẫn chạy 24/7 trên VPS.

- [ ] **SEC-07 (Phần Kill Switch) — Kill tức thời khi bật Tạm dừng khẩn cấp**
  - **File:** `worker/src/index.ts:205-218, 676`
  - **Vấn đề:** Khi Giám đốc đặt `worker_enabled = false`, Worker chỉ ngừng nhận task mới, không kill các tiến trình CLI đang chạy dở.
  - **Yêu cầu sửa:** Khi heartbeat nhận `worker_enabled === false`, lập tức gọi `killAllActiveCliProcesses()` và release các task đang chạy về `QUEUED`.

---

## PHASE 1 — P1: AI PROVIDER GATEWAY & CODING WORKER THỰC TẾ (LÊN LEVEL 3)

### 1.1. AI Provider Gateway (Đa nền tảng chính thức + Đo chi phí)
- [ ] **Tích hợp SDK/API chính thức của các nhà cung cấp AI**
  - **Phạm vi:** Tạo module `backend/src/ai/` (hoặc service gateway dùng chung cho Backend & Worker).
  - **Yêu cầu:**
    - Hỗ trợ chính thức: `@anthropic-ai/sdk` (Claude), `openai` (ChatGPT/GPT/Image), `@google/genai` (Gemini).
    - Giữ tùy chọn CLI Adapter như một provider phụ nếu node có đăng nhập thuê bao hợp lệ.
    - Chọn model theo nhiệm vụ (CEO Planning/Code: Sonnet/Pro; Review/Triage/Email: Haiku/Flash).
    - **Fallback đa chiều** (Claude ↔ OpenAI ↔ Gemini) + retry exponential backoff khi timeout/429/5xx (sửa lỗi fallback 1 chiều tại `worker/src/index.ts:539-549`).

- [ ] **Theo dõi Token, Quota & Cưỡng chế Ngân sách (`monthly_budget`)**
  - **File liên quan:** Migration mới `015_ai_usage_and_audit.sql`, `backend/src/routes/settings.ts`
  - **Yêu cầu:**
    - Tạo bảng `ai_usage_logs` (`agent_id`, `project_id`, `task_id`, `provider`, `model`, `input_tokens`, `output_tokens`, `cost_usd`, `created_at`).
    - Khi chạm `alert_threshold` (mặc định 80%): gửi cảnh báo cho Giám đốc.
    - Khi chạm 100% `monthly_budget` (hoặc hạn mức riêng theo agent/dự án): **chặn cứng** gọi AI mới và tạo yêu cầu phê duyệt mở rộng ngân sách.

- [ ] **Thay thế `WAITING_CHATGPT` & `runImageExecutorPoC` bằng thực thi thật**
  - **File:** `backend/src/utils/orchestration.ts:117-128`, `worker/src/cliRunner.ts:245-272`
  - **Yêu cầu:** Content gọi LLM qua AI Provider Gateway; Image gọi OpenAI Image / Gemini Imagen API và tự upload ảnh kết quả lên server.

### 1.2. Coding Worker thực tế (Git + GitHub + Test + PR trong Sandbox)
- [ ] **Xây dựng Coding Worker chạy trong Docker Sandbox**
  - **File liên quan:** `backend/src/utils/orchestration.ts:101-110`, `worker/` (hoặc `workers/coding-worker/`)
  - **Vấn đề:** Hiện mọi task code bị chặn và đẩy sang `WAITING_ANTIGRAVITY` tạo file `.md` thủ công.
  - **Yêu cầu:**
    - Kết nối GitHub bằng GitHub App hoặc Fine-grained PAT (chỉ cấp quyền repo được phép, **cấm push thẳng `main`**).
    - Tự động thực hiện trọn vòng đời: `git clone` → tạo branch `ai/<task-code>-<slug>` → đọc/tìm kiếm/chỉnh sửa file → cài dependency trong sandbox → chạy `typecheck`, `lint`, `test`, `build` → phân tích lỗi runtime và tự sửa (tối đa N vòng) → `git commit` + `git push` → mở Pull Request qua GitHub API → đọc trạng thái CI/CD → báo cáo diff & link PR cho AI CEO.
    - Hỗ trợ rollback branch/commit khi cần. Merge vào `main` và deploy production bắt buộc mức `red` chờ Giám đốc duyệt.
  - **Nghiệm thu:** **TEST 02 (AI lập trình)** đạt **PASS** trên repository thử nghiệm.

---

## PHASE 2 — P1: BROWSER WORKER TRÊN VPS, HÀNG ĐỢI BULLMQ & BẢO MẬT NÂNG CAO (LÊN LEVEL 4)

### 2.1. Browser Worker trên VPS (Playwright + Chromium + noVNC)
- [ ] **Xây dựng Browser Worker độc lập chạy 24/7 trên VPS**
  - **Vấn đề:** Hiện 0% (không có Playwright/Chromium/noVNC; mọi task trình duyệt bị `worker/src/index.ts:84-166` chặn sang `BLOCKED`).
  - **Yêu cầu:**
    - Docker container Linux gồm Playwright + Chromium + Xvfb + `x11vnc` + `noVNC` (bảo vệ bằng token phiên tạm thời qua Reverse Proxy).
    - AI Browser Control Loop: đọc DOM/Accessibility Tree + chụp ảnh màn hình → tự xác định thao tác (click, fill, scroll, extract, upload/download) → xác minh kết quả.
    - Lưu phiên đăng nhập được cấp phép (`storageState`) mã hóa AES-256-GCM; khôi phục phiên khi Worker restart.
    - **Human Handoff:** Khi website yêu cầu đăng nhập mới hoặc 2FA/xác thực bổ sung → tạm dừng phiên, gửi thông báo kèm link **noVNC Live View** cho Giám đốc thao tác trực tiếp rồi bàn giao lại cho AI (tuyệt đối không cố vượt CAPTCHA/anti-bot).
  - **Nghiệm thu:** **TEST 03 (AI điều khiển trình duyệt)** đạt **PASS** hoàn toàn trên VPS.

### 2.2. Hàng đợi Redis + BullMQ & Lịch vận hành Cron
- [ ] **Bổ sung Redis 7 + BullMQ**
  - **File liên quan:** `docker-compose.yml`, `backend/`, `worker/`
  - **Yêu cầu:**
    - Tách hàng đợi theo loại: `queue:ceo`, `queue:coding`, `queue:browser`, `queue:general`, `queue:review`.
    - Hỗ trợ Priority Queue, retry với exponential backoff, hủy job từ xa (remote cancel) và Redis Pub/Sub cho SSE để scale nhiều replica.
    - **Kích hoạt thực tế `company_settings.schedules`** (`backend/db/001_schema.sql:167` hiện chỉ lưu, chưa chạy) bằng BullMQ Repeatable Jobs.

### 2.3. RBAC, Prompt Injection Defense & Audit Log
- [ ] **SEC-05 — Triển khai RBAC & Scope Token cho từng loại Worker**
  - **File:** `backend/src/middleware/auth.ts`, `backend/src/middleware/workerAuth.ts`
  - **Yêu cầu:** Tách vai trò người dùng (`director`, `admin`, `operator`, `viewer`); cấp token riêng theo scope cho từng loại Worker (Worker thường không được gọi endpoint quyền của AI CEO); enforce cột `agents.tools` ở Policy Engine.

- [ ] **SEC-02 — Phòng vệ chống Prompt Injection & Policy Engine độc lập**
  - **File:** `worker/src/prompts.ts`, `backend/src/email/emailAiReply.ts`, tầng Tool Execution
  - **Yêu cầu:** Tách biệt System Prompt khỏi dữ liệu bên ngoài bằng delimiter rõ ràng; mọi hành động rủi ro (gửi email/tin nhắn ra ngoài, sửa file, chạy lệnh, đổi quyền) đi qua Policy Engine độc lập ngoài LLM; AI tuyệt đối không thể tự nâng quyền hoặc tự duyệt mức `red`.

- [ ] **SEC-06 — Bỏ JWT dài hạn trên URL Query String**
  - **File:** `backend/src/middleware/auth.ts:29-40, 109-113`
  - **Yêu cầu:** Chuyển sang HttpOnly Cookie hoặc short-lived signed token (hạn 60 giây) cho `/api/events` và media URLs.

- [ ] **SEC-08 — Thêm bảng `audit_logs` append-only**
  - **Yêu cầu:** Ghi nhận toàn bộ thao tác nhạy cảm (đăng nhập, phê duyệt, đổi cấu hình, lệnh thực thi AI, truy cập web, chi phí) để kiểm toán.

---

## PHASE 3 — P2 & P3: MULTI-AGENT NÂNG CAO, BỘ NHỚ RAG & VẬN HÀNH QUY MÔ LỚN (ĐẠT LEVEL 5)

- [ ] **DAG Context Passing giữa các task phụ thuộc**
  - **File:** `backend/src/routes/worker.ts:313-358`, `worker/src/prompts.ts:110-159`
  - **Yêu cầu:** Khi Worker claim Task B có `depends_on: [Task A]`, tự động nạp tóm tắt `output_text`, `output_files` và PR link của Task A vào ngữ cảnh thực thi của Task B.

- [ ] **Sửa fallback tự động `approve` khi AI CEO Batch Review lỗi JSON**
  - **File:** `worker/src/index.ts:322-333`
  - **Vấn đề:** Khi LLM review lỗi parse JSON, code hiện tại mặc định gán `decision = 'approve'`.
  - **Yêu cầu sửa:** Nếu parse lỗi thì retry hoặc giữ ở `CEO_REVIEW` / chuyển `BLOCKED` báo Giám đốc, không tự động duyệt.

- [ ] **Cho phép AI CEO đề xuất tạo nhân sự AI mới có kiểm soát**
  - **Yêu cầu:** Bổ sung luồng trong Auto-CEO đề xuất tạo nhân sự mới (kèm vai trò, công cụ, ngân sách) → tạo yêu cầu phê duyệt cho Giám đốc (tôn trọng cờ `allow_ceo_hire`).

- [ ] **Bộ nhớ ngữ nghĩa (`pgvector`) & Bộ nhớ riêng theo từng nhân sự AI**
  - **File:** Migration mới, `backend/src/db/postgresRepo.ts:519-556`, `backend/src/utils/orchestration.ts:263-348`
  - **Yêu cầu:** Bật extension `pgvector` trên PostgreSQL 16, bổ sung cột `agent_id` và vector embedding cho `knowledge`, thay tìm kiếm substring trong RAM bằng Hybrid Search (semantic + keyword), và chỉ nạp tri thức đã kiểm chứng (`verified = true`) vào bộ nhớ dài hạn.

- [ ] **Tách Zalo & Email Scheduler ra Channel Worker riêng + Object Storage + Backup/Monitoring**
  - **Yêu cầu:** Tách `startZaloScheduler` và `startEmailScheduler` khỏi process Backend API; chuyển `backend/uploads` sang S3/R2; thiết lập `pg_dump` tự động hằng ngày lên S3/R2; thiết lập CI/CD GitHub Actions và cảnh báo Monitoring (Telegram/Zalo).

- [ ] **Chạy lại toàn bộ 10 bài kiểm thử E2E (`docs/audit/E2E_TEST_REPORT.md`)**
  - **Nghiệm thu cuối cùng:** Tất cả **TEST 01 → TEST 10** (bao gồm kiểm thử tải 5 / 10 / 20 tác vụ đồng thời và kiểm thử bảo mật) đều đạt **PASS** có log/bằng chứng thực tế trên VPS.
