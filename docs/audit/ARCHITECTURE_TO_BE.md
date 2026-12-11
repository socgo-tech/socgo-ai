# KIẾN TRÚC MỤC TIÊU HỆ THỐNG SOCGO AI OFFICIAL (ARCHITECTURE TO-BE — LEVEL 5)

Kiến trúc mục tiêu này **tận dụng tối đa mã nguồn hiện có** (Frontend React, Backend Express, PostgreSQL schema, mô hình Approval 3 mức, SSE Realtime) và bổ sung có chọn lọc các module còn thiếu để đưa hệ thống từ **LEVEL 2** lên **LEVEL 5** (Hệ điều hành doanh nghiệp bằng AI, có kiểm soát, vận hành 24/7 trên VPS).

---

## 1. Nguyên tắc kiến trúc mục tiêu

1. **Một AI CEO duy nhất cấp công ty:** Giám đốc chỉ giao việc cho AI CEO. AI CEO phân tích, lập kế hoạch, phân bổ cho AI PM / Nhân sự AI chuyên môn, giám sát, nghiệm thu và báo cáo.
2. **Thực thi 100% trên VPS / Cloud 24/7:** Không phụ thuộc máy tính cá nhân hay trình duyệt của Giám đốc.
3. **Mọi Worker đều chạy trong môi trường cô lập (Docker Sandbox):** Không chạy CLI tự do trên máy host; kiểm soát filesystem, network egress, CPU/RAM và thời gian thực thi.
4. **Phân tầng thực thi rõ ràng:** Tách Control Plane (Backend API + Orchestrator) khỏi Execution Plane (Coding Worker, Browser Worker, General/CLI Worker, Channel Worker).
5. **Kiểm soát rủi ro & Chi phí cứng (Hard Guardrails):** Mọi hành động rủi ro cao (`red`), vượt ngân sách, gửi ra ngoài hoặc deploy production đều bị chặn ở tầng Orchestrator/Policy Engine cho đến khi Giám đốc phê duyệt.

---

## 2. Sơ đồ kiến trúc mục tiêu (To-Be)

```mermaid
flowchart TD
    Director["Giám đốc (Web/Mobile + noVNC Live View)"]
    Proxy["Reverse Proxy (Nginx / Caddy + TLS/SSL)"]
    Frontend["Frontend SPA (React 19 + Realtime SSE)"]

    subgraph ControlPlane["Control Plane (VPS Core)"]
        Backend["Backend API + Policy Engine + RBAC\n(Express + TypeScript)"]
        Orchestrator["Orchestrator & DAG Scheduler\n(BullMQ + Cron + Context Passing)"]
        AIGateway["AI Provider Gateway\n(Anthropic / OpenAI / Gemini SDK + CLI)\nFallback + Token/Cost Metering + Budget Cap"]
        PG["PostgreSQL 16 + pgvector\n(Core DB + Semantic Memory/RAG)"]
        Redis["Redis 7\n(BullMQ Queues, Locks, Pub/Sub, Rate Limit)"]
    end

    subgraph ExecutionPlane["Execution Plane (VPS Worker Nodes — Docker Sandbox)"]
        CodingW["Coding Worker (Sandboxed Container)\nGitHub App/PAT + Git + Test/Lint/Build + PR"]
        BrowserW["Browser Worker (Playwright + Chromium)\nAI DOM/Vision Loop + Persistent Encrypted Profile\n+ noVNC Human Handoff"]
        GeneralW["General / API / File Worker\n(Research, Docs, Data, Image API)"]
        ChannelW["Channel Worker (Tách khỏi Backend)\nZalo (zca-js), Email (SMTP/IMAP), Social APIs"]
    end

    subgraph Observability["Giám sát & An toàn"]
        Monitor["Prometheus + Grafana + Alert (Telegram/Zalo)"]
        Backup["pg_dump + Offsite Backup (S3/R2)"]
        Audit["Immutable Audit Log + Kill Switch"]
    end

    Director --> Proxy --> Frontend
    Proxy --> Backend
    Director -. "HTTPS/WSS (khi cần xác thực)" .-> BrowserW

    Backend --> PG
    Backend --> Redis
    Backend --> Orchestrator
    Orchestrator --> Redis
    Orchestrator --> AIGateway
    Orchestrator --> Audit

    Redis --> CodingW
    Redis --> BrowserW
    Redis --> GeneralW
    Redis --> ChannelW

    CodingW --> AIGateway
    BrowserW --> AIGateway
    GeneralW --> AIGateway
    ChannelW --> AIGateway

    CodingW --> PG
    BrowserW --> PG
    GeneralW --> PG
```

---

## 3. Thiết kế chi tiết các module cần bổ sung/nâng cấp

### 3.1. AI Provider Gateway (`backend/src/ai/` hoặc service riêng)
- **Đa phương thức chính thức:** Hỗ trợ đồng thời **REST API/SDK chính thức** (`@anthropic-ai/sdk`, `openai`, `@google/genai`) cho chạy 24/7 trên VPS và **CLI Adapter** (tùy chọn cho các node có đăng nhập thuê bao hợp lệ).
- **Model Routing theo nhiệm vụ:**
  - AI CEO Planning / Architecture / Complex Code: Claude Sonnet / Opus hoặc GPT-5 / Gemini Pro.
  - AI Reviewer / Classification / Email Reply / Triage: Claude Haiku / GPT-4o-mini / Gemini Flash.
  - Image Generation: OpenAI Image API / Gemini Imagen API (thay thế `runImageExecutorPoC`).
- **Circuit Breaker & Fallback đa chiều:** Khi Provider A timeout, 429 (hết quota) hoặc 5xx → tự động retry exponential backoff và fallback sang Provider B theo chính sách từng vai trò.
- **Metering & Budget Enforcement:** Lưu bảng `ai_usage_logs` (`agent_id`, `project_id`, `task_id`, `provider`, `model`, `input_tokens`, `output_tokens`, `cost_usd`). Tự động chặn và báo Giám đốc khi chạm `alert_threshold` (80%) hoặc `monthly_budget` (100%).

### 3.2. Orchestrator & DAG Context Engine (BullMQ + Redis)
- Chuyển từ HTTP polling đơn thuần sang **BullMQ trên Redis** với các hàng đợi phân loại: `queue:ceo`, `queue:coding`, `queue:browser`, `queue:general`, `queue:review`.
- **Priority Queue:** Hỗ trợ độ ưu tiên (`critical`, `high`, `normal`, `low`) và deadline SLA.
- **Context Passing giữa các task phụ thuộc:** Khi Task B phụ thuộc Task A (`depends_on`), Orchestrator tự động đính kèm tóm tắt `output_text`, `output_files` và git branch/PR của Task A vào ngữ cảnh đầu vào của Task B.
- **Cron Scheduler thực tế:** Kích hoạt `company_settings.schedules` qua BullMQ Repeatable Jobs (báo cáo sáng, kiểm tra KPI, giám sát hệ thống).
- **Remote Cancel & Pause:** Hỗ trợ hủy ngay job đang chạy thông qua Redis Pub/Sub tới đúng Worker đang giữ lock.

### 3.3. Coding Worker (Sandboxed Container)
- **Kiến trúc thực thi:** Chạy trong container cô lập (`--network=restricted`, `--cpus`, `--memory`, không mount host filesystem nhạy cảm).
- **Quy trình End-to-End tự động:**
  1. Nhận task từ `queue:coding` (gồm `repo_url`, `base_branch`, `acceptance_criteria`).
  2. Xác thực GitHub bằng GitHub App / Fine-grained PAT (chỉ cấp quyền trên repo được phép, **cấm push thẳng `main`**).
  3. Clone repo vào workspace tạm, tạo branch `ai/<task-code>-<slug>`.
  4. Chạy Coding Agent (Claude Code / Codex / Agent SDK với Tool Calling có giới hạn thư mục và lệnh whitelist).
  5. Tự chạy `npm run typecheck`, `npm run lint`, `npm test`, `npm run build`. Nếu lỗi → đọc stderr/log → tự sửa (tối đa N vòng) → test lại.
  6. Tạo commit có cấu trúc, push branch, mở Pull Request qua GitHub API kèm diff summary và kết quả test.
  7. Đọc trạng thái GitHub Actions CI; gửi báo cáo + link PR về AI CEO để duyệt (merge/deploy production luôn là mức `red` cần Giám đốc duyệt).

### 3.4. Browser Worker (Playwright + Chromium + noVNC trên VPS)
- **Thực thi 24/7 trên VPS:** Container Linux chạy `Xvfb` + Chromium + Playwright + `x11vnc`/`noVNC` (bảo vệ bằng token phiên tạm thời qua Reverse Proxy).
- **AI Control Loop (Linh hoạt theo tình huống):**
  - Chụp DOM accessibility tree + screenshot → gửi Vision/LLM → quyết định hành động (`click`, `fill`, `scroll`, `upload`, `download`, `extract`) → xác minh trạng thái sau mỗi bước.
- **Session & Human Handoff:**
  - Lưu Playwright storageState/profile mã hóa AES-256-GCM cho các tài khoản được cấp phép.
  - Khi gặp 2FA, đăng nhập mới hoặc yêu cầu xác minh bổ sung → **tạm dừng phiên**, tạo thông báo/approval cho Giám đốc kèm link **noVNC Live View** để con người trực tiếp thao tác xác thực, sau đó trả quyền tiếp tục cho Worker. (Tuyệt đối không vượt CAPTCHA hay chống bot).

### 3.5. Bộ nhớ ngữ nghĩa (PostgreSQL + `pgvector`)
- Bật extension `pgvector` ngay trên PostgreSQL 16 hiện có (không cần dựng thêm DB mới).
- Bổ sung bảng `memory_embeddings` và cột `agent_id` trên bảng `knowledge` để tách rõ: Bộ nhớ AI CEO, Bộ nhớ công ty, Bộ nhớ dự án, Bộ nhớ riêng từng nhân sự AI, và Kho tri thức quy trình.
- Quy trình ghi nhớ dài hạn: Mọi bài học tự động (`verified = false`) phải qua bước kiểm chứng (AI CEO / Giám đốc duyệt hoặc đối chiếu không mâu thuẫn) trước khi nâng hạng `verified = true`.

### 3.6. Bảo mật, RBAC & Policy Engine
- **RBAC:** Tách quyền `director`, `admin`, `operator`, `viewer` và `service_worker` (mỗi loại Worker chỉ có token phạm vi tối thiểu).
- **Prompt Injection Defense:** Tách biệt System Instructions khỏi dữ liệu không tin cậy (email khách, nội dung web, mã nguồn repo ngoài) bằng delimiter rõ ràng; mọi hành động ghi/gửi/thực thi lệnh nguy hiểm đều đi qua Policy Engine độc lập ngoài LLM.
- **Immutable Audit Log:** Ghi nhận toàn bộ thao tác AI, lệnh shell, URL truy cập, chi phí, thay đổi quyền hạn vào bảng `audit_logs` chỉ ghi thêm (append-only).
