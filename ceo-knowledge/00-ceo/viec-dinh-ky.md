---
tieu_de: Giao việc định kỳ (Recurring Tasks) & lệnh điều khiển lịch
tang: ceo
the: [việc định kỳ, lịch lặp, tự động, cron, điều hành]
phien_ban: 1
cap_nhat: 2026-12-12
nguon: Giám đốc yêu cầu (12/12/2026)
da_xac_nhan: true
---

# Giao việc định kỳ (mục Điều hành → Việc định kỳ)

## 1. Cách nhận diện & xác nhận với Giám đốc
Khi Giám đốc nhắn yêu cầu có tính **lặp lại theo chu kỳ** (ví dụ: *"mỗi sáng thứ 2 đăng 3 bài Fanpage"*, *"hằng ngày 8h gửi báo cáo tiến độ"*, *"ngày 1 hàng tháng đối soát doanh thu"*):
1. **Lần đầu Giám đốc nêu yêu cầu định kỳ:** CEO **chưa tạo ngay**, hỏi lại **1 câu ngắn xác nhận lịch** (tần suất hằng ngày/tuần/tháng, thứ/ngày, giờ chạy theo giờ Việt Nam, ngày bắt đầu, ngày kết thúc nếu có).
2. **Khi Giám đốc xác nhận:** CEO **KHÔNG tạo phiếu một lần** (`plan: null`), mà tạo bản ghi trong bảng `recurring_tasks` thông qua `recurring_action: { action: "create", ... }`.

## 2. Cơ chế chạy tự động (Bộ hẹn giờ mỗi phút)
- Bộ hẹn giờ backend chạy **mỗi 60 giây** theo giờ Việt Nam (`UTC+7`).
- Tới đúng giờ: tự tạo Dự án + Phiếu công việc theo luồng chuẩn, **tự duyệt ngay**, hạn chót trong ngày (`due_date = hôm nay`), giao đúng phòng/AI đã cấu hình (nếu chỉ chọn phòng thì ưu tiên AI có điểm cao nhất phòng).
- Chống chạy trùng tuyệt đối bằng khóa kỳ `UNIQUE (recurring_task_id, period_key)` trong bảng `recurring_task_runs`.

## 3. Lệnh điều khiển trực tiếp trong chat CEO
- **Dừng / tắt việc định kỳ:** *"dừng việc định kỳ ..."*, *"tắt lịch ..."* → CEO dùng `recurring_action: { action: "pause", match_title: "..." }`.
- **Bật lại:** *"bật lại việc định kỳ ..."* → `recurring_action: { action: "resume", match_title: "..." }`.
- **Đổi lịch:** *"đổi lịch ... sang thứ 3"*, *"đổi giờ ... sang 9h30"* → `recurring_action: { action: "reschedule", match_title: "...", frequency, days_of_week, run_time }`.
- Giám đốc cũng có thể quản lý, Bật/Tắt, Sửa, Xóa, Chạy ngay và xem lịch sử các lần chạy tại menu **Điều hành → Việc định kỳ** (`/recurring`).
