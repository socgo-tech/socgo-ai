# SocGO AI Official — Giai đoạn 2: SocGO AI Worker (tự động thực thi)

Mục tiêu: anh Hải chỉ giao việc trên web (máy tính hoặc điện thoại). Không cần mở Claude, hệ thống tự: AI CEO lập kế hoạch → anh duyệt → nhân sự AI làm → AI kiểm tra → trình anh.
Nguyên tắc: **không dùng API trả phí**. Worker chạy trên máy Windows của anh, dùng các công cụ AI dòng lệnh (CLI) đăng nhập bằng gói thuê bao anh đang có.

## 1. Kiến trúc
```
Web (5175) ──> Backend (4000) ──> Supabase
                    ▲
                    │ REST + WORKER_TOKEN (poll 10s, heartbeat 30s)
             SocGO AI Worker (Node.js, chạy trên máy anh)
                    │
     ┌──────────────┼───────────────┬──────────────┐
  Claude Code    Codex CLI      Gemini CLI     (mở rộng sau)
  `claude -p`   `codex exec`    `gemini -p`
```

## 2. Thư mục & chạy
- `worker/` (Node.js + TypeScript), chạy bằng `npm run worker` hoặc file `start-worker.bat` ở thư mục gốc (bấm đúp là chạy).
- Workspace thực thi: `C:\Users\dell\SocGO-Workspace\<mã-việc>\` (mỗi việc một thư mục, chỉ được làm việc trong đây).
- Cấu hình `worker/.env`: `API_URL=http://localhost:4000/api`, `WORKER_TOKEN=` (backend sinh và tự điền), `WORKER_NAME=May-Anh-Hai`, `WORKSPACE_DIR`.

## 3. Database (migration mới `backend/db/004_workers.sql`)
- Bảng `workers`: id, company_id, name, status (online/offline/paused), tools (text[]), current_task_id, last_seen_at, created_at.
- Bảng `task_runs`: id, task_id, worker_id, executor, attempt, status (running/succeeded/failed), prompt, output (rút gọn), error, started_at, finished_at.
- `company_settings` thêm: `worker_enabled` (bool, mặc định true), `max_rework` (mặc định 2), `auto_ceo` (bool, mặc định true).
- RLS + GRANT giống các bảng khác.

## 4. Backend — API cho Worker (xác thực bằng header `x-worker-token`)
- `POST /api/worker/register` (tên, danh sách công cụ phát hiện được) và `POST /api/worker/heartbeat`.
- `POST /api/worker/claim`: nhận 1 việc. Nhận **nguyên tử** (UPDATE … WHERE status='QUEUED' … RETURNING), chuyển sang IN_PROGRESS, ghi task_logs. Chỉ nhận việc mà mọi `depends_on` đã COMPLETED. **Không bao giờ nhận việc mức đỏ chưa có approval approved.**
- `POST /api/worker/runs/:id/finish`, `submitOutput`, `review` dùng lại logic có sẵn.
- `POST /api/worker/ceo/claim`: nhận tin nhắn mới của Giám đốc (ceo_messages status=new) để AI CEO tự lập kế hoạch.
- Khi Giám đốc **Duyệt** một kế hoạch có `plan_data.tasks`, backend tự tạo các task (QUEUED cho xanh/vàng; PENDING_APPROVAL kèm approval riêng cho đỏ).

## 5. Luồng Worker
1. **Phát hiện công cụ** lúc khởi động (`claude --version`, `codex --version`, `gemini --version`), đăng ký với backend.
2. **AI CEO tự động** (khi `auto_ceo`): có tin nhắn mới → chạy CLI ưu tiên Claude Code với prompt AI CEO (đọc SPEC nghiệp vụ, danh sách nhân sự AI, kho tri thức) → trả về JSON kế hoạch theo schema: `{code,title,goal,level,allocations[],tasks[{title,goal,department,assignee_name,inputs,expected_output,acceptance_criteria,autonomy,depends_on_index[],executor}]}` → gọi reply kèm plan (tạo approval đỏ) → chờ anh duyệt.
3. **Thực thi**: nhận việc → dựng prompt từ phiếu giao việc + tri thức liên quan → chạy executor phù hợp (`executor` trong task; mặc định: tech→codex hoặc claude, marketing/sales→claude hoặc gemini) trong thư mục workspace → lưu output_text, file sinh ra upload lên Storage `socgo-files` → REVIEWING.
4. **Kiểm tra tự động**: chạy một lượt reviewer (ưu tiên CLI khác với CLI đã làm) chấm theo tiêu chí nghiệm thu, trả JSON `{pass, note}` → đạt: COMPLETED + ghi 1 bài học vào knowledge (layer task); không đạt: REWORK, đưa lại hàng đợi kèm ghi chú. Quá `max_rework` → BLOCKED + approval vàng "Cần anh xem".
5. **Ảnh**: executor `image` — làm PoC: thử tạo ảnh bằng Gemini CLI/công cụ có sẵn không cần API trả phí; nếu không khả thi thì đánh dấu task "cần làm thủ công qua ChatGPT" (BLOCKED, lý do rõ ràng) và ghi kết luận PoC vào báo cáo.
6. **An toàn**: Worker không đăng bài, không gửi tin, không chi tiền, không deploy (đó là việc mức đỏ, chỉ làm thủ công khi anh duyệt). Timeout mỗi lần chạy 15 phút. Mất kết nối/khởi động lại thì việc đang chạy quay về QUEUED, không chạy trùng. Nút tạm dừng toàn bộ trên web (`worker_enabled=false`).

## 6. Giao diện
- Cấu hình → tab **Worker**: danh sách Worker (online/offline, công cụ, việc đang làm, lần cuối), nút Tạm dừng/Tiếp tục, bật/tắt AI CEO tự động.
- Chi tiết công việc: thêm mục **Lần chạy** (task_runs: công cụ, thời gian, kết quả, lỗi).
- Dashboard: chấm trạng thái "Worker đang hoạt động".

## 7. Nghiệm thu
1. `start-worker.bat` chạy được, Worker hiện online trên web, liệt kê đúng công cụ đã cài.
2. Giám đốc gửi tin ở trang AI CEO → trong ≤ 1 phút có thẻ kế hoạch + mục Phê duyệt (không cần mở Claude).
3. Duyệt kế hoạch → các task được tạo, Worker tự nhận việc theo đúng thứ tự phụ thuộc, chạy, nộp kết quả, tự kiểm tra, có ít nhất 1 lần REWORK được xử lý đúng.
4. Việc mức đỏ không bao giờ được Worker nhận khi chưa duyệt.
5. Tắt Worker giữa chừng rồi bật lại: không mất việc, không chạy trùng.
6. Bấm Tạm dừng trên web: Worker ngừng nhận việc.
7. Kết luận PoC tạo ảnh.
