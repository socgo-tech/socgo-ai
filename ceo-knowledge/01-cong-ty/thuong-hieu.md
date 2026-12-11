---
tieu_de: Bộ nhận diện thương hiệu SocGO
tang: company
the: [thương hiệu, design-system]
phien_ban: 3
cap_nhat: 2026-12-11
nguon: backend/db/003_seed.sql, SPEC.md
da_xac_nhan: true
---

# Thương hiệu SocGO

- Màu chính: **xanh dương #2563EB**. Điểm nhấn: **cam #F97316**.
- Font: **Inter**.
- Giao diện: sáng, tối giản, tiếng Việt tự nhiên.
- Khẩu hiệu thương hiệu: **"Hẹn giờ đi – Chọn giá tốt"**. Định vị: "Nền tảng kết nối di chuyển thông minh".
- Giọng văn: chuyên nghiệp, rõ lợi ích, có lời kêu gọi hành động đo lường được.

> CẦN ANH HẢI BỔ SUNG: slogan, cách xưng hô với khách (anh/chị, bạn...), từ cấm dùng.

## Logo – 2 bản, KHÔNG dùng lẫn

| Logo | File | Nhận diện | Dùng cho |
|---|---|---|---|
| **SOCGO – Khách hàng** (logo chính) | [logo/socgo-khach-hang.png](logo/socgo-khach-hang.png) | Ô vuông bo góc xanh dương, chữ **S** trắng + 3 vệt cam tốc độ, bên phải chữ **SOCGO** xanh và khẩu hiệu **"Hẹn giờ đi – Chọn giá tốt"** | App SOCGO – Đặt xe, website socgo.vn, mọi ấn phẩm gửi **khách hàng (hành khách)**, ấn phẩm thương hiệu chung, tài liệu đối tác (Partner, Taxi/HTX) |
| **SOCGO Driver** | [logo/socgo-driver.png](logo/socgo-driver.png) | Cùng ô vuông xanh, chữ **S** trắng + vệt cam, **chữ "Driver" trắng ở dưới**, không có chữ SOCGO, không có khẩu hiệu | App SocGo Driver, mọi ấn phẩm **tuyển tài xế / dành cho tài xế** (Driver Sales Kit, bài tuyển tài xế, áo đồng phục tài xế) |

### Quy tắc
- Nội dung cho **khách đi xe** → chỉ dùng logo Khách hàng. Nội dung cho **tài xế** → chỉ dùng logo Driver.
- Không ghép chữ "Driver" vào logo Khách hàng, không thêm khẩu hiệu "Hẹn giờ đi – Chọn giá tốt" vào logo Driver.
- Không đổi màu, không kéo méo, giữ khoảng trống quanh logo. Nền sáng là chuẩn.
- Logo **G7 Taxi, Rồng Vàng** trong các bản prototype là của đối tác (bản white-label), **không phải logo SocGO**.
- Khi giao ChatGPT làm ảnh: đính kèm đúng file logo và ghi rõ "dùng logo <Khách hàng/Driver>, không vẽ lại logo".
- Trong code: logo app nằm ở `frontend/public/brand/` (`socgo-logo.png`, `socgo-icon.png`); khi thay logo thì đối chiếu với 2 file chuẩn ở đây.
