# BÁO CÁO BÀN GIAO — SOCGO AI FACEBOOK MARKETING MANAGER V1.0

- **Nhánh triển khai (Feature Branch):** `feat/facebook-marketing-manager-v1`
- **Trạng thái merge:** Chưa merge vào `main` (chờ Giám đốc nghiệm thu & phê duyệt)
- **Phạm vi:** Nâng cấp module **Mạng xã hội → Facebook** (`/social/facebook`), Backend Graph API Client, Publishing Engine, Database Migration `065`, Brand Profile SOCGO, Nhân sự AI chuyên trách và bộ kiểm thử tự động Quality Gate.

---

## 1. Kết quả khảo sát mã nguồn hiện tại
- **Backend:** Express + TypeScript (`backend/src/social/`), lưu trữ PostgreSQL (`pgClient.ts` / `getPool()`), mã hóa AES-256-GCM sẵn có (`backend/src/zalo/crypto.ts`), hệ thống RBAC (`req.user`), Emergency Stop (`emergencyService.ts`).
- **Hạn chế trước nâng cấp:**
  - `facebookPublisher.ts` hardcode Graph API `v21.0`, không có atomic DB lock chống đăng trùng, không có trạng thái `unknown_result` khi timeout, không có `auto_publish_enabled` / `require_approval`, chưa tách `FacebookGraphClient`, chưa có bảng `social_publish_attempts`, `social_audit_logs`, `social_brand_profiles`.
  - Trang `/social/facebook` chỉ hỗ trợ dán token cơ bản, chưa có nút **"Kết nối Facebook API"** nâng cấp kênh URL đã lưu, chưa có Capability Gates, Health Check, cảnh báo hết hạn Token/Data Access, Brand Profile editor và Audit Logs.

## 2. Danh sách file đã tạo và chỉnh sửa
1. `backend/db/065_facebook_marketing_manager_v1.sql` *(tạo mới)*
2. `backend/src/social/types.ts` *(cập nhật)*
3. `backend/src/social/facebookGraphClient.ts` *(tạo mới)*
4. `backend/src/social/socialRepo.ts` *(cập nhật)*
5. `backend/src/social/facebookPublisher.ts` *(cập nhật)*
6. `backend/src/social/socialRouter.ts` *(cập nhật)*
7. `backend/test/facebookMarketingManager.test.ts` *(tạo mới)*
8. `frontend/src/types/index.ts` *(cập nhật)*
9. `frontend/src/lib/api.ts` *(cập nhật)*
10. `frontend/src/pages/social/FacebookPagesPanel.tsx` *(cập nhật)*
11. `BAO_CAO_SOCGO_AI_FACEBOOK_MARKETING_MANAGER_V1.md` *(tạo mới)*

*(Không chỉnh sửa module TikTok, YouTube hay các dự án vận tải SOCGO khác.)*

## 3. Kiến trúc trước và sau nâng cấp
- **Trước:** `FacebookPagesPanel` → `socialRouter` → `facebookPublisher` (hardcode `v21.0`, không lock DB, không audit log, không capability gate).
- **Sau:**
  - `FacebookPagesPanel` (Overview thật, Connect/Upgrade API modal, Capability Gates, Brand Profile, Audit Logs, Publish Attempts)
  - `socialRouter` (RBAC `requireDirectorRole`, MIME/size upload validation, Edit-After-Approval reset về `pending_approval` + tăng `content_version`)
  - `facebookPublisher` (Atomic PostgreSQL lock `acquirePublishLock/releasePublishLock`, `unknown_result` khi timeout, `auto_publish_enabled=false` mặc định, `require_approval=true` mặc định, `daily_post_limit=3`, Emergency Stop, Worker Pause/Resume, Connection Health Check định kỳ)
  - `FacebookGraphClient` (Graph API Version cấu hình được `META_GRAPH_API_VERSION || 'v27.0'`, token redaction, SSRF guard, `testConnection`, `debug_token` tùy chọn khi có `META_APP_SECRET`, `publishText/SinglePhoto/MultiPhoto/Video`, `verifyPost`, `syncPagePosts`, `computeCapabilities`, `sanitizeExternalFacebookText`).

## 4. Thay đổi Database Migration (`065_facebook_marketing_manager_v1.sql`)
- Mở rộng `public.social_accounts`: `connection_status`, `meta_app_id`, `graph_api_version` (mặc định `'v27.0'`), `timezone` (`'Asia/Ho_Chi_Minh'`), `auto_publish_enabled` (`false`), `require_approval` (`true`), `granted_scopes`, `token_type`, `token_expires_at`, `data_access_expires_at`, `last_verified_at`, `last_synced_at`, `last_error_code`, `last_error_subcode`, `last_error_message`, `last_fbtrace_id`, `verification_flags`.
- Mở rộng `public.social_posts`: bổ sung trạng thái `approved`, `cancelled`, `unknown_result`; thêm `content_version`, `approved_by`, `approved_at`, `permalink_url`, `visibility_verified`, `publish_lock_token`, `publish_locked_at`, `idempotency_key`, `attempt_count`, `last_error_code`, `last_error_subcode`, `last_fbtrace_id`, `is_synced_from_facebook`, `edit_history`; tạo partial unique index chống trùng `external_id` và `idempotency_key`.
- Tạo bảng mới: `public.social_publish_attempts`, `public.social_audit_logs`, `public.social_brand_profiles` (nạp sẵn Brand Profile SOCGO).
- Nạp nhân sự AI chuyên trách: `SOCGO AI Facebook Marketing Manager` (`33333333-3333-4333-8333-000000000018`) thuộc Phòng Marketing.
- **Bảo toàn 100% dữ liệu cũ** (`ADD COLUMN IF NOT EXISTS`, `CREATE TABLE IF NOT EXISTS`, `ON CONFLICT DO NOTHING`).

## 5. Danh sách API Endpoint mới / nâng cấp
- `POST /api/social/facebook/test-connection` *(RBAC Director)* — Kiểm tra Page ID + Token + Version (không lưu DB).
- `POST /api/social/facebook/connect` *(RBAC Director)* — Lưu & kết nối API, tự động nâng cấp kênh đã lưu theo `account_id`/`page_id`/URL chuẩn hóa (không tạo bản ghi trùng).
- `PATCH /api/social/facebook/accounts/:id/token` *(RBAC Director)* — Cập nhật & xác minh Token mới.
- `POST /api/social/facebook/accounts/:id/disconnect` *(RBAC Director)* — Ngắt kết nối & xóa Token mã hóa.
- `POST /api/social/facebook/accounts/:id/health-check` *(RBAC Director)* — Kiểm tra sức khỏe kết nối & cảnh báo hạn.
- `POST /api/social/facebook/accounts/:id/sync-posts` *(RBAC Director)* — Đồng bộ bài viết thật từ Fanpage (chống trùng `external_id`).
- `GET /api/social/facebook/accounts/:id/capabilities` — Trả về Capability Gates theo `granted_scopes`.
- `GET /api/social/facebook/accounts/:id/report` — Thống kê dữ liệu thật, không số liệu giả.
- `GET /api/social/facebook/worker-status`, `POST /api/social/facebook/worker/pause`, `POST /api/social/facebook/worker/resume`.
- `POST /api/social/posts/:id/submit-approval`, `approve`, `reject`, `cancel`, `publish-now`, `GET /api/social/posts/:id/attempts`.
- `GET /api/social/brand-profile`, `PATCH /api/social/brand-profile`, `GET /api/social/audit-logs`.

## 6. Kết quả Quality Gate & Bằng chứng Kiểm thử
- **Backend TypeScript Build (`npm run build`):** PASS (`tsc`, 0 lỗi).
- **Frontend Production Build (`npm run build`):** PASS (`tsc -b && vite build`, 0 lỗi).
- **Automated Test Suite (`backend/test/facebookMarketingManager.test.ts` — Vitest):**
  - *Lưu ý trung thực:* Toàn bộ cuộc gọi Meta Graph API trong test tự động đều sử dụng **Mock Fetch**, không đăng bài thật lên Fanpage.
  - 15/15 test case Quality Gate PASS:
    1. Token redaction (`EAA...`, `access_token=...`)
    2. `sanitizeSocialAccount` ẩn `encrypted_credentials`, mặc định `auto_publish_enabled=false`, `require_approval=true`
    3. Mock valid Page Access Token + configurable Graph API `v27.0`
    4. Mock expired/revoked token (code `190`, subcode `463`) → `TOKEN_EXPIRED` + `fbtrace_id`
    5. Page ID mismatch bị chặn
    6. Publish timeout → `FacebookGraphError.isTimeout=true` (phục vụ chuyển `unknown_result`)
    7. Rate limit (HTTP 429 / code `32`) → `isRateLimit=true`, `RATE_LIMITED`
    8. SSRF protection chặn `localhost`, `127.0.0.1`, `10.x`, `192.168.x`, `169.254.169.254`, `file://`
    9. Upload MIME & size validation (ảnh ≤ 10MB, video ≤ 200MB, chặn `.exe`/`.html`)
    10. Capability Gates khóa Insights/Comments/Messenger/Webhook khi thiếu quyền (`"Cần bổ sung quyền API"`)
    11. Expiry warnings cho mốc 30 ngày / 7 ngày / 1 ngày
    12. Prompt-injection defense lọc chỉ thị độc hại từ văn bản Facebook
    13. RBAC guard chặn role thường, cho phép `director`
    14. Auto-publish chỉ chạy khi `CONNECTED` + `auto_publish_enabled=true`
    15. Worker pause/resume & chuẩn hóa URL/version.

## 7. Danh sách tính năng chạy được ngay với Token hiện tại
Với bộ quyền hiện có (`pages_show_list`, `pages_read_engagement`, `pages_manage_posts`, `public_profile`):
- Kết nối & xác minh Fanpage SocGO Official qua Meta Graph API `v27.0`.
- Kiểm tra sức khỏe kết nối (Health Check), cập nhật Token, ngắt kết nối.
- Đồng bộ bài viết đã đăng & tương tác cơ bản (lượt thích, bình luận, chia sẻ).
- Đăng bài viết chữ, 1 ảnh, nhiều ảnh, video lên Fanpage **sau khi Giám đốc phê duyệt** + tự xác minh `permalink_url`.
- Quản lý Brand Profile SOCGO, Audit Logs, Publish Attempts, Worker Pause/Resume và Emergency Stop.

## 8. Danh sách tính năng cần bổ sung quyền API (Capability Gates)
Hiển thị trạng thái **"Cần bổ sung quyền API"** (không giả lập dữ liệu):
- **Quản lý bình luận:** cần `pages_manage_engagement`, `pages_read_user_content`.
- **Hộp thư Messenger:** cần `pages_messaging`.
- **Báo cáo chuyên sâu (Reach/Impressions Insights):** cần `read_insights`.
- **Webhook thời gian thực:** cần `pages_manage_metadata`.

## 9. Hướng dẫn nhập Page Access Token mới (Sau khi thu hồi Token cũ)
1. Thu hồi Token đã xuất hiện trong ảnh chụp màn hình cũ trên Meta Developer / Facebook Settings.
2. Tạo Page Access Token mới cho App **SocGO AI Publisher** (`2095743081085099`) và Page **Socgo** (`103234235617073`).
3. Vào **Mạng xã hội → Facebook** (`/social/facebook`), bấm **"Kết nối Facebook API"** ngay trên kênh **SocGO Official** đã lưu.
4. Nhập `Page ID: 103234235617073`, `Meta App ID: 2095743081085099`, `Graph API Version: v27.0`, dán **Page Access Token mới**, giữ `Giới hạn bài/ngày = 3`, `Yêu cầu phê duyệt = Bật`, `Tự động đăng bài = Tắt` (bật sau khi kiểm thử ổn định).
5. Bấm **"Kiểm tra kết nối"** → xác nhận xanh → bấm **"Lưu và kết nối"**.
6. *(Tùy chọn trên VPS)* Cấu hình biến môi trường `META_APP_SECRET` trong `.env` của backend để bật tự động kiểm tra `debug_token` (đọc chính xác danh sách `granted_scopes` và `data_access_expires_at`).

## 10. Hướng dẫn vận hành SOCGO AI Facebook Marketing Manager
- Chỉnh sửa thông tin thương hiệu tại tab **Brand Profile SOCGO** trong `/social/facebook`.
- Giao việc cho **AI CEO** hoặc **SOCGO AI Facebook Marketing Manager** để lập kế hoạch nội dung theo 12 chủ đề chuẩn.
- Mọi bài viết tạo mới đều đi qua bước **Phê duyệt mức đỏ**; nếu sửa nội dung sau khi duyệt, hệ thống tự tăng `content_version` và đưa về **Chờ duyệt**.
- Bấm **"Đồng bộ dữ liệu"** để kéo bài viết và tương tác thật từ Fanpage.

## 11. Lưu ý bảo mật & chống rò rỉ
- Tuyệt đối không commit Token, `META_APP_SECRET`, hay file tạm vào Git.
- Token được mã hóa AES-256-GCM trước khi lưu PostgreSQL, không trả về API response, không lưu `localStorage`, và tự động che (`redactToken`) trong log/error/audit.
- Nội dung đồng bộ từ Facebook được bọc qua `sanitizeExternalFacebookText` để chống prompt injection.

## 12. Rủi ro còn lại & Giải pháp
- **Không có `META_APP_SECRET` trên server:** `debug_token` chưa tự đọc `data_access_expires_at` → giải pháp: bổ sung `META_APP_SECRET` vào `.env` server (không đưa vào Git).
- **Chưa có quyền `read_insights` / `pages_messaging`:** hiện đã khóa an toàn qua Capability Gates; khi Meta App Review duyệt thêm quyền, chỉ cần bấm **Cập nhật Token** là tính năng tự mở khóa.

## 13. Hướng dẫn Rollback
- **Code:** Chuyển về nhánh `main` (`git checkout main`) — toàn bộ thay đổi hiện nằm cô lập trên nhánh `feat/facebook-marketing-manager-v1`.
- **Database:** Migration `065` chỉ bổ sung cột mới có giá trị mặc định và bảng mới, hoàn toàn tương thích ngược với code cũ trên `main` (không cần xóa bảng khi rollback nhanh).

## 14. Thông tin Git Branch & Triển khai
- Branch: `feat/facebook-marketing-manager-v1`
- Chờ Giám đốc kiểm tra & xác nhận trước khi merge vào `main` và chạy migration `065` trên VPS.
