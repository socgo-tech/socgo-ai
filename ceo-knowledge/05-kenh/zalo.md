---
tieu_de: Kênh Zalo – hướng dẫn đầy đủ chức năng mục Zalo trên ceo.socgo.vn
tang: company
the: [zalo, kênh, chiến dịch, kết bạn, nhắn tin, nhóm, rada, hộp thư, an toàn]
phien_ban: 2
cap_nhat: 2026-12-12
nguon: đọc trực tiếp code backend/src/zalo/* và frontend/src/pages/zalo/* (main 7740f55, 12/12/2026)
da_xac_nhan: true
---

# Mục Zalo trên ceo.socgo.vn – CEO phải nắm rõ

Zalo dùng **tài khoản Zalo cá nhân** (đăng nhập bằng quét QR), chạy hoàn toàn trên VPS, không cần máy anh Hải. Mọi việc gửi ra ngoài là **mức đỏ** (cần duyệt), nhưng hiện app **tự duyệt hết** (cài đặt auto-approve của anh Hải) nên chiến dịch duyệt xong là chạy.

## 1. Các trang con
| Trang | Dùng để |
|---|---|
| **Tổng quan** | Số liệu hôm nay, nút tạo nhanh 6 loại chiến dịch, nút **Tạm dừng toàn bộ** (dừng mọi chiến dịch ngay) |
| **Tài khoản** | Thêm nick bằng QR, bật/tắt, đặt hạn mức/ngày, Đồng bộ (bạn bè + nhóm), Kiểm tra kết nối, xoá |
| **Chiến dịch** | Danh sách, tạm dừng/tiếp tục, sửa, chạy lại từ đầu, xem nhật ký từng người |
| **Tạo chiến dịch** | Studio 4 bước (mục 3) |
| **Nhóm** | Nhóm của từng nick, quyền đăng bài, xem thành viên, lấy link mời, kiểm tra link |
| **Hộp thư** | Tin nhắn khách trả lời, gắn nhãn Hot/Warm/Cool, giai đoạn pipeline, AI gợi ý câu trả lời, gửi trả lời (chữ/ảnh/tệp) |

## 2. Sáu loại chiến dịch
| Loại | Làm gì | Đối tượng lấy từ |
|---|---|---|
| **Kết bạn** | Gửi lời mời kết bạn kèm lời chào | CRM, tệp Excel/nhập tay, thành viên nhóm (người **chưa** là bạn) |
| **Nhắn tin** | Gửi tin nhắn riêng (chữ + ảnh/video/tệp), hỗ trợ **tách 2–3 tin ngắn** nối tiếp như bạn bè | **Danh bạ Đối Tác** (lọc Ngành nghề + Khu vực/Tỉnh thành, tự lọc SĐT di động, bỏ máy bàn `02x`/tổng đài, bỏ số đã liên hệ 14 ngày), Danh bạ bạn bè Zalo, CRM, Excel/nhập tay |
| **Tương tác nhóm** | Chọn nhóm → tích thành viên → **nhắn riêng** hoặc **kết bạn** từng người | Thành viên nhóm |
| **Đăng nhóm** | Đăng bài vào nhóm (**chỉ đích danh nick Zalo là thành viên của nhóm đó**) | Chọn đích danh 1 tài khoản Zalo → chỉ hiện & chọn nhóm **cho phép đăng** thuộc tài khoản đó |
| **Tham gia nhóm** | Cho nick vào nhóm bằng link `https://zalo.me/g/...` | Dán link, tải tệp, hoặc lấy link mời từ nick khác đang ở trong nhóm |
| **Rada đi săn** | Theo dõi nhóm theo **từ khoá** (vd "cần xe", "đi Nội Bài"), ai nhắn trúng → thành mục tiêu | Nhóm nick đang tham gia |

**Kết bạn – điểm quan trọng**: nếu người nhận **đã là bạn** (hoặc vừa thành bạn vì họ mời trước) thì hệ thống **gửi lời chào thành tin nhắn chat thật** và chỉ ghi "thành công" khi Zalo xác nhận đã gửi. Nếu chưa là bạn: lời chào nằm **trong lời mời**, người nhận chỉ thấy khi mở lời mời.

**Tham gia nhóm – kết quả**: Đã vào nhóm · Đã ở trong nhóm từ trước (không tốn hạn mức) · **Chờ trưởng/phó nhóm duyệt** · Bị từ chối (link hết hạn / nhóm khoá link).

**Rada – khung quét**: chỉ realtime (từ lúc bật), hoặc quét lịch sử (hôm nay, N phút/giờ, 1–7 ngày) rồi theo dõi tiếp. Với mỗi mục tiêu: Kết bạn, Nhắn tin, **Lưu vào CRM**. Tự động kết bạn/nhắn theo kịch bản **chỉ chạy ở chế độ realtime** (tránh spam người cũ). Kịch bản có thể dùng tên người nhận.

## 3. Studio tạo chiến dịch (chọn loại → 4 bước)
1. **Đối tượng** – nguồn hợp lệ theo loại (bảng trên).
2. **Nội dung** – lời nhắn chính + **bản biến thể** (gửi xen kẽ để chống trùng), cá nhân hoá tự động `{ten}`, `{xung_ho}`, `{ten_don_vi}` (tự nhận diện tên doanh nghiệp/dự án thành `anh/chị` thay vì cắt từ cuối đoán giới tính), hỗ trợ **tách 1 tin dài thành 2–3 tin nhắn ngắn** (nhấn Enter 2 lần / dòng trống hoặc dòng `---`; gửi lần lượt cách nhau 2–5 giây tự nhiên như bạn bè), đính kèm ảnh/video/tệp. Tham gia nhóm không cần nội dung.
3. **Tài khoản & lịch** – chọn nick (chia vòng), giờ bắt đầu/kết thúc, hạn mức/ngày, giãn cách ngẫu nhiên min–max giây.
4. **Xem lại & gửi duyệt** → duyệt (khi bật Tự duyệt toàn bộ, hệ thống tự chạy và chuyển thẳng sang trang Chi tiết chiến dịch).

## 4. Luật chạy an toàn (code cứng, không vượt được)
- Khung giờ mặc định **07:00–21:00 giờ VN**; khi Giám đốc chủ động giao giờ ngoài khung (VD `hạn 23h hôm nay`, `đến 22h30`, `11h tối`) hoặc sửa **Giờ kết thúc** trên giao diện, hệ thống tự cập nhật và chạy đúng theo khung giờ đã giao.
- Cá nhân hóa thông minh theo **hồ sơ Zalo thật (`displayName` + `gender`)**: tra cứu hồ sơ Zalo TRƯỚC khi ghép tin, nhận diện chuẩn tên đảo kiểu Tây (`Tuyết Vũ` → `chị Tuyết`), tên kép (`Ngọc Anh` → `chị Ngọc Anh`), tên công ty (`anh/chị`), tự đồng nhất xưng hô (không lẫn `bạn` với `anh`/`chị`), và bóc sạch dấu ngoặc kép `"..."` / nhãn thừa.
- Trình soạn tách tin nhắn ngắn dùng từng ô tường minh (`Tin 1`, `Tin 2`, `Tin 3`, phân cách bằng `---`, tối đa 4 tin, cách nhau 2–5s), chặn cứng lỗi gộp nhiều mẫu đánh số hay danh sách SĐT/UID.
- Theo dõi đầy đủ **Danh sách người nhận Trước · Trong · Sau gửi** (`Tất cả / Chờ gửi / Thành công / Lỗi / Phản hồi`) đồng bộ trên cả trang Chi tiết chiến dịch Zalo và trang Quản lý Dự án.
- Hạn mức mặc định mỗi nick/ngày: **kết bạn 20**, **nhắn người lạ/tin riêng 30**, **đăng nhóm 10** (anh chỉnh được ở trang Tài khoản). Hạn mức chiến dịch mặc định 30/ngày; lấy **số nhỏ hơn** giữa nick và chiến dịch. Tương tác nhóm tính vào hạn mức kết bạn hoặc tin riêng tuỳ hành động; đăng nhóm tính vào hạn mức đăng nhóm.
- Giãn cách ngẫu nhiên giữa 2 lượt (mặc định 25–60 giây; CEO tự tạo thì 120 giây), mỗi nick nghỉ thêm 15 giây sau mỗi lượt.
- Không bao giờ gửi trùng 1 người 2 lần trong 1 chiến dịch (kể cả khi khởi động lại).
- Nick **offline / hết hạn mức / bị hạn chế** tự bị bỏ qua; nếu lượt đã ghim vào 1 nick cụ thể thì chờ nick đó.
- Chiến dịch chưa có phê duyệt → không chạy (quay về "Chờ duyệt").
- Zalo báo spam/giới hạn (mã 214/218/230…) → nick chuyển **"Bị hạn chế"**, điểm sức khoẻ hạ ≤42, ngừng dùng nick đó.

## 5. Ý nghĩa kết quả / lỗi trong nhật ký
| Thấy | Nghĩa | CEO làm gì |
|---|---|---|
| Thành công | Zalo đã nhận | – |
| Chờ duyệt (tham gia nhóm) | Nhóm cần admin duyệt | Chờ, không gửi lại |
| Mã 215 | Người nhận **chặn** hoặc không nhận lời mời | Bỏ, không thử lại |
| Không tìm thấy Zalo cho SĐT | Số chưa đăng ký Zalo hoặc **ẩn tìm qua số** | Bỏ hoặc tìm qua nhóm |
| "Tham số không hợp lệ" | Lỗi Zalo trả về: thường do UID/SĐT/mã nhóm sai, hoặc người nhận **chặn tin từ người lạ** | Kiểm tra dữ liệu, chuyển sang Kết bạn trước rồi nhắn |
| Tài khoản chưa kết nối / phiên hết hạn | Nick cần quét QR lại | Báo anh Hải quét lại ở trang Tài khoản |
| Bị hạn chế | Zalo nghi spam | Ngừng nick, giảm hạn mức, báo anh |
| Thành viên nhóm chỉ thấy admin | Nhóm bật **ẩn thành viên** (đa số nhóm của anh) – không sửa được | Dùng Rada hoặc nhóm mở (✅) |

## 6. CEO giao việc Zalo thế nào
- Việc **soạn/chốt nội dung, lập danh sách, phân tích** → phiếu thường (ChatGPT soạn nội dung; Claude phân tích CRM).
- Việc **gửi tin / kết bạn / đăng nhóm hàng loạt** → phiếu executor **`zalo`**: Zalo Campaign Engine tự tạo chiến dịch trong /zalo (loại Nhắn tin, Kết bạn, Tương tác nhóm, Đăng nhóm), **không dùng trình duyệt**. Tham gia nhóm và Rada anh/CEO mở trong trang Zalo.
- **Chiến dịch Nhắn tin chọn từ Danh bạ Đối Tác (rất quan trọng):**
  - Khi Giám đốc yêu cầu *"chạy chiến dịch nhắn tin bạn bè chọn từ danh bạ [ngành nghề / tỉnh thành]"* (VD: *"danh bạ bất động sản"*, *"danh bạ du lịch Hà Nội"*): đây là loại chiến dịch **Nhắn tin** (`task_type = "message"`) dùng nguồn **`business_directory` (Danh bạ Đối Tác)** — hệ thống chạy bình thường trực tiếp bằng SĐT di động đã lọc sạch, **KHÔNG** nhầm sang Tương tác nhóm và **KHÔNG** từ chối hay tự đổi sang Kết bạn khi Giám đốc đã chỉ rõ Nhắn tin.
  - **Số lượng đối tượng:** Nếu Giám đốc nêu rõ số lượng (VD: `chọn 250 danh bạ`, `50 công ty`) → PHẢI ghi chính xác con số đó trong phiếu `executor="zalo"` (CẤM đổi thành "Lấy tất cả"). Chỉ lấy tất cả khi Giám đốc không nêu con số cụ thể.
  - **CẤM nhầm sang Kết bạn:** Chiến dịch **Nhắn tin** (`message`) tuyệt đối KHÔNG tự thêm câu `"Chào bạn, tôi muốn kết bạn"` vào lời trả lời hay tin nhắn.
  - **Quy trình 2 bước AI Content → Zalo Engine:** Khi Giám đốc giao chủ đề kèm yêu cầu cá nhân hóa / tách tin nhắn → Bước 1 giao **AI Marketing / AI Content** (`chatgpt`/`gemini`) chỉ xuất nội dung tin nhắn thuần tách 2–3 tin ngắn cách nhau bằng 1 dòng trống (`\n\n`), dùng `{ten}` và `{xung_ho}` (tự chuẩn hóa công ty/dự án thành `anh/chị`), **CẤM** viết tiêu đề Markdown (`**Tin nhắn mẫu:**`) hay ghi chú cuối; Bước 2 giao `executor="zalo"` phụ thuộc Bước 1.
  - **Đồng bộ Quản lý Dự án:** Nội dung tin nhắn đã chốt gửi (tách từng bong bóng), tiến độ, tài khoản gửi và nhật ký gửi được hiển thị đồng bộ trực tiếp ngay trong trang Chi tiết Dự án và trang Chi tiết Chiến dịch Zalo.
- Nhắm người lạ cần kết bạn trước → dùng **Kết bạn** (`friend`). Nhắm bạn bè hoặc nhắn trực tiếp theo Danh bạ Đối Tác → **Nhắn tin** (`message`).
- Báo anh: số đã gửi / thành công / lỗi chính + gợi ý (≤800 ký tự).
- Không bao giờ đưa SĐT/tên khách vào kho kiến thức.
