# SG-016 · Đặc tả nâng cấp CEO.Socgo.vn (từ 2 ảnh anh Hải gửi 11/12/2026)

Nguồn: `anh-dan-20261211-120036.png` (7 hạng mục cần nâng cấp, "AI có não → có não, mắt và tay") và
`anh-dan-20261211-120045.png` (bảng thực trạng, mức hoàn thiện 39/100, Level 2/5).
Nguyên tắc trong ảnh: **không đập đi xây lại**, giữ nền tảng hiện tại, bổ sung module còn thiếu; ưu tiên
**VPS Worker + Coding Worker + Browser Worker** và **xử lý bảo mật trước khi cấp quyền thực thi cho AI**.

## 1. Bảng yêu cầu (theo thứ tự ưu tiên trong ảnh)

| # | Hạng mục | Thực trạng (ảnh) | Trạng thái 11/12 | Phạm vi lô này (SG-017→021) |
|---|---|---|---|---|
| R1 | Bảo mật: cô lập môi trường AI bằng Docker Sandbox | Có lỗ hổng nghiêm trọng | Worker VPS đã chạy trong Docker, user `node` (không root) | Khóa chặt container: bỏ mọi quyền Linux (cap_drop ALL), cấm leo quyền (no-new-privileges), giới hạn RAM/tiến trình |
| R2 | VPS Worker 24/7 | Chưa có | **Đã xong** (worker Docker trên VPS, CEO trả lời 24/7) | Hiển thị trạng thái trên trang AI Gateway |
| R3 | AI Gateway: quản lý kết nối Claude, GPT, Gemini, CLI, API và hạn mức | Kết nối CLI: đã có; hạn mức: chưa có | Chưa có màn hình, chưa có hạn mức | **Làm mới**: trang "AI Gateway" + hạn mức lượt chạy/ngày cho từng AI, Worker tự né AI đã hết hạn mức |
| R4 | Coding Worker: đọc/sửa code, Terminal, GitHub, build, test | AI tự sửa code: chưa có | **Đã xong** (Antigravity trên máy anh: code → build → đẩy main → tự deploy) | Hiển thị trên AI Gateway |
| R5 | Browser Worker: Playwright + Computer Use | Chưa có | Chưa có | Ghi nhận, làm ở lô sau (cần cài Chromium vào worker, ~400MB, và quy tắc an toàn trình duyệt) |
| R6 | Multi-Agent: phối hợp, trao đổi kết quả, tự tiếp tục | Chưa hoàn thiện | **Đã xong phần lõi**: SG-022 (phiếu sau nhận kết quả phiếu trước), SG-023 (ảnh đính kèm tới AI), SG-027 (tự duyệt), SG-028 (hết kẹt CEO duyệt) | — |
| R7 | Memory: bộ nhớ, học hỏi, tái sử dụng kinh nghiệm | Chưa hoàn thiện | Có kho tri thức + bài học sau dự án | Lô sau |
| R8 | AI tự tạo hình ảnh | Chưa có | Phiếu ảnh vẫn làm tay qua ChatGPT | Lô sau |

## 2. User story và tiêu chí nghiệm thu (lô này)

**US-1 (R3) — Xem AI Gateway.** Là Giám đốc, tôi mở Cài đặt → "AI Gateway" để thấy từng AI (Claude, Codex/ChatGPT, Gemini, Antigravity):
máy nào đang kết nối, online/offline, số lượt chạy hôm nay và 7 ngày, tỉ lệ thành công, thời gian trung bình.
- Nghiệm thu: số liệu lấy từ lịch sử chạy thật (task_runs); máy offline > 90 giây hiện "Offline"; trang tự làm mới khi có thay đổi.

**US-2 (R3) — Đặt hạn mức.** Tôi đặt "tối đa N lượt/ngày" cho từng AI (0 = không giới hạn).
- Nghiệm thu: lưu được; khi lượt chạy hôm nay (giờ VN) ≥ N thì Worker không dùng AI đó nữa và chuyển sang AI khác còn hạn mức; trang hiện nhãn "Hết hạn mức".
- Ngoại lệ: Antigravity (code) không bị chuyển sang AI khác (luật cố định của Giám đốc).

**US-3 (R1) — Container AI an toàn hơn.** Worker trên VPS chạy với: không quyền Linux đặc biệt, không leo quyền, tối đa 4 GB RAM và 1024 tiến trình.
- Nghiệm thu: deploy thành công, worker VPS vẫn online và CEO vẫn trả lời.

## 3. Ngoài phạm vi lô này
Browser Worker (R5), AI tạo ảnh (R8), Memory nâng cao (R7), các lỗ hổng trong báo cáo rà soát code
(`/mnt/project-files/reviews/socgo-ai-code-review-2026-12-11.md`) sẽ tách thành phiếu riêng.

## 4. Giả định
- "Hạn mức" tính theo **số lượt chạy/ngày**, vì CLI dùng gói thuê bao, không trả số token/chi phí chính xác.
- Ngày tính theo giờ Việt Nam (Asia/Ho_Chi_Minh).
