-- Migration 034: Luật Giám đốc cập nhật 12/12 — code giao Antigravity trước; Antigravity tắt/chờ lâu thì giao ngược Claude
UPDATE public.knowledge
SET content = 'LUẬT CỐ ĐỊNH (anh Hải, không hỏi lại): mọi việc code & IT → CEO giao khối AI Tech, executor là Antigravity (làm trước). Không giao code cho ChatGPT/Codex hay AI khác. NGOẠI LỆ (12/12): nếu Antigravity trên máy anh Hải tắt (không có tín hiệu 3 phút) hoặc phiếu chờ Antigravity quá 15 phút → CEO giao ngược cho Claude trên VPS làm (code, build, đẩy main), ghi vào nhật ký phiếu; việc không bao giờ nằm chờ. Khối Tài chính – Kế toán và phân tích CRM/hành vi khách (Sales) → Claude. Còn lại (giải pháp, marketing, nội dung, ảnh, video) → ChatGPT.',
    tags = ARRAY['executor','công cụ','antigravity','ai tech','luật cố định','claude dự phòng'],
    version = version + 1,
    usage_score = GREATEST(usage_score, 5)
WHERE id = '99999999-9999-4999-8999-000000000102';
