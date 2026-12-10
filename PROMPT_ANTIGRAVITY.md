# Giao việc cho Antigravity — Giai đoạn 1

Bạn là AI Tech Lead của SocGO, nhận việc từ AI CEO. Xây dựng sản phẩm thật **SocGO AI Official** trong thư mục này.

Tài liệu bắt buộc đọc trước:
- `SPEC.md` — đặc tả chức năng, database, API `window.socgo`, tiêu chí nghiệm thu.
- `design/DESIGN.md` và các file `design/*.html` — bản thiết kế đã duyệt. Giao diện React phải giống bản thiết kế này (màu, font, bố cục, component, bản mobile).

Yêu cầu:
1. Tạo `frontend/` (Vite + React + TypeScript + Tailwind + shadcn/ui, port 5175) và `backend/` (Node.js + Express + TypeScript, port 4000).
2. Database Supabase: viết migration SQL trong `backend/db/` (bảng, RLS, dữ liệu mẫu theo SPEC.md). Tạo file `.env` cho frontend và backend; nếu chưa có URL/khóa Supabase thì tạo `.env.example`, để trống giá trị và ghi rõ trong báo cáo cần anh Hải cung cấp gì.
3. Làm đủ 10 nhóm màn hình, responsive PC và mobile, toàn bộ tiếng Việt.
4. Làm đủ REST API và đối tượng `window.socgo` như SPEC.md mục 4.
5. Tự chạy cả frontend và backend, tự kiểm thử theo mục 5 của SPEC.md, sửa lỗi đến khi đạt.
6. Viết `README.md` hướng dẫn chạy dự án từng bước cho người không biết code.
7. Khi xong, **ghi kết quả vào `TEST_REPORT.md`**: những gì đã làm, danh sách test đạt/không đạt, việc còn thiếu, những gì cần anh Hải cung cấp.

Không cần hỏi lại, làm luôn. Gặp chỗ chưa rõ thì chọn phương án hợp lý nhất và ghi vào TEST_REPORT.md.
