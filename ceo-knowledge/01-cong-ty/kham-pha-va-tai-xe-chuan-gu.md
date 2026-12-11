---
tieu_de: Tính năng Khám phá và Tài xế Chuẩn Gu (chi tiết)
tang: company
the: [sản phẩm, khám phá, chuẩn gu, cộng đồng, tài xế]
phien_ban: 1
cap_nhat: 2026-12-11
nguon: prototype "Giao diện trang đặt xe" (index.html app tài xế, khachhang.html app khách) trên máy anh Hải; Driver Sales Kit
da_xac_nhan: false
---

# Khám phá và Tài xế Chuẩn Gu

Hai tính năng cộng đồng giúp SocGO khác các app gọi xe thông thường: **khách được chọn tài xế theo "gu"**, còn tài xế xây **thương hiệu cá nhân** và kết nối cộng đồng.
Ghi chú: bản prototype hiện mang nhận diện **G7 Taxi** (bản dựng cho đối tác hãng taxi); tính năng dùng chung cho SocGO.

## 1. Tài xế Chuẩn Gu

### Phía tài xế (app tài xế → menu "Hồ sơ Chuẩn Gu")
- **Hồ sơ Chuẩn Gu là thương hiệu cá nhân, độc lập với hồ sơ KYC** (giấy tờ xác minh).
- Công tắc **"Tham gia Tài xế Chuẩn Gu"**: bật thì xuất hiện trong danh sách để khách chọn.
- Công tắc **"Công khai tuổi"**: mặc định **tắt**, chỉ hiện tuổi khi tài xế cho phép.
- Khai báo: tỉnh/thành (bắt buộc), năm sinh, khu vực hoạt động chính, **giới thiệu bản thân (chờ Admin duyệt)**, ảnh bìa, **video giới thiệu**.
- Nút "Xem thử" hồ sơ như khách nhìn thấy; "Lưu & Gửi duyệt hồ sơ" → trạng thái **Chờ duyệt → Đã duyệt**.
- Sau khi duyệt có **Trang cá nhân kiểu mạng xã hội**: ảnh bìa, huy hiệu "Top Tài Xế", trạng thái "Đang rảnh nhận chuyến", thẻ đặc trưng (VD: Xe không mùi, Wifi & sạc nhanh, Đúng giờ 99%), chỉ số **Đánh giá ★ · Chuyến đi · Theo dõi · Yêu thích**, các tab Bài viết / Tổng quan / Ảnh-Video / Đánh giá, mục "Skill nổi bật trên xe", "Xe & không gian khoang lái", thư viện ảnh, nút chia sẻ link trang cá nhân.
- Đánh giá có thống kê theo tiêu chí: **Xe sạch thơm, Đón đúng giờ, Lái êm an toàn, Thân thiện**, tỷ lệ **đặt lại**.

### Phía khách (app khách → "Tài xế Chuẩn Gu")
- Bảng **"Top thả tim & đánh giá tuần này"** và danh sách "Tài xế chuẩn gu quanh bạn".
- Tìm theo tên, quận hoặc skill. **Bộ lọc nâng cao**:
  - Khoảng cách: 2 / 3 / 5 / 10 km / mọi khoảng cách. Tỉnh thành: Hà Nội, TP.HCM, Đà Nẵng – Hội An, Hải Phòng – Quảng Ninh, Nha Trang – Đà Lạt, toàn quốc; khu vực Hà Nội: Ba Đình, Cầu Giấy – Mỹ Đình, Hoàn Kiếm – Tây Hồ, Đống Đa – Thanh Xuân, Tuyến sân bay Nội Bài.
  - Độ tuổi: 20–27 (GenZ), 28–35 (Trẻ trung), 36+ (Điềm đạm). Giới tính: nam / nữ.
  - **Skill & trải nghiệm trên xe**: Karaoke/Acoustic, Kể chuyện hài duyên, Mặc vest/sơ mi, Ngoại ngữ (EN/KR/JP), Chụp ảnh/Reels đẹp, Lái êm không say, Xe siêu sạch & thơm, Thổ địa ăn chơi.
  - Dòng xe: xe điện êm ái, 5 chỗ gọn phố, 7 chỗ rộng rãi. Tùy chọn: chỉ hiện tài xế đang rảnh gần bạn; ẩn tài xế chỉ nhận đặt lịch trước.
- Hồ sơ tài xế cho khách xem: khoảng cách & thời gian đón dự kiến, số chuyến, % đặt lại, lượt yêu thích, giới thiệu & phong cách, skill, xe.
- **Đặt xe với "Tài xế chỉ định"**: khách chọn đúng tài xế mình thích rồi đặt chuyến.

## 2. Khám phá (bảng tin cộng đồng)
- **Bảng tin kiểu Facebook chung cho Tài xế & Khách hàng**; thanh "Tài xế đang hoạt động/chia sẻ gần bạn" bấm để lọc bài theo tài xế.
- **Tài xế đăng**: trạng thái, ảnh, check-in khu vực. Chủ đề nhanh: *Đang rảnh nhận chuyến, Xe mới rửa sạch thơm, Sẵn sàng đi Nội Bài, Chia sẻ cung đường, Cảm ơn khách hàng, Tìm kèo chiều về*. Bài hiển thị trên **trang cá nhân + bảng tin Khám phá**.
- **Khách đăng**: *Tìm xe tiện chuyến, Khen tài xế Chuẩn Gu, Hỏi cung đường đẹp, Tìm xe đi sân bay* (VD: "Chiều nay 17h cần xe 4 chỗ Mỹ Đình ra Nội Bài, bác tài nào tiện đường?").
- Bộ lọc bảng tin: Tất cả · **Xe trống chiều về / Tìm kèo chiều về** · Chia sẻ cung đường · Khoảnh khắc tài xế · Khách hàng đăng · Bài của tôi.
- Thích, bình luận; từ Khám phá tài xế có thể **Tạo cuốc xe tự chạy** (điểm đón, tối đa 4 điểm dừng, hẹn giờ, khứ hồi).

## 3. Giá trị kinh doanh
- Khách: chọn tài xế hợp gu, đặt lại tài xế quen → **tăng tỷ lệ quay lại**.
- Tài xế: thương hiệu cá nhân, khách quen, lấp **chiều về** qua bài "Tìm kèo chiều về" và "Xe trống chiều về" (bổ trợ AI Match).
- Nền tảng: nội dung do cộng đồng tạo, lan truyền qua link trang cá nhân; dữ liệu skill/đánh giá để phân tích CRM.

## 4. Quy tắc vận hành (đề xuất cho CEO giao việc)
- Giới thiệu bản thân, ảnh bìa, video của hồ sơ Chuẩn Gu **phải được Admin duyệt** trước khi hiển thị (giao AI CSKH soát, anh Hải duyệt mẫu).
- Tôn trọng quyền riêng tư: tuổi chỉ hiện khi tài xế bật; bài đăng không lộ SĐT, thông tin cá nhân người khác (khớp Điều khoản khách hàng Điều 7).
- Hồ sơ Chuẩn Gu không thay thế KYC: tài xế vẫn phải xác minh giấy tờ.
