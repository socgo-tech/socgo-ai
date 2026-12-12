-- =============================================================================
-- SocGO AI Official — Migration 045: Luật dự phòng AI khối Marketing (anh Hải, 12/12/2026)
-- Bản đầy đủ: ceo-knowledge/00-ceo/chon-cong-cu-thuc-thi.md
-- =============================================================================

INSERT INTO public.knowledge (id, company_id, project_id, layer, title, content, tags, version, verified, department_code, usage_score) VALUES
 ('99999999-9999-4999-8999-000000000120', '11111111-1111-4111-8111-111111111111', NULL, 'ceo',
  'Marketing: AI lỗi thì chuyển AI khác, tất cả lỗi thì Claude',
  'Content, ảnh, video của Marketing giao ChatGPT / Gemini / AI Flow. AI nào lỗi, ngắt kết nối hoặc hết hạn mức → hệ thống tự chuyển: content ChatGPT → Gemini → Claude; ảnh Gemini/ChatGPT → Claude (bản thiết kế + prompt); video AI Flow → Gemini Veo → Claude (gói sản xuất: kịch bản phân cảnh + prompt + caption). Không để phiếu nằm chờ, không hỏi lại anh. Báo anh AI nào đã làm.',
  ARRAY['marketing','dự phòng','chatgpt','gemini','flow','claude','video','ảnh'], 1, true, NULL, 5)
ON CONFLICT (id) DO UPDATE SET title = EXCLUDED.title, content = EXCLUDED.content, tags = EXCLUDED.tags, version = public.knowledge.version + 1, verified = true;
