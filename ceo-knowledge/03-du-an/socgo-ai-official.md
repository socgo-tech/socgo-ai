---
tieu_de: Dự án SocGO AI Official
tang: project
the: [socgo-ai, hệ thống điều hành]
phien_ban: 1
cap_nhat: 2026-12-11
nguon: SPEC.md, RULES.md, docs/, TEST_REPORT.md
da_xac_nhan: false
---

# SocGO AI Official

**Mục tiêu**: web điều hành doanh nghiệp bằng AI. Giám đốc giao việc trên web (máy tính hoặc điện thoại), AI CEO lập kế hoạch, anh duyệt, nhân sự AI làm, AI kiểm tra, trình anh.

## Các giai đoạn
| Giai đoạn | Nội dung | Tài liệu |
|---|---|---|
| 1 | MVP nội bộ: 10 màn hình (Tổng quan, AI CEO, Dự án, Công việc, Nhân sự AI, Phê duyệt, Kho tri thức, Báo cáo, Cấu hình, Đăng nhập) | `docs/01-dac-ta-giai-doan-1.md`, `SPEC.md` |
| 2 | Worker tự động thực thi bằng CLI trên máy anh | `docs/02-dac-ta-giai-doan-2-worker.md` |
| 3 | Kênh Zalo đa tài khoản | `docs/03-dac-ta-kenh-zalo.md` |
| Sau đó | Kênh Email, Mạng xã hội (Facebook/TikTok/YouTube), CRM 360°, CEO giám sát & học hỏi | `backend/db/008`–`014`, `TEST_REPORT.md` |

## Kiến trúc hiện tại
- `frontend/` Vite + React + TS (5175), `backend/` Express + TS (4000), `worker/` Node gọi CLI.
- PostgreSQL 16 trong Docker. Quy tắc kỹ thuật: xem `02-phong-ban/tech/README.md`.

## Việc còn tồn đọng (rà soát code 2026-12-11)
- Đổi mật khẩu mặc định của tài khoản Giám đốc.
- Worker đang chạy CLI với quyền bỏ qua xác nhận.
- Email tự trả lời chưa qua bước duyệt.
- Một phê duyệt có thể bị quyết định hai lần; có đường vòng qua mức đỏ.
