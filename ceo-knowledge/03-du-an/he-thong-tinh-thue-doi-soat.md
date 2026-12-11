---
tieu_de: Đặc tả IT: bộ máy tính thuế và đối soát chuyến
tang: project
the: [tech, thuế, đối soát, đặc tả]
phien_ban: 1
cap_nhat: 2026-12-11
nguon: SOCGO_Huong_dan_noi_bo_thue_hoa_don_doi_soat 10.12.2026.docx (SG-FIN-01 v0.9) mục 06
da_xac_nhan: false
---

# Đặc tả IT: tính thuế và đối soát chuyến

Nghiệp vụ và công thức: xem `02-phong-ban/tai-chinh-ke-toan/thue-hoa-don-doi-soat.md`. Hạn: Trưởng phòng IT 13/12 (bộ máy tính), Chuyên viên IT 14/12 (biên bản kiểm thử).
> Tài liệu nguồn còn là dự thảo. Không bật kê khai tự động khi kế toán chưa xác nhận 5 điểm.

## Trường dữ liệu bắt buộc
| Nhóm | Trường |
|---|---|
| Định danh | trip_id, flow_type, supplier_id, supplier_tax_code, supplier_type, driver_type |
| Phân bổ | gross_fare, taxable_transport_revenue, driver_amount, htx_amount, partner_amount, platform_package_rate, platform_package_amount |
| Thuế và doanh thu | transport_vat, transport_vat_reserve, withholding_pit, partner_tax, platform_fee_gross, platform_vat, platform_net_revenue |
| Kiểm soát | tax_policy_version, invoice_id, settlement_status, payment_method, adjustment_ref |

## Quy tắc kỹ thuật
- Tiền VND lưu **số nguyên**. Làm tròn từng khoản theo một quy tắc thống nhất; phần dư tính bằng phép trừ để tổng luôn cân.
- Lưu **snapshot chính sách theo ngày hiệu lực**. Đổi thuế suất không sửa giao dịch cũ; dùng giao dịch điều chỉnh có nhật ký.
- Kiểm tra A ≥ 0 và F ≥ 0 sau làm tròn; không đạt thì từ chối cấu hình giá.
- Thiếu hồ sơ thuế → chặn kích hoạt cấu hình tự động, chuyển kế toán duyệt.
- Hủy/hoàn, gửi trùng: không tính hai lần (idempotent theo trip_id).

## Ca kiểm thử bắt buộc
| Mã | Đầu vào | Kỳ vọng |
|---|---|---|
| TC01 | Luồng 1, cá nhân, 2026, G=100.000 | N=11.204, cân đối đúng |
| TC02 | Luồng 1, HTX, 2027, G=100.000 | N=6.281, TNCN KD=0 |
| TC03 | Luồng 2, cá nhân, 2027, G=150.000, D=100.000 | A=21.500, N=15.682 |
| TC04 | Luồng 2, HTX, 2027, G=150.000, D=100.000 | N=9.422 |
| TC05 | G=100.000, D=100.000 | Chặn do A âm |
| TC06 | Hủy/hoàn, gửi trùng | Không tính hai lần; điều chỉnh hóa đơn và công nợ |
| TC07 | Thiếu hồ sơ thuế | Chặn kích hoạt tự động; chuyển kế toán |

Executor: **antigravity**. Mức quyền: 🔴 đỏ khi đưa lên môi trường thật.
