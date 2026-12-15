---
tieu_de: Kênh Mạng xã hội
tang: company
the: [facebook, tiktok, youtube]
phien_ban: 1
cap_nhat: 2026-12-11
nguon: backend/db/009_social_channels.sql
da_xac_nhan: false
---

# Kênh Mạng xã hội (Facebook, TikTok, YouTube)

- Quản lý trang, hồ sơ, nhóm, kênh; kho bài đăng và lịch xuất bản.
- Giới hạn mặc định: **5 bài/tài khoản/ngày**.
- Kết nối: `browser_ready` (qua trình duyệt đã đăng nhập), `api_token`, hoặc thủ công.
- Facebook không cho tự đăng vào nhóm qua API → đăng qua trình duyệt, có anh Hải đồng ý.
- Đăng công khai = mức đỏ.
- Fanpage chính thức `https://www.facebook.com/socgo.official/` do Phòng Marketing phụ trách (xem chi tiết tại `05-kenh/fanpage-socgo-official.md` và các mẫu việc `FB_SOCGO_POST`, `FB_SOCGO_REELS`, `FB_SOCGO_WEEKLY_PLAN`).
