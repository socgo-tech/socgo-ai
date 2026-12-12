# Kho tri thức AI CEO SocGO

Đây là "bộ não" của AI CEO SocGO (AI CEO chính là Claude): mọi kiến thức anh Hải đào tạo cho CEO được ghi thành file Markdown, phân loại theo thư mục dưới đây. AI CEO (Claude, Worker, prompt lập kế hoạch) đọc kho này trước khi lập kế hoạch và giao việc.

## Đọc theo thứ tự (tiết kiệm token)
1. `00-ceo/loi-ceo.md`: luôn nạp (~1 trang).
2. `00-ceo/ban-do-nap-kien-thuc.md`: chọn thêm tối đa 2 file theo loại việc.
3. Các file khác chỉ mở khi cần.

## Cấu trúc thư mục

Các thư mục khớp với 6 tầng tri thức (`layer`) của bảng `knowledge` trong app SocGO AI, để sau này nhập thẳng vào Kho tri thức.

| Thư mục | Tầng (`layer`) | Chứa gì |
|---|---|---|
| `00-ceo/` | ceo | Vai trò, nguyên tắc, quy trình điều phối, mức quyền, cách chọn công cụ của AI CEO |
| `01-cong-ty/` | company | Thông tin công ty, thương hiệu, sơ đồ tổ chức, cấu hình vận hành |
| `02-phong-ban/` | agent | Mỗi khối một thư mục (`dieu-hanh`, `tech`, `marketing`, `sales`, `tai-chinh-ke-toan`): `README.md` của khối + **1 file hồ sơ cho mỗi AI** (vai trò, công cụ, việc nhận, kiến thức phải nạp) |
| `03-du-an/` | project | Từng dự án: mục tiêu, phạm vi, quy ước, trạng thái |
| `04-ky-nang/` | (skills) | Kỹ năng dùng lại: các bước, công cụ, tiêu chuẩn chất lượng, mẫu đầu ra |
| `05-kenh/` | company | Quy tắc vận hành kênh Zalo, Email, Mạng xã hội, CRM |
| `06-bai-hoc/` | task | Bài học rút ra sau mỗi việc (đạt/không đạt, vì sao) |
| `07-dung-chung/` | shared | Mẫu chuẩn dùng chung: phiếu giao việc, báo cáo, kế hoạch |
| `_inbox/` | — | Kiến thức anh Hải gửi nhưng chưa phân loại xong |

## Quy tắc ghi tri thức

1. Mỗi file một chủ đề, tên file tiếng Việt không dấu, nối bằng gạch ngang (ví dụ `quy-trinh-dieu-phoi.md`).
2. Đầu mỗi file có khối thông tin:
   ```yaml
   ---
   tieu_de: Tên chủ đề
   tang: ceo | company | project | agent | task | shared
   the: [thẻ 1, thẻ 2]
   phien_ban: 1
   cap_nhat: 2026-12-11
   nguon: anh Hải | SPEC.md | ...
   da_xac_nhan: true   # anh Hải đã xác nhận đúng
   ---
   ```
3. Viết ngắn, rõ, có thể làm theo được. Ưu tiên gạch đầu dòng và bảng.
4. **Không bao giờ** ghi mật khẩu, khóa API, token, cookie, số tài khoản hay dữ liệu cá nhân khách hàng vào kho này.
5. Khi kiến thức thay đổi: sửa file, tăng `phien_ban`, cập nhật `cap_nhat`. Lịch sử thay đổi có trong Git.
6. Chỗ nào còn thiếu thông tin thì ghi `> CẦN ANH HẢI BỔ SUNG: ...` để dễ tìm.

## Mục lục

- [00-ceo/loi-ceo.md](00-ceo/loi-ceo.md) ⭐ luôn nạp
- [00-ceo/ban-do-nap-kien-thuc.md](00-ceo/ban-do-nap-kien-thuc.md) ⭐ chọn file theo loại việc
- [00-ceo/bang-phan-viec.md](00-ceo/bang-phan-viec.md): ai làm việc gì (chi tiết)
- [00-ceo/vai-tro-va-nguyen-tac.md](00-ceo/vai-tro-va-nguyen-tac.md)
- [00-ceo/quy-trinh-dieu-phoi.md](00-ceo/quy-trinh-dieu-phoi.md)
- [00-ceo/muc-quyen-tu-chu.md](00-ceo/muc-quyen-tu-chu.md)
- [00-ceo/chon-cong-cu-thuc-thi.md](00-ceo/chon-cong-cu-thuc-thi.md) (ChatGPT, Antigravity, AI đấu nối thêm)
- [00-ceo/tiet-kiem-token.md](00-ceo/tiet-kiem-token.md)
- [00-ceo/tom-tat-kinh-doanh.md](00-ceo/tom-tat-kinh-doanh.md)
- [01-cong-ty/tong-quan-socgo.md](01-cong-ty/tong-quan-socgo.md)
- [01-cong-ty/thuong-hieu.md](01-cong-ty/thuong-hieu.md)
- [01-cong-ty/so-do-to-chuc.md](01-cong-ty/so-do-to-chuc.md)
- [01-cong-ty/he-thong-cong-cu.md](01-cong-ty/he-thong-cong-cu.md)
- [01-cong-ty/mo-hinh-socgo.md](01-cong-ty/mo-hinh-socgo.md) (từ website socgo.vn)
- [01-cong-ty/dieu-khoan-khach-hang.md](01-cong-ty/dieu-khoan-khach-hang.md)
- [01-cong-ty/san-pham-socgo.md](01-cong-ty/san-pham-socgo.md)
- [01-cong-ty/kham-pha-va-tai-xe-chuan-gu.md](01-cong-ty/kham-pha-va-tai-xe-chuan-gu.md)
- [01-cong-ty/chinh-sach-hop-tac.md](01-cong-ty/chinh-sach-hop-tac.md)
- [02-phong-ban/dieu-hanh/README.md](02-phong-ban/dieu-hanh/README.md)
- [02-phong-ban/tech/README.md](02-phong-ban/tech/README.md)
- [02-phong-ban/marketing/README.md](02-phong-ban/marketing/README.md)
- [02-phong-ban/sales/README.md](02-phong-ban/sales/README.md)
- [02-phong-ban/tai-chinh-ke-toan/README.md](02-phong-ban/tai-chinh-ke-toan/README.md)
- [02-phong-ban/tai-chinh-ke-toan/thue-hoa-don-doi-soat.md](02-phong-ban/tai-chinh-ke-toan/thue-hoa-don-doi-soat.md)
- [03-du-an/socgo-ai-official.md](03-du-an/socgo-ai-official.md)
- [03-du-an/socgo-nen-tang-dat-xe.md](03-du-an/socgo-nen-tang-dat-xe.md)
- [03-du-an/he-thong-tinh-thue-doi-soat.md](03-du-an/he-thong-tinh-thue-doi-soat.md)
- [04-ky-nang/kiem-thu-api.md](04-ky-nang/kiem-thu-api.md)
- [04-ky-nang/noi-dung-chien-dich-ra-mat.md](04-ky-nang/noi-dung-chien-dich-ra-mat.md)
- [04-ky-nang/sale-kit-doi-tac-van-tai.md](04-ky-nang/sale-kit-doi-tac-van-tai.md)
- [04-ky-nang/giao-viec-chatgpt.md](04-ky-nang/giao-viec-chatgpt.md)
- [04-ky-nang/giao-viec-antigravity.md](04-ky-nang/giao-viec-antigravity.md)
- [04-ky-nang/phan-tich-hanh-vi-crm.md](04-ky-nang/phan-tich-hanh-vi-crm.md)
- [04-ky-nang/cskh-hoi-dap.md](04-ky-nang/cskh-hoi-dap.md)
- [04-ky-nang/tu-van-tai-xe.md](04-ky-nang/tu-van-tai-xe.md)
- [04-ky-nang/tu-van-partner.md](04-ky-nang/tu-van-partner.md)
- [04-ky-nang/tu-van-taxi-htx.md](04-ky-nang/tu-van-taxi-htx.md)
- [04-ky-nang/noi-dung-tuyen-tai-xe-doi-tac.md](04-ky-nang/noi-dung-tuyen-tai-xe-doi-tac.md)
- [00-ceo/tu-hoc-va-nang-cap.md](00-ceo/tu-hoc-va-nang-cap.md) – tự học, tự nâng cấp
- [05-kenh/zalo.md](05-kenh/zalo.md) – hướng dẫn đầy đủ mục Zalo
- [05-kenh/danh-ba-doi-tac.md](05-kenh/danh-ba-doi-tac.md) – Danh bạ Đối Tác (nguồn khách B2B)
- [00-ceo/tinh-nang-moi-ceo-socgo.md](00-ceo/tinh-nang-moi-ceo-socgo.md) – tính năng mới app 11–12/12
- [05-kenh/email.md](05-kenh/email.md)
- [05-kenh/mang-xa-hoi.md](05-kenh/mang-xa-hoi.md)
- [05-kenh/crm.md](05-kenh/crm.md)
- [06-bai-hoc/README.md](06-bai-hoc/README.md)
- [07-dung-chung/mau-brief-ngan.md](07-dung-chung/mau-brief-ngan.md)
- [07-dung-chung/mau-phieu-giao-viec.md](07-dung-chung/mau-phieu-giao-viec.md)
- [07-dung-chung/mau-ke-hoach-json.md](07-dung-chung/mau-ke-hoach-json.md)
- [07-dung-chung/mau-bao-cao-giam-doc.md](07-dung-chung/mau-bao-cao-giam-doc.md)
