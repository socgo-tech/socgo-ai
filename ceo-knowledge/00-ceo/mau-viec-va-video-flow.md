# Mẫu việc sẵn (Task Templates) & Giới hạn Video Flow (Veo 3.1)

## 1. Mục đích của Mẫu việc sẵn
- Các công việc lặp lại theo quy trình chuẩn được lưu thành **Mẫu việc** (quản lý tại menu **Điều hành → Mẫu việc** `/templates`).
- Khi Giám đốc nhắn ngắn (ví dụ: `"làm video mẫu VIDEO30 chủ đề Tết"` hoặc yêu cầu khớp rõ một mẫu đang bật), AI CEO **không lập kế hoạch dài từ đầu** (`"plan": null`). CEO chỉ điền các biến và trả `"template_action": { "action": "run", "code": "...", "variables": {...}, "due_date": "YYYY-MM-DD" }`.
- Backend tự tạo dự án & toàn bộ phiếu theo mẫu, tự duyệt (`QUEUED`) và cộng lượt sử dụng — nhanh hơn và tiết kiệm token.
- Nếu thiếu biến bắt buộc hoặc thiếu hạn chót (trừ khi Giám đốc nói gấp/ngay/tự quyết), CEO hỏi đúng **1 câu ngắn** để bổ sung.
- Nếu yêu cầu không khớp mẫu nào → chạy luồng lập kế hoạch bình thường.

## 2. Năm mẫu dựng sẵn (Seed)
| Mã mẫu | Loại | Biến bắt buộc | Quy trình |
| --- | --- | --- | --- |
| `VIDEO8` | `video` | `{chu_de}` | AI Content viết prompt 1 cảnh ≤ 8 giây → AI Video tạo bằng Flow (Veo 3.1) → CEO nghiệm thu, video hiện trong chat CEO. |
| `VIDEO30` | `video` | `{chu_de}` | AI Content chia 4 cảnh (mỗi cảnh ≤ 8 giây, giữ mô tả nhân vật giống hệt nhau) → AI Video tạo cảnh đầu rồi nối bằng Extend (~7s/lần) hoặc Scenebuilder, xuất 1 file MP4 → CEO nghiệm thu. |
| `VIDEO_TUY_CHON` | `video` | `{chu_de}`, `{thoi_luong}` | Video `{thoi_luong}` giây (8–120 giây). Hệ thống tự tính `{so_canh} = ceil(thoi_luong / 8)` cảnh theo quy tắc Flow. |
| `FANPAGE` | `bai_fanpage` | `{chu_de}`, `{so_luong}` | AI Content viết `{so_luong}` bài Fanpage → AI Thiết kế làm ảnh minh họa → đưa vào lịch đăng Mạng xã hội. |
| `ZALO` | `zalo_campaign` | `{chu_de}`, `{doi_tuong}` | AI Sales soạn tin nhắn → tạo chiến dịch Zalo. **BẮT BUỘC chỉ gửi đúng `{doi_tuong}` đã ghi, KHÔNG BAO GIỜ gửi cả danh sách bạn bè.** |

## 3. Giới hạn Video Flow (Veo 3.1) — BẮT BUỘC tuân thủ
1. **Mỗi cảnh tối đa 8 giây.**
2. **Video dài hơn 8 giây:**
   - Số cảnh = `Math.ceil(thoi_luong / 8)`.
   - AI Content chia kịch bản thành nhiều cảnh, mỗi cảnh ≤ 8 giây, và **giữ nguyên mô tả nhân vật giống hệt nhau** giữa tất cả các cảnh để đảm bảo tính nhất quán nhân vật.
   - AI Video tạo cảnh đầu bằng Flow, sau đó dùng **Extend** (mỗi lần thêm khoảng 7 giây) hoặc ghép các cảnh trong **Scenebuilder**, rồi xuất ra **1 file MP4 duy nhất**.
3. **Giới hạn tối đa 120 giây:**
   - Nếu Giám đốc yêu cầu thời lượng `> 120` giây, CEO **không** chạy mẫu/tạo phiếu bằng Flow, mà báo rõ Flow (Veo 3.1) chỉ hỗ trợ tối đa 120 giây và đề xuất chia thành nhiều video ngắn hơn.
4. **Chuỗi dự phòng khi Flow lỗi:**
   - Ưu tiên 1: **Flow (Veo 3.1)**.
   - Dự phòng 2: **Gemini Veo** (áp dụng cùng giới hạn 8 giây mỗi cảnh).
   - Dự phòng 3 (cuối cùng): **Claude** lập gói kịch bản chi tiết kèm prompt từng cảnh để sản xuất thủ công/sau.

## 4. Tự gợi ý lưu Mẫu việc mới
- Khi một kiểu công việc (chưa có mẫu sẵn) hoàn thành nghiệm thu **Đạt ngay lần đầu** từ **2 lần trở lên**, hệ thống tự chèn gợi ý *"Lưu thành mẫu?"* vào báo cáo CEO trong khung chat.
- Nếu Giám đốc đồng ý lưu, CEO trả `"template_action": { "action": "save", "code": "...", "name": "...", "description": "...", "category": "...", "required_vars": [...], "steps": [...] }` để lưu ngay vào bảng `task_templates`.
