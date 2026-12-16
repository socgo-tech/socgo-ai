# SOCGO AI CEO 2.0 — Báo cáo Kiểm toán Bước 05/48: Cô lập môi trường thực thi (Sandbox)

- **SHA gốc (`main`):** `fccdee45f3081fdf2a21be8c09c41bfd2a339b45`
- **Nhánh phát triển:** `feature/ceo-step05-sandbox` (chỉ chỉnh sửa & kiểm thử local cô lập; chưa push, chưa tạo PR, chưa merge `main`, chưa deploy VPS)
- **Phạm vi:** Chỉ Bước 05/48 — Cô lập môi trường thực thi (`sandbox` / `staging` / `production`), không viết lại nghiệp vụ, không chạm Bước 06–08.

---

## 1. Hiện trạng trước khi triển khai
- `backend/src/index.ts` chạy `runMigrations()` và khởi tạo 9 tác vụ nền ngay khi khởi động mà chưa kiểm tra biến môi trường cô lập `SOCGO_ENV` hay tính đầy đủ của cấu hình DB/uploads.
- `emailScheduler.ts` (L483) và `zaloScheduler.ts` (L543) mới kiểm tra `DRY_RUN` ở mức tick scheduler, nhưng các đường gọi trực tiếp (`emailService.ts`, `facebookPublisher.ts`, `videoPublishers.ts`, `browserJobs.ts`) chưa có cổng quyết định tập trung.
- `workerAuth.ts` chỉ kiểm tra `x-worker-token`, chưa có kiểm tra khớp môi trường giữa Backend và Worker (`x-socgo-env`).
- Chưa có stack Docker Compose Sandbox cô lập riêng (`internal: true` network), chưa có chỉ báo môi trường chỉ đọc trên giao diện, và chưa có nhật ký kiểm toán Sandbox (`SIMULATED` / `BLOCKED`) tách khỏi dữ liệu thật.

## 2. Kiến trúc sau khi triển khai
- **Hợp đồng môi trường dùng chung (`SOCGO_ENV` ∈ `sandbox | staging | production`):**
  - `backend/src/sandbox/envPolicy.ts` và bản đối xứng `worker/src/sandbox/envPolicy.ts`.
  - Quy tắc nghiêm ngặt nhất có hiệu lực: `DRY_RUN=1/true` và `NODE_ENV=test` luôn cấm tác động thật; không bao giờ dùng `NODE_ENV=production` để mở khóa gửi thật; thiếu/sai `SOCGO_ENV` hoặc thiếu `DATABASE_URL`/`uploadsDir` dừng ngay trước `runMigrations()` và 9 scheduler.
- **Cổng quyết định tập trung & Nhật ký kiểm toán (`backend/src/sandbox/executionGuard.ts`):**
  - `decideSideEffect()` quyết định `ALLOW_REAL | SIMULATED | BLOCKED`, chặn kênh không xác định hoặc thiếu adapter giả (fail-closed), không fallback từ giả sang thật, không lưu PII/bí mật thật (`sanitizeFakeTargetId`).
  - `SandboxAuditStore` lưu JSONL cô lập theo biến `SOCGO_SANDBOX_AUDIT_LOG`, phục hồi sau restart mà không trộn vào báo cáo thật hay kho tri thức thật.
- **Adapter giả xác định (`backend/src/sandbox/simulatedAdapters.ts`):**
  - Mô phỏng Zalo, Email, Facebook (không sinh `permalink_url` thật giả mạo), TikTok/YouTube/Browser, AI/Media (ChatGPT/Gemini/Claude/Flow/CLI, `VIDEO8` fixture MP4 hoặc `BLOCKED` khi thiếu công cụ), và tác vụ nội bộ (CRM, URL fetch, ASR, connection test).
- **Cô lập liên môi trường Backend ↔ Worker:**
  - `worker/src/api.ts` gửi header `x-socgo-env` trên mọi request; `backend/src/middleware/workerAuth.ts` trả `403 WORKER_ENV_MISMATCH / WORKER_ENV_MISSING` nếu Worker khác môi trường hoặc bản cũ thiếu định danh.
- **Hạ tầng Sandbox cục bộ độc lập:**
  - `docker-compose.sandbox.yml` (`name: socgo-ceo-sandbox`, mạng `sandbox_isolated` với `internal: true` chặn hoàn toàn kết nối ra internet, DB riêng `socgo_sandbox_db`, thư mục `./.sandbox-data/`, chỉ mở loopback `127.0.0.1:4100`) và `.env.sandbox.example`.
- **Chỉ báo UI chỉ đọc (`frontend/src/components/AppShell.tsx`):**
  - Đọc `/api/health` (`environment.banner_text`) hiển thị thanh cảnh báo cố định `"MÔ PHỎNG — Không gửi hoặc đăng thật"` (không có công tắc chuyển môi trường trên UI).

## 3. Ma trận đường gọi (Call-Site Audit Matrix)
| Khu vực | Điểm vào / Tệp | Tác động thật có thể xảy ra | Kiểm soát cuối | Phương án mô phỏng / Chặn | Test |
|---|---|---|---|---|---|
| Khởi động | `backend/src/index.ts` | Migration & 9 scheduler | `assertStartupEnvironmentSafe()` trước `runMigrations()` | Dừng trước migration nếu thiếu `SOCGO_ENV`/`DATABASE_URL` | S01, S11 |
| Worker Auth | `backend/src/middleware/workerAuth.ts`, `worker/src/api.ts` | Giao dữ liệu dự án sang Worker sai môi trường | `verifyWorkerEnvironmentMatch()` | Trả `403 ENV_MISMATCH / WORKER_ENV_MISSING` | S03 |
| Email | `emailScheduler.ts`, `emailService.ts` | SMTP gửi thư, IMAP/SMTP verify | `isEmailDryRunMode()` + `decideSideEffect('email' / 'connection_test')` | Trả `<sim_email_*@sandbox.local>`, 0 SMTP/IMAP | S07, S13 |
| Zalo | `zaloScheduler.ts`, `simulatedAdapters.ts` | Gửi tin trực tiếp/nhóm/kết bạn/chiến dịch | `isZaloDryRunMode()` + `decideSideEffect('zalo')` | Trả `sim_zalo_*`, 0 SDK thật | S06, S16 |
| Facebook | `facebookPublisher.ts`, `simulatedAdapters.ts` | Đăng bài Meta Graph API | `decideSideEffect('facebook')` trước `publishToPage` | Trả `sim_fb_post_*`, `permalink_url: ''`, 0 Meta call | S08, S16 |
| TikTok / YouTube / Browser | `videoPublishers.ts`, `browserJobs.ts`, `simulatedAdapters.ts` | OAuth, upload video, mở Chrome thật | `decideSideEffect('tiktok'/'youtube'/'browser')` | `BLOCKED` khi thiếu adapter giả hoặc `SIMULATED` | S09 |
| AI & Công cụ Media | `worker/src/index.ts`, `simulatedAdapters.ts` | Gọi GPT/Gemini/Claude/Flow/CLI | `decideSideEffect('ai')` | Fixture gắn nhãn `MÔ PHỎNG`, cấm fallback sang thật | S04, S05, S10 |
| Emergency & RBAC | `executionGuard.ts` | Vượt dừng khẩn cấp hoặc thiếu quyền | Kiểm tra đầu tiên trong `decideSideEffect()` | `BLOCKED` (`EMERGENCY_STOP_ACTIVE` / `PERMISSION_DENIED`) | S12 |
| Staging & Production | `envPolicy.ts`, `executionGuard.ts` | Gửi ngoài danh sách đích thử | `stagingAllowlist` + `allowRealSideEffects` | Đích ngoài danh sách → `BLOCKED`; prod test qua spy | S15 |

## 4. Danh sách file tạo mới và chỉnh sửa
- **Tạo mới:**
  - `backend/src/sandbox/envPolicy.ts`
  - `backend/src/sandbox/executionGuard.ts`
  - `backend/src/sandbox/simulatedAdapters.ts`
  - `worker/src/sandbox/envPolicy.ts`
  - `backend/test/step05Sandbox.test.ts`
  - `docker-compose.sandbox.yml`
  - `.env.sandbox.example`
  - `docs/audit/STEP_05_SANDBOX.md`
- **Chỉnh sửa:**
  - `backend/src/index.ts`
  - `backend/src/middleware/workerAuth.ts`
  - `backend/src/email/emailScheduler.ts`
  - `backend/src/email/emailService.ts`
  - `backend/src/zalo/zaloScheduler.ts`
  - `backend/src/social/facebookPublisher.ts`
  - `worker/src/api.ts`
  - `frontend/src/components/AppShell.tsx`

## 5. Lưu ý nâng cấp khi triển khai lên VPS sau này (chưa triển khai ở Bước 05)
- Trước khi triển khai bản có Bước 05 lên VPS Production, bắt buộc khai báo `SOCGO_ENV=production` trong `backend/.env` và `worker/.env` (trình tự: cập nhật `.env` trên VPS → restart backend → restart worker) vì hệ thống **không tự mặc định `production`** để tránh rò rỉ gửi thật ngoài ý muốn.

## 6. Hướng dẫn khởi động Sandbox cô lập & Rollback
- **Khởi động Sandbox local (cô lập hoàn toàn với stack thật):**
  ```bash
  docker compose -f docker-compose.sandbox.yml up -d --build
  ```
- **Rollback / Dừng Sandbox an toàn (chỉ dừng stack `socgo-ceo-sandbox`, giữ nguyên bằng chứng & không chạm stack thật):**
  ```bash
  docker compose -f docker-compose.sandbox.yml stop
  ```
  *(Không chạy `down -v` để giữ lại tệp nhật ký `./.sandbox-data/uploads/sandbox-audit.jsonl` làm bằng chứng kiểm toán.)*

## 7. Kết quả xác minh Build, Typecheck & Kiểm thử (S01–S16)
- **Backend (`npm run typecheck && npm run build`):** PASS (0 lỗi TypeScript).
- **Worker (`npm run typecheck && npm run build`):** PASS (0 lỗi TypeScript).
- **Frontend (`npm run typecheck && npm run build`):** PASS (0 lỗi TypeScript, Vite production bundle build thành công).
- **Backend Test Suite (`npm test` — Vitest):** 4/4 file test PASS (`57 passed | 6 skipped`), trong đó:
  - `test/step05Sandbox.test.ts`: **16/16 kịch bản S01–S16 PASS** (`0 realAdapterCalls` xuyên suốt toàn bộ 16 kịch bản).
  - `test/facebookMarketingManager.test.ts`: **25/25 PASS**.
  - `test/zaloPersonalize.test.ts`: **12/12 PASS**.
  - `test/api.test.ts`: **4/4 PASS** (6 test cần DB thật bỏ qua do chạy không có DB thật).
- **Giới hạn đã ghi nhận trung thực:** Các kịch bản S01–S16 được kiểm thử ở mức unit/integration test cô lập (Vitest, không kết nối mạng ngoài, không chạm DB thật). Việc khởi chạy thực tế stack `docker-compose.sandbox.yml` với Postgres container + kiểm thử E2E trình duyệt trực tiếp trên `127.0.0.1:4100` chưa được thực thi trong phiên chạy sandbox này.
