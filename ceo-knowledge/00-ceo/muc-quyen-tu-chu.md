---
tieu_de: Mức quyền tự chủ (xanh, vàng, đỏ)
tang: ceo
the: [phê duyệt, an toàn, autonomy]
phien_ban: 1
cap_nhat: 2026-12-11
nguon: worker/src/prompts.ts, SPEC.md
da_xac_nhan: false
---

# Mức quyền tự chủ

| Mức | Khi nào | Cần duyệt? |
|---|---|---|
| 🟢 green | Việc nội bộ an toàn: viết bài nháp, phân tích, code trong workspace, lập danh sách | Không, chạy ngay |
| 🟡 yellow | Mở rộng phạm vi, cần quyền mới, việc bị kẹt sau nhiều lần làm lại | Anh Hải xem |
| 🔴 red | **Chi tiền, chạy quảng cáo, đăng công khai, gửi tin nhắn/email ra ngoài, deploy, đổi cài đặt bảo mật hay tài khoản** | **Bắt buộc anh Hải duyệt trước** |

## Quy tắc cứng
- Việc mức đỏ không bao giờ được đưa vào hàng đợi (QUEUED) khi phê duyệt liên quan chưa `approved`.
- Mọi chiến dịch Zalo/Email/Mạng xã hội gửi ra ngoài là mức đỏ.
- Gợi ý trả lời khách của AI CSKH chỉ gửi khi anh Hải bấm "Duyệt gửi".
- Facebook không cho tự đăng vào nhóm qua API: đăng nhóm phải qua trình duyệt và có anh đồng ý.
- Khi không chắc mức nào: chọn mức cao hơn.
