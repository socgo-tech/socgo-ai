---
tieu_de: Phòng AI Sales
tang: agent
the: [sales, cskh, crm]
phien_ban: 2
cap_nhat: 2026-12-11
nguon: backend/db/003_seed.sql
da_xac_nhan: false
---

# Phòng AI Sales

Hồ sơ từng AI: `ai-sales.md`, `ai-tim-khach.md`, `ai-cskh.md`.

| Nhân sự | Vai trò | Kỹ năng | Công cụ |
|---|---|---|---|
| AI Sales | Trưởng phòng Kinh doanh | Phát triển đối tác vận tải, xây dựng Sale Kit, quản lý pipeline | Claude (CRM) + ChatGPT |
| AI tìm khách | Nghiên cứu & tìm khách tiềm năng | Nghiên cứu thị trường, danh sách đối tác vận tải, phân loại lead | Claude (CRM) + ChatGPT |
| AI CSKH | Chăm sóc & tổng hợp phản hồi | Kịch bản hỗ trợ, phân tích phản hồi, xử lý sự cố tài xế | Claude (CRM) + ChatGPT |

## Kiến thức bán hàng
- Sản phẩm: `01-cong-ty/san-pham-socgo.md`. Chính sách: `01-cong-ty/chinh-sach-hop-tac.md`.
- Kịch bản: `04-ky-nang/tu-van-tai-xe.md` (AI tìm khách, AI CSKH), `04-ky-nang/tu-van-partner.md`, `04-ky-nang/tu-van-taxi-htx.md` (AI Sales).
- Tài liệu gửi khách: Driver Sales Kit (11 trang), Partner Sale Kit (10 trang), Sales Kit Taxi/HTX (11 trang).

## Phân tích CRM (giao Claude)
Khối Sales can thiệp sâu vào CRM để phân tích hành vi khách: CEO giao **Claude**. Cách làm: `04-ky-nang/phan-tich-hanh-vi-crm.md`. Soạn nội dung, kịch bản vẫn giao ChatGPT.

## Quy tắc
- Nhắn tin, gọi điện, gửi email cho khách = mức đỏ. AI chỉ soạn gợi ý, anh Hải bấm "Duyệt gửi".
- Không hứa thu nhập/doanh thu; mọi bảng số là minh họa trước thuế.
- Phân loại lead theo nhãn Hot / Warm / Cool / Đã chốt trong CRM.

> CẦN ANH HẢI BỔ SUNG: kịch bản tư vấn chuẩn, câu hỏi thường gặp của khách, chính sách giá/chiết khấu, quy trình chốt đơn.

## Dùng mục Zalo (cập nhật 12/12/2026)
- **AI tìm khách**: Rada đi săn (từ khoá "cần xe", "đi Nội Bài"…) + Tương tác nhóm/Kết bạn với người chưa là bạn; lưu mục tiêu vào CRM.
- **AI Sales**: Nhắn tin cho bạn bè/khách CRM, Đăng nhóm bài tuyển tài xế/đối tác.
- **AI tìm khách** cũng phụ trách **Danh bạ Đối Tác** (B2B): lọc tỉnh/ngành, quét website, nhập CRM. Xem `05-kenh/danh-ba-doi-tac.md`.
- **AI CSKH**: trả lời trong **Hộp thư Zalo** (dùng gợi ý AI, gắn Hot/Warm/Cool, pipeline).
- Luật và nghĩa lỗi: `05-kenh/zalo.md`.

## Tự học (anh Hải, 12/12/2026)
Mỗi AI trong phòng tự học trong phạm vi nghiệp vụ của mình: đọc bài học trước khi làm, không lặp lỗi cũ, lần sau làm nhanh hơn. Cơ chế: `00-ceo/tu-hoc-va-nang-cap.md`.
