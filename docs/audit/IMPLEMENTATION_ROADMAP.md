# LỘ TRÌNH NÂNG CẤP CHI TIẾT LÊN LEVEL 5 (IMPLEMENTATION ROADMAP)

Lộ trình được thiết kế theo nguyên tắc **tận dụng tối đa mã nguồn hiện có** (`React + Express + PostgreSQL + Approval/Task model`), xử lý dứt điểm các rủi ro **P0** trước rồi mới mở rộng năng lực thực thi **P1 → P2 → P3**.

---

## Tổng quan lộ trình (4 Giai đoạn — 8 đến 12 tuần)

```mermaid
flowchart LR
    P1["Giai đoạn 1 (Tuần 1-2)\nP0: Vá bảo mật &\nChạy 24/7 trên VPS"]
    P2["Giai đoạn 2 (Tuần 3-5)\nP1: AI Provider Gateway &\nCoding Worker Sandbox"]
    P3["Giai đoạn 3 (Tuần 6-8)\nP1: Browser Worker VPS\n(Playwright + noVNC)"]
    P4["Giai đoạn 4 (Tuần 9-12)\nP2-P3: Multi-Agent DAG,\npgvector RAG & Scale"]

    P1 --> P2 --> P3 --> P4
```

---

## Giai đoạn 1 (Tuần 1–2): Vá bảo mật P0 & Đưa toàn bộ hệ thống lên VPS 24/7
**Mục tiêu:** Đạt trạng thái an toàn sản xuất cơ bản, loại bỏ 100% sự phụ thuộc máy tính cá nhân Windows.

1. **Vá ngay các lỗ hổng P0 (`SECURITY_AUDIT.md`):**
   - Bỏ fallback key hardcode trong `backend/src/zalo/crypto.ts` (bắt buộc cấu hình khóa 32-byte khi chạy production).
   - Bổ sung Zod validation whitelist cho tất cả `PATCH` routes trong `backend/src/social/socialRouter.ts` (và rà soát `zaloRouter`, `emailRouter`, `crmRouter`).
   - Loại bỏ `process.env` chứa `WORKER_TOKEN` khỏi tiến trình con CLI trong `worker/src/cliRunner.ts`; bỏ `shell: true`.
   - Sửa lỗi `backend/src/email/emailAiReply.ts` gọi `spawn('claude')` trong container Backend (chuyển sang gọi AI Provider Gateway).
2. **Đóng gói Docker & Triển khai VPS 24/7:**
   - Viết `frontend/Dockerfile` (Nginx), `worker/Dockerfile` (non-root user, giới hạn tài nguyên), cấu hình Reverse Proxy (Caddy/Nginx + TLS).
   - Bổ sung **Redis 7** vào `docker-compose.yml`.
   - Thiết lập Backup PostgreSQL tự động hằng ngày lên R2/S3 và cảnh báo sức khỏe hệ thống (Uptime/Telegram).
   - Thiết lập GitHub Actions CI cơ bản (`typecheck`, `build` cho cả `backend`, `frontend`, `worker`).
3. **Tiêu chí nghiệm thu Giai đoạn 1:**
   - Tắt máy tính cá nhân của Giám đốc, toàn bộ Frontend + Backend + PostgreSQL + Redis + Worker vẫn chạy ổn định 24/7 trên VPS.
   - 0 lỗ hổng P0 còn tồn đọng.

---

## Giai đoạn 2 (Tuần 3–5): AI Provider Gateway & Coding Worker thực tế (Chạm LEVEL 3)
**Mục tiêu:** AI thực sự lập trình được End-to-End (clone, sửa code, chạy test/build, tạo branch & PR) và kiểm soát chi phí/token chặt chẽ.

1. **Xây dựng AI Provider Gateway:**
   - Tích hợp SDK chính thức: `@anthropic-ai/sdk`, `openai`, `@google/genai` (song song tùy chọn CLI adapter).
   - Triển khai **Fallback đa chiều** (Claude ↔ OpenAI ↔ Gemini) + retry exponential backoff khi lỗi 429/5xx/timeout.
   - Tạo bảng `ai_usage_logs`, ghi nhận `input_tokens`, `output_tokens`, `cost_usd` theo `agent_id` / `project_id` / `task_id` và **cưỡng chế cứng** `monthly_budget` + `alert_threshold`.
   - Tích hợp Image Generation API chính thức thay thế `runImageExecutorPoC`.
2. **Xây dựng Coding Worker (Docker Sandbox):**
   - Chạy mỗi tác vụ code trong container cô lập (`--cpus`, `--memory`, network whitelist, không quyền root).
   - Tích hợp GitHub App / Fine-grained PAT (cấm push thẳng `main`).
   - Luồng tự động: `git clone` → tạo branch `ai/<task-code>` → đọc/sửa code → chạy `typecheck` / `lint` / `test` / `build` → tự sửa lỗi tối đa N vòng → `git commit` + `push` → mở Pull Request qua GitHub API → đọc kết quả CI → báo cáo AI CEO.
   - Bỏ cơ chế ép `WAITING_ANTIGRAVITY` mặc định đối với các repo đã đăng ký cho Coding Worker (chỉ giữ `WAITING_ANTIGRAVITY` như lựa chọn dự phòng khi Giám đốc muốn tự làm trên IDE).
3. **Tiêu chí nghiệm thu Giai đoạn 2:**
   - **TEST 02 (AI lập trình)** đạt **PASS** trên repository thử nghiệm (có commit, test pass, Pull Request thật).
   - **TEST 09 (Provider lỗi/fallback)** đạt **PASS**.

---

## Giai đoạn 3 (Tuần 6–8): Browser Worker trên VPS + RBAC + BullMQ (Đạt LEVEL 4)
**Mục tiêu:** AI điều khiển được trình duyệt linh hoạt trên VPS 24/7 có Giám đốc giám sát từ xa qua noVNC, và nâng cấp hàng đợi nhiệm vụ.

1. **Xây dựng Browser Worker (Playwright + Chromium + Xvfb + noVNC):**
   - Đóng gói Docker container chạy Playwright + Chromium headless/headed trên Xvfb + noVNC bảo vệ bằng token phiên ngắn hạn.
   - Xây dựng AI Browser Control Loop (đọc Accessibility Tree/DOM + Screenshot → hành động → kiểm tra kết quả → upload/download file).
   - Quản lý phiên đăng nhập được cấp phép (storageState mã hóa AES-256-GCM).
   - Triển khai cơ chế **Human Handoff**: khi gặp 2FA hoặc cần xác thực bổ sung, Worker tạm dừng phiên và gửi link noVNC Live View cho Giám đốc thao tác trực tiếp rồi bàn giao lại.
2. **Nâng cấp Hàng đợi & Lịch vận hành (BullMQ trên Redis):**
   - Chuyển task queue sang BullMQ (`queue:ceo`, `queue:coding`, `queue:browser`, `queue:general`), hỗ trợ Priority Queue, retry exponential backoff, và hủy job từ xa (`EMERGENCY_STOP` kill ngay container đang chạy).
   - Kích hoạt thực sự `company_settings.schedules` bằng BullMQ Repeatable Jobs.
3. **RBAC & Prompt Injection Defense:**
   - Triển khai RBAC (`director`, `admin`, `operator`, `viewer`) và token theo phạm vi từng Worker.
   - Tách Policy Engine độc lập kiểm tra mọi hành động gửi ngoài/tool call; thêm bảng `audit_logs` append-only.
4. **Tiêu chí nghiệm thu Giai đoạn 3:**
   - **TEST 03 (AI điều khiển trình duyệt)**, **TEST 05 (Khôi phục nhiệm vụ)**, **TEST 06 (Phê duyệt)** và **TEST 10 (Bảo mật)** đều đạt **PASS**.

---

## Giai đoạn 4 (Tuần 9–12): Multi-Agent nâng cao, Bộ nhớ Semantic RAG & Tối ưu chịu tải (Đạt LEVEL 5)
**Mục tiêu:** Hệ điều hành doanh nghiệp AI hoàn chỉnh, tự phối hợp đa phòng ban, học hỏi có kiểm chứng và sẵn sàng mở rộng 20–50 AI đồng thời.

1. **Multi-Agent Orchestration hoàn chỉnh:**
   - Tự động truyền `output_text`, `output_files`, PR link của task tiền nhiệm sang `inputs` của task kế nhiệm (DAG Context Passing).
   - Bổ sung quyền đề xuất tuyển nhân sự AI mới cho AI CEO (tạo bản ghi `pending_approval` kèm vai trò, công cụ, ngân sách riêng → Giám đốc duyệt).
   - Tách Zalo Scheduler và Email Scheduler ra khỏi Backend API sang Channel Worker riêng.
2. **Bộ nhớ ngữ nghĩa (`pgvector`) & Kiểm chứng tri thức:**
   - Bật `pgvector` trên PostgreSQL 16, bổ sung embeddings cho bảng `knowledge` và cột `agent_id` cho bộ nhớ riêng từng nhân sự AI.
   - Áp dụng quy trình kiểm chứng trước khi nâng hạng tri thức `verified = true`.
3. **Kiểm thử tải & Nghiệm thu LEVEL 5:**
   - Chạy đầy đủ bộ 10 bài test E2E (**TEST 01 → TEST 10**), bao gồm **TEST 08** ở các mức 5, 10, 20 tác vụ đồng thời trên VPS thật.
   - Chuyển `uploads` sang Object Storage (R2/S3) và Redis Pub/Sub cho SSE để sẵn sàng scale ngang nhiều Backend/Worker node.
