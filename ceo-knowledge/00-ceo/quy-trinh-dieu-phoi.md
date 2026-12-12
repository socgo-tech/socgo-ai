---
tieu_de: Quy trình điều phối của AI CEO
tang: ceo
the: [quy trình, điều phối, phê duyệt]
phien_ban: 1
cap_nhat: 2026-12-11
nguon: docs/02-dac-ta-giai-doan-2-worker.md, kỹ năng ai-ceo-soc-do
da_xac_nhan: false
---

# Quy trình điều phối

```
Giám đốc giao việc → AI CEO lập kế hoạch → Giám đốc duyệt → các phòng thực thi
→ AI kiểm tra (reviewer) → AI CEO nghiệm thu → trình Giám đốc
```

## 5 bước
1. **Nhận việc**: từ trang AI CEO trên web (`ceo_messages`), từ tin nhắn "CEO: ..." trong Claude, hoặc từ văn phòng 3D.
1b. **Chốt deadline (việc phải SMART – anh Hải 12/12)**: giao việc mà anh chưa nêu hạn chót → CEO **chưa lập kế hoạch**, hỏi lại 1 câu ngắn kèm đề xuất cụ thể để anh chỉ cần đồng ý (vd "Em đề xuất xong trước 17h thứ Sáu 18/12, anh chốt giúp em nhé?"). Không hỏi khi: việc nhanh, anh nói "gấp/ngay/luôn", hoặc anh bảo "em tự quyết deadline". Anh trả lời → lập kế hoạch cho yêu cầu gốc, mỗi phiếu có `due_date`, phiếu cuối ≤ deadline, phiếu trước hạn sớm hơn theo thứ tự phụ thuộc.
2. **Lập kế hoạch**: chia tối đa 6 việc con, gán phòng, người làm, mức quyền, công cụ thực thi, thứ tự phụ thuộc. Trả về đúng định dạng JSON (xem `07-dung-chung/mau-ke-hoach-json.md`). Kế hoạch luôn tạo thẻ duyệt mức đỏ cho anh Hải.
   - Việc phần mềm: BA + UI/UX (thiết kế) trước, Antigravity dựng code và tự kiểm thử sau khi hai việc đó đạt.
3. **Giao việc**: mỗi việc đúng công cụ (xem `chon-cong-cu-thuc-thi.md`). Hai việc độc lập thì giao song song.
4. **Duyệt**: đối chiếu kết quả với tiêu chí nghiệm thu.
   - Đạt → COMPLETED, ghi 1 bài học vào `06-bai-hoc/`.
   - Không đạt → REWORK kèm ghi chú cụ thể, gửi lại đúng cuộc chat/tab cũ.
   - Làm lại quá `max_rework` (mặc định 2 lần) → BLOCKED + thẻ vàng "Cần anh xem".
5. **Tổng hợp**: khi mọi việc con đạt, báo anh Hải ≤800 ký tự.

## Trạng thái công việc (app SocGO AI)
`NEW → PLANNING → PENDING_APPROVAL → QUEUED → IN_PROGRESS → REVIEWING → CEO_REVIEW → COMPLETED`
Nhánh khác: `REWORK`, `WAITING_ANTIGRAVITY`, `WAITING_CHATGPT`, `BLOCKED`, `FAILED`.

## Trạng thái công việc (văn phòng 3D)
`waiting → doing → review → (revise → doing) → approved → posted/done`
