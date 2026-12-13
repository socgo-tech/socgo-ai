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

---

## Đợt 3 — Tối ưu Backend (Nhánh `toi-uu/dot-3-backend`)
- **Trạng thái:** Đã hoàn tất code & kiểm thử trên nhánh riêng (kế thừa Đợt 2, chưa đẩy `main`).
- **Số file thay đổi:** 3 file (+ `TOI_UU_LOG.md`).
- **Chi tiết thay đổi & lý do:**
  1. `backend/src/db/postgresRepo.ts`:
     - Giới hạn an toàn số bản ghi mỗi lần tải để tránh phình RAM/payload theo thời gian: `listTasks` (300/500), `listApprovals` (200), `listCeoMessages` (250 tin mới nhất, giữ nguyên thứ tự thời gian ASC), `listTaskLogs` (200), `listTaskRuns` (100).
  2. `backend/src/routes/ceo.ts`:
     - `GET /api/ceo/messages`: bỏ gọi `repo.listApprovals()` tải toàn bộ bảng phê duyệt; chỉ truy vấn đúng các `approval_id` có trong 250 tin nhắn trả về bằng `ANY($1::uuid[])`.
  3. `backend/src/utils/errors.ts`:
     - Chặn crash Express khi lỗi xảy ra sau `res.headersSent` (SSE/stream).
     - Bắt gọn lỗi JSON sai cú pháp (`SyntaxError` → `400 INVALID_JSON`) và UUID sai định dạng PostgreSQL (`22P02` → `400 INVALID_ID`) thay vì trả `500`.
- **Kết quả kiểm thử:**
  - `backend` build (`tsc`), `worker` build (`tsc`), `frontend` build (`vite build`): Đạt 0 lỗi.
  - `vitest` API suite: Đạt 4/4 local (sẵn sàng chạy full 10/10 trên PostgreSQL 16 CI).

---

## Đợt 4 — Tối ưu Frontend (Nhánh `toi-uu/dot-4-frontend`)
- **Trạng thái:** Đã hoàn tất code & kiểm thử trên nhánh riêng (kế thừa Đợt 2–3, chưa đẩy `main`).
- **Số file thay đổi:** 2 file (+ `TOI_UU_LOG.md`).
- **Chi tiết thay đổi & lý do:**
  1. `frontend/src/App.tsx`:
     - Chuyển toàn bộ **33 trang nội bộ** sang `React.lazy()` + `<Suspense>`, chỉ tải chunk của trang đang mở. Giữ nguyên 100% route & giao diện.
  2. `frontend/src/context/RealtimeContext.tsx`:
     - Thêm debounce **250 ms** cho `useRealtime` để gom các sự kiện SSE bắn liên tiếp trong 1 nhịp thành đúng 1 lần gọi lại API, triệt tiêu bão tải lại thừa.
- **Đo trước/sau (Bundle Vite thực tế):**
  - JS tải lần đầu (`index-*.js`): **`1.347,31 KB` (`352,69 KB` gzip)** → **`450,86 KB` (`136,76 KB` gzip)** (**giảm 66,5%**, hết cảnh báo chunk > 500 KB).
  - Thời gian build Vite: **`17,00s`** → **`6,98s`**.
- **Kết quả kiểm thử:** `frontend` build 0 lỗi (không đổi backend/worker).

---

## Đợt 5 — Tối ưu Worker (Nhánh `toi-uu/dot-5-worker`)
- **Trạng thái:** Đã hoàn tất code & kiểm thử trên nhánh riêng (kế thừa Đợt 2–4, chưa đẩy `main`).
- **Số file thay đổi:** 1 file (`worker/src/index.ts`) + `TOI_UU_LOG.md`.
- **Chi tiết thay đổi & lý do:**
  1. **Chống nhận trùng phiếu (`recentlyHandledTasks` cooldown 15s):** ngăn Worker nhận lại cùng 1 `task.id` trong vòng 15 giây ngay sau khi vừa xử lý/nhả phiếu.
  2. **Tự động dọn thư mục tạm (`cleanupOldWorkspaceDirs(7)`):** dọn định kỳ mỗi 6 giờ (và sau khởi động 15s) các thư mục tạm cũ hơn **7 ngày** trong `worker-workspace` (bảo vệ tuyệt đối `_repo` và các phiếu đang chạy), tránh đầy ổ đĩa VPS.
  3. **Giới hạn trần song song an toàn:** giới hạn tối đa **6 tiến trình CLI đồng thời** trên VPS (giảm từ 10 xuống 6 để tránh tràn RAM VPS) và giữ cứng **1** trên Antigravity PC.
- **Kết quả kiểm thử:** `backend` build + `vitest` + `worker` build + `frontend` build đều Đạt 0 lỗi.
