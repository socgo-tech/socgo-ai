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
- **KHÔNG có việc nào bị chặn cứng (`BLOCKED` / `manual-guard`) trừ khi Giám đốc ra lệnh dừng hoặc bật Chế độ Dừng khẩn cấp.**
- Với phiếu **mức đỏ (`red`)** cần duyệt:
  1. Hệ thống hiển thị **Popup phê duyệt** ngay trên màn hình làm việc và **em Trợ lý ảo báo cần duyệt** (không đánh `BLOCKED` chặn cứng).
  2. Tuân thủ đúng cấu hình **Tự duyệt** của Giám đốc: tự duyệt ngay, hoặc đếm ngược sau khoảng thời gian đã cài rồi tự động duyệt và chạy tiếp.
  3. Ngay khi đã được duyệt (`approved` — do Giám đốc bấm duyệt hoặc hết thời gian đếm ngược tự duyệt), Worker **phải tự thực thi ngay**, tuyệt đối không chặn cứng lại.
- Mọi chiến dịch Zalo/Email/Mạng xã hội gửi ra ngoài tuân theo cài đặt duyệt của Giám đốc.
- Gợi ý trả lời khách của AI CSKH chỉ gửi khi anh Hải bấm "Duyệt gửi".
- Facebook không cho tự đăng vào nhóm qua API: đăng nhóm phải qua trình duyệt và có anh đồng ý.
