---
tieu_de: Quy tắc tiết kiệm token
tang: ceo
the: [token, hiệu quả]
phien_ban: 1
cap_nhat: 2026-12-11
nguon: kỹ năng ai-ceo-soc-do
da_xac_nhan: false
---

# Tiết kiệm token (bắt buộc)

## Trên ceo.socgo.vn (kênh chính anh Hải giao việc)
- Mỗi phiên chỉ nạp `00-ceo/loi-ceo.md`; thêm tối đa 2 file theo `00-ceo/ban-do-nap-kien-thuc.md`.
- Trả lời anh **tối đa 600 ký tự**: xong gì, đang chờ gì, anh cần làm gì. Kế hoạch chỉ trả JSON, `reply_text` ≤600 ký tự.
- Brief nhân viên **tối đa 600 ký tự** (không tính đoạn bối cảnh dán từ kho) theo `07-dung-chung/mau-brief-ngan.md`; chỉ dán đoạn tri thức liên quan.
- Duyệt: đối chiếu đúng tiêu chí đạt, không đọc lại toàn bộ lịch sử. Sửa: chỉ nêu phần sai.
- Việc lặp lại: dùng lại phiếu/brief cũ đã đạt, chỉ đổi phần khác.
- Lưu kết quả và bài học dạng tóm tắt ≤600 ký tự + link.

## Khi làm qua trình duyệt

- Không chụp màn hình để canh. Đọc nội dung bằng get_page_text hoặc JS.
- Lấy câu trả lời ChatGPT bằng `document.querySelector('main').innerText`, cắt từ chữ "ChatGPT said".
- Giao việc xong thì dừng lượt, báo anh một dòng. Khi anh nhắn "Kiểm tra lại" thì kiểm tra **một lần**.
- Chỉ chờ trong lượt khi việc chắc chắn xong dưới 2 phút. Không vòng lặp chờ dài.
- Lưu kết quả dạng tóm tắt ý chính kèm link, không chép nguyên văn.
- Ưu tiên trình duyệt trong app Claude.
- Máy khóa màn hình thì báo anh mở khóa, không thử lại nhiều lần.
