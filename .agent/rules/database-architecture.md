---
trigger: always_on
description: Quy tắc kiến trúc cơ sở dữ liệu bắt buộc của SocGO AI — chỉ dùng PostgreSQL riêng, cấm JSON DB và Supabase
---

# Quy tắc Kiến trúc Cơ sở Dữ liệu (SocGO AI)

1. **Chỉ sử dụng PostgreSQL riêng trên máy chủ (Self-hosted PostgreSQL 16):**
   - Toàn bộ dữ liệu nghiệp vụ, tài khoản người dùng (`app_users`), CRM, Zalo, Email, Social, Worker đều phải lưu trong PostgreSQL qua biến môi trường `DATABASE_URL` và driver `pg` (`backend/src/db/pgClient.ts`).
   - Mọi thay đổi schema phải được viết thành file SQL PostgreSQL thuần trong `backend/db/` (đánh số tăng dần `015_...sql`) để tự động chạy qua `backend/src/db/migrate.ts`.

2. **Cấm tuyệt đối JSON file database (`local-db.json`):**
   - Không được tạo, đọc hoặc ghi dữ liệu nghiệp vụ bằng file JSON cục bộ (`local-db.json`, `LocalRepository`, `seedData.ts` dạng fallback JSON).
   - Không được tạo nhánh `mode: 'local'` hay cơ chế fallback về bộ nhớ/file JSON khi mất kết nối DB — thiếu `DATABASE_URL` phải báo lỗi rõ ràng.

3. **Cấm tuyệt đối Supabase:**
   - Không cài đặt hoặc import `@supabase/supabase-js` ở cả `backend`, `frontend` lẫn `worker`.
   - Không dùng Supabase Auth, Supabase Storage, Supabase Realtime hay các câu lệnh SQL đặc thù của Supabase (`storage.buckets`, `supabase_realtime`, `TO authenticated` RLS policies).
   - Xác thực dùng JWT tự ký (`JWT_SECRET`) kết hợp bảng `public.app_users` (mật khẩu băm `scrypt`).
   - Realtime dùng Server-Sent Events (`/api/events`).
   - Lưu trữ tệp tải lên dùng thư mục `uploads/` gắn volume trên máy chủ và phục vụ qua route bảo vệ xác thực (`/uploads`).
