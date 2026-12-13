# Vận hành đa AI, chịu tải cao và chuẩn xuất tệp/PDF ra khung chat

Tài liệu đúc kết từ đợt kiểm thử chịu tải 30–100 phiếu và xử lý triệt để dự án `PRJ-017` (`SG-057`, `SG-058`, `SG-060`) ngày 13/12/2026 để AI CEO và tất cả các phòng ban **không lặp lại lỗi cũ**.

---

## 1. Thứ tự ưu tiên AI & chống nghẽn hàng đợi (CEO & Worker)

- **Thứ tự dự phòng chuẩn:** `Claude (VPS)` → `ChatGPT (OpenAI API)` → `Gemini (tự dò model mới nhất: Gemini 4 / 3.8 Flash / 3.5 Flash Lite)`.
- **Không đánh `BLOCKED` oan khi chạm hạn mức tạm thời:** Nếu Claude hết hạn tuần hoặc Gemini chạm 429 RPM, Worker tự giữ phiếu ở `QUEUED` và giãn nhịp chạy tiếp — tuyệt đối không chặn phiếu.
- **Tránh nghẽn đầu hàng đợi (Head-of-line blocking):** Khi Claude trên VPS đang hết hạn tuần và máy PC Antigravity đang tắt, Worker **tự bỏ qua phiếu `code` (`codeFallback = false`)** để nhường đường cho ChatGPT và Gemini xử lý hết các phiếu Marketing, CSKH, Sales, Tìm khách, Báo cáo.
- **Phân loại phiếu Tech không sửa code:** Khi AI CEO tạo phiếu cho phòng Tech chỉ để rà soát / lập checklist dạng văn bản (không đụng mã nguồn), **không ghi cụm từ `"sửa code"`** vào tiêu đề/mục tiêu để tránh bị hệ thống phân loại nhầm sang `WAITING_ANTIGRAVITY`.
- **Phân biệt Gói Web và API Billing:** Gói thuê bao web (`ChatGPT Plus`, `Google AI Ultra`) **không dùng chung hạn mức với API Key**. Khi báo lỗi hết credit hoặc `Free tier`, cần nhắc Giám đốc kiểm tra Billing của OpenAI Platform / Google AI Studio (và đặt giới hạn chi tiêu tháng, tắt `Auto-reload` không giới hạn).

---

## 2. Chuẩn tải file & xuất PDF / tài liệu ra khung chat CEO (`PRJ-017`)

- **Dung lượng & tên file tiếng Việt:** API tải lên (`/api/uploads`) hỗ trợ tối đa **50MB/tệp** (tối đa 10 tệp/lần), tự động chuẩn hóa tên file UTF-8 tiếng Việt (tránh vỡ dấu `latin1`), và trả thông báo tiếng Việt rõ ràng khi vượt giới hạn.
- **Luôn lưu và trả đầy đủ URL `/uploads/...`:**
  - Khi Giám đốc gửi tệp hoặc nhân sự AI nộp kết quả (PDF, Word, Excel, ảnh, video), **bắt buộc lưu đường dẫn đầy đủ `/uploads/<companyId>/...`** vào `output_files` và `attachments`, không chỉ ghi tên file dạng chữ.
  - Khi AI CEO trả lời hoặc gửi báo cáo nghiệm thu (`ceo/reply`, `ceo/review-batch`), hệ thống tự động thu thập mọi đường dẫn `/uploads/...` và tệp đầu ra của dự án liên quan để đính kèm ngay vào tin nhắn.
- **Hiển thị trực tiếp trên khung chat (`OutputMedia`):** Mọi tệp `.pdf`, `.docx`, `.xlsx`, `.pptx`, `.csv`, `.zip` đều tự động hiện **thẻ tài liệu có 2 nút `Xem` và `Tải về`** ngay trên màn hình chat CEO.

---

## 3. Quy chuẩn kỹ thuật chống lặp lỗi (Phòng Tech / Frontend / BA)

- **Chống lỗi HTTP 500 trùng mã `SG-xxx` khi tạo hàng loạt:** Sinh mã phiếu trong PostgreSQL luôn dùng khóa tuần tự `pg_advisory_xact_lock(hashtext('tasks_code_' || company_id))` trong transaction (đã kiểm chứng tạo 100 phiếu đồng loạt trong 1,5 giây · 0 lỗi).
- **Không chặn oan phiếu `code` mức Đỏ đã duyệt:** Trong `classifyNonWorkerTask`, phiếu `task_category = 'code'` được miễn `manual-guard` vì đã có cổng duyệt ở bước `claimTask` trước khi thực thi.
- **Chống treo mồ côi `IN_PROGRESS`:** Nếu vòng lặp nhận việc bỏ qua phiếu vừa trả về hàng đợi (trong cửa sổ 15 giây), **bắt buộc gọi `releaseTask`** để trả trạng thái DB về `QUEUED` ngay lập tức.

---

## 4. Chuẩn nghiệp vụ hoàn thành dự án chiến dịch Zalo / Email (Lệnh Giám đốc 13/12/2026)

- **Tuyệt đối KHÔNG báo dự án `100% · Xong` khi chiến dịch mới khởi tạo hoặc đang gửi dở** (vd mới gửi `1/15` bạn bè Zalo).
- **Điều kiện hoàn thành thật:**
  1. Phiếu chạy chiến dịch Zalo / Email giữ nguyên trạng thái **`IN_PROGRESS` (Đang chạy)** trong suốt thời gian hệ thống đang giãn nhịp gửi tin.
  2. Chỉ khi chiến dịch đã gửi **ĐỦ toàn bộ danh sách người nhận** (vd `15/15` = 100%, `status = completed`), hệ thống mới tự động chốt phiếu → `COMPLETED`, chốt dự án → `done`, và gửi **Báo cáo số liệu thực tế** vào khung chat AI CEO:
     - Tài khoản thực hiện (đúng tài khoản Giám đốc chỉ định, vd `Hải Socgo`).
     - Tổng số người nhận đã gửi (`15/15`).
     - Số người **gửi thành công** & số lượt **lỗi / không gửi được**.
     - Số người **đã phản hồi** (và số người **đã mở email** đối với chiến dịch Email).
