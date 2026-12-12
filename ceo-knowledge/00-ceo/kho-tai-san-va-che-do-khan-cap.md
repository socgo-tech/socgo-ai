# Kho tài sản dùng chung (Asset Library) & Chế độ khẩn cấp (Emergency Stop)

## 1. Kho tài sản dùng chung (`/assets` — Menu Điều hành → Kho tài sản)
- **Mục tiêu:** Lưu lại toàn bộ video, ảnh, bài viết, kịch bản và prompt mẫu Flow đã được nghiệm thu **Đạt** để dùng lại hoặc chỉnh nhẹ, giảm tốn tín dụng Flow và token.
- **Tự lưu & chống trùng:**
  - Mỗi khi một phiếu được CEO nghiệm thu Đạt (`COMPLETED`), hệ thống tự động lưu file (video/ảnh) và nội dung chữ đạt chuẩn vào bảng `assets`.
  - Dùng model nhẹ (Gemini Flash Lite / fallback từ khóa) để tự đặt tiêu đề ngắn gọn và gắn 3–6 nhãn (`tags`: chủ đề, kênh, chiến dịch, nhân vật).
  - So sánh mã băm SHA-256 (`content_hash`) của file/nội dung — tuyệt đối không lưu trùng.
- **Quy tắc CEO & nhân viên AI sử dụng kho:**
  - Trước khi giao việc tạo mới video, ảnh, bài viết: CEO kiểm tra danh sách **Kho tài sản dùng chung liên quan** được nạp trong ngữ cảnh.
  - Nếu có tài sản phù hợp: giao phiếu ghi rõ `"Dùng lại / chỉnh nhẹ từ tài sản #<id>"` (kèm đường dẫn file) thay vì làm lại từ đầu.
  - Prompt của nhân viên AI được đính kèm tối đa **3 tài sản liên quan** (chỉ tiêu đề, nhãn, đường dẫn — không chèn toàn bộ nội dung dài để tiết kiệm token).
  - Các prompt video Flow làm tốt được đánh dấu là **Prompt mẫu** (`is_prompt_template = true`) để tái sử dụng mô tả nhân vật thống nhất giữa nhiều video.
- **API:** `GET /api/assets`, `GET /api/assets/:id`, `PATCH /api/assets/:id`, `DELETE /api/assets/:id`, `POST /api/assets/:id/reuse`.

## 2. Chế độ khẩn cấp — Dừng hết (Emergency Stop)
- **Mục tiêu:** Dừng ngay lập tức mọi hoạt động gửi tin / đăng bài ra ngoài khi phát hiện sự cố (vd: tin Zalo gửi nhầm đối tượng).
- **Cách kích hoạt:**
  1. Bấm nút đỏ **Dừng khẩn cấp** trên thanh đầu trang (luôn hiện cả máy tính & điện thoại) → xác nhận 1 lần.
  2. Giám đốc nhắn CEO `"dừng hết"`, `"dừng khẩn cấp"`, `"stop all"` → hệ thống bật ngay tức thì (không lập kế hoạch) và trả lời liệt kê đầy đủ các mục đã dừng.
- **Tác dụng ngay lập tức khi bật (`emergency_stop = true`):**
  - Tạm dừng mọi chiến dịch Zalo đang chạy, chiến dịch Email đang chạy, bài đăng Fanpage/TikTok/YouTube đang lên lịch, hàng đợi đăng nhóm Facebook qua trình duyệt và các Việc định kỳ đang bật.
  - **Chốt chặn cuối:** mọi bộ hẹn giờ (`zaloScheduler`, `emailScheduler`, `facebookPublisher`, `videoPublishers`, `browserJobs`, `recurringScheduler`) đều kiểm tra cờ `emergency_stop` trước mỗi lần gửi — đang bật thì không gửi gì cả.
  - Worker **không nhận thêm phiếu có hành động gửi/đăng ra ngoài**; các phiếu nội bộ (viết nội dung, phân tích) vẫn chạy bình thường.
  - Ghi nhật ký đầy đủ vào bảng `emergency_logs`.
- **Cách tắt & chạy lại an toàn:**
  - Khi đang bật, thanh đầu trang hiện băng đỏ **"Đang dừng khẩn cấp"** kèm nút **"Chạy lại"** (hoặc Giám đốc nhắn CEO `"chạy lại"`).
  - **Không tự chạy lại hết:** hệ thống hiển thị danh sách các mục đã tạm dừng để Giám đốc tích chọn chạy lại từng mục hoặc bấm **"Chạy lại tất cả"**.
- **API:** `GET /api/emergency/status`, `POST /api/emergency/stop { ly_do }`, `POST /api/emergency/resume { ids?, resume_all? }`.
