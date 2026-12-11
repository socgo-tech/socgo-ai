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
| AI Tài chính | Trưởng phòng Tài chính – Kế toán | Chính sách thuế vận tải & nền tảng, kiểm soát doanh thu – chi phí, báo cáo tài chính cho Giám đốc | Kho tri thức, Claude, Báo cáo |
| AI Kế toán thuế | Thuế & hóa đơn | Tính VAT/TNCN theo luồng chuyến, ma trận hóa đơn, rà soát căn cứ pháp lý | Kho tri thức, Claude |
| AI Đối soát | Đối soát chuyến & chia sẻ doanh thu đối tác | Đối soát giao dịch – hóa đơn – ngân hàng, tính chia sẻ Partner/Taxi/HTX, theo dõi affiliate 0,5% | Kho tri thức, CRM, Claude |

## Tài liệu của khối
- [thue-hoa-don-doi-soat.md](thue-hoa-don-doi-soat.md): hướng dẫn nội bộ SG-FIN-01 (dự thảo v0.9) – luồng doanh thu, tham số thuế, công thức, ví dụ, ma trận hóa đơn, quy trình, rủi ro.
- `01-cong-ty/chinh-sach-hop-tac.md`: tỷ lệ chia sẻ doanh thu Partner, Taxi/HTX (2% / 2,5%), affiliate 0,5%.
- `03-du-an/he-thong-tinh-thue-doi-soat.md`: đặc tả IT để phối hợp với phòng Tech.

## Việc đang mở (theo SG-FIN-01)
| Hạn | Việc | Người làm |
|---|---|---|
| 12/12 | Xác nhận bảng tham số thuế và ma trận hóa đơn | AI Kế toán thuế soạn, **kế toán người thật ký** |
| 12/12 | Xác nhận 5 điểm để khóa cấu hình chính thức | AI Tài chính tổng hợp, anh Hải + kế toán duyệt |
| 14/12 | Đối chiếu kết quả TC01–TC07 của IT với bảng tính tay | AI Đối soát |

## Quy tắc của khối
- AI chỉ **soạn, tính toán, đối chiếu, cảnh báo**. Kê khai thuế, xuất hóa đơn, chi trả tiền, đổi tham số thuế = **mức đỏ**, anh Hải duyệt.
- Mọi kết quả về thuế ghi rõ "cần kế toán xác nhận" cho tới khi SG-FIN-01 được phê duyệt.
- Không tính thuế trực tiếp trên G hay P; TNDN tính trên thu nhập tính thuế trong kỳ.
- Không ghi số tài khoản ngân hàng, MST cá nhân, dữ liệu lương vào kho tri thức.
- Executor mặc định: **claude** (phân tích, bảng tính). Việc sửa code tính thuế giao phòng Tech (antigravity).

> CẦN ANH HẢI BỔ SUNG: kế toán người thật phụ trách là ai (vai trò), kỳ đối soát với đối tác, phần mềm kế toán/hóa đơn điện tử đang dùng.
