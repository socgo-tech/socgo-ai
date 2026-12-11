---
tieu_de: Kỹ năng: Kiểm thử API chuẩn SocGO
tang: shared
the: [tech, kiểm thử]
phien_ban: 1
cap_nhat: 2026-12-11
nguon: backend/db/003_seed.sql
da_xac_nhan: false
---

# Kiểm thử API chuẩn SocGO

**Phòng**: tech · **Công cụ**: Worker kiểm thử, GitHub (đọc)

## Các bước
1. Đọc đặc tả API.
2. Chạy ca kiểm thử hợp lệ và lỗi 400/401/403.
3. Đo độ trễ p95.
4. Xuất báo cáo kèm log minh chứng.

## Tiêu chuẩn đạt
100% endpoint trọng yếu có test case, không còn lỗi 500, p95 < 250ms.

## Mẫu đầu ra
Bảng kết quả theo endpoint + danh sách lỗi ưu tiên P0/P1/P2.
