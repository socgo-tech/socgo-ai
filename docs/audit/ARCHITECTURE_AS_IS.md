# KIẾN TRÚC HỆ THỐNG HIỆN TẠI (ARCHITECTURE AS-IS)

Tài liệu này mô tả chính xác kiến trúc đang vận hành trong mã nguồn `socgo-ai/` tại thời điểm kiểm toán (11/12/2026), phân biệt rõ thành phần chạy trên VPS, thành phần phụ thuộc máy tính cá nhân và các điểm đứt gãy trong luồng tự động hóa.

---

## 1. Sơ đồ kiến trúc tổng thể hiện tại

```mermaid
flowchart TD
    Director["Giám đốc (Trình duyệt PC/Mobile)"]
    Frontend["Frontend SPA (React 19 + Vite + Tailwind)\nCổng 5175 / Static build"]
    Bridge["window.socgo Bridge (19+ hàm JS)"]

    subgraph VPS["Hạ tầng VPS (docker-compose.yml)"]
        Backend["Backend API (Node 22 + Express + TS)\nCổng 127.0.0.1:4000\nSSE /api/events"]
        PG["PostgreSQL 16 Alpine\n(14 migrations, RPC claim_next_task)"]
        ZaloSched["Zalo Scheduler (zca-js)\nChạy trong process Backend"]
        EmailSched["Email Scheduler (SMTP/IMAP)\nChạy trong process Backend"]
        Uploads["Local Disk: backend/uploads/"]
    end

    subgraph PC["Máy tính cá nhân Windows (May-Anh-Hai)"]
        Worker["SocGO CLI Worker (worker/src/index.ts)\nPoll 5s | Heartbeat 30s | Max 10 concurrent"]
        CLIs["CLI Tools (OAuth cá nhân)\nclaude / codex / gemini\n(bypassPermissions / yolo / shell:true)"]
        Workspace["C:\\Users\\dell\\SocGO-Workspace\\"]
        ManualIDE["Antigravity IDE (Thủ công)\ndocs/tasks/*.md"]
        ManualGPT["ChatGPT Web (Thủ công)\ndocs/tasks/*.chatgpt.md"]
        ManualBrowser["Trình duyệt người dùng (Thủ công)\nTask BLOCKED"]
    end

    Director --> Frontend
    Frontend --> Bridge
    Frontend -- "REST API + SSE (JWT)" --> Backend
    Backend --> PG
    Backend --> Uploads
    Backend --> ZaloSched
    Backend --> EmailSched
    EmailSched -. "spawn('claude') LỖI trong Docker" .-> Backend

    Worker -- "HTTP Poll + x-worker-token" --> Backend
    Worker --> CLIs
    CLIs --> Workspace
    Backend -. "Route code -> WAITING_ANTIGRAVITY" .-> ManualIDE
    Backend -. "Route content/image -> WAITING_CHATGPT" .-> ManualGPT
    Worker -. "Route browser -> BLOCKED" .-> ManualBrowser
```

---

## 2. Chi tiết từng thành phần (As-Is)

### 2.1. Frontend (`frontend/`)
- **Công nghệ:** React 19, TypeScript 5.7, Vite 6.2, Tailwind CSS 3.4, shadcn/ui (Radix), React Router v7 (`frontend/package.json`).
- **Màn hình:** 10 nhóm trang chính (`Dashboard`, `Ceo`, `Projects`, `Tasks` Kanban, `People`, `Approvals`, `Knowledge`, `Reports`, `Settings`) + 4 phân hệ nghiệp vụ mở rộng (`Zalo`, `Email`, `Social`, `CRM`) (`frontend/src/App.tsx`).
- **Realtime:** Kết nối Server-Sent Events tới `/api/events?token=<JWT>` qua `RealtimeContext.tsx`.
- **Cầu nối AI:** Gắn `window.socgo` (`frontend/src/lib/socgoBridge.ts`) cho phép thao tác từ console/extension trình duyệt khi đã đăng nhập.
- **Đóng gói:** Chưa có `Dockerfile` hoặc cấu hình Nginx/Caddy trong repository.

### 2.2. Backend (`backend/`)
- **Công nghệ:** Node.js 22 (ESM), Express 4.21, TypeScript, Zod, `pg` (`Pool` tối đa 15 kết nối), `helmet`, `cors`, `compression`, `express-rate-limit`, `multer`, `zca-js`, `nodemailer`, `imapflow`, `mailparser`.
- **Lớp truy cập DB (`backend/src/db/pgClient.ts`):** Tự xây dựng query builder kiểu Supabase-compatible (`PgQueryBuilder`) chạy trực tiếp trên PostgreSQL `pg.Pool`, hỗ trợ `rpc()` và tự động hóa migration từ `backend/db/*.sql` (`backend/src/db/migrate.ts`).
- **Xác thực:**
  - Người dùng: JWT HMAC-SHA256 tự ký (`backend/src/middleware/auth.ts`), hạn 7 ngày, mật khẩu băm bằng `scrypt` (`migrate.ts:8-22`). Chỉ có duy nhất 1 vai trò `director`.
  - Worker: Header `x-worker-token` so sánh `timingSafeEqual` (`backend/src/middleware/workerAuth.ts`).
- **Schedulers chạy chung process Backend:**
  - `startZaloScheduler()` (`backend/src/zalo/zaloScheduler.ts`): Gửi tin nhắn/kết bạn/đăng nhóm Zalo bằng `zca-js`, có khung giờ an toàn 07:00–21:00 UTC+7 và kiểm tra `approval.status === 'approved'`.
  - `startEmailScheduler()` (`backend/src/email/emailScheduler.ts`): Gửi chiến dịch SMTP, đồng bộ IMAP và gọi `generateEmailAutoReply()`.

### 2.3. Database (`backend/db/`)
- **Hệ quản trị:** PostgreSQL 16 Alpine (`docker-compose.yml`), 14 file migration (`001` → `014`).
- **Cơ chế hàng đợi:** Dùng 2 PostgreSQL RPC sử dụng `FOR UPDATE SKIP LOCKED`:
  - `claim_next_task(p_company_id, p_worker_id)` (`005_worker_speed.sql`): Kiểm tra `worker_enabled`, `status = 'QUEUED'`, toàn bộ `depends_on` ở trạng thái `COMPLETED`, và task `autonomy = 'red'` phải có `approvals.status = 'approved'`.
  - `claim_next_ceo_message(p_company_id)` (`004_workers.sql`): Claim tin nhắn `director` có `status = 'new'` và chuyển sang `read`.
- **Không có:** Redis, BullMQ, `pgvector`.

### 2.4. Execution Worker (`worker/`)
- **Chức năng duy nhất:** Polling HTTP mỗi 5 giây tới Backend (`worker/src/index.ts:772-774`) để thực thi 4 vòng lặp:
  1. `handleAutoCeo`: Claim tin nhắn Giám đốc → gọi CLI tạo JSON kế hoạch → gửi `/api/worker/ceo/reply` tạo thẻ kế hoạch + phê duyệt `red`.
  2. `runClaimedTask`: Claim tối đa `max_concurrency` (mặc định 3, tối đa 10) phiếu `QUEUED` → kiểm tra guardrail `classifyNonWorkerTask` → gọi CLI (`claude`/`codex`/`gemini`) → upload file kết quả → gọi AI Reviewer (Haiku, 1 turn) → `CEO_REVIEW` hoặc `REWORK`.
  3. `handleCeoBatchReview`: Khi toàn bộ phiếu của một `plan_code` đã vào `CEO_REVIEW` → gọi CLI tổng hợp báo cáo Giám đốc + rút kinh nghiệm (`process_upgrades`).
  4. `handlePeriodicMonitor`: Mỗi 60s hỏi `/api/worker/monitor/check` (0-token); chỉ gọi LLM khi phát hiện sự cố.

---

## 3. Các điểm đứt gãy luồng thực thi (Execution Gaps)

| Loại công việc | Luồng thực tế hiện tại (As-Is) | Điểm đứt gãy |
|---|---|---|
| **Lập trình / Sửa code / UI / API / SQL** | `classifyTaskRouting` → `WAITING_ANTIGRAVITY` → ghi `docs/tasks/<CODE>.md` | Worker bỏ qua hoàn toàn; đòi hỏi con người mở IDE Antigravity làm thủ công. |
| **Viết content / Thiết kế hình ảnh** | `classifyTaskRouting` → `WAITING_CHATGPT` → ghi `docs/tasks/<CODE>.chatgpt.md` | Worker bỏ qua hoàn toàn; `runImageExecutorPoC` trả `supported: false`. |
| **Thao tác trình duyệt / Facebook / Zalo / MXH** | `classifyNonWorkerTask` → `BLOCKED` (`"Giao AI CEO làm bằng trình duyệt"`) | Không có Browser Worker; phải làm thủ công. |
| **Phân tích / Nghiên cứu / Tài liệu nội bộ** | Worker claim → chạy CLI trong thư mục trống → nộp Markdown | Hoạt động tự động, nhưng chạy trên PC Windows cá nhân không có Sandbox. |
| **Chiến dịch Zalo / Email** | Backend scheduler chạy sau khi Giám đốc duyệt | Hoạt động trên VPS (riêng AI trả lời Email bị lỗi gọi `claude` CLI trong Docker). |
