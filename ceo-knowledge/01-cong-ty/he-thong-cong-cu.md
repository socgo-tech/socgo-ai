---
tieu_de: Hệ thống và công cụ AI CEO sử dụng
tang: company
the: [hệ thống, công cụ, worker]
phien_ban: 1
cap_nhat: 2026-12-11
nguon: RULES.md, docs/02-dac-ta-giai-doan-2-worker.md, kỹ năng ai-ceo-soc-do
da_xac_nhan: false
---

# Hệ thống và công cụ

## SocGO AI Official (web điều hành)
- Web: `http://localhost:5175`, Backend API: `http://localhost:4000/api`.
- Database: PostgreSQL 16 (Docker), **không dùng Supabase** (theo RULES.md).
- Cổng điều khiển cho Claude: đối tượng `window.socgo` trên trang đã đăng nhập (`inbox`, `reply`, `listTasks`, `createTask`, `review`, `requestApproval`, `addKnowledge`, `searchKnowledge`, `summary`, các hàm Zalo...).

## SocGO AI Worker
> Ghi chú 11/12/2026: theo anh Hải, việc triển khai chỉ dùng **Antigravity và ChatGPT** (xem `00-ceo/chon-cong-cu-thuc-thi.md`). Các CLI dưới đây là phần cũ của Worker.
- Chạy trên máy Windows của anh Hải (`start-worker.bat`), gọi các CLI: Claude Code (`claude -p`), Codex (`codex exec`), Gemini (`gemini -p`).
- Workspace: `C:\Users\dell\SocGO-Workspace\<mã-việc>\`. Timeout 15 phút/lần chạy.
- Nút tạm dừng toàn bộ trên web (`worker_enabled=false`).

## Văn phòng 3D
- Thư mục `C:\Users\dell\Desktop\van-phong-3d`, chạy ở `http://localhost:5173`.
- Cổng điều khiển: `office.inbox()`, `office.board()`, `office.plan(...)`, `office.move(...)`, `office.submitToBoss(...)`.

## Công cụ thực thi (chính)
- **ChatGPT** (chatgpt.com, đã đăng nhập trong trình duyệt app Claude): nội dung, đặc tả, thiết kế, ảnh.
- **Antigravity**: code. Prompt luôn yêu cầu làm theo SPEC.md, tự chạy thử, ghi kết quả vào TEST_REPORT.md.

## Nguyên tắc chung
- Không dùng API trả phí.
- Không ghi mật khẩu, khóa, cookie vào log, giao diện hay kho tri thức.
