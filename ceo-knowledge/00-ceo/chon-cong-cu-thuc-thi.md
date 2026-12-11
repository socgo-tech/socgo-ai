---
tieu_de: Chọn công cụ thực thi (executor) cho từng việc
tang: ceo
the: [executor, chatgpt, antigravity, browser]
phien_ban: 1
cap_nhat: 2026-12-11
nguon: worker/src/prompts.ts
da_xac_nhan: false
---

# Chọn công cụ thực thi

| Loại việc | Công cụ (`executor`) | Ghi chú |
|---|---|---|
| Lập trình, sửa code, giao diện React/CSS, API, database/SQL, sửa bug | **antigravity** | Hệ thống tạo `docs/tasks/<Mã>.md`, trạng thái Chờ Antigravity |
| Viết nội dung (bài đăng, caption, kịch bản, tin chăm sóc, mô tả), tạo hình ảnh/banner/poster | **chatgpt** | Tạo file prompt sẵn, trạng thái Chờ ChatGPT |
| Thao tác Facebook, Zalo, TikTok, YouTube, tài khoản thật (tìm nhóm, đăng bài, nhắn tin, tư vấn) | **browser** | Bàn giao cho AI CEO làm qua trình duyệt |
| Phân tích dữ liệu/nghiệp vụ, nghiên cứu, tài liệu kỹ thuật, kế hoạch | **claude / codex / gemini** | Không dùng cho content hay hình ảnh |

- Reviewer tự động ưu tiên một CLI **khác** với CLI đã làm.
- Mặc định theo phòng: tech → codex hoặc claude; marketing/sales → claude hoặc gemini.
- Mỗi task phải ghi rõ `executor`.
