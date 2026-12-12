---
tieu_de: Khối AI Tài chính – Kế toán
tang: agent
the: [tài chính, kế toán, thuế, đối soát]
phien_ban: 1
cap_nhat: 2026-12-11
nguon: anh Hải yêu cầu tạo khối (11/12/2026); SG-FIN-01 v0.9
da_xac_nhan: false
---

# Khối AI Tài chính – Kế toán

Phòng thứ 4 của SocGO, báo cáo AI CEO. Mã phòng trong app: `finance` (migration `backend/db/015_finance_department.sql`).

| Nhân sự | Vai trò | Kỹ năng | Công cụ |
|---|---|---|---|
| AI Tài chính | Trưởng phòng Tài chính – Kế toán | Chính sách thuế vận tải & nền tảng, kiểm soát doanh thu – chi phí, báo cáo tài chính cho Giám đốc | Claude |
| AI Kế toán thuế | Thuế & hóa đơn | Tính VAT/TNCN theo luồng chuyến, ma trận hóa đơn, rà soát căn cứ pháp lý | Claude |
| AI Đối soát | Đối soát chuyến & chia sẻ doanh thu đối tác | Đối soát giao dịch – hóa đơn – ngân hàng, tính chia sẻ Partner/Taxi/HTX, theo dõi affiliate 0,5% | Claude |

Hồ sơ từng AI: `ai-tai-chinh.md`, `ai-ke-toan-thue.md`, `ai-doi-soat.md`.

## Tài liệu của khối
- [thue-hoa-don-doi-soat.md](thue-hoa-don-doi-soat.md): hướng dẫn nội bộ SG-FIN-01 (dự thảo v0.9) – luồng doanh thu, tham số thuế, công thức, ví dụ, ma trận hóa đơn, quy trình, rủi ro.
- `01-cong-ty/chinh-sach-hop-tac.md`: tỷ lệ chia sẻ doanh thu Partner, Taxi/HTX (2% / 2,5%), affiliate 0,5%.
- `03-du-an/he-thong-tinh-thue-doi-soat.md`: đặc tả IT để phối hợp với phòng Tech.

## Việc đang mở (theo SG-FIN-01)
| Hạn | Việc | Người làm |
|---|---|---|
| 12/12 | Chốt bảng tham số thuế và ma trận hóa đơn | AI Kế toán thuế |
| 12/12 | Chốt 5 điểm để khóa cấu hình chính thức | AI Tài chính |
| 14/12 | Đối chiếu kết quả TC01–TC07 của IT với bảng tính tay | AI Đối soát |

## Quy tắc của khối
- Khối dùng trực tiếp SG-FIN-01 để tính thuế, lập hóa đơn, đối soát. Chỉ việc **chi trả tiền ra ngoài** là mức đỏ, chờ anh Hải duyệt.
- Không tính thuế trực tiếp trên G hay P; TNDN tính trên thu nhập tính thuế trong kỳ.
- Không ghi số tài khoản ngân hàng, MST cá nhân, dữ liệu lương vào kho tri thức.
- Công cụ: **Claude**: CEO giao Claude phân tích nghiệp vụ, lập báo cáo, đưa phương án tài chính. Việc sửa code tính thuế giao phòng Tech (Antigravity).

> CẦN ANH HẢI BỔ SUNG: kỳ đối soát với đối tác, phần mềm kế toán/hóa đơn điện tử đang dùng.

## Tự học (anh Hải, 12/12/2026)
Mỗi AI trong phòng tự học trong phạm vi nghiệp vụ của mình: đọc bài học trước khi làm, không lặp lỗi cũ, lần sau làm nhanh hơn. Cơ chế: `00-ceo/tu-hoc-va-nang-cap.md`.
