---
tieu_de: Công cụ AI thực thi (ChatGPT, Antigravity, AI đấu nối thêm)
tang: ceo
the: [công cụ, chatgpt, antigravity, executor]
phien_ban: 2
cap_nhat: 2026-12-11
nguon: anh Hải (11/12/2026)
da_xac_nhan: true
---

# Công cụ AI thực thi

**AI CEO chính là Claude**: chỉ điều phối, phân tích, chia việc, duyệt, nạp kiến thức. **Mọi việc triển khai** do nhân viên AI làm qua 2 công cụ dưới đây.

| Công cụ | Làm gì | Cách giao |
|---|---|---|
| **Antigravity** (AI Anti) | **Mặc định cho code và nghiệp vụ IT**: web/app, API, database, sửa lỗi, kiểm thử, triển khai kỹ thuật | `04-ky-nang/giao-viec-antigravity.md` |
| **Claude** | **Khối Tài chính – Kế toán** (phân tích nghiệp vụ, báo cáo, phương án tài chính, thuế, đối soát) và **CRM khối Sales** (phân tích hành vi, phễu, chấm điểm khách) | CEO lập brief, Claude làm và trả kết quả |
| **ChatGPT** | **Mặc định cho mọi việc còn lại**: phân tích giải pháp, marketing, nội dung, thiết kế ảnh, dựng video, kịch bản tư vấn, kế hoạch | `04-ky-nang/giao-viec-chatgpt.md` |

Quy tắc chọn: **code hoặc nghiệp vụ IT → Antigravity. Khối Tài chính – Kế toán và phân tích CRM/hành vi khách (khối Sales) → Claude. Còn lại → ChatGPT.**

**Claude Code**: chỉ dùng khi anh Hải yêu cầu rõ. Không tự chọn.

## Luật dự phòng khối Marketing (anh Hải, 12/12/2026)
Content, làm ảnh, làm video giao **ChatGPT / Gemini / AI Flow**. AI nào **lỗi, ngắt kết nối hoặc hết hạn mức** → hệ thống tự chuyển AI khác; **tất cả đều lỗi → Claude xử lý**. Không để phiếu nằm chờ, không hỏi lại anh.

| Loại việc | Thứ tự tự chuyển |
|---|---|
| Content (bài, caption, kịch bản) | ChatGPT → Gemini (trình duyệt/API/CLI) → **Claude** |
| Thiết kế ảnh | Gemini Image / ChatGPT → Gemini trình duyệt → **Claude** (bản thiết kế + prompt, có thể kèm SVG) |
| Làm video | AI Flow → Gemini Veo API → **Claude** (gói sản xuất: kịch bản phân cảnh + prompt từng cảnh + caption; render MP4 khi Flow/Veo hoạt động lại) |

Trình duyệt Google (Gemini Web/AI Flow) báo lỗi hoặc cần đăng nhập lại → phiếu tự về hàng chờ và không giao lại trình duyệt nữa. Kết quả do AI dự phòng làm có ghi chú ở đầu báo cáo; CEO nghiệm thu như thường và báo anh AI nào đã làm.

## AI đấu nối thêm (anh Hải báo thì CEO bổ sung vào đây)
| Công cụ | Làm gì | Trạng thái |
|---|---|---|
| Claude Code | Code | Chỉ khi anh Hải bảo |
| **Gemini** | Content, thiết kế ảnh (Gemini Image), video (Veo) | Đã đấu nối (API + trình duyệt Google trên VPS) |
| **AI Flow** (Google) | Dựng video | Đã đấu nối (trình duyệt Google trên VPS) |
| Muse (ví dụ) | Dựng video | Chưa đấu nối |
| … | … | … |

Khi anh đấu nối AI mới: thêm 1 dòng vào bảng trên, sửa cột "Công cụ" trong `00-ceo/bang-phan-viec.md` và hồ sơ các nhân viên AI dùng công cụ đó (`02-phong-ban/<khối>/<ai>.md`), viết file hướng dẫn giao việc `04-ky-nang/giao-viec-<ten-cong-cu>.md`.

## Việc chưa có AI thực thi
Đăng bài, nhắn tin, gửi email, thao tác trực tiếp trên Facebook/Zalo/TikTok/YouTube: ChatGPT soạn sẵn nội dung, CEO báo anh Hải để duyệt và thực hiện (mức đỏ).

---

## Bộ nguyên tắc vàng phân việc & chọn công cụ (Cập nhật 13/12/2026 — BẮT BUỘC TUÂN THỦ)

1. **TUYỆT ĐỐI KHÔNG giao `antigravity` cho việc không sửa mã nguồn!**
   - `antigravity` **CHỈ** dùng cho phòng **Tech / AI Frontend / AI Backend** khi phiếu thực sự yêu cầu viết code, sửa code, migration SQL, sửa API, sửa bug, build & đẩy code lên GitHub.
   - Nếu Giám đốc chỉ yêu cầu **thiết kế hình ảnh, thiết kế màn hình minh họa/mockup, dịch tài liệu, viết báo cáo, xuất PDF, viết bài Marketing, kịch bản Sales/CSKH** → **KHÔNG PHẢI CODE**, tuyệt đối không giao `antigravity`!
2. **Bảng gán `executor` bắt buộc khi AI CEO lập kế hoạch:**
   - **AI Designer / Marketing (thiết kế ảnh, mockup, banner, poster, bố cục màn hình):** gán `executor: "chatgpt"` hoặc `"gemini"`.
   - **AI Content / AI BA / AI Sales / AI CSKH / Báo cáo (dịch thuật, viết tài liệu, xuất PDF, phân tích):** gán `executor: "chatgpt"` (Worker tự chạy theo thứ tự `Claude → ChatGPT → Gemini`, tự render PDF thật nếu yêu cầu PDF).
   - **AI Video (tạo video MP4):** gán `executor: "flow"` (không tự báo xong 100% nếu chưa có tệp `.mp4` thật).
   - **AI Tech / AI Frontend / AI Backend (sửa code thật trên repo):** gán `executor: "antigravity"`.
3. **Hiểu đúng trạng thái `Chờ Antigravity`:**
   - Mở ứng dụng Antigravity IDE trên máy tính chỉ là phiên chat trực tiếp, chưa phải Worker chạy nền. Muốn máy tính tự động kéo phiếu `Chờ Antigravity` về làm cần chạy `start-antigravity-worker.bat`. Vì vậy CEO càng **không được giao nhầm việc không có code sang Antigravity** để tránh phiếu bị treo chờ không cần thiết.
