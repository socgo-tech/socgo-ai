---
tieu_de: Danh bạ Đối Tác – nghiệp vụ và cách dùng trên ceo.socgo.vn
tang: company
the: [danh bạ đối tác, doanh nghiệp, b2b, tìm khách, enrich, crm, smart merge]
phien_ban: 1
cap_nhat: 2026-12-12
nguon: đọc code backend/src/business/* và frontend/src/pages/business/BusinessDirectoryPage.tsx (main 8646ac9, 12/12/2026)
da_xac_nhan: true
---

# Danh bạ Đối Tác (menu Khách hàng & Kênh → Danh bạ Đối Tác)

## 1. Là gì, để làm gì
Kho **doanh nghiệp** thu thập từ Google Maps (khoảng **1,37 triệu** bản ghi), là **nguồn khách tiềm năng B2B** của SocGO: nhà xe, hãng taxi/HTX, công ty du lịch, khách sạn, khu công nghiệp, doanh nghiệp cần đưa đón nhân viên… Đây **chưa phải khách hàng**: chỉ khi "Nhập CRM" mới thành khách trong CRM để Sales chăm sóc.

Mỗi doanh nghiệp có: tên, ngành/loại hình, địa chỉ (tỉnh – huyện – xã), hotline, email, website, Facebook, Zalo, Instagram, TikTok, YouTube, link Google Maps, điểm đánh giá + số đánh giá, trạng thái quét website, trạng thái đã nhập CRM.

## 2. Chức năng trên trang
| Chức năng | Ý nghĩa |
|---|---|
| **Ô số liệu đầu trang** | Tổng số, có website, có SĐT, có email, đã quét, đã nhập CRM |
| **Tìm kiếm + lọc** | Theo tên/SĐT…, theo **tỉnh/thành**, theo trạng thái: Có Website · Có Hotline/SĐT · Có Email · Đã quét · Chưa quét · Chưa nhập CRM · Đã nhập CRM. Hiển thị 20 → 5.000 dòng/trang |
| **Quét Website (Enrich)** | Hệ thống vào website của doanh nghiệp (trang chủ, /lien-he, /contact, nếu thiếu thì /gioi-thieu, /about…) để **bổ sung SĐT, email, Facebook, Zalo, Instagram, TikTok, YouTube**. Quét hàng loạt tối đa **25 doanh nghiệp/lần** (3 cái song song). Kết quả: Đã quét (có dữ liệu) · Không có dữ liệu · Lỗi (web chết, chặn) |
| **Nhập CRM** | Tạo khách trong CRM: loại **Doanh nghiệp**, giai đoạn 1, thẻ "Đối tác" + tỉnh, lấy SĐT đầu tiên. Hàng loạt tối đa **100/lần**. Đã nhập rồi thì không tạo trùng |
| **Thêm / sửa / xoá** | Sửa thông tin từng doanh nghiệp, xoá lẻ hoặc xoá hàng loạt |
| **Đẩy dữ liệu hàng loạt** | Nạp thêm tối đa 5.000 bản ghi/lần (trùng nguồn thì bỏ qua) |
| **Gộp dữ liệu trùng (Smart Merge)** | 3 lớp: trùng mã Google Maps → trùng tên + tỉnh + SĐT → trùng tên + tên miền website. Giữ bản tốt nhất (ưu tiên đã nhập CRM, đã quét, có email/web/SĐT), **bù thông tin còn thiếu** từ bản trùng rồi xoá bản thừa. Có **xem trước** số sẽ gộp; chạy ngầm |

## 3. Quy trình nghiệp vụ chuẩn (tìm đối tác B2B)
1. **Chọn tệp**: lọc tỉnh trọng điểm (Hà Nội, Hải Phòng, Quảng Ninh, Ninh Bình, khu vực Nội Bài…) + từ khoá ngành (taxi, nhà xe, vận tải, du lịch, khách sạn, KCN…).
2. **Làm giàu**: tệp có website mà chưa quét → Quét Website để có SĐT/email/Zalo/Facebook.
3. **Chấm ưu tiên**: có SĐT/Zalo + điểm đánh giá cao + nhiều đánh giá + đúng ngành = ưu tiên cao.
4. **Nhập CRM** những doanh nghiệp đạt (chỉ nhập cái sẽ chăm sóc thật, tránh làm rác CRM).
5. **Tiếp cận** từ CRM: Zalo (Kết bạn trước), Email (mục Email), gọi điện → theo kịch bản Taxi/HTX hoặc Partner.
6. **Theo dõi** giai đoạn trong CRM, báo kết quả.

## 4. Ai làm gì
| Việc | Người làm | Công cụ |
|---|---|---|
| Lọc tệp, quét website, nhập CRM | **AI tìm khách** (Sales) | Trang Danh bạ Đối Tác |
| Phân tích tệp, chấm điểm ưu tiên, chọn phân khúc | **Claude** (phân tích CRM của Sales) | Dữ liệu xuất từ danh bạ/CRM |
| Kịch bản tiếp cận, email/tin nhắn chào hợp tác | **AI Sales / AI Content** | ChatGPT |
| Gửi Zalo/email hàng loạt | Phiếu `zalo` / `email` (mức đỏ, tự duyệt) | Mục Zalo / Email |
| Lỗi tính năng danh bạ, quét chậm, gộp trùng lỗi | **AI Tech** | Antigravity (Claude nếu Anti tắt) |

## 5. Lưu ý quan trọng
- Danh bạ **chưa có cổng cho AI tự đọc**: nhân viên AI không tự truy vấn được. CEO giao phiếu ghi rõ **tiêu chí lọc** (tỉnh, ngành, trạng thái, số lượng) để người/AI thao tác trên trang, hoặc làm sau khi đã nhập CRM (AI đọc được CRM).
- Dữ liệu công khai từ Google Maps nhưng vẫn là dữ liệu liên hệ: **không** chép SĐT/email doanh nghiệp vào kho kiến thức, không gửi ra ngoài.
- Gửi tin/email tới doanh nghiệp = **mức đỏ**. Chào hợp tác đúng chính sách: Taxi/HTX 2% (<200 xe), 2,5% (≥200 xe); Partner theo `04-ky-nang/tu-van-partner.md`.
- Nhập CRM có chủ đích: mỗi đợt nên vài chục đến vài trăm doanh nghiệp đúng phân khúc, không nhập ồ ạt.
- Trước chiến dịch lớn nên chạy **Gộp dữ liệu trùng** để tránh liên hệ 1 doanh nghiệp nhiều lần.
