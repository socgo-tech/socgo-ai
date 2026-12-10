# SocGO AI Official — Giai đoạn 3: Kênh Zalo đa tài khoản

Mục tiêu: đưa gói Zalo Automation anh Hải đã có (thư mục `Zalo/`) vào SocGO AI, giao diện theo bản thiết kế `design/zalo/` (8 màn), để AI CEO và nhân sự AI dùng nhiều tài khoản Zalo cho: kết bạn, nhắn tin bạn bè/người lạ, tương tác nhóm, đăng nhóm, hộp thư hợp nhất.

## 1. Nguồn có sẵn (chỉ đọc, KHÔNG sửa thư mục `Zalo/`, bỏ qua `Zalo.rar`)
- `Zalo/HUONG_DAN_TICH_HOP.md`, `Zalo/docs/*` — đặc tả tính năng.
- `Zalo/backend/services/zaloPersonalService.js` (zca-js: QR login, đồng bộ, gửi tin/media, kết bạn), `zaloCampaignScheduler.js` (khung giờ, anti-ban), `zaloCampaignQueueService.js`, `zaloMessageQueueService.js`, `zaloCampaignExportService.js`.
- `Zalo/database/zalo_complete_schema.sql` (MySQL, 10 nhóm bảng).
- `Zalo/frontend/pages/*.jsx` chỉ để tham khảo logic, KHÔNG chép nguyên (file quá lớn); giao diện làm mới theo `design/zalo/`.

## 2. Cách tích hợp
- Backend: tạo module `backend/src/zalo/` trong backend SocGO hiện có (Node + Express + TS, cổng 4000). Port các service cần thiết từ `Zalo/backend` (giữ logic zca-js, scheduler, queue, anti-ban). Route mới `/api/zalo/*`.
- Database: chuyển schema MySQL sang PostgreSQL thành `backend/db/005_zalo.sql`, chạy lên Supabase project `dclmjbfhwhajutckdplv` bằng Supabase CLI đã đăng nhập. Thay `shop_id/agency_id` bằng `company_id`. Bật RLS + GRANT như các bảng khác.
- Realtime: bỏ Pusher, dùng SSE `/api/events` + Supabase Realtime đang có.
- Cá nhân hóa xưng hô (geminiPersonalize): không dùng API key trả phí; tạm thời dùng quy tắc đơn giản theo tên, để sau giao cho Worker.
- Phiên đăng nhập (cookie/session) mỗi tài khoản: lưu **mã hóa** trong DB (khóa trong `backend/.env`), không bao giờ ghi ra log, API hay giao diện.
- Phần chạy chiến dịch (scheduler) chạy trong tiến trình backend hoặc Worker trên máy anh (máy phải bật).

## 3. Giao diện (theo `design/zalo/`, thêm mục "Kênh Zalo" ở sidebar nhóm ĐIỀU HÀNH)
1. Tổng quan Kênh Zalo — 2. Tài khoản Zalo (thêm bằng QR, trạng thái, sức khỏe, giới hạn/ngày) — 3. Chiến dịch (danh sách) — 4. Tạo chiến dịch 5 bước — 5. Chi tiết chiến dịch (tiến độ, theo tài khoản, nhật ký, Tạm dừng/Tiếp tục) — 6. Hộp thư hợp nhất (AI CSKH gợi ý trả lời, Duyệt gửi/Sửa, nhãn lead) — 7. Nhóm & Danh bạ — 8. Thẻ duyệt chiến dịch Zalo trong trang Phê duyệt.

## 4. Nối với AI (điểm khác biệt so với tool cũ)
- Bước "Đối tượng" và "Nội dung" của wizard lấy được từ **kết quả công việc AI** (task COMPLETED: danh sách nhóm/SĐT, bài viết, ảnh).
- `window.socgo` thêm: `zaloAccounts()`, `zaloCreateCampaign(data)` (tạo ở trạng thái chờ duyệt), `zaloCampaignStats(id)`, `zaloInbox(filter)`, `zaloSuggestReply(conversationId, text)`.
- Mọi chiến dịch gửi ra ngoài = **mức đỏ**: tạo approval, chỉ chạy khi Giám đốc duyệt. Gợi ý trả lời của AI CSKH chỉ gửi khi Giám đốc bấm "Duyệt gửi".
- Kết quả (đã gửi, thành công, lỗi, phản hồi) cập nhật về Báo cáo và Dashboard.

## 5. An toàn tài khoản
- Giới hạn mặc định mỗi tài khoản/ngày (chỉnh được): kết bạn 20, tin người lạ 30, đăng nhóm 10; giãn cách ngẫu nhiên; chỉ chạy 07:00–21:00; luân phiên tài khoản.
- Tự tạm dừng tài khoản khi Zalo báo lỗi/hạn chế; nút Tạm dừng toàn bộ.
- Không chạy chiến dịch nào khi chưa duyệt.

## 6. Nghiệm thu
1. Thêm 1 tài khoản Zalo bằng QR (anh Hải quét), hiện Online, đồng bộ được danh sách nhóm và bạn bè.
2. Tạo chiến dịch thử "[TEST]" gửi 1 tin nhắn cho **chính tài khoản Zalo của anh Hải** (không gửi người khác) → chờ duyệt → duyệt → gửi thành công → nhật ký và số liệu cập nhật.
3. Tin trả lời hiện ở Hộp thư hợp nhất.
4. Chiến dịch chưa duyệt không chạy; Tạm dừng hoạt động.
5. 8 màn hiển thị đúng thiết kế trên PC và điện thoại, không lỗi console.
6. Xóa dữ liệu [TEST] sau khi kiểm tra (giữ lại tài khoản Zalo đã thêm).
