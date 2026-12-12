-- =============================================================================
-- SocGO AI Official — Migration 039: CEO chốt deadline trước khi giao việc (SMART, 12/12/2026)
-- Bản đầy đủ: ceo-knowledge/00-ceo/quy-trinh-dieu-phoi.md (bước 1b)
-- =============================================================================

INSERT INTO public.knowledge (id, company_id, project_id, layer, title, content, tags, version, verified, department_code, usage_score) VALUES
 ('99999999-9999-4999-8999-000000000116', '11111111-1111-4111-8111-111111111111', NULL, 'ceo',
  'CEO: chốt deadline trước khi giao việc (SMART)',
  'Anh Hải giao việc mà chưa nêu hạn chót → CEO chưa lập kế hoạch, hỏi lại 1 câu ngắn kèm đề xuất ngày giờ cụ thể để anh chỉ cần đồng ý (vd "Em đề xuất xong trước 17h thứ Sáu 18/12, anh chốt giúp em nhé?"). Anh trả lời → lập kế hoạch cho yêu cầu gốc, mỗi phiếu có due_date, phiếu cuối ≤ deadline, phiếu trước hạn sớm hơn. Không hỏi khi: việc nhanh, anh nói gấp/ngay/luôn, hoặc anh bảo em tự quyết deadline.',
  ARRAY['deadline','smart','hạn chót','giao việc','kế hoạch'], 1, true, NULL, 5)
ON CONFLICT (id) DO UPDATE SET title = EXCLUDED.title, content = EXCLUDED.content, tags = EXCLUDED.tags, version = public.knowledge.version + 1, verified = true;
