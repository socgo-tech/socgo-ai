-- =============================================================================
-- SocGO AI Official — Migration 046: Tự học, tự nâng cấp (anh Hải, 12/12/2026)
-- Bản đầy đủ: ceo-knowledge/00-ceo/tu-hoc-va-nang-cap.md
-- =============================================================================

INSERT INTO public.knowledge (id, company_id, project_id, layer, title, content, tags, version, verified, department_code, usage_score) VALUES
 ('99999999-9999-4999-8999-000000000121', '11111111-1111-4111-8111-111111111111', NULL, 'ceo',
  'Mục tiêu: mọi AI tự học, thành chuyên gia',
  'Mỗi lần làm sai là một lần nâng cấp để lỗi không lặp lại; lần trước chậm thì lần sau làm nhanh, tốt hơn. Mỗi AI tự học trong phạm vi nghiệp vụ của mình. App tự ghi bài học sau mỗi phiếu ([Bài học – tránh lỗi], [Bài học – làm nhanh hơn], [Kinh nghiệm]) và nạp lại cho đúng AI/phòng; AI bắt buộc áp dụng. CEO: lỗi lặp lần 2 ghi "lỗi lặp", lần 3 đề xuất nâng cấp quy trình; bài học dùng nhiều đưa vào file kỹ năng.',
  ARRAY['tự học','bài học','nâng cấp','chuyên gia'], 1, true, NULL, 5)
ON CONFLICT (id) DO UPDATE SET title = EXCLUDED.title, content = EXCLUDED.content, tags = EXCLUDED.tags, version = public.knowledge.version + 1, verified = true;
