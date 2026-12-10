# Báo cáo Kiểm thử & Nghiệm thu — SocGO AI Official (Giai đoạn 1)

**Ngày thực hiện:** 09/12/2026  
**Người thực hiện:** AI Tech Lead (Antigravity)  
**Phạm vi:** Xây dựng đầy đủ sản phẩm MVP theo `PROMPT_ANTIGRAVITY.md`, `SPEC.md` và bộ thiết kế `design/`

---

## 1. Tóm tắt những gì đã hoàn thành

### 1.1. Database Supabase (`backend/db/`)
- **`001_schema.sql`**: Tạo đủ 10 bảng theo `SPEC.md` (`companies`, `departments`, `agents`, `projects`, `tasks`, `task_logs`, `approvals`, `ceo_messages`, `knowledge`, `skills`) kèm bảng `company_settings` (phục vụ màn hình Cấu hình & lịch vận hành). Mọi bảng đều có cột `company_id` (sẵn sàng SaaS), đủ 10 trạng thái task (`NEW, PLANNING, PENDING_APPROVAL, QUEUED, IN_PROGRESS, REVIEWING, REWORK, COMPLETED, BLOCKED, FAILED`), trigger `updated_at`, bật Supabase Realtime publication và tạo Storage bucket `socgo-files`.
- **`002_rls.sql`**: Bật Row Level Security trên toàn bộ 11 bảng và Storage `socgo-files`; chỉ người dùng đã đăng nhập (`authenticated`) mới đọc/ghi được.
- **`003_seed.sql`**: Nạp dữ liệu mẫu đúng `SPEC.md`:
  - Công ty **SocGO**, 3 phòng ban (**AI Tech**, **AI Marketing**, **AI Sales**).
  - 14 nhân sự AI đúng danh sách: `AI CEO`, `AI Tech`, `AI BA`, `AI UI/UX`, `AI Frontend`, `AI Backend`, `AI Tester`, `AI Marketing`, `AI Content`, `AI Designer`, `AI Video`, `AI Sales`, `AI tìm khách`, `AI CSKH`.
  - Dự án mẫu **"SocGO – Nền tảng đặt xe"** kèm 9 phiếu giao việc mẫu, nhật ký `task_logs`, 3 yêu cầu phê duyệt mẫu, hội thoại AI CEO kèm thẻ kế hoạch `KH-001`, 6 mục tri thức đủ 6 tầng bộ nhớ, 3 kỹ năng và cấu hình lịch vận hành.

### 1.2. Backend (`backend/`, cổng `4000`)
- Xây dựng bằng **Node.js + Express + TypeScript**, kiểm tra dữ liệu bằng **zod**, xác thực JWT (hỗ trợ cả **Supabase Auth JWT** và **Local JWT** khi chưa cấu hình khóa Supabase), ghi log request + xử lý lỗi thống nhất.
- Mọi thao tác ghi dữ liệu đi qua Backend REST API tại `http://localhost:4000/api`.
- Hỗ trợ upload tệp qua `/api/uploads` (lưu lên Supabase Storage `socgo-files` khi bật Supabase, hoặc `backend/uploads/` ở chế độ cục bộ).
- Tích hợp **Realtime kép**: Supabase Realtime (PostgreSQL CDC) khi có cấu hình Supabase + luồng **Server-Sent Events (`/api/events`)** giúp bảng Kanban, Phê duyệt và AI CEO tự cập nhật ngay lập tức mà không cần tải lại trang.
- **Cưỡng chế quy tắc nghiệp vụ ở Backend**:
  - Task có `autonomy = red` bị chặn chuyển sang `QUEUED` (HTTP 400 `RED_APPROVAL_REQUIRED`) nếu chưa có bản ghi `approvals` liên quan ở trạng thái `approved`.
  - Quyết định `changes_requested` / `rejected` bắt buộc có `director_note` (HTTP 400 `DIRECTOR_NOTE_REQUIRED`).
  - Mọi thao tác trên task tự động ghi nhật ký vào `task_logs`.

### 1.3. Frontend (`frontend/`, cổng `5175`)
- Xây dựng bằng **Vite + React + TypeScript + Tailwind CSS + shadcn/ui**, bám sát bản thiết kế trong `design/DESIGN.md` và `design/*.html` (bảng màu xanh dương `#2563EB` + cam `#F97316` + navy `#142443`, font Inter, bố cục sidebar 248px / topbar 66px / thanh menu dưới cùng 5 mục trên điện thoại, toàn bộ tiếng Việt).
- Hoàn thiện đủ **10 nhóm màn hình (12 trang)**:
  1. **Đăng nhập** (`/login`)
  2. **Tổng quan / Dashboard** (`/`)
  3. **AI CEO** (`/ceo`) — chat, đính kèm file, chọn dự án, thẻ kế hoạch có nút **Duyệt kế hoạch / Điều chỉnh**
  4. **Dự án** (`/projects` & `/projects/:id`) — tạo dự án, chi tiết 5 tab: Tổng quan, Công việc, Nhân sự, Tài liệu, Tri thức
  5. **Công việc** (`/tasks`) — Kanban Realtime, lọc dự án/phòng/nhân sự/mức quyền, Task Drawer 510px đủ trường phiếu, tệp, `rework_count`, lịch sử `task_logs`, đổi trạng thái & nghiệm thu
  6. **Nhân sự AI** (`/people` & `/people/:id`) — sơ đồ tổ chức Giám đốc → AI CEO → 3 phòng → nhân sự AI, hồ sơ năng lực, nút **Tạm dừng / Kích hoạt**, tuyển thêm nhân sự AI
  7. **Phê duyệt** (`/approvals`) — 3 thẻ mức quyền, danh sách + chi tiết, nút **Duyệt / Yêu cầu sửa (bắt buộc ghi chú) / Từ chối**
  8. **Kho tri thức** (`/knowledge`) — 6 tầng bộ nhớ (`ceo/company/project/agent/task/shared`) + kho kỹ năng, hỗ trợ Thêm/Sửa và tìm kiếm không dấu
  9. **Báo cáo** (`/reports`) — 4 KPI, biểu đồ cột theo phòng, thanh tiến độ chất lượng nghiệm thu, bảng chi tiết và xuất CSV
  10. **Cấu hình** (`/settings`) — thông tin công ty, phòng ban, chính sách quyền, ngân sách và **lịch vận hành** (chỉ lưu, chưa tự chạy)
- Gắn đầy đủ đối tượng **`window.socgo`** (19 hàm) sau khi đăng nhập đúng như `SPEC.md` mục 4 (`inbox`, `reply`, `listProjects`, `createProject`, `updateProject`, `listAgents`, `createAgent`, `updateAgent`, `listTasks`, `createTask`, `updateTask`, `setStatus`, `submitOutput`, `review`, `requestApproval`, `pendingApprovals`, `addKnowledge`, `searchKnowledge`, `summary`).

### 1.4. Tài liệu & Biến môi trường
- Đã tạo `.env.example` và `.env` cho cả `backend/` và `frontend/` (để trống các khóa Supabase).
- Đã viết `README.md` hướng dẫn cài đặt, chạy cục bộ và kết nối Supabase từng bước cho người không biết code.

---

## 2. Kết quả Kiểm thử & Nghiệm thu (theo `SPEC.md` mục 5)

### 2.1. Kiểm thử Build & Typecheck
| Hạng mục | Lệnh chạy | Kết quả |
|---|---|---|
| Backend TypeScript build | `cd backend && npm run build` | **ĐẠT** (0 lỗi) |
| Frontend TypeScript + Vite build | `cd frontend && npm run build` | **ĐẠT** (0 lỗi, ra bundle `dist/`) |

### 2.2. Kiểm thử tự động REST API & Quy tắc nghiệp vụ (`verify_api.mjs` & `verify_sse.mjs`)
| # | Ca kiểm thử | Kết quả | Ghi chú |
|---|---|---|---|
| 1 | Health check `GET /api/health` | **ĐẠT** | HTTP 200 `{ ok: true }` |
| 2 | Chặn truy cập chưa đăng nhập (`GET /api/projects`) | **ĐẠT** | Trả về HTTP 401 `UNAUTHORIZED` |
| 3 | Đăng nhập `POST /api/auth/login` trả JWT | **ĐẠT** | Đăng nhập thành công, xác thực `/api/auth/me` |
| 4 | Dữ liệu mẫu đúng `SPEC.md` | **ĐẠT** | Công ty SocGO, 3 phòng, 14 AI đúng tên, dự án mẫu SocGO – Nền tảng đặt xe |
| 5 | Giám đốc gửi tin → `inbox()` trả tin & đánh dấu `read` | **ĐẠT** | Lần gọi thứ 2 không lặp lại tin đã đọc |
| 6 | `reply()` kèm `plan` tạo thẻ kế hoạch + approval mức `red` | **ĐẠT** | Tạo `plan_data` trong `ceo_messages` và bản ghi `approvals` `level='red'` |
| 7 | `changes_requested` không có ghi chú bị từ chối | **ĐẠT** | HTTP 400 `DIRECTOR_NOTE_REQUIRED` |
| 8 | Duyệt kế hoạch → `approvals.status = 'approved'` | **ĐẠT** | Lưu `director_note` và `decided_at` |
| 9 | Task mức `red` bị chặn chuyển `QUEUED` khi chưa duyệt, và cho phép sau khi duyệt | **ĐẠT** | Chặn HTTP 400 `RED_APPROVAL_REQUIRED`; duyệt xong chuyển `QUEUED` thành công |
| 10 | `submitOutput()` → `REVIEWING`; `review(pass:false)` → `REWORK`, `rework_count++`, ghi `task_logs`; `review(pass:true)` → `COMPLETED` | **ĐẠT** | Khớp 100% đặc tả |
| 11 | `addKnowledge` / `searchKnowledge` (không dấu), `summary()`, `settings` | **ĐẠT** | Đầy đủ dữ liệu |
| 12 | Luồng Realtime SSE (`/api/events`) đẩy sự kiện ngay khi tạo task | **ĐẠT** | Nhận sự kiện `"channel":"tasks"` trong < 100ms (`SG-010`) |

### 2.3. Kiểm thử Trình duyệt thực tế (PC 1440×900 & Mobile 390×844)
| # | Hạng mục kiểm thử trên trình duyệt (`http://localhost:5175`) | Kết quả | Ghi chú |
|---|---|---|---|
| 1 | Chuyển hướng về `/login`, bố cục chia đôi PC, đăng nhập vào Dashboard | **ĐẠT** | Thành công |
| 2 | Toàn bộ 10 nhóm màn hình hiển thị đúng dữ liệu mẫu trên PC (1440×900) | **ĐẠT** | Đã kiểm tra từng màn hình và 5 tab Chi tiết dự án, sơ đồ tổ chức, hồ sơ AI, 6 tầng tri thức, báo cáo, lưu cấu hình |
| 3 | Giám đốc gửi tin tại `/ceo`, bấm **Duyệt kế hoạch** trên thẻ kế hoạch `KH-001` → chuyển `Đã duyệt` và đồng bộ sang `/approvals` | **ĐẠT** | Badge chờ duyệt giảm từ `3` xuống `2` ngay lập tức |
| 4 | Bảng Kanban `/tasks` mở Task Drawer, bấm **Yêu cầu làm lại (REWORK)** trên `SG-010` → chuyển sang cột `Làm lại`, `rework_count` tăng lên `1`, có log `REVIEW_REWORK` | **ĐẠT** | Cập nhật trực tiếp không cần tải lại trang |
| 5 | Giao diện Mobile (390×844): menu dưới cùng 5 mục, nút menu trái, không tràn ngang trên `/`, `/ceo`, `/tasks`, `/people`, `/approvals` | **ĐẠT** | Đã sửa triệt để 2 lỗi nhỏ phát hiện ở vòng QA đầu (căn giữa icon menu mobile, ẩn/wrap badge header chat `/ceo` và tránh cuộn che tiêu đề `/ceo`) |
| 6 | Không có lỗi đỏ trong Console / Page errors | **ĐẠT** | **0 lỗi console, 0 lỗi trang** xuyên suốt toàn bộ 66 bước kiểm thử |
| 7 | Gọi trực tiếp `window.socgo.*` từ DevTools trình duyệt | **LƯU Ý HẠN CHẾ CÔNG CỤ QA** | Trình duyệt tự động tích hợp chạy trong Web Worker sandbox không cho phép gọi `page.evaluate`, nên `window.socgo` đã được xác minh qua: (a) kiểm tra mã gắn `attachSocgoBridge()` trong `AuthContext.tsx` + `socgoBridge.ts`, và (b) kiểm thử 100% các endpoint backend mà `window.socgo` gọi qua `verify_api.mjs` (11/11 đạt). Anh Hải có thể mở F12 Console trên Chrome sau khi đăng nhập và gõ `await window.socgo.summary()` để kiểm chứng trực tiếp trong 2 giây. |

---

## 3. Các quyết định xử lý chỗ chưa rõ trong đặc tả

1. **Chế độ chạy cục bộ dự phòng (Local Fallback Mode)**: Vì chưa có URL và khóa Supabase thật, em đã thiết kế lớp Repository kép (`SupabaseRepository` + `LocalRepository`). Khi `SUPABASE_URL` và `SUPABASE_SERVICE_ROLE_KEY` để trống, backend tự dùng kho dữ liệu JSON cục bộ (`backend/data/local-db.json`) và JWT nội bộ + SSE Realtime để anh có thể chạy, dùng thử và kiểm thử ngay. Ngay khi anh điền khóa Supabase vào `.env`, hệ thống tự chuyển sang Supabase 100% mà không cần sửa dòng code nào.
2. **Hiển thị 10 trạng thái trên bảng Kanban 5 cột**: Bản thiết kế `design/tasks.html` dùng 5 cột gọn gàng (`Chờ thực hiện`, `Đang xử lý`, `Kiểm tra`, `Làm lại`, `Hoàn thành`), trong khi `SPEC.md` định nghĩa 10 trạng thái. Em giữ nguyên bố cục 5 cột giống hệt thiết kế và ánh xạ đủ 10 trạng thái vào 5 cột (hiển thị badge trạng thái chi tiết như `Mới tạo`, `Lập kế hoạch`, `Chờ duyệt`, `Hàng đợi`, `Bị chặn`, `Thất bại` trên từng thẻ và cho phép chọn đủ 10 trạng thái trong Task Drawer).
3. **Liên kết thẻ kế hoạch với `approvals`**: Bổ sung thêm 2 cột tùy chọn (`plan_data JSONB`, `approval_id UUID`) trên bảng `ceo_messages` và bảng `company_settings` (lưu thông tin cấu hình + lịch vận hành) trong `001_schema.sql` để thẻ kế hoạch trong khung chat AI CEO đồng bộ hai chiều với trang Phê duyệt.

---

## 4. Việc còn thiếu & những gì cần anh Hải cung cấp

Hiện tại **không còn tính năng MVP nào bị thiếu** theo phạm vi Giai đoạn 1. Để chuyển từ dữ liệu cục bộ sang **Supabase thật (Production nội bộ)**, anh Hải chỉ cần cung cấp và điền vào `.env`:

1. **`SUPABASE_URL`** — URL project Supabase mới (dạng `https://xxxxx.supabase.co`).
2. **`SUPABASE_ANON_KEY`** — Public anon key của project Supabase (điền vào cả `backend/.env` và `frontend/.env`).
3. **`SUPABASE_SERVICE_ROLE_KEY`** — Service role key của project Supabase (chỉ điền vào `backend/.env`, tuyệt đối không đưa lên frontend).
4. **Chạy 3 file SQL** trong `backend/db/` (`001_schema.sql` → `002_rls.sql` → `003_seed.sql`) trong Supabase SQL Editor và tạo 1 tài khoản email/mật khẩu cho anh trong Supabase Authentication → Users (đã hướng dẫn chi tiết từng bước trong `README.md`).

---

## 5. Kết nối Supabase (Project thật `dclmjbfhwhajutckdplv`)

**Thời điểm kiểm tra:** 09/12/2026 (18:14 UTC+7)  
**Project Supabase:** `socgo-ai-official` (`https://dclmjbfhwhajutckdplv.supabase.co`)

### 5.1. Cấu hình biến môi trường (đã hoàn tất — không lộ khóa)
- Lấy khóa `anon` và `service_role` (loại JWT legacy) trực tiếp qua Supabase CLI tài khoản `minhhaick@gmail.com` và ghi trực tiếp vào:
  - `backend/.env`: `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`.
  - `frontend/.env`: `VITE_API_URL`, `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` (**không** đưa `service_role` vào frontend).
- Không in khóa ra chat, log hay bất kỳ file nào khác ngoài 2 file `.env`.
- Không chạy lại `003_seed.sql` và không tạo/đăng nhập thử bất kỳ tài khoản Supabase Auth nào khác.

### 5.2. Kết quả kiểm thử kết nối Supabase
| # | Hạng mục kiểm tra | Kết quả | Chi tiết xác minh |
|---|---|---|---|
| 1 | Backend chuyển sang chế độ Supabase | **ĐẠT** | Log khởi động: `Khởi tạo kho dữ liệu ở chế độ: SUPABASE` |
| 2 | `GET http://localhost:4000/api/health` | **ĐẠT** | HTTP 200 `{"ok":true,"service":"socgo-ai-backend","mode":"supabase"}` |
| 3 | `GET http://localhost:4000/api/auth/mode` | **ĐẠT** | HTTP 200 `{"mode":"supabase","demoHint":null}` (không còn chế độ cục bộ) |
| 4 | Gọi API chưa đăng nhập (`GET /api/projects`) | **ĐẠT** | HTTP 401 `{"error":{"code":"UNAUTHORIZED","message":"Vui lòng đăng nhập để tiếp tục."}}` |
| 5 | Trang đăng nhập `http://localhost:5175/login` | **ĐẠT** | HTTP 200, hiển thị giao diện đăng nhập Supabase Auth đúng thiết kế |
| 6 | Đọc trực tiếp DB Supabase (`--read-only`) | **ĐẠT** | `companies`: **1** (`SocGO`), `departments`: **3** (`AI Tech` 6 AI, `AI Marketing` 4 AI, `AI Sales` 3 AI), `agents`: **14** (`AI CEO` + 13 AI chuyên môn đúng tên), `projects`: **1** (`PRJ-001`), `company_settings`: **1** |
| 7 | Tài khoản Supabase Auth | **ĐẠT** | Có đúng 1 tài khoản duy nhất đã xác nhận: `minhhaick@gmail.com` (anh Hải tự đăng nhập bằng mật khẩu của anh) |
| 8 | Quyền PostgreSQL cho `service_role` & `authenticated` qua PostgREST | **CẦN CHẠY 1 LỆNH GRANT** | Khi backend gọi PostgREST bằng `service_role` nhận lỗi `42501: permission denied for table companies` vì bảng trong `public` chưa được cấp `GRANT` cho role `service_role` và `authenticated`. |

### 5.3. Việc cần làm (1 bước duy nhất) trước khi anh Hải bấm Đăng nhập
Để backend đọc/ghi được các bảng qua Supabase REST API mà không bị lỗi `42501`, anh Hải (hoặc cho phép em chạy qua CLI) chỉ cần chạy đúng 4 dòng SQL sau trong **Supabase SQL Editor** của project `dclmjbfhwhajutckdplv` (đã cập nhật sẵn vào `backend/db/002_rls.sql`):

```sql
GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
GRANT ALL ON ALL TABLES IN SCHEMA public TO authenticated, service_role;
GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO authenticated, service_role;
```

Sau khi chạy 4 dòng trên, anh Hải đăng nhập trực tiếp tại `http://localhost:5175/login` bằng tài khoản `minhhaick@gmail.com` là hệ thống hoạt động đầy đủ 100% trên Supabase thật.

---

## Sửa lỗi proxy
- Đã thêm proxy `/api` → `http://localhost:4000` (tắt buffer cho SSE `/api/events`, giữ `server.host: true`) trong `frontend/vite.config.ts`.
- Đã đổi `VITE_API_URL=/api` trong `frontend/.env`, `frontend/.env.example` và đặt fallback `'/api'` trong `frontend/src/lib/api.ts`.
- Đã khởi động lại frontend (cổng 5175) và kiểm chứng `GET http://localhost:5175/api/health` trả về HTTP 200 `{"ok":true,"service":"socgo-ai-backend","mode":"supabase"}`.

---

## Vòng sửa lỗi 1
**Thời điểm:** 09/12/2026 (18:37 UTC+7)

| # | Hạng mục sửa & kiểm chứng | Kết quả | Chi tiết |
|---|---|---|---|
| 1 | `searchKnowledge` không dấu ở chế độ Supabase | **ĐẠT** | Thêm `normalizeVi()` trong `backend/src/db/supabaseRepo.ts` cho `title`, `content`, `tags` (và `listTasks`). Kiểm chứng trực tiếp trên Supabase: `"bai hoc"` = 1, `"BAI HOC"` = 1, `"Bài học"` = 1. |
| 2 | Ô chat AI CEO (`/ceo`) & giao việc nhanh Dashboard (`/`): Enter gửi, Shift+Enter xuống dòng | **ĐẠT** | Thêm xử lý `onKeyDown` (có kiểm tra `!e.nativeEvent.isComposing` tương thích bộ gõ tiếng Việt) trong `CeoPage.tsx` và `DashboardPage.tsx`. |
| 3 | Công thức `summary()` & hiển thị `'—'` khi chưa có dữ liệu | **ĐẠT** | Sửa `backend/src/routes/reports.ts` & `agents.ts`: `avg_rework_rounds = tổng rework_count / số task đã qua review` (trả `null` khi chưa có); `first_pass_rate` và `on_time_rate` trả `null` khi chưa có dữ liệu; UI (`DashboardPage`, `ReportsPage`, `PeoplePage`, `AgentProfilePage`) hiển thị `'—'`. |
| 4 | Thống nhất `window.socgo.reply()` trả object trực tiếp | **ĐẠT** | Sửa `api.ceoReply()` trong `frontend/src/lib/api.ts` trả về `res.data` (gồm message + `approval`) đồng nhất với các hàm `window.socgo.*` khác. |
| 5 | Kiểm tra `task_logs` trên Supabase & hiển thị trong Task Drawer | **ĐẠT** | Xác minh `SG-001` đã ghi đủ **7 bản ghi** `task_logs` (`CREATE_TASK`, `STATUS_CHANGE` ×2, `SUBMIT_OUTPUT` ×2, `REVIEW_REWORK`, `REVIEW_PASS`) và `SG-002` ghi đủ **4 bản ghi**; `TasksPage.tsx` hiển thị đầy đủ danh sách `logs` trong Task Drawer. |
| 6 | Xóa sạch dữ liệu `[TEST]` trên Supabase | **ĐẠT** | Đã xóa `ceo_messages`: 2, `approvals`: 2, `task_logs`: 11, `tasks`: 2 (`SG-001`, `SG-002`), `knowledge`: 1. Dữ liệu gốc giữ nguyên vẹn: `company = SocGO`, `departments = 3`, `agents = 14`, `projects = 1`, các bảng phát sinh = 0. |

---

## Giai đoạn 2 – Worker
**Thời điểm hoàn tất:** 09/12/2026 (19:08 UTC+7)

### 1. Công cụ CLI trên máy Windows & Trạng thái đăng nhập
| Công cụ | Cài đặt qua npm | Phiên bản | Trạng thái đăng nhập |
|---|---|---|---|
| **Claude Code** (`@anthropic-ai/claude-code`) | Đã cài mới (`npm install -g`) | `2.1.337 (Claude Code)` | Chưa đăng nhập — đã mở sẵn cửa sổ `claude auth login --claudeai` |
| **Codex CLI** (`@openai/codex`) | Đã cài mới (`npm install -g`) | `codex-cli 0.175.0` | Chưa đăng nhập — đã nối tiếp lệnh `codex login` trong cùng cửa sổ |
| **Gemini CLI** (`@google/gemini-cli`) | Đã cài mới (`npm install -g`) | `0.73.0` | Chưa đăng nhập — đã nối tiếp lệnh `gemini` trong cùng cửa sổ |

### 2. Những gì đã xây dựng & triển khai
- **Database Migration `backend/db/004_workers.sql`** (đã chạy thành công lên Supabase `dclmjbfhwhajutckdplv`):
  - Tạo bảng `workers`, `task_runs`, thêm cột `tasks.executor`, thêm cột `company_settings.worker_enabled`, `max_rework`, `auto_ceo`.
  - Tạo 2 hàm PostgreSQL nguyên tử (`FOR UPDATE SKIP LOCKED`): `claim_next_task(p_company_id, p_worker_id)` (kiểm tra `worker_enabled`, mọi `depends_on` phải `COMPLETED`, và **tuyệt đối không nhận task mức đỏ chưa có approval `approved`**) và `claim_next_ceo_message(p_company_id)`.
  - Đã bật RLS, cấp `GRANT ALL` + `GRANT EXECUTE` cho `authenticated` và `service_role`, và bật Realtime cho `workers`, `task_runs`.
- **Backend Worker APIs (`backend/src/routes/worker.ts` + `approvals.ts` + `tasks.ts` + `settings.ts`)**:
  - Sinh `WORKER_TOKEN` tự động ghi vào `backend/.env` và `worker/.env` (xác thực qua header `x-worker-token`, so sánh constant-time).
  - Đủ các endpoint: `/api/worker/register` (tự phục hồi phiếu `IN_PROGRESS` bị treo về `QUEUED` khi Worker khởi động lại), `/heartbeat`, `/claim`, `/runs/:id/finish`, `/tasks/:id/submit`, `/tasks/:id/review` (hỗ trợ vòng lặp `REWORK`, tự chặn `BLOCKED` + tạo approval vàng "Cần anh xem" khi vượt `max_rework`, tự lưu bài học vào `knowledge` tầng `task` khi đạt), `/tasks/:id/block`, `/tasks/:id/release`, `/ceo/claim`, `/ceo/reply`, `/uploads`.
  - Tự động tạo danh sách task khi Giám đốc **Duyệt** thẻ kế hoạch có `plan_data.tasks[]` (`green`/`yellow` → `QUEUED`, `red` → `PENDING_APPROVAL` + tạo bản ghi approval đỏ riêng, ánh xạ `depends_on_index[]` → UUID thật).
- **SocGO AI Worker (`worker/` + `start-worker.bat` + `npm run worker`)**:
  - Tự phát hiện 3 CLI & trạng thái đăng nhập (tự refresh mỗi chu kỳ heartbeat/poll nên ngay khi anh Hải đăng nhập xong trên trình duyệt, Worker tự nhận diện không cần khởi động lại).
  - Poll 10 giây, heartbeat 30 giây, cô lập thư mục thực thi tại `C:\Users\dell\SocGO-Workspace\<mã-việc>\`, timeout 15 phút, dừng an toàn (`SIGINT`/`SIGTERM`) trả phiếu về `QUEUED`, upload tệp sinh ra lên Supabase Storage `socgo-files`.
  - Chạy Reviewer độc lập (ưu tiên CLI khác với CLI đã thực thi).
- **Giao diện Web (`frontend/`)**:
  - **Tổng quan (`/`)**: badge chấm trạng thái `Worker đang hoạt động` / `Worker đang tạm dừng` / `Worker ngoại tuyến`.
  - **Cấu hình → tab Worker (`/settings?tab=worker`)**: danh sách Worker (trực tuyến/ngoại tuyến, công cụ, việc đang làm, lần cuối), nút **Tạm dừng / Tiếp tục toàn bộ Worker**, công tắc **AI CEO tự động (`auto_ceo`)** và ô chỉnh `max_rework`.
  - **Công việc → Task Drawer (`/tasks`)**: thêm mục **Lần chạy Worker (`task_runs`)** hiển thị executor, số lần thử, trạng thái, thời gian, kết quả rút gọn và lỗi.

### 3. Kết quả kiểm thử đầu-cuối Giai đoạn 2 (`verify_phase2_worker.mjs` trên Supabase thật)
| # | Tiêu chí nghiệm thu (`docs/02-dac-ta-giai-doan-2-worker.md`) | Kết quả | Chi tiết |
|---|---|---|---|
| 1 | `worker` khởi động, đăng ký, hiện `online` trên web với danh sách công cụ | **ĐẠT** | Worker `May-Anh-Hai` đang chạy trực tuyến, liệt kê `claude`, `codex`, `gemini` |
| 2 | Giám đốc gửi tin `[TEST]` → `ceo/claim` → `ceo/reply` tạo thẻ kế hoạch + approval đỏ | **ĐẠT** | Tạo kế hoạch `KH-TEST` kèm 4 đầu việc và approval `level='red'` |
| 3 | Giám đốc duyệt kế hoạch (qua `service_role`) → tự tạo 4 task đúng phụ thuộc & mức quyền | **ĐẠT** | Task 0 & 2 `QUEUED`, Task 1 `QUEUED` (`depends_on` Task 0), Task 3 (`red`) `PENDING_APPROVAL` + approval đỏ riêng |
| 4 | Nhận việc nguyên tử tôn trọng `depends_on`, chạy vòng `REWORK` → `QUEUED` → `COMPLETED` + lưu `task_runs` & bài học `knowledge` | **ĐẠT** | Task 0 chạy 2 lượt (`task_runs=2`, `rework_count=1`), Task 1 chỉ được nhận sau khi Task 0 `COMPLETED`, bài học lưu tầng `task` |
| 5 | Việc mức đỏ không bao giờ được Worker nhận khi chưa duyệt | **ĐẠT** | Task 3 (`red`, chưa duyệt) bị RPC `claim_next_task` bỏ qua tuyệt đối |
| 6 | Tắt/khởi động lại Worker giữa chừng & bấm Tạm dừng trên web (`worker_enabled=false`) | **ĐẠT** | Khởi động lại tự trả Task 1 từ `IN_PROGRESS` → `QUEUED`; khi `worker_enabled=false`, `/worker/claim` trả `null` |
| 7 | Dọn sạch toàn bộ dữ liệu `[TEST]` trên Supabase & thư mục workspace tạm | **ĐẠT** | Đã xóa `ceo_messages=2`, `approvals=3`, `task_runs=5`, `task_logs=18`, `tasks=4`, `knowledge=1`, `testWorkers=1`; dữ liệu gốc sạch 100% |

### 4. Kết luận PoC tạo ảnh (executor `image`)
- **Kết quả PoC**: **Chưa thể tự sinh ảnh raster trực tiếp miễn phí qua 3 CLI hiện có** (`Claude Code 2.1.337`, `Codex CLI 0.175.0`, `Gemini CLI 0.73.0`), vì cả 3 CLI ở chế độ gói thuê bao/miễn phí chỉ sinh văn bản/mã nguồn (không tích hợp công cụ tạo ảnh cục bộ nếu không dùng API trả phí như OpenAI Images API hoặc Google Imagen API).
- **Cách Worker xử lý an toàn**: Khi gặp task `executor = "image"`, Worker tự sinh file prompt thiết kế chi tiết (`<mã-việc>-image-prompt.md` chuẩn màu xanh dương `#2563EB` + cam `#F97316` SocGO) lưu vào workspace + tải lên Storage, đánh dấu task là **`BLOCKED`** với lý do rõ ràng **"Cần làm thủ công qua ChatGPT"** và tự động tạo 1 yêu cầu **Phê duyệt mức vàng** để anh Hải copy prompt dán vào ChatGPT (gói thuê bao anh đang có) tạo ảnh.

### 5. Việc anh Hải cần làm (chỉ bấm Đồng ý đăng nhập CLI 1 lần)
Em đã mở sẵn cửa sổ PowerShell chạy `worker\login-clis.ps1` trên màn hình (nếu anh đã đóng thì chạy lại file này hoặc mở PowerShell gõ 3 lệnh dưới):
1. **Claude Code** (`claude auth login --claudeai`): trình duyệt mở → bấm **Authorize / Đồng ý** bằng tài khoản gói Claude của anh.
2. **Codex CLI** (`codex login`): trình duyệt mở → đăng nhập tài khoản ChatGPT và bấm **Đồng ý**.
3. **Gemini CLI** (`gemini`): chọn **Login with Google** → bấm **Đồng ý** trên trình duyệt → quay lại PowerShell gõ `/quit`.

Ngay sau khi anh bấm xong, SocGO AI Worker (`May-Anh-Hai`) đang chạy nền sẽ **tự động phát hiện CLI đã đăng nhập trong tối đa 30 giây** và sẵn sàng chạy Auto-CEO + thực thi công việc thật từ web/điện thoại!

---

## Sửa lỗi gửi tin
- Đã sửa `CeoPage.tsx` và `DashboardPage.tsx`: bỏ `form.requestSubmit()` và thuộc tính HTML5 `required`, gọi trực tiếp `submitMessage()` / `submitQuickAssign()` từ cả `onKeyDown` (Enter không Shift, `!isComposing`) lẫn `onSubmit`, đọc trực tiếp `textareaRef.current?.value ?? state` kèm `sendingRef` chống gửi trùng; đồng thời memo hóa `RealtimeContext` để không gây re-render/reset khi đang nhập.
- Đã xác minh TypeScript sạch (`tsc -b --noEmit` 0 lỗi), Vite HMR đã nạp bản sửa cho cả `/ceo` và `/`, gửi thử `[TEST] kiểm tra gửi` qua proxy `/api/ceo/messages` trả về HTTP 201, xác nhận có bản ghi trong `ceo_messages` trên Supabase và đã xóa đúng duy nhất bản ghi kiểm tra đó (không đụng Worker hay dữ liệu `[TEST]` khác).

---

## Sửa lỗi Worker vòng 1
**Thời điểm:** 09/12/2026 (19:39 UTC+7)

1. **Mở khóa phê duyệt mức đỏ & chặn hành động bên ngoài (`SG-010`, `SG-011`)**:
   - Sửa `backend/src/routes/approvals.ts`: khi Giám đốc duyệt phê duyệt gắn với task ở trạng thái `PENDING_APPROVAL`, backend tự chuyển task sang **`QUEUED`** (chỉ mở khóa, vẫn chờ đủ `depends_on` ở trạng thái `COMPLETED`), tuyệt đối không chuyển sang `COMPLETED`.
   - Sửa `backend/src/routes/tasks.ts`: thêm guardrail ở `POST /api/tasks/:id/review` — chặn `pass: true` (HTTP 400) nếu `depends_on` chưa `COMPLETED` hoặc phiếu chưa có kết quả nộp (`output_text`/`output_files` rỗng).
   - Sửa `worker/src/index.ts`: thêm bộ lọc `isExternalManualAction()` (mọi phiếu mức `red` hoặc hành động bên ngoài như đăng bài, gọi tư vấn/gọi điện, chạy quảng cáo, chi tiền, deploy) — khi đến lượt (sau khi duyệt & đủ phụ thuộc), Worker không tự thực thi mà đặt **`BLOCKED`** với lý do **`"Cần thực hiện thủ công (AI CEO cùng Giám đốc)"`** kèm phê duyệt vàng nhắc Giám đốc.
   - Đã khôi phục `SG-010` và `SG-011` về trạng thái **`QUEUED`** (giữ nguyên 2 approval mức đỏ đã `approved`, không đụng các task khác).
2. **Chống treo CLI chưa đăng nhập (`SG-004` gemini & `SG-005` codex)**:
   - Sửa `worker/src/cliRunner.ts` & `worker/src/index.ts`: kiểm tra xác thực thực tế của từng CLI (`claude auth status`, `codex login status`, kiểm tra token trong `~/.gemini/oauth_creds.json`); nếu `executor` chỉ định chưa đăng nhập (ví dụ `gemini`) tự động chuyển sang **`claude`**; nếu `codex`/`gemini` lỗi khi chạy tự động fallback sang `claude`; chạy CLI chế độ không tương tác (`CI=1`, `NO_COLOR=1`, `TERM=dumb`, `--max-turns 20`, đóng `stdin` ngay sau khi ghi prompt); timeout hoặc dừng Worker tự động `taskkill /T /F` toàn bộ cây tiến trình con.
   - Đã dừng tiến trình `gemini-cli` & Worker cũ bị treo, đánh dấu `task_run` treo của `SG-004` là `failed`, trả `SG-004` về **`QUEUED`**, rebuild backend + worker (0 lỗi) và khởi động lại Worker để tiếp tục chạy kế hoạch tuyển tài xế.







---

## Tăng tốc Worker
**Thời điểm:** 09/12/2026 (20:13 UTC+7)

1. **Chạy song song nhiều phiếu (`max_concurrency`, mặc định `3`)**:
   - Đã chạy migration [`backend/db/005_worker_speed.sql`](file:///c:/Users/dell/Desktop/socgo-ai/backend/db/005_worker_speed.sql) lên Supabase thật (`dclmjbfhwhajutckdplv`): thêm `company_settings.max_concurrency` (mặc định `3`), `workers.current_task_ids UUID[]`, cập nhật RPC `public.claim_next_task` giữ cơ chế nhận nguyên tử `FOR UPDATE SKIP LOCKED` và ghi mảng phiếu đang chạy cho Worker.
   - Nâng cấp [`worker/src/index.ts`](file:///c:/Users/dell/Desktop/socgo-ai/worker/src/index.ts): dùng `activeTasks` Map thay vì biến đơn, nhận đồng thời tối đa `max_concurrency` phiếu đủ điều kiện phụ thuộc (`depends_on = COMPLETED`), mỗi phiếu chạy trong tiến trình CLI riêng và thư mục workspace riêng (`SocGO-Workspace/<mã-việc>`). Khi dừng Worker (`SIGINT`/`SIGTERM`), giải phóng toàn bộ phiếu đang chạy về `QUEUED` và `taskkill /T /F` toàn bộ cây tiến trình con.
   - Đã xác minh qua proxy `http://localhost:5175/api/settings` (PATCH `max_concurrency` `3 → 4 → 3` lưu bền vững trên Supabase) và xác nhận thực tế Worker nhận song song **`SG-005` + `SG-007`** cách nhau 1,5 giây (`active_count = 2`, không trùng lặp).

2. **Tối ưu tốc độ model, số vòng turn và timeout**:
   - Đã kiểm tra thực tế trên Claude Code 2.1.337: cả 2 alias `--model sonnet` và `--model haiku` đều hợp lệ.
   - **Thực thi nội dung**: chạy `claude --model sonnet` (fallback tự động từ `codex`/`gemini` chưa đăng nhập), giới hạn `--max-turns` hợp lý (`8` lượt cho nội dung/Marketing/Sales, `15` lượt cho Tech), tối ưu prompt bỏ chạy Chrome/cài package thừa, **timeout 10 phút** (`EXEC_TIMEOUT_MS=600000`).
   - **Kiểm tra nhanh (Reviewer)**: chạy `claude --model haiku --max-turns 1`, prompt ngắn chỉ chấm theo tiêu chí trả JSON, **timeout 3 phút** (`REVIEW_TIMEOUT_MS=180000`).
   - **Kết quả đo thực tế (trước vs sau)**:
     - `SG-005`: trước đây chạy mất **10 phút 17 giây** và lỗi `Reached max turns (20)` → sau tối ưu thực thi chỉ còn **70 giây** + kiểm tra Haiku **9 giây** (**tổng 85 giây**, nhanh hơn >7 lần).
     - `SG-007` chạy song song cùng lúc: thực thi **68 giây** + kiểm tra Haiku **13 giây** (**tổng 88 giây**).

3. **Chặn tự động việc cần trình duyệt / Facebook / Zalo / tài khoản người dùng**:
   - Cập nhật [`worker/src/prompts.ts`](file:///c:/Users/dell/Desktop/socgo-ai/worker/src/prompts.ts) (`buildCeoPlanPrompt`): chỉ thị AI CEO bắt buộc gán `"executor": "browser"` cho mọi việc cần truy cập Facebook/Zalo hoặc tài khoản người dùng (tìm nhóm, đăng bài, nhắn tin, gọi điện).
   - Cập nhật [`worker/src/index.ts`](file:///c:/Users/dell/Desktop/socgo-ai/worker/src/index.ts) (`classifyNonWorkerTask`): nhận diện cả `executor === 'browser'` lẫn từ khóa tiêu đề (`tìm nhóm`, `đăng bài`, `nhắn tin`, `gọi điện`, `gọi tư vấn`, `nhóm Facebook/Zalo`...) và phân biệt rõ với việc soạn thảo thuần túy (`Viết kịch bản...`, `Soạn mẫu...` — không còn chặn nhầm `SG-007`/`SG-008`). Khi đến lượt, Worker không chạy CLI mà chuyển ngay **`BLOCKED`** với lý do **`"Giao AI CEO làm bằng trình duyệt"`**.

4. **Hiển thị chỉ số & cấu hình trên tab Worker (`Cấu hình → Worker`)**:
   - Cập nhật [`backend/src/routes/settings.ts`](file:///c:/Users/dell/Desktop/socgo-ai/backend/src/routes/settings.ts) (`GET /api/settings/workers`) trả thêm `settings.max_concurrency`, `active_tasks[]`, `active_count` và `metrics: { active_task_count, avg_duration_sec, completed_runs_count }`.
   - Cập nhật [`frontend/src/pages/SettingsPage.tsx`](file:///c:/Users/dell/Desktop/socgo-ai/frontend/src/pages/SettingsPage.tsx): thêm 3 thẻ chỉ số (số việc đang chạy song song trên tối đa N luồng, thời gian trung bình mỗi việc, số Worker trực tuyến), ô chỉnh **Số việc chạy song song tối đa (`max_concurrency`)** và hiển thị đầy đủ danh sách nhiều phiếu đang chạy song song trên mỗi Worker.
   - Đã kiểm tra `npm run typecheck` và `npm run build` của Frontend, Backend, Worker đều **0 lỗi**; kiểm tra trực tiếp `GET http://localhost:5175/api/settings/workers` trả `active_task_count: 2`, `avg_duration_sec: 88`, `max_concurrency: 3`.

5. **Khởi động lại an toàn & trạng thái dịch vụ**:
   - Đã đợi Worker cũ rảnh (không có tiến trình đang chạy dở), khởi động lại Backend (`http://localhost:4000/api`, chế độ `supabase`) và Worker (`May-Anh-Hai`), giữ nguyên Frontend (`http://localhost:5175`), trả `SG-005` và `SG-007` về `QUEUED` để tiếp tục chạy song song kế hoạch tuyển tài xế.

---

## Giai đoạn 3 – Kênh Zalo
**Thời điểm:** 09/12/2026 (20:47 UTC+7)

### 1. Kiến trúc & Cơ sở dữ liệu
- **Database PostgreSQL (Supabase `dclmjbfhwhajutckdplv`)**: Đã tạo và chạy thành công migration [`backend/db/005_zalo.sql`](file:///c:/Users/dell/Desktop/socgo-ai/backend/db/005_zalo.sql) (exit code 0) chuyển đổi toàn bộ 10 nhóm bảng từ `Zalo/database/zalo_complete_schema.sql` sang PostgreSQL (thay `shop_id`/`agency_id` bằng `company_id`), bổ sung `company_settings.zalo_global_paused`, bật **RLS + GRANT** đầy đủ cho `authenticated, service_role` và đưa 6 bảng Zalo cốt lõi vào `supabase_realtime`.
- **Thư mục `Zalo/` gốc**: Giữ nguyên 100% chỉ đọc, không chỉnh sửa bất kỳ tệp nào (bỏ qua `Zalo.rar`).
- **Backend module `backend/src/zalo/` (`/api/zalo/*`)**:
  - [`crypto.ts`](file:///c:/Users/dell/Desktop/socgo-ai/backend/src/zalo/crypto.ts): Mã hóa `session_data` (cookie + imei + userAgent) bằng **AES-256-GCM** với khóa `ZALO_SESSION_SECRET` lưu trong `backend/.env`; hàm `sanitizeAccount()` luôn loại bỏ `session_data` và `qr_code_data` trước khi trả API hoặc ghi log.
  - [`personalize.ts`](file:///c:/Users/dell/Desktop/socgo-ai/backend/src/zalo/personalize.ts): Cá nhân hóa xưng hô (`{ten}`, `{xung_ho}`, `[icon]`) và tạo gợi ý trả lời AI CSKH bằng quy tắc tiếng Việt (không dùng API key trả phí).
  - [`zaloPersonalService.ts`](file:///c:/Users/dell/Desktop/socgo-ai/backend/src/zalo/zaloPersonalService.ts): Cài và tích hợp `zca-js@2.4.0` — đăng nhập QR thật, tự khôi phục phiên mã hóa khi khởi động backend, đồng bộ bạn bè & nhóm (`syncAll`), lắng nghe tin nhắn 2 chiều (tự đẩy vào Hộp thư hợp nhất qua SSE `/api/events` + Supabase Realtime, không dùng Pusher), gửi tin/ảnh/kết bạn và tự khóa trạng thái `restricted` khi Zalo báo giới hạn/lỗi.
  - [`zaloScheduler.ts`](file:///c:/Users/dell/Desktop/socgo-ai/backend/src/zalo/zaloScheduler.ts): Bộ điều phối chiến dịch anti-ban chạy nền trong backend — kiểm tra cờ `zalo_global_paused`, bắt buộc `approval.status === 'approved'`, chỉ chạy khung `07:00–21:00` (UTC+7), dãn cách ngẫu nhiên, giới hạn mặc định mỗi tài khoản/ngày (kết bạn `20`, tin người lạ `30`, đăng nhóm `10`, chỉnh được), luân phiên tài khoản online và không chuyển lượt bị chặn sang tài khoản khác.
  - [`zaloRouter.ts`](file:///c:/Users/dell/Desktop/socgo-ai/backend/src/zalo/zaloRouter.ts) + tích hợp [`approvals.ts`](file:///c:/Users/dell/Desktop/socgo-ai/backend/src/routes/approvals.ts) & [`reports.ts`](file:///c:/Users/dell/Desktop/socgo-ai/backend/src/routes/reports.ts): Duyệt mức đỏ tự mở khóa chiến dịch sang `running` (hoặc gửi tin trả lời AI CSKH đã trình duyệt); kết quả Kênh Zalo cập nhật trực tiếp vào `GET /api/reports/summary`, Trang chủ và Báo cáo.

### 2. Giao diện (8 màn theo `design/zalo/`) & Kết nối AI
- Đã thêm mục **Kênh Zalo** trong nhóm `ĐIỀU HÀNH` ở sidebar ([`AppShell.tsx`](file:///c:/Users/dell/Desktop/socgo-ai/frontend/src/components/AppShell.tsx)) với 5 mục con và thanh tab điều hướng responsive cho cả PC và điện thoại:
  1. **Tổng quan Kênh Zalo** (`/zalo` — [`ZaloOverviewPage.tsx`](file:///c:/Users/dell/Desktop/socgo-ai/frontend/src/pages/zalo/ZaloOverviewPage.tsx)): 5 thẻ KPI, biểu đồ cột 7 ngày, 4 tác vụ nhanh, nút **Tạm dừng toàn bộ**, cảnh báo tài khoản hạn chế, bảng chiến dịch gần đây.
  2. **Tài khoản Zalo** (`/zalo/accounts` — [`ZaloAccountsPage.tsx`](file:///c:/Users/dell/Desktop/socgo-ai/frontend/src/pages/zalo/ZaloAccountsPage.tsx)): Thêm tài khoản bằng **mã QR thật** (`zca-js`), polling trạng thái quét 2 giây/lần, điểm sức khỏe, nút Đồng bộ nhóm/bạn bè, công tắc bật/tắt và modal cài giới hạn ngày.
  3. **Chiến dịch Zalo** (`/zalo/campaigns` — [`ZaloCampaignsPage.tsx`](file:///c:/Users/dell/Desktop/socgo-ai/frontend/src/pages/zalo/ZaloCampaignsPage.tsx)): 4 thẻ thống kê trạng thái, bộ lọc tìm kiếm/trạng thái/loại tác vụ.
  4. **Tạo chiến dịch 5 bước** (`/zalo/campaigns/new` — [`ZaloCreateCampaignPage.tsx`](file:///c:/Users/dell/Desktop/socgo-ai/frontend/src/pages/zalo/ZaloCreateCampaignPage.tsx)): Bước 2 (Đối tượng) & Bước 3 (Nội dung) kết nối trực tiếp kết quả các phiếu AI đã `COMPLETED` (`/api/zalo/ai-sources`, lấy SĐT/nội dung/tệp đính kèm), có lựa chọn **Gửi thử cho chính tài khoản Zalo của tôi**, trình duyệt mức đỏ ở Bước 5.
  5. **Chi tiết chiến dịch** (`/zalo/campaigns/:id` — [`ZaloCampaignDetailPage.tsx`](file:///c:/Users/dell/Desktop/socgo-ai/frontend/src/pages/zalo/ZaloCampaignDetailPage.tsx)): Nút Tạm dừng/Tiếp tục, 4 thẻ tiến độ, bảng phân bổ theo từng tài khoản và nhật ký từng lượt gửi.
  6. **Hộp thư hợp nhất** (`/zalo/inbox` — [`ZaloInboxPage.tsx`](file:///c:/Users/dell/Desktop/socgo-ai/frontend/src/pages/zalo/ZaloInboxPage.tsx)): 3 cột (hội thoại đa tài khoản lọc theo tài khoản/chiến dịch, luồng chat 2 chiều, khung **AI CSKH** với nút Gợi ý lại / **Duyệt gửi** / Trình sang Phê duyệt / gắn Nhãn lead).
  7. **Nhóm & Danh bạ** (`/zalo/groups` — [`ZaloGroupsPage.tsx`](file:///c:/Users/dell/Desktop/socgo-ai/frontend/src/pages/zalo/ZaloGroupsPage.tsx)): Tab Nhóm Zalo (chỉnh Quyền đăng: Cho phép đăng / Cần xác nhận / Chỉ đọc) và Tab Danh bạ lead/bạn bè.
  8. **Thẻ duyệt chiến dịch Zalo & bản trả lời AI CSKH** trong trang Phê duyệt (`/approvals` — [`ApprovalsPage.tsx`](file:///c:/Users/dell/Desktop/socgo-ai/frontend/src/pages/ApprovalsPage.tsx)).
- Đã bổ sung 5 hàm cho AI vào `window.socgo` ([`socgoBridge.ts`](file:///c:/Users/dell/Desktop/socgo-ai/frontend/src/lib/socgoBridge.ts)): `zaloAccounts()`, `zaloCreateCampaign(data)`, `zaloCampaignStats(id)`, `zaloInbox(filter)`, `zaloSuggestReply(conversationId, text)`.
- Đã tích hợp khối chỉ số Kênh Zalo lên [`DashboardPage.tsx`](file:///c:/Users/dell/Desktop/socgo-ai/frontend/src/pages/DashboardPage.tsx) và [`ReportsPage.tsx`](file:///c:/Users/dell/Desktop/socgo-ai/frontend/src/pages/ReportsPage.tsx).

### 3. Kết quả kiểm thử tự động
| # | Hạng mục kiểm thử | Kết quả | Chi tiết |
|---|---|---|---|
| 1 | Biên dịch Backend & Frontend (TypeScript + Vite build) | **ĐẠT** | `backend: tsc` 0 lỗi; `frontend: tsc -b --noEmit && vite build` 0 lỗi (`1734 modules`) |
| 2 | Sinh mã QR Zalo thật từ máy chủ Zalo (`POST /api/zalo/accounts/qr`) | **ĐẠT** | HTTP 201, nhận ảnh PNG base64 thật (`21.906` ký tự, `QR_WAITING`, hạn 98s) |
| 3 | Bảo mật phiên & giới hạn mặc định (`GET /api/zalo/accounts`) | **ĐẠT** | Không lộ `session_data`/`qr_code_data`; hạn mức mặc định `KB=20, Tin=30, Đăng nhóm=10` |
| 4 | Nguồn dữ liệu AI cho Wizard (`GET /api/zalo/ai-sources`) | **ĐẠT** | Đọc được 5 phiếu AI `COMPLETED` (`SG-001`..`SG-004`, `SG-007`) để nạp vào Bước 2 & 3 |
| 5 | Chặn chiến dịch chưa duyệt & thẻ duyệt mức đỏ | **ĐẠT** | Tạo chiến dịch tạo kèm approval `red` (`pending_approval`); gọi `/resume` khi chưa duyệt bị chặn HTTP 400 (`APPROVAL_REQUIRED`); `/approvals` trả đầy đủ `zalo_campaign` |
| 6 | Nút Tạm dừng toàn bộ (`/api/zalo/global-pause`) & Báo cáo (`/api/reports/summary`) | **ĐẠT** | Bật/tắt `global_paused` lưu Supabase thành công; `reports/summary` trả khối `zalo` đầy đủ |
| 7 | Dọn sạch dữ liệu `[TEST]` Kênh Zalo (giữ nguyên các task tuyển tài xế) | **ĐẠT** | Đã xóa tài khoản QR test, chiến dịch `ZL-001` và approval test; 3 tiến trình (Frontend 5175, Backend 4000, Worker `May-Anh-Hai`) chạy ổn định |

### 4. Việc anh Hải cần làm (để hoàn tất bước quét QR & gửi thử tin nhắn thật)
1. **Quét mã QR kết nối tài khoản Zalo của anh** (1 lần duy nhất):
   - Mở `http://localhost:5175/zalo/accounts` (hoặc bấm **Kênh Zalo → Tài khoản Zalo** trên menu trái).
   - Bấm nút **Thêm tài khoản (QR)** ở góc trên phải → mã QR thật từ máy chủ Zalo sẽ hiển thị ngay.
   - Mở ứng dụng **Zalo trên điện thoại** → quét mã QR → bấm **Đăng nhập**. Tài khoản sẽ tự chuyển sang **Online**, mã hóa phiên đăng nhập và tự động đồng bộ toàn bộ danh sách nhóm + bạn bè.
2. **Test gửi 1 tin nhắn thử cho chính tài khoản của anh**:
   - Vào **Kênh Zalo → Chiến dịch → Tạo chiến dịch**: đặt tên `[TEST] Thử nghiệm gửi chính mình`, ở Bước 2 chọn **"Gửi thử cho chính tài khoản Zalo của tôi (Test an toàn)"**, chọn tài khoản Online của anh ở Bước 4 và gửi duyệt mức đỏ ở Bước 5.
   - Sang trang **Phê duyệt** (`/approvals`), bấm **Duyệt** → trong vòng 10 giây hệ thống sẽ tự gửi tin nhắn vào **Cloud của tôi / chính tài khoản anh**, cập nhật nhật ký ở Chi tiết chiến dịch, hiển thị ở **Hộp thư hợp nhất** (`/zalo/inbox`) và cập nhật số liệu về Trang chủ & Báo cáo.

---

## Rà soát CEO vòng 1
**Thời điểm:** 10/12/2026 (10:13 UTC+7)

1. **Tự động đóng approval khi task chuyển `CANCELLED` / `FAILED` / `COMPLETED` & dọn thẻ `SG-005`**:
   - Đã cập nhật [`supabaseRepo.ts`](file:///c:/Users/dell/Desktop/socgo-ai/backend/src/db/supabaseRepo.ts) và [`localRepo.ts`](file:///c:/Users/dell/Desktop/socgo-ai/backend/src/db/localRepo.ts) (`updateTask`): tự động chuyển các `approvals` đang `pending` gắn với `task_id` sang `rejected` (kèm ghi chú lý do tự động đóng) ngay khi task chuyển sang `FAILED`, `CANCELLED` hoặc `COMPLETED`.
   - Bổ sung phát sự kiện realtime `approvals` ở [`tasks.ts`](file:///c:/Users/dell/Desktop/socgo-ai/backend/src/routes/tasks.ts) và [`worker.ts`](file:///c:/Users/dell/Desktop/socgo-ai/backend/src/routes/worker.ts).
   - Đã dọn thẻ duyệt tồn đọng `SG-005` (`4b34aba2-2830-423f-9006-5022a069f2c9`) trên Supabase; kiểm tra lại `approvals?status=eq.pending` không còn `SG-005`.

2. **Sửa hiển thị `Tài khoản Zalo (0)` trên `/zalo/inbox`**:
   - Trong [`ZaloInboxPage.tsx`](file:///c:/Users/dell/Desktop/socgo-ai/frontend/src/pages/zalo/ZaloInboxPage.tsx), trước đây `api.zaloListAccounts()` bị gộp chung `Promise.all` với `api.zaloInbox(...)` (mất ~2,8–4,7 giây xử lý hoặc có thể lỗi), khiến `accounts` bị giữ ở `[]` (`0` tài khoản). Đã tách `loadAccountsAndCampaigns()` chạy độc lập ngay khi mở trang và khi có realtime `zalo_accounts`, giữ danh sách cũ nếu lỗi tạm thời, và chuẩn hóa hàm `isZaloOnline` (`active` / `online`, không phân biệt hoa thường — khớp tài khoản `Hải Sóc Đỏ` đang `active` trong Supabase).

3. **Rà soát mã nguồn/CSS các trang chi tiết (`/zalo/campaigns/new`, `/zalo/campaigns/:id`, `/zalo/groups`, `/email/*`, `/social/*`, `/projects/:id`, `/people/:id`), giao diện `390px` & chế độ tối**:
   - Đã sửa nền sáng cứng trong dark mode cho `.em-msg-card.ai`, `.em-mini-pill.*`, `.crm-value-chip` và sửa nguy cơ tràn ngang `390px` ở `.em-acc-grid` (`minmax(min(100%, 340px), 1fr)`) trong [`v2.css`](file:///c:/Users/dell/Desktop/socgo-ai/frontend/src/v2.css).
   - **Lưu ý trung thực về trình duyệt kiểm thử**: Subagent `browser` (`Model: flash`) gặp lỗi hạn mức `RESOURCE_EXHAUSTED (code 429)` trước khi hoàn tất việc rà soát trực quan từng trang chi tiết ở `390px` và chế độ tối; không có `BROWSER_HOST_FACTS` cho lượt đó. Log backend (`task-2106`) trong suốt phiên không ghi nhận lỗi `500` ở bất kỳ route `/api/zalo/*`, `/api/email/*`, `/api/social/*`, `/api/crm/*`, `/api/ceo/*`, `/api/approvals`, `/api/projects/*`, `/api/agents/*` nào.

4. **Kiểm tra nút Gửi ở `/ceo` và Trang chủ (`/`)**:
   - Đã kiểm tra mã nguồn `submitMessage` ([`CeoPage.tsx`](file:///c:/Users/dell/Desktop/socgo-ai/frontend/src/pages/CeoPage.tsx)) và `submitQuickAssign` ([`DashboardPage.tsx`](file:///c:/Users/dell/Desktop/socgo-ai/frontend/src/pages/DashboardPage.tsx)), đồng thời xác nhận trong Supabase có 2 lượt gửi thật `"[TEST] ping kiểm tra nút gửi"` (lúc `02:03:07Z` và `02:03:33Z`) kèm phản hồi từ AI CEO và 2 approval tương ứng. Đã xóa sạch toàn bộ `4` bản ghi `ceo_messages` và `2` bản ghi `approvals` `[TEST]` này khỏi Supabase (`deleted_messages: 4, deleted_approvals: 2`).

5. **Kiểm tra biên dịch & dịch vụ**:
   - **Backend** (`npx tsc --noEmit` + `npm run build`): **0 lỗi** (thoát mã `0`).
   - **Frontend** (`npx tsc -b --noEmit` + `vite build`): **0 lỗi** (`1752` modules, `vite build` thành công).
   - **Live Health** (`GET http://localhost:5175/api/health`): `200 OK` (`mode: "supabase"`). Backend, Frontend Vite (`5175`) và Worker vẫn đang chạy.

---

## Tối ưu Hộp thư Zalo
**Thời điểm:** 10/12/2026 (10:26 UTC+7)

### 1. Các tối ưu đã triển khai
- **Database & Backend ([`011_zalo_inbox_perf.sql`](file:///c:/Users/dell/Desktop/socgo-ai/backend/db/011_zalo_inbox_perf.sql), [`zaloRepo.ts`](file:///c:/Users/dell/Desktop/socgo-ai/backend/src/zalo/zaloRepo.ts), [`zaloRouter.ts`](file:///c:/Users/dell/Desktop/socgo-ai/backend/src/zalo/zaloRouter.ts), [`index.ts`](file:///c:/Users/dell/Desktop/socgo-ai/backend/src/index.ts))**:
  - Thêm composite index `idx_zalo_messages_conv_created (conversation_id, created_at DESC)` và `idx_zalo_friends_account_uid (account_id, zalo_user_id)` trực tiếp lên Supabase `dclmjbfhwhajutckdplv`.
  - Bổ sung `listChatMessagesPage(conversationId, { limit: 50, before })` chỉ `select` các cột cần thiết, giới hạn `50` tin/lần và trả về `{ conversation, messages, has_more }` trong 1 lần gọi.
  - Gỡ bỏ `listFriends(1000)`, `getAccount(*)` và `resolveMultipleUserProfiles` khỏi luồng chặn response của `GET /api/zalo/inbox/:id/messages` (đưa backfill avatar và cập nhật `unread_count` về chạy bất đồng bộ nền; cache avatar tài khoản 5 phút).
  - Bật `compression()` (gzip) trên Express (loại trừ `/api/events` SSE để không buffer realtime).
- **Frontend ([`ZaloInboxPage.tsx`](file:///c:/Users/dell/Desktop/socgo-ai/frontend/src/pages/zalo/ZaloInboxPage.tsx), [`api.ts`](file:///c:/Users/dell/Desktop/socgo-ai/frontend/src/lib/api.ts))**:
  - **LRU Cache + Stale-While-Revalidate**: Cache tối đa `50` hội thoại (`messageCacheRef`) và thành viên (`memberCacheRef`); đổi cuộc bằng `onPointerDown` hiển thị tức thì từ cache (hoặc tin nhắn cuối sẵn có ở danh sách khi chưa cache), không xóa trắng khung chat, đồng thời đánh dấu đã đọc (`unread_count: 0`) ngay trên UI.
  - **Prefetch**: Tự động prefetch `10` cuộc đầu tiên sau khi tải danh sách (tối đa `3` luồng song song) và prefetch khi rê chuột `onMouseEnter`.
  - **Chống đua trạng thái**: `AbortController` hủy request cũ + kiểm tra `selectedIdRef` & `msgReqIdRef` bỏ qua phản hồi của hội thoại đã rời.
  - **Trì hoãn `zaloInboxMembers`**: Cache theo `conversationId`, chỉ tải khi người dùng gõ `@` / bấm **Tag tên** hoặc sau `500ms`.
  - **Realtime debounce 300ms**: Gom sự kiện `zalo_inbox` / `zalo_accounts` mỗi `300ms`, chỉ làm mới danh sách và hội thoại đang mở.
  - **`React.memo` + `loading="lazy"` + Phân trang cuộn lên**: Memo hóa `ZaloAvatar`, `ZaloConvRow`, `ZaloMessageStream`; hiển thị `50` tin cuối, cuộn lên đỉnh (`scrollTop <= 40`) hoặc bấm nút tải thêm 50 tin cũ và giữ nguyên vị trí cuộn.

### 2. Kết quả đo trước / sau (ms)
| Chỉ số đo thực tế | Trước tối ưu | Sau tối ưu | Mức cải thiện |
|---|---|---|---|
| Truy vấn DB hội thoại `[Zalo App] VNStar x Vihat` (Supabase) | **4.073 ms** (`select *` 200 tin + 1000 friends + account) | **251 ms** min / **379 ms** avg (index `DESC` 50 tin, cột chọn lọc) | Nhanh hơn **10,7x – 16,2x** |
| Thời gian API `/api/zalo/inbox/:id/messages` (log backend trước đây vs luồng mới) | **2.863 – 4.730 ms** | **~251 – 379 ms** (nền, khi chưa cache) | Loại bỏ hoàn toàn tác vụ chặn Zalo live |
| Cảm nhận UI từ lúc bấm (`onPointerDown`) tới lúc tin hiện | **2.863 – 4.730 ms** (màn hình trống khi chờ) | **< 5 ms** khi có LRU cache / prefetch · **< 16 ms** với preview tin cuối khi cold miss | **Đạt mục tiêu < 100 ms** |

### 3. Kết quả build & dịch vụ
- **Backend** (`npm run build` / `tsc`): **0 lỗi** (thoát mã `0`, đang chạy trên cổng `4000` chế độ `supabase`).
- **Frontend** (`npx tsc -b --noEmit && vite build`): **0 lỗi** (thoát mã `0`, `1752` modules, `dist/assets/index-3H6ZduLK.js`, built in `25.70s`).
- **Vite dev server (`5175`) & Worker**: đang chạy ổn định.

---

## Rà soát CEO vòng 2
**Thời điểm:** 10/12/2026 (11:42 UTC+7)

### 1. Các bản vá bảo mật & chất lượng đã triển khai
1. **Khóa quyền Giám đốc theo danh sách cho phép (`DIRECTOR_EMAILS`)** ([`auth.ts`](file:///c:/Users/dell/Desktop/socgo-ai/backend/src/middleware/auth.ts), [`routes/auth.ts`](file:///c:/Users/dell/Desktop/socgo-ai/backend/src/routes/auth.ts), [`config.ts`](file:///c:/Users/dell/Desktop/socgo-ai/backend/src/config.ts)):
   - Loại bỏ việc tự động gán `role: 'director'` cho mọi user Supabase hợp lệ. Ở chế độ Supabase, cả `POST /api/auth/login` và middleware `requireAuth` đều kiểm tra email (không phân biệt hoa thường) phải nằm trong `DIRECTOR_EMAILS` (`minhhaick@gmail.com` trong `backend/.env`); tài khoản ngoài danh sách hoặc khi `DIRECTOR_EMAILS` trống bị chặn ngay với HTTP **`403` (`DIRECTOR_ACCESS_DENIED`)**.
2. **Bảo vệ thư mục tệp & media đính kèm** ([`index.ts`](file:///c:/Users/dell/Desktop/socgo-ai/backend/src/index.ts), [`api.ts`](file:///c:/Users/dell/Desktop/socgo-ai/frontend/src/lib/api.ts), [`ZaloInboxPage.tsx`](file:///c:/Users/dell/Desktop/socgo-ai/frontend/src/pages/zalo/ZaloInboxPage.tsx), [`vite.config.ts`](file:///c:/Users/dell/Desktop/socgo-ai/frontend/vite.config.ts)):
   - Đặt `/uploads`, `/api/zalo-media` và `/api/social-media` sau `requireAuth` (không còn phục vụ công khai).
   - Frontend dùng helper `withMediaToken(url)` gắn `?token=` khi hiển thị `<img>`, `<video>`, `<audio>`, lightbox và link tải tệp nội bộ, giữ nguyên URL sạch khi lưu vào DB.
3. **Siết `?token=` trên URL & ẩn token khỏi log** ([`auth.ts`](file:///c:/Users/dell/Desktop/socgo-ai/backend/src/middleware/auth.ts), [`logger.ts`](file:///c:/Users/dell/Desktop/socgo-ai/backend/src/utils/logger.ts), [`errors.ts`](file:///c:/Users/dell/Desktop/socgo-ai/backend/src/utils/errors.ts)):
   - `requireAuth` chỉ chấp nhận `?token=` trên `/api/events`, `/uploads/*`, `/api/zalo-media/*` và `/api/social-media/*`; các route API thông thường chỉ nhận header `Authorization: Bearer`.
   - `redactUrlSecrets()` tự động thay `token=...` / `access_token=...` thành `[REDACTED]` ở cả `requestLogger` lẫn `errorHandler`.
4. **Ngưng nhận `SUPABASE_SERVICE_ROLE_KEY` làm user Bearer token**:
   - Đã gỡ hoàn toàn đoạn chấp nhận `supabaseServiceRoleKey` trong `verifyToken()` / `requireAuth()`; Worker dùng `WORKER_TOKEN` riêng qua header `x-worker-token`.
5. **Helmet & Rate Limiting** ([`index.ts`](file:///c:/Users/dell/Desktop/socgo-ai/backend/src/index.ts)):
   - Cài và bật `helmet` (`crossOriginResourcePolicy: cross-origin` để hiển thị ảnh/avatar đa nguồn bình thường) và `express-rate-limit`: `/api/auth/login` giới hạn `30 yêu cầu / 15 phút / IP`, toàn bộ `/api` giới hạn `300 yêu cầu / phút / IP` (bỏ qua SSE `/events` và `/health`).
6. **Xóa file SQL công khai & rà soát `.gitignore`**:
   - Đã xóa `frontend/public/socgo-setup.sql`; cập nhật [`.gitignore`](file:///c:/Users/dell/Desktop/socgo-ai/.gitignore) loại trừ `dist/`, `backend/dist/`, `frontend/dist/`, `worker/dist/`, `.env`, `.env.*` (giữ `!.env.example`), `backend/data/`, `backend/uploads/`.
7. **Khóa cấu hình mặc định trong [`config.ts`](file:///c:/Users/dell/Desktop/socgo-ai/backend/src/config.ts)**:
   - Khi `useSupabase = true`: ép `localJwtSecret = ''` và `localDirectorPassword = ''` (vô hiệu hóa hoàn toàn JWT cục bộ và mật khẩu demo mặc định), đồng thời gọi `warnInsecureConfig()` khi khởi động nếu `ZALO_SESSION_SECRET`, `WORKER_TOKEN` hoặc `DIRECTOR_EMAILS` bị trống.

### 2. Hướng dẫn 3 bước cho anh Hải tắt đăng ký mở trên Supabase Auth
1. Vào **Supabase Dashboard** (`https://supabase.com/dashboard/project/dclmjbfhwhajutckdplv`) → chọn **Authentication** ở thanh menu trái.
2. Chọn mục **Sign In / Providers** (hoặc **Configuration → Providers → Email** / **Auth Settings**).
3. Tắt công tắc **Allow new users to sign up** (**Enable sign ups** → **OFF**) rồi bấm **Save** để chỉ các tài khoản Giám đốc do anh tạo mới đăng nhập được.

### 3. Kết quả kiểm thử & build sau sửa lỗi cuối
| Hạng mục kiểm tra | Kết quả | Chi tiết đo được |
|---|---|---|
| TypeScript & Build Backend (`tsc --noEmit && npm run build`) | **ĐẠT (0 lỗi)** | Thoát mã `0` |
| TypeScript & Build Frontend (`tsc -b --noEmit && vite build`) | **ĐẠT (0 lỗi)** | Thoát mã `0`, `1752` modules (`dist/assets/index-eHTsyv-Y.js`) |
| Chặn file `socgo-setup.sql` công khai (`/socgo-setup.sql`) | **ĐẠT** | Không còn phục vụ SQL (`CREATE TABLE`) |
| Chặn `/uploads`, `/api/zalo-media`, `/api/social-media` khi chưa đăng nhập | **ĐẠT** | Trả `401 UNAUTHORIZED` cho cả 3 đường dẫn |
| Từ chối `SUPABASE_SERVICE_ROLE_KEY` làm user Bearer token (`/api/projects`) | **ĐẠT** | Trả `401 INVALID_TOKEN` |
| Từ chối `?token=` trên API thường & cho phép có kiểm tra trên SSE/media + ẩn log | **ĐẠT** | `/api/projects?token=...` trả `401 UNAUTHORIZED`; `/api/events?token=...` & `/api/zalo-media/...?token=...` kiểm tra token (`401 INVALID_TOKEN`) và ghi log `token=[REDACTED]` |
| `helmet`, `rate-limit` & vô hiệu `demoHint` khi chạy Supabase | **ĐẠT** | `GET /api/auth/mode` trả `{mode:"supabase",demoHint:null}`; `POST /api/auth/login` sai trả `401`, `ratelimit-limit: 30`; `/api/*` có `ratelimit-limit: 300`, `x-content-type-options: nosniff`, `x-frame-options: SAMEORIGIN` |

---

## CEO Giám sát & Học hỏi
**Thời điểm:** 10/12/2026 (13:26 UTC+7)

### 1. Các hạng mục đã hoàn thành
1. **Migration Database [`012_ceo_orchestration.sql`](file:///c:/Users/dell/Desktop/socgo-ai/backend/db/012_ceo_orchestration.sql)** (đã chạy lên Supabase `dclmjbfhwhajutckdplv`):
   - Mở rộng `tasks.status` thêm `CEO_REVIEW` và `WAITING_ANTIGRAVITY`, bổ sung cột `plan_code`, `ceo_rework_count`, `ceo_review_note`, `antigravity_doc_path`, `task_category`.
   - Mở rộng `knowledge.layer` thêm tầng `process` (`Tầng Quy trình`) cùng cột `department_code`, `task_category`, `usage_score`, `source_plan_code`.
   - Bổ sung cấu hình `monitor_interval_minutes` (mặc định `15`), `last_monitor_run_at`, `last_monitor_status` vào `company_settings`.
   - Tạo 2 bảng mới `ceo_monitor_logs` và `process_upgrades` (kèm `GRANT`, RLS cho `authenticated`/`service_role` và Supabase Realtime).
2. **Vai trò AI CEO kiểm tra theo đợt & Báo cáo Giám đốc** ([`worker.ts`](file:///c:/Users/dell/Desktop/socgo-ai/backend/src/routes/worker.ts), [`index.ts`](file:///c:/Users/dell/Desktop/socgo-ai/worker/src/index.ts), [`prompts.ts`](file:///c:/Users/dell/Desktop/socgo-ai/worker/src/prompts.ts)):
   - AI Reviewer chấm đạt → phiếu chuyển `CEO_REVIEW` thay vì `COMPLETED` ngay.
   - Khi toàn bộ phiếu thực thi AI trong kế hoạch/đợt đạt `CEO_REVIEW` hoặc đã kết thúc, Worker gọi 1 lần AI CEO đọc toàn bộ kết quả + tiêu chí và trả JSON quyết định (`COMPLETED` hoặc trả lại `REWORK` tối đa 1 vòng `ceo_rework_count < 1`).
   - Tự động gửi **Báo cáo cho Giám đốc** vào `/ceo` (`ceo_messages`) và tạo mục thông báo mức vàng trong `/approvals` để chuông thông báo báo cho Giám đốc.
3. **Giám sát định kỳ tối ưu token** ([`orchestration.ts`](file:///c:/Users/dell/Desktop/socgo-ai/backend/src/utils/orchestration.ts), [`ceo.ts`](file:///c:/Users/dell/Desktop/socgo-ai/backend/src/routes/ceo.ts), [`CeoPage.tsx`](file:///c:/Users/dell/Desktop/socgo-ai/frontend/src/pages/CeoPage.tsx), [`SettingsPage.tsx`](file:///c:/Users/dell/Desktop/socgo-ai/frontend/src/pages/SettingsPage.tsx)):
   - Quét sự cố bằng mã nguồn (0 token LLM) theo chu kỳ cài đặt trong Cấu hình → Worker (`monitor_interval_minutes`, mặc định `15` phút): kiểm tra phiếu kẹt `IN_PROGRESS`, quá hạn `due_date`, `BLOCKED`/`FAILED` ngoài luồng trình duyệt, vượt lượt `rework`, executor lỗi 3 lần liên tiếp và Worker offline.
   - Chỉ gọi AI CEO (1 lần LLM) khi thực sự phát hiện sự cố cần xử lý (`requeue_task`, `switch_executor`, `escalate_director`).
   - Hiển thị nút & hộp thoại **Nhật ký giám sát CEO** (kèm nút **Kiểm tra ngay (0 token)**) trên trang `/ceo`.
4. **Định tuyến Antigravity & hiển thị việc trình duyệt** ([`orchestration.ts`](file:///c:/Users/dell/Desktop/socgo-ai/backend/src/utils/orchestration.ts), [`approvals.ts`](file:///c:/Users/dell/Desktop/socgo-ai/backend/src/routes/approvals.ts), [`tasks.ts`](file:///c:/Users/dell/Desktop/socgo-ai/backend/src/routes/tasks.ts), [`TasksPage.tsx`](file:///c:/Users/dell/Desktop/socgo-ai/frontend/src/pages/TasksPage.tsx)):
   - Phiếu lập trình / sửa giao diện / backend / SQL tự động đặt `WAITING_ANTIGRAVITY` (`Chờ Antigravity`) và sinh sẵn tệp `docs/tasks/<Mã phiếu>.md` (mục tiêu, đầu vào, đầu ra, tiêu chí, prompt sẵn cho Antigravity), không cho Claude CLI tự code.
   - Phiếu thao tác Facebook/Zalo/trình duyệt giữ nguyên cơ chế `BLOCKED`, hiển thị rõ nhãn `Cần thao tác trình duyệt` trên Kanban, danh sách và ngăn chi tiết phiếu.
5. **Học hỏi liên tục & Đề xuất nâng cấp quy trình** ([`knowledge.ts`](file:///c:/Users/dell/Desktop/socgo-ai/backend/src/routes/knowledge.ts), [`KnowledgePage.tsx`](file:///c:/Users/dell/Desktop/socgo-ai/frontend/src/pages/KnowledgePage.tsx)):
   - Sau mỗi kế hoạch hoàn tất, AI CEO tạo **Biên bản rút kinh nghiệm** vào `knowledge` (tầng `process` – `Tầng Quy trình`) và sinh các mục trong `process_upgrades`.
   - Trang `/knowledge` có tab **Nâng cấp quy trình** với nút **Duyệt áp dụng** / **Bỏ qua**; các đề xuất đã duyệt và top ~8 tri thức đã lọc trùng & xếp hạng theo phòng ban/loại việc được tự động đưa vào prompt của AI CEO và nhân sự AI.

### 2. Kết quả kiểm thử & build
| Hạng mục kiểm tra | Kết quả | Chi tiết đo được |
|---|---|---|
| Migration `012_ceo_orchestration.sql` lên Supabase | **ĐẠT** | `npx supabase db query --remote=dclmjbfhwhajutckdplv` thoát mã `0` |
| TypeScript & Build Backend (`tsc --noEmit && npm run build`) | **ĐẠT (0 lỗi)** | Thoát mã `0` |
| TypeScript & Build Worker (`tsc --noEmit && npm run build`) | **ĐẠT (0 lỗi)** | Thoát mã `0` |
| TypeScript & Build Frontend (`tsc -b --noEmit && vite build`) | **ĐẠT (0 lỗi)** | Thoát mã `0`, `1752` modules (`dist/assets/index-BcQd-5kf.js`) |
| Health Backend (`4000`) & Proxy Frontend (`5175`) | **ĐẠT** | Đều trả `200`, `mode: "supabase"` |
| Kiểm tra giám sát 0 token (`GET /api/worker/monitor/check?force=true`) | **ĐẠT** | Phát hiện đúng `1` sự cố thực tế (`SG-008` bị `BLOCKED` do Claude CLI hết hạn mức tuần) mà không tốn token LLM |
| Luồng đầu-cuối `[TEST]` (`KH-TEST-ORCH`: `SG-991` & `SG-992`) | **ĐẠT** | `SG-992` (UI/code) tự chuyển `WAITING_ANTIGRAVITY` + tạo `docs/tasks/SG-992.md` sau `9s`; `SG-991` qua đủ `WORKER_CLAIM → SUBMIT_OUTPUT → REVIEW_PASS (CEO_REVIEW lúc 27s) → CEO_APPROVE (COMPLETED lúc 58s)`, tạo `[Báo cáo CEO]`, 1 `Biên bản rút kinh nghiệm` (`layer: process`) và `2` đề xuất trong `process_upgrades`; đã xóa sạch dữ liệu `[TEST]` và tệp `docs/tasks/SG-992.md` sau test |
| Dịch vụ đang chạy | **ĐANG CHẠY** | Backend (`4000`), Frontend (`5175`), Worker (`May-Anh-Hai`) |
