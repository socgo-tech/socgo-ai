---
tieu_de: Thuế, hóa đơn và đối soát (SG-FIN-01, dự thảo)
tang: agent
the: [tài chính, thuế, hóa đơn, đối soát, kế toán]
phien_ban: 1
cap_nhat: 2026-12-11
nguon: SOCGO_Huong_dan_noi_bo_thue_hoa_don_doi_soat 10.12.2026.docx (SG-FIN-01 v0.9)
da_xac_nhan: false
---

# Thuế, hóa đơn và đối soát

> ⚠️ **Trạng thái: DỰ THẢO v0.9 (10/12/2026), chưa phê duyệt, chưa kích hoạt kê khai tự động.**
> Tỷ lệ và căn cứ pháp lý là cấu hình dự kiến, **chưa xác minh độc lập**. Kế toán phải đối chiếu văn bản hiệu lực, hợp đồng, hướng dẫn cơ quan thuế trước khi áp dụng. AI không được dùng số liệu này để kê khai hay xuất hóa đơn thật.

## 1. Hai luồng doanh thu (phân bổ thương mại, KHÔNG phải tỷ lệ thuế)
| | Luồng 1 (khách trực tiếp) | Luồng 2 (qua Partner) |
|---|---|---|
| Tài xế | 81% | Giá thỏa thuận |
| HTX/DNVT | 3% | 3% |
| Gói phí và thuế SOCGO | 16% | 16% |
| Partner | 0 | Phần còn lại |

Nguyên tắc: SOCGO **chỉ ghi nhận doanh thu dịch vụ thực tế của mình**. Tiền thu hộ, chi hộ, thuế nộp thay theo dõi riêng. Không suy ra chủ thể bán dịch vụ chỉ từ tỷ lệ chia tiền. Chủ thể vận tải phải đủ điều kiện pháp lý.

## 2. Tham số thuế dự kiến
| Tham số | 2026 | 2027 (*) |
|---|---|---|
| VAT vận tải – khấu trừ | 8% | 10% |
| VAT trực tiếp cá nhân vận tải | 2,4% | 3% |
| TNCN kinh doanh vận tải (giả định khấu trừ) | 1,5% | 1,5% |
| VAT dịch vụ kết nối SOCGO (nếu chịu thuế) | 8% | 10% |
(*) Giả định hết giảm VAT ngày 31/12/2026, chưa có gia hạn.

## 3. Ký hiệu và công thức
| Ký hiệu | Ý nghĩa |
|---|---|
| G | Tổng giá cước khách trả |
| H | ROUND(G × 3%) – phần HTX/DNVT |
| P | ROUND(G × 16%) – gói phí và thuế SOCGO |
| D | Luồng 1: G − H − P; Luồng 2: giá tài xế thỏa thuận |
| A | Partner: G − H − P − D (luồng 1 = 0) |
| B | Doanh thu tính thuế của chủ thể, theo hồ sơ (không mặc định = G) |
| T | VAT/TNCN cá nhân phải khấu trừ |
| R | Dự trích VAT HTX/DNVT theo thỏa thuận hợp pháp (nếu có) |
| F | Phí SOCGO có VAT = P − T − R (chỉ khi hợp đồng quy định phí là phần còn lại) |
| N | Doanh thu SOCGO chưa VAT = ROUND(F / (1 + v)) |
| V | VAT đầu ra SOCGO = F − N |
Không cho phép A hoặc F âm. Điều kiện nhận chuyến: **G ≥ D / 0,81** (khi Partner không có mức hưởng tối thiểu khác).

## 4. Ví dụ
**Luồng 1, chuyến 100.000đ** (doanh thu SOCGO chưa VAT N): cá nhân 2026 = 11.204 · cá nhân 2027 = 10.455 · HTX 2026 = 7.956 · HTX 2027 = 6.281.
**Luồng 2, chuyến 150.000đ** (tài xế 100.000, Partner 21.500, HTX 4.500, gói SOCGO 24.000): N cá nhân 2027 = 15.682 · HTX 2027 = 9.422.
Hiệu quả luồng 1 năm 2027 trên mỗi chuyến 100.000đ: sau marketing 10% và quản lý 30% còn 6.272đ (cá nhân) / 3.769đ (HTX) trước chi phí khác và TNDN.

## 5. Ma trận hóa đơn
| Bên lập → bên nhận | Nguyên tắc |
|---|---|
| HTX/DNVT → khách | Hóa đơn toàn bộ dịch vụ vận tải |
| Cá nhân kinh doanh → khách | Theo chế độ áp dụng và tư cách chủ thể |
| SOCGO → bên mua dịch vụ nền tảng | Hóa đơn phí dịch vụ thực tế F, tách VAT nếu chịu thuế |
| HTX/DNVT → SOCGO | Chỉ khi có dịch vụ độc lập thực tế cho SOCGO |
| Partner kinh doanh → bên mua | Hóa đơn môi giới/giới thiệu theo hợp đồng |
| Partner không kinh doanh | Hồ sơ chi trả, khấu trừ TNCN nếu thuộc diện |
| Tài xế là người lao động | Bảng lương, không xuất hóa đơn tiền lương |
Hóa đơn vận tải và hóa đơn phí sàn **không thay thế nhau**. Taxi dùng phần mềm tính tiền: rà soát nghĩa vụ lập hóa đơn khi kết thúc chuyến (NĐ 70/2025).

## 6. Quy trình mỗi chuyến
1. Xác minh chủ thể vận tải, MST, loại tài xế, hợp đồng, phiên bản chính sách.
2. Khóa giá, xác định G, B, H, P, D, A; tính thuế theo cấu hình đã duyệt.
3. Hoàn thành chuyến: ghi sổ thu hộ, nghĩa vụ chi trả, thuế nộp thay, phí dịch vụ; lập hóa đơn đúng thời điểm.
4. Đối soát tiền mặt/chuyển khoản, ví đối ứng, ngân hàng. **Không ghi nhận toàn bộ G là doanh thu SOCGO.**
5. Đối chiếu giao dịch, hóa đơn, công nợ, tờ khai; hủy/hoàn bằng bút toán đảo và chứng từ điều chỉnh.

## 7. Rủi ro và điều kiện khóa cấu hình
Rủi ro: sai chủ thể vận tải/giá cước · tính thuế sai cơ sở · ghi nhận sai doanh thu · giữ hộ VAT HTX không có căn cứ · trùng TNCN (cá nhân kinh doanh vs người lao động) · ví đối ứng (cần đơn vị thanh toán được cấp phép).

Chỉ chạy chính thức khi **kế toán xác nhận bằng văn bản** 5 điểm: (1) cơ sở doanh thu tính thuế từng luồng; (2) cơ chế dự trích/thu hộ VAT HTX; (3) phân loại VAT dịch vụ SOCGO; (4) nghĩa vụ thuế Partner và ngưỡng miễn thuế cá nhân; (5) chủ thể và thời điểm lập hóa đơn. Chưa xác nhận → chỉ chạy thử.

## 8. Căn cứ pháp lý cần rà soát
Luật GTGT 48/2024/QH15; Luật TNCN 109/2025/QH15; NĐ 117/2025, 68/2026, 141/2026; NĐ 123/2020 và 70/2025 (hóa đơn); NQ 204/2025 và NĐ 174/2025 (giảm GTGT); Luật TNDN 67/2025/QH15; NĐ 158/2024 (vận tải). Tra cứu: vanban.chinhphu.vn, vbpl.vn.

## 9. Phân công và hạn
| Người phụ trách | Hạn | Bàn giao |
|---|---|---|
| CEO | 11/12 | Phê duyệt chính sách thương mại, điều kiện triển khai |
| Giám đốc dự án | 11/12 | Ma trận pháp lý và hợp đồng |
| Kế toán | 12/12 | Bảng tham số thuế và ma trận hóa đơn đã xác nhận |
| Trưởng phòng IT | 13/12 | Bộ máy tính thuế, đối soát, nhật ký |
| Chuyên viên IT | 14/12 | Biên bản kiểm thử, lỗi và kết quả sửa |
