---
tieu_de: Bài học: tối ưu hiệu năng API đặt xe SG-001
tang: task
the: [hiệu năng, database]
phien_ban: 1
cap_nhat: 2026-12-11
nguon: backend/db/003_seed.sql (dữ liệu mẫu)
da_xac_nhan: false
---

# Tối ưu hiệu năng API đặt xe (SG-001)

- **Bối cảnh**: tìm xe gần nhất chậm.
- **Cách làm**: thêm index trên tọa độ và trạng thái tài xế.
- **Kết quả**: 420ms → 140ms.
- **Lần sau**: truy vấn theo vị trí/trạng thái luôn kiểm tra index trước.

> Ghi chú: bài học này đến từ dữ liệu mẫu, chưa xác nhận.
