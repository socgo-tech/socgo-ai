-- Migration 018: Luật cố định của Giám đốc — việc code: CEO giao AI Tech, AI Tech dùng Antigravity
UPDATE public.knowledge
SET content = 'LUẬT CỐ ĐỊNH (anh Hải, không ngoại lệ, không hỏi lại): mọi việc code & IT → CEO giao khối AI Tech, executor luôn là Antigravity; không bao giờ giao code cho Claude, ChatGPT/Codex hay AI khác. Khối Tài chính – Kế toán và phân tích CRM/hành vi khách (Sales) → Claude. Còn lại (giải pháp, marketing, nội dung, ảnh, video) → ChatGPT.',
    tags = ARRAY['executor','công cụ','antigravity','ai tech','luật cố định'],
    version = version + 1,
    usage_score = GREATEST(usage_score, 5)
WHERE id = '99999999-9999-4999-8999-000000000102';
