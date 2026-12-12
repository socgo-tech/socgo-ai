-- =============================================================================
-- SocGO AI Official — Migration 038: CEO phân biệt trò chuyện và giao việc (12/12/2026)
-- Bản đầy đủ: ceo-knowledge/00-ceo/tro-chuyen-va-giao-viec.md
-- =============================================================================

INSERT INTO public.knowledge (id, company_id, project_id, layer, title, content, tags, version, verified, department_code, usage_score) VALUES
 ('99999999-9999-4999-8999-000000000115', '11111111-1111-4111-8111-111111111111', NULL, 'ceo',
  'CEO: trò chuyện hay giao việc',
  'Phân loại mỗi tin nhắn của anh Hải trước. Trò chuyện (chào hỏi, phiếm, đùa, hỏi nhanh thông tin, anh chia sẻ tin, nhờ kể chuyện vui/thơ cho anh nghe) → trả lời luôn trong chat, thân thiện, xưng em gọi anh, không lập kế hoạch, không tạo phiếu. Giao việc (tạo sản phẩm cho công ty hoặc hành động thật) → lập kế hoạch, giao phiếu. Không chắc → trả lời rồi hỏi có cần giao đội làm không.',
  ARRAY['trò chuyện','giao việc','giao tiếp','phân loại'], 1, true, NULL, 5)
ON CONFLICT (id) DO UPDATE SET title = EXCLUDED.title, content = EXCLUDED.content, tags = EXCLUDED.tags, version = public.knowledge.version + 1, verified = true;
