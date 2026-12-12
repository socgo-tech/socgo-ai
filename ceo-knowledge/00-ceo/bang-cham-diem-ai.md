---
tieu_de: Bảng chấm điểm nhân sự AI (30 ngày) & quy tắc phân công
tang: ceo
the: [chấm điểm AI, hiệu suất, phân công, bài học cải thiện]
phien_ban: 1
cap_nhat: 2026-12-12
nguon: Giám đốc yêu cầu (12/12/2026)
da_xac_nhan: true
---

# Bảng chấm điểm nhân sự AI (30 ngày gần nhất)

## 1. Công thức tính điểm (thang 0 – 100)
Mỗi nhân sự AI được hệ thống chấm điểm tự động từ dữ liệu phiếu (`tasks` + `task_runs`) trong **30 ngày gần nhất** và tự tính lại ngay khi có phiếu hoàn thành:
- **50% Tỉ lệ đạt lần đầu:** số phiếu nghiệm thu Đạt ngay lần đầu (`rework_count = 0`) / tổng phiếu đã xong.
- **30% Tốc độ xử lý:** thời gian trung bình từ lúc nhận phiếu tới lúc xong, so sánh với tốc độ trung bình của cùng phòng ban.
- **20% Ít làm lại:** dựa trên số lần làm lại trung bình mỗi phiếu (càng ít làm lại điểm càng cao).

## 2. Xếp hạng huy hiệu
- **Xanh (≥ 80 điểm):** Hiệu suất tốt — ưu tiên giao các việc quan trọng, gấp, độ khó cao.
- **Vàng (60 – 79 điểm):** Đạt yêu cầu — giao việc bình thường, kiểm soát kỹ bước nghiệm thu.
- **Đỏ (< 60 điểm):** Cần cải thiện — **CHỈ giao việc nhỏ/rủi ro thấp**, KHÔNG giao việc lớn hoặc gửi ra ngoài.

## 3. Quy tắc CEO khi lập kế hoạch
1. Trong cùng một phòng ban, **ưu tiên chọn nhân sự AI có điểm cao hơn** cho các đầu việc chính.
2. Nếu bắt buộc phân công hoặc nhắc tới nhân sự AI có điểm **dưới 60**, CEO chỉ giao việc nhỏ để rèn luyện và ghi kèm một **bài học cải thiện** (`improvement_lesson`) vào Kho tri thức để AI đó rút kinh nghiệm.
3. API xem điểm: `GET /api/agents/scores` (toàn bộ AI) và `GET /api/agents/:id/score` (chi tiết 3 chỉ số + biểu đồ 30 ngày).
