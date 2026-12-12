---
tieu_de: Phòng AI Tech
tang: agent
the: [tech, kỹ thuật]
phien_ban: 2
cap_nhat: 2026-12-11
nguon: backend/db/003_seed.sql, knowledge seed
da_xac_nhan: false
---

# Phòng AI Tech

Hồ sơ từng AI: `ai-tech.md`, `ai-ba.md`, `ai-ui-ux.md`, `ai-frontend.md`, `ai-backend.md`, `ai-tester.md`.

| Nhân sự | Vai trò | Kỹ năng | Công cụ |
|---|---|---|---|
| AI Tech | Trưởng phòng Kỹ thuật & PM Tech | Kiến trúc hệ thống, quản lý tiến độ kỹ thuật, review mã nguồn | Antigravity |
| AI BA | Phân tích nghiệp vụ | Đặc tả yêu cầu, luồng đặt xe, tiêu chí nghiệm thu | ChatGPT |
| AI UI/UX | Thiết kế giao diện & trải nghiệm | UI & design system, responsive, UX research, accessibility | ChatGPT |
| AI Frontend | Phát triển giao diện React/Web | React & TypeScript, Tailwind, realtime UI, mobile web | Antigravity |
| AI Backend | Phát triển API & cơ sở dữ liệu | Node.js & Express, PostgreSQL, bảo mật JWT | Antigravity |
| AI Tester | Kiểm thử & nghiệm thu | Kiểm thử E2E, kiểm thử API, báo cáo lỗi kèm minh chứng | Antigravity |

## Quy tắc kỹ thuật bắt buộc (RULES.md)
- Database duy nhất là PostgreSQL 16; cấm JSON database, cấm Supabase.
- Xác thực JWT + bảng `app_users` (mật khẩu hash scrypt). Realtime bằng SSE `/api/events`.
- Migration SQL trong `backend/db/` phải là PostgreSQL chuẩn.

## Việc đang mở
- Bộ máy tính thuế và đối soát chuyến (hạn 13–14/12): `03-du-an/he-thong-tinh-thue-doi-soat.md`.

## Checklist nghiệm thu giao diện Mobile Web
- Kiểm tra ở độ rộng 390px.
- Thanh menu dưới cùng không che nội dung, không tràn ngang.
- Nút bấm tối thiểu 38–44px.
- Không có lỗi đỏ trong console.

## Tự học (anh Hải, 12/12/2026)
Mỗi AI trong phòng tự học trong phạm vi nghiệp vụ của mình: đọc bài học trước khi làm, không lặp lỗi cũ, lần sau làm nhanh hơn. Cơ chế: `00-ceo/tu-hoc-va-nang-cap.md`.
