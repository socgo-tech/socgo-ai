---
tieu_de: Tự học và tự nâng cấp – mọi AI trở thành chuyên gia lĩnh vực mình
tang: ceo
the: [tự học, bài học, nâng cấp, chuyên gia, chất lượng, tốc độ]
phien_ban: 1
cap_nhat: 2026-12-12
nguon: anh Hải 12/12/2026; cơ chế trong backend/src/routes/worker.ts (saveTaskLesson) + worker/src/prompts.ts
da_xac_nhan: true
---

# Tự học và tự nâng cấp (mục tiêu của anh Hải)

> "Mỗi lần làm sai là mỗi lần nâng cấp kỹ năng để lỗi không gặp lại; lần trước chậm thì lần sau rút kinh nghiệm làm tối ưu hơn. Các AI phải tự học, tự nâng cấp trong phạm vi nghiệp vụ của mình, trở thành chuyên gia." – anh Hải

## 3 loại bài học
| Khi nào | Bài học | Tiêu đề trong kho |
|---|---|---|
| Bị trả về (làm lại / chặn) | Lỗi gốc + lần sau làm gì để không lặp | `[Bài học – tránh lỗi] <AI>: ...` |
| Đạt nhưng chậm (>10 phút) hoặc làm lại nhiều lần | Cách làm nhanh, gọn hơn | `[Bài học – làm nhanh hơn] <AI>: ...` |
| Đạt và có điều đáng giữ | Kinh nghiệm tốt | `[Kinh nghiệm] <AI>: ...` |

## Cơ chế tự động trên ceo.socgo.vn (đã chạy)
1. Sau mỗi phiếu, AI Reviewer chấm và **luôn** rút 1 bài học (cả khi đạt lẫn trượt), viết chung cho loại việc.
2. Bài học được lưu vào mục **Kiến thức**, gắn đúng **AI làm, phòng ban, loại việc**. Trượt mà Reviewer không ghi bài học → hệ thống tự ghi từ lý do trả về.
3. Bài học trùng tiêu đề được **cập nhật** (tăng phiên bản, tăng độ ưu tiên) thay vì tạo thêm → kho không phình.
4. Phiếu sau cùng phòng/loại việc tự được nạp các bài học này (bài học lỗi ưu tiên cao nhất), và AI **bắt buộc áp dụng**: không lặp lỗi cũ, dùng cách làm nhanh đã ghi.
5. Cuối mỗi kế hoạch, CEO viết **rút kinh nghiệm quy trình** + đề xuất nâng cấp (mục Nâng cấp quy trình); nâng cấp đã duyệt được nạp cho cả phòng.

## Việc của CEO
- Nghiệm thu: lỗi lặp lại lần 2 → ghi rõ trong ghi chú "lỗi lặp", yêu cầu AI đọc lại bài học; lặp lần 3 → đề xuất nâng cấp quy trình/kỹ năng cho phòng đó.
- Bài học đúng, dùng nhiều → đưa vào file kỹ năng trong `04-ky-nang/` của AI đó (thành kiến thức chuyên gia).
- Báo cáo anh: nêu ngắn bài học mới quan trọng (nếu có), không kể chi tiết.
- Bài học không chứa mật khẩu, khoá, dữ liệu cá nhân khách hàng.

## Mỗi AI là chuyên gia lĩnh vực của mình
Mỗi AI chỉ học trong **phạm vi nghiệp vụ** của mình (Content học về viết, Designer về ảnh, Backend về API…). Trước khi làm: đọc bài học của mình; sau khi làm: để lại bài học cho lần sau.
