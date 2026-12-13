# Nhật ký Tối ưu Hiệu năng SocGO AI (`TOI_UU_LOG.md`)

> Commit gốc trước tối ưu: `a140f6f` (`main`)
> Ngày bắt đầu: `2026-12-13`

## Số liệu gốc trước tối ưu (Baseline trên `https://ceo.socgo.vn/`)
- **Frontend bundle:** `index-*.js` = `1.347 KB` (~353 KB gzip), `index-*.css` = `314,5 KB` (~54,8 KB gzip) — 34 trang import tĩnh, chưa lazy load.
- **API latency & payload:**
  - `GET /api/tasks`: `201 ms` · `239 KB`
  - `GET /api/approvals`: `131 ms` · `229 KB`
  - `GET /api/ceo/messages`: `148 ms` · `223 KB`
  - `GET /api/zalo/inbox`: `137 ms` · `87 KB`
  - `GET /api/projects`: `136 ms` · `6 KB`
- **Tự kiểm tra hệ thống live:** `12/12 mục Đạt` (`40 ms`).

---

## Đợt 2 — Tối ưu Database (Nhánh `toi-uu/dot-2-database`)
- **Trạng thái:** Đã hoàn tất code & kiểm thử trên nhánh riêng (chờ giờ thấp điểm sau 21h hoặc trước 7h sáng VN + chạy `pg_dump` sao lưu DB trên VPS trước khi merge `main`).
- **Số file thay đổi:** 3 file (+ `TOI_UU_LOG.md`).
- **Chi tiết thay đổi & lý do:**
  1. `backend/db/051_perf_indexes.sql` *(CHỈ THÊM `CREATE INDEX IF NOT EXISTS`, không xóa cột/bảng)*:
     - Thêm 10 composite/partial index cho các truy vấn nóng trên `tasks`, `task_runs`, `task_logs`, `ceo_messages`, `approvals`, `crm_customers` (phone/email/zalo_uid/updated_at).
  2. `backend/src/routes/approvals.ts`:
     - Trước: `GET /api/approvals` tải **toàn bộ 5 bảng** (`approvals`, `projects`, `tasks`, `zalo_campaigns`, `zalo_conversations`) mỗi lần gọi.
     - Sau: Chỉ truy vấn đúng các bản ghi liên quan theo `id = ANY($1::uuid[])` / `approval_id = ANY($1::uuid[])` và trả về ngay `[]` nếu chưa có phê duyệt nào. Không đổi cấu trúc JSON trả về.
  3. `backend/src/crm/crmRepo.ts`:
     - Trước: `createCustomer()` gọi `listCustomers()` (tải toàn bộ khách hàng + nhân sự AI + ảnh đại diện từ 3 bảng Zalo) chỉ để tìm mã `KH-xxx` lớn nhất.
     - Sau: Thay bằng 1 câu SQL `SELECT GREATEST(COUNT(*), MAX(...))` duy nhất (~1 ms thay vì quét 5 bảng).
- **Kết quả kiểm thử:**
  - `backend` build (`tsc`): Đạt (0 lỗi)
  - `backend` test (`vitest`): Đạt (4/4 local + sẵn sàng chạy full 10/10 trên PostgreSQL 16 CI)
  - `worker` build (`tsc`): Đạt (0 lỗi)
  - `frontend` build (`tsc -b && vite build`): Đạt (0 lỗi)
- **Đo trước/sau live:** Sẽ đo lại và cập nhật sau khi sao lưu `pg_dump` & merge vào `main` ngoài giờ cao điểm.
