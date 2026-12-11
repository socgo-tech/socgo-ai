# Quy tắc Dự án SocGO AI (Project Rules)

## 1. Kiến trúc Cơ sở Dữ liệu & Lưu trữ (Bắt buộc)
- **Database duy nhất:** PostgreSQL 16 chạy trực tiếp trên server (Docker service `postgres` trong `docker-compose.yml`), kết nối qua `DATABASE_URL` bằng thư viện `pg` (`backend/src/db/pgClient.ts`).
- **Cấm JSON Database:** Tuyệt đối không sử dụng `local-db.json` hay bất kỳ cơ chế lưu trữ fallback bằng file JSON nào.
- **Cấm Supabase:** Tuyệt đối không cài đặt hoặc sử dụng `@supabase/supabase-js`, Supabase Auth, Supabase Storage, Supabase Realtime hay các biến `SUPABASE_*` / `VITE_SUPABASE_*`.
- **Xác thực:** JWT (`JWT_SECRET`) + bảng `public.app_users` trong PostgreSQL (hash mật khẩu bằng `scrypt`).
- **Realtime:** Server-Sent Events (SSE) tại `/api/events`.
- **File Uploads:** Lưu trực tiếp trong volume `/opt/socgo-ai/backend/uploads` trên server và phục vụ qua `/uploads` có kiểm tra JWT.
- **Migration SQL:** Mọi file trong `backend/db/*.sql` phải là PostgreSQL chuẩn 100%, không chứa `storage.buckets`, `supabase_realtime`, hay policy phụ thuộc role `authenticated` của Supabase.
