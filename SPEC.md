# SocGO AI Official — Đặc tả Giai đoạn 1 (MVP nội bộ)

Áp dụng cho: công ty SocGO. Người dùng duy nhất: Giám đốc (anh Hải).
Bộ não AI CEO giai đoạn này: **Claude** (anh mở Claude, gõ "CEO: ..."). Web app là nơi giao việc, theo dõi, duyệt và lưu toàn bộ dữ liệu.
Nhân sự AI thực thi: ChatGPT, Antigravity (về sau thêm Claude Code, Codex qua Worker).

## 1. Công nghệ
- Cấu trúc thư mục: `frontend/` và `backend/` (monorepo).
- Frontend: Vite + React + TypeScript + Tailwind CSS + shadcn/ui, chạy tại `http://localhost:5175`. Giao diện làm đúng theo bản thiết kế trong `design/` (do ChatGPT thiết kế).
- Backend: Node.js + Express + TypeScript, REST API tại `http://localhost:4000/api`, kiểm tra dữ liệu bằng zod, xác thực bằng JWT của Supabase Auth. Mọi ghi dữ liệu đi qua backend (frontend không ghi thẳng database). Có ghi log và xử lý lỗi thống nhất.
- Database: Supabase (project mới, gói Free) — PostgreSQL + Auth (email/mật khẩu) + Storage (file kết quả) + Realtime (cập nhật Kanban). Migration SQL lưu trong `backend/db/`.
- Responsive: PC Web và Mobile Web (thanh menu dưới cùng trên điện thoại).
- Màu chủ đạo: xanh dương + cam (SocGO). Toàn bộ chữ tiếng Việt.
- Thiết kế dữ liệu có cột `company_id` ở mọi bảng (sẵn sàng SaaS về sau), giai đoạn này chỉ có 1 công ty "SocGO".

## 2. Cơ sở dữ liệu (Supabase)
| Bảng | Cột chính |
|---|---|
| companies | id, name |
| departments | id, company_id, code (tech/marketing/sales), name |
| agents (nhân sự AI) | id, company_id, department_id, name, role, skills (text[]), tools (text[]), status (active/paused), manager_agent_id, created_by (ceo/director) |
| projects | id, company_id, code, name, goal, status (active/paused/done), pm_agent_id, start_date, due_date |
| tasks (phiếu giao việc) | id, company_id, code (VD: SG-001), project_id, parent_task_id, title, goal, assignee_agent_id, inputs, expected_output, acceptance_criteria, tools (text[]), due_date, autonomy (green/yellow/red), depends_on (uuid[]), status, rework_count, output_text, output_files (text[]), created_at, updated_at |
| task_logs | id, task_id, actor (director/ceo/tên agent), action, note, created_at |
| approvals | id, company_id, project_id, task_id, title, content, plan_version, level (yellow/red), status (pending/approved/rejected/changes_requested), director_note, decided_at |
| ceo_messages | id, company_id, project_id, sender (director/ceo), content, attachments (text[]), status (new/read/done), created_at |
| knowledge | id, company_id, project_id, layer (ceo/company/project/agent/task/shared), title, content, tags (text[]), version, created_at |
| skills | id, company_id, name, description, steps, tools (text[]), quality_standard, output_template, version |

Trạng thái task: `NEW, PLANNING, PENDING_APPROVAL, QUEUED, IN_PROGRESS, REVIEWING, REWORK, COMPLETED, BLOCKED, FAILED`.
Bật Row Level Security: chỉ người đăng nhập mới đọc/ghi được.

Dữ liệu mẫu ban đầu: công ty SocGO; 3 phòng; nhân sự AI: AI CEO, AI Tech, AI BA, AI UI/UX, AI Frontend, AI Backend, AI Tester, AI Marketing, AI Content, AI Designer, AI Video, AI Sales, AI tìm khách, AI CSKH. Một dự án mẫu "SocGO – Nền tảng đặt xe".

## 3. Các màn hình
1. **Đăng nhập** (email/mật khẩu Supabase).
2. **Tổng quan (Dashboard)**: ô giao việc nhanh cho AI CEO; số liệu: dự án hoạt động, nhân sự AI, việc đang làm, việc chờ duyệt; hiệu suất theo phòng (% việc đạt lần đầu); danh sách "Cần anh quyết định".
3. **AI CEO**: khung chat giữa Giám đốc và AI CEO (đọc/ghi bảng ceo_messages), đính kèm file, chọn dự án. Tin nhắn của CEO có thể kèm "thẻ kế hoạch" với nút **Duyệt kế hoạch** / **Điều chỉnh**.
4. **Dự án**: danh sách + trang chi tiết có tab: Tổng quan, Công việc, Nhân sự, Tài liệu, Tri thức.
5. **Công việc**: bảng Kanban theo trạng thái, lọc theo dự án/phòng/nhân sự; mở chi tiết thấy đủ các trường phiếu giao việc, kết quả, file, lịch sử (task_logs), số lần làm lại.
6. **Nhân sự AI**: sơ đồ tổ chức (Giám đốc → AI CEO → 3 phòng → nhân sự); hồ sơ từng AI: kỹ năng, công cụ, số việc hoàn thành, tỷ lệ đạt lần đầu, đang xử lý; nút Tạm dừng/Kích hoạt.
7. **Phê duyệt**: danh sách chờ duyệt; xem nội dung; nút Duyệt / Yêu cầu sửa (bắt buộc ghi chú) / Từ chối.
8. **Kho tri thức**: danh sách theo tầng bộ nhớ + kho kỹ năng; thêm/sửa.
9. **Báo cáo**: số việc hoàn thành, tỷ lệ đạt chất lượng, đúng hạn, theo phòng (biểu đồ cột đơn giản).
10. **Cấu hình**: thông tin công ty, phòng ban, lịch vận hành (chỉ lưu, chưa tự chạy).

Mobile: menu dưới gồm Trang chủ · Dự án · AI CEO · Phê duyệt · Báo cáo.

## 4. Cổng cho Claude (AI CEO) — bắt buộc
Khi trang đã đăng nhập, gắn đối tượng `window.socgo` để Claude điều khiển qua trình duyệt. Mỗi hàm gọi REST API của backend, trả về Promise với dữ liệu JSON, backend tự ghi task_logs:
- `inbox()` — tin nhắn mới của Giám đốc (status = new), đánh dấu read.
- `reply(text, {projectId, plan})` — CEO trả lời; `plan` (nếu có) tạo thẻ kế hoạch + bản ghi approvals mức red.
- `listProjects()`, `createProject(data)`, `updateProject(id, data)`
- `listAgents()`, `createAgent(data)` (CEO tự tuyển nhân sự AI), `updateAgent(id, data)`
- `listTasks(filter)`, `createTask(data)`, `updateTask(id, data)`, `setStatus(id, status, note)`
- `submitOutput(id, {text, files})` — ghi kết quả, chuyển sang REVIEWING.
- `review(id, {pass, note})` — đạt → COMPLETED; không đạt → REWORK, tăng rework_count.
- `requestApproval({title, content, level, projectId, taskId})`, `pendingApprovals()`
- `addKnowledge(data)`, `searchKnowledge(text)`
- `summary()` — số liệu tổng quan cho báo cáo.
Quy tắc trong code: task có autonomy = red không được chuyển sang QUEUED khi approval liên quan chưa approved.

## 5. Tiêu chí nghiệm thu
- Đăng nhập được; mọi màn hình hiển thị đúng dữ liệu mẫu trên PC và điện thoại.
- Giám đốc gửi tin ở trang AI CEO → `window.socgo.inbox()` trả về tin đó.
- Gọi `reply()` kèm plan → xuất hiện thẻ kế hoạch và mục trong Phê duyệt; bấm Duyệt → approvals = approved.
- Tạo task, đổi trạng thái → Kanban cập nhật ngay (Supabase Realtime).
- `review(pass:false)` → task về REWORK, rework_count tăng, có log.
- Không có lỗi đỏ trong console.
