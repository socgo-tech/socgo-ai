---
tieu_de: Kỹ năng: Phân tích CRM và hành vi khách hàng (giao Claude)
tang: shared
the: [sales, crm, phân tích hành vi, claude]
phien_ban: 1
cap_nhat: 2026-12-11
nguon: anh Hải (11/12/2026); backend/db/010, 013, 005 (cấu trúc CRM)
da_xac_nhan: true
---

# Phân tích CRM và hành vi khách hàng

**Khối**: Sales · **Công cụ thực thi**: **Claude** (CEO giao Claude can thiệp sâu vào CRM để phân tích hành vi).
**Người dùng**: AI Sales (chủ trì), AI tìm khách, AI CSKH.

## Dữ liệu CRM có sẵn trong app
| Dữ liệu | Trường chính |
|---|---|
| Khách hàng (`crm_customers`) | loại khách: tài xế / hành khách / đối tác / doanh nghiệp / lead · kênh nguồn: Zalo, Email, Facebook, TikTok, YouTube, nhập tay · bước hành trình · danh mục (category) · nhãn (tags) · giá trị ước tính · trạng thái active/won/lost · lần liên hệ cuối · hẹn chăm sóc tiếp |
| Hành trình (`crm_activities`) | loại tương tác: đổi bước, gọi, Zalo, email, mạng xã hội, ghi chú, việc · từ bước → đến bước · thời điểm |
| Phễu 6 bước (`crm_pipeline_stages`) | 1 Tiếp cận mới → 2 Đã liên hệ → 3 Tư vấn → 4 Hoàn tất hồ sơ → 5 Chốt thành công → 6 Chăm sóc lại / Tạm hoãn |
| Nhãn mức độ | Hot / Warm / Cool / Đã chốt |

## Các phân tích Claude làm
1. **Phễu chuyển đổi**: tỷ lệ qua từng bước, bước rơi nhiều nhất, theo loại khách và theo kênh nguồn.
2. **Tốc độ**: số ngày trung bình giữa các bước; khách "kẹt" quá lâu ở một bước.
3. **Kênh hiệu quả**: kênh nào ra nhiều khách chốt nhất, chi phí công sức (số tương tác) trên mỗi khách chốt.
4. **Chấm điểm khách**: đề xuất Hot/Warm/Cool dựa trên tần suất tương tác, bước hiện tại, lần liên hệ cuối, phản hồi.
5. **Hành vi tài xế**: tuyến đăng ký, khu vực, loại xe → nhóm tài xế nên ưu tiên kích hoạt (gắn với AI Match chiều về).
6. **Rủi ro mất khách**: khách quá hạn `next_follow_up_at`, lâu không tương tác, chuyển sang bước 6.
7. **Đề xuất hành động**: danh sách khách cần gọi/nhắn hôm nay, nội dung nên gửi theo nhóm (nội dung chi tiết giao AI Content/ChatGPT soạn).

## Đầu ra chuẩn
- Bảng số liệu + 3–5 nhận định chính + danh sách hành động có người làm (AI tìm khách / AI CSKH / AI Sales) và hạn.
- Đề xuất cập nhật nhãn, bước, danh mục trong CRM.

## Quy tắc
- Cập nhật nhãn/bước/ghi chú trong CRM: được làm.
- Gửi tin, gọi, email cho khách: **mức đỏ**, anh Hải duyệt.
- Không chép SĐT, email, tên khách vào kho tri thức; báo cáo trong kho chỉ để số liệu tổng hợp.
