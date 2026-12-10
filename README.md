# SocGO AI Official — Hướng dẫn cài đặt & chạy dự án (Giai đoạn 1)

Chào anh Hải! Đây là hệ thống web điều hành doanh nghiệp **SocGO AI Official** (Frontend React + Backend Node.js + Database Supabase). Tài liệu này hướng dẫn từng bước để mở và sử dụng hệ thống mà **không cần biết lập trình**.

---

## 1. Chuẩn bị phần mềm (chỉ làm 1 lần duy nhất)

1. Cài đặt **Node.js** (phiên bản 20 trở lên):
   - Tải tại: https://nodejs.org (chọn nút **LTS** màu xanh lá).
   - Bấm Next liên tục để cài xong.
2. Mở ứng dụng **PowerShell** hoặc **Terminal** trên máy tính.

---

## 2. Chạy nhanh trên máy (chưa cần tài khoản Supabase)

Hệ thống đã tích hợp sẵn **chế độ chạy cục bộ** kèm đầy đủ dữ liệu mẫu theo đặc tả (công ty SocGO, 3 phòng ban, 14 nhân sự AI, dự án mẫu *"SocGO – Nền tảng đặt xe"*).

### Bước 1: Mở cửa sổ Terminal số 1 để chạy Backend (máy chủ dữ liệu)
Copy và dán 3 dòng sau rồi nhấn **Enter**:
```powershell
cd C:\Users\dell\Desktop\socgo-ai\backend
npm install
npm run dev
```
Khi thấy dòng chữ:
`SocGO AI Backend đang chạy tại http://localhost:4000/api`
là Backend đã chạy xong (giữ nguyên cửa sổ này, không tắt).

### Bước 2: Mở cửa sổ Terminal số 2 để chạy Frontend (giao diện web)
Copy và dán 3 dòng sau rồi nhấn **Enter**:
```powershell
cd C:\Users\dell\Desktop\socgo-ai\frontend
npm install
npm run dev
```
Khi thấy dòng chữ:
`Local: http://localhost:5175/`
là Frontend đã chạy xong.

### Bước 3: Mở trình duyệt và đăng nhập
1. Mở Chrome/Edge, truy cập địa chỉ: **http://localhost:5175**
2. Ở chế độ chạy cục bộ, nhập tài khoản mặc định (đã điền sẵn):
   - **Email:** `giamdoc@socgo.vn`
   - **Mật khẩu:** `socgo2026`
3. Bấm **Đăng nhập** để vào trang Tổng quan.

---

## 3. Kết nối Database Supabase thật (khi anh Hải tạo xong project Supabase)

### Bước 1: Tạo project trên Supabase
1. Truy cập https://supabase.com → đăng nhập → bấm **New Project**.
2. Đặt tên project (ví dụ: `socgo-ai-official`), chọn gói **Free**, khu vực **Singapore** cho nhanh, đặt mật khẩu database rồi bấm **Create new project**.

### Bước 2: Chạy 3 file tạo bảng và dữ liệu mẫu
1. Trong giao diện Supabase, bấm mục **SQL Editor** ở thanh menu trái → bấm **New query**.
2. Mở lần lượt 3 file trong thư mục `backend/db/`, copy toàn bộ nội dung dán vào SQL Editor rồi bấm **Run**:
   - File 1: `backend/db/001_schema.sql` (tạo 11 bảng, index, Realtime và bucket lưu file `socgo-files`)
   - File 2: `backend/db/002_rls.sql` (bật bảo mật Row Level Security — chỉ người đăng nhập mới đọc/ghi được)
   - File 3: `backend/db/003_seed.sql` (nạp dữ liệu mẫu SocGO, 3 phòng, 14 nhân sự AI, dự án mẫu)

### Bước 3: Tạo tài khoản Giám đốc trên Supabase Auth
1. Trong Supabase, bấm **Authentication** → **Users** → bấm **Add user** → **Create new user**.
2. Nhập email và mật khẩu anh muốn dùng để đăng nhập vào SocGO AI Official → bấm **Create user**.

### Bước 4: Điền khóa Supabase vào 2 file `.env`
Trong Supabase, bấm **Project Settings** (biểu tượng bánh răng) → **API** để lấy 3 giá trị:
- **Project URL** (`https://xxxx.supabase.co`)
- **anon / public key**
- **service_role key** (bấm Reveal để hiện — giữ bí mật, chỉ điền ở Backend)

1. Mở file `backend/.env` bằng Notepad, điền 3 dòng:
   ```env
   SUPABASE_URL=https://xxxx.supabase.co
   SUPABASE_ANON_KEY=eyJhbGc...
   SUPABASE_SERVICE_ROLE_KEY=eyJhbGc...
   ```
2. Mở file `frontend/.env` bằng Notepad, điền 2 dòng:
   ```env
   VITE_API_URL=http://localhost:4000/api
   VITE_SUPABASE_URL=https://xxxx.supabase.co
   VITE_SUPABASE_ANON_KEY=eyJhbGc...
   ```
3. Tắt và khởi động lại 2 cửa sổ Terminal ở Mục 2. Khi Backend báo `Khởi tạo kho dữ liệu ở chế độ: SUPABASE` là hệ thống đã chạy 100% trên dữ liệu Supabase thật!

---

## 4. Cách Claude (AI CEO) điều khiển hệ thống qua `window.socgo`

Sau khi anh đăng nhập tại `http://localhost:5175`, trình duyệt tự động gắn đối tượng `window.socgo` với đủ các hàm:
- `window.socgo.inbox()` — lấy tin nhắn mới của Giám đốc và đánh dấu đã đọc
- `window.socgo.reply(text, { projectId, plan })` — AI CEO trả lời; nếu có `plan` tự tạo thẻ kế hoạch + yêu cầu phê duyệt mức đỏ
- `window.socgo.listProjects()`, `createProject(data)`, `updateProject(id, data)`
- `window.socgo.listAgents()`, `createAgent(data)`, `updateAgent(id, data)`
- `window.socgo.listTasks(filter)`, `createTask(data)`, `updateTask(id, data)`, `setStatus(id, status, note)`
- `window.socgo.submitOutput(id, { text, files })`
- `window.socgo.review(id, { pass, note })`
- `window.socgo.requestApproval({ title, content, level, projectId, taskId })`, `pendingApprovals()`
- `window.socgo.addKnowledge(data)`, `searchKnowledge(text)`
- `window.socgo.summary()`

---

## 5. Chạy SocGO AI Worker (Giai đoạn 2 — Tự động thực thi không tốn phí API)

SocGO AI Worker chạy ngay trên máy Windows của anh Hải, tự động đọc yêu cầu từ trang web, gọi các công cụ AI dòng lệnh (**Claude Code**, **Codex CLI**, **Gemini CLI**) bằng **gói thuê bao anh đang có** (không dùng API trả phí), thực thi trong thư mục cách ly `C:\Users\dell\SocGO-Workspace\<mã-việc>\`, tự kiểm tra nghiệm thu và tải tệp kết quả lên web.

### Bước 1: Đăng nhập 3 công cụ CLI (chỉ làm 1 lần đầu)
Mở PowerShell và chạy:
```powershell
powershell -ExecutionPolicy Bypass -File C:\Users\dell\Desktop\socgo-ai\worker\login-clis.ps1
```
Hoặc chạy từng lệnh:
1. `claude auth login --claudeai` → trình duyệt mở, bấm **Authorize / Đồng ý** (gói Claude.ai).
2. `codex login` → trình duyệt mở, đăng nhập tài khoản ChatGPT và bấm **Đồng ý**.
3. `gemini` → chọn **Login with Google**, bấm **Đồng ý**, xong gõ `/quit`.

### Bước 2: Khởi động SocGO AI Worker
- **Cách 1 (dễ nhất — không cần gõ lệnh):** Bấm đúp chuột vào file **`start-worker.bat`** ngay trong thư mục `C:\Users\dell\Desktop\socgo-ai\`.
- **Cách 2 (qua Terminal):**
  ```powershell
  cd C:\Users\dell\Desktop\socgo-ai
  npm run worker
  ```
- Khi thấy dòng `Đã đăng ký Worker "May-Anh-Hai" thành công`, mở web `http://localhost:5175`:
  - Trên **Tổng quan**: thấy chấm xanh **Worker đang hoạt động**.
  - Vào **Cấu hình → tab Worker**: xem trạng thái Worker, công cụ đã nhận diện, bật/tắt **AI CEO tự động** hoặc bấm **Tạm dừng toàn bộ Worker** bất cứ lúc nào.

---

## 6. Cấu trúc thư mục dự án

```text
socgo-ai/
├── backend/              # Máy chủ REST API Node.js + Express + TypeScript (cổng 4000)
│   ├── db/               # 4 file SQL migration Supabase (schema, RLS, seed, workers)
│   ├── src/              # Mã nguồn API, xác thực JWT + x-worker-token, Realtime SSE
│   ├── .env.example      # Mẫu biến môi trường backend
│   └── .env              # Biến môi trường đang dùng
├── frontend/             # Ứng dụng web React + Vite + TypeScript + Tailwind + shadcn/ui (cổng 5175)
│   ├── src/pages/        # Đủ 10 nhóm màn hình (12 trang) PC & Mobile + tab Worker & Lần chạy
│   ├── src/lib/          # API client, Supabase client, cầu nối window.socgo
│   ├── .env.example      # Mẫu biến môi trường frontend
│   └── .env              # Biến môi trường đang dùng
├── worker/               # SocGO AI Worker (Node.js + TypeScript, gọi Claude/Codex/Gemini CLI)
│   ├── src/              # Poll 10s, heartbeat 30s, Auto-CEO, Executor, Reviewer, PoC ảnh
│   ├── login-clis.ps1    # Script mở đăng nhập 3 công cụ CLI bằng trình duyệt
│   ├── .env.example      # Mẫu biến môi trường worker
│   └── .env              # Cấu hình WORKER_TOKEN & WORKSPACE_DIR
├── start-worker.bat      # Bấm đúp để chạy SocGO AI Worker trên Windows
├── design/               # Bản thiết kế gốc đã duyệt
├── SPEC.md               # Đặc tả sản phẩm Giai đoạn 1
├── README.md             # Hướng dẫn cài đặt & sử dụng (file này)
└── TEST_REPORT.md        # Báo cáo kiểm thử & nghiệm thu
```
