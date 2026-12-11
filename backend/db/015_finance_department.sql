-- =============================================================================
-- SocGO AI Official — Migration 015: Khối Tài chính – Kế toán
-- Thêm phòng thứ 4 (finance) và 3 nhân sự AI. Kiến thức: ceo-knowledge/02-phong-ban/tai-chinh-ke-toan/
-- Kèm AI Giám đốc dự án (trực thuộc AI CEO): dự án liên phòng, pháp lý, hợp đồng.
-- =============================================================================

INSERT INTO public.departments (id, company_id, code, name, description, color)
VALUES (
  '22222222-2222-4222-8222-000000000004',
  '11111111-1111-4111-8111-111111111111',
  'finance',
  'AI Tài chính – Kế toán',
  'Thuế, hóa đơn, đối soát chuyến, chia sẻ doanh thu đối tác, báo cáo tài chính.',
  'green'
)
ON CONFLICT (company_id, code) DO NOTHING;

INSERT INTO public.agents (id, company_id, department_id, name, role, skills, tools, status, manager_agent_id, created_by)
SELECT v.id::uuid, '11111111-1111-4111-8111-111111111111', d.id, v.name, v.role, v.skills, v.tools, 'active', v.manager::uuid, 'director'
FROM (VALUES
  ('33333333-3333-4333-8333-000000000015', 'AI Tài chính', 'Trưởng phòng Tài chính – Kế toán',
   ARRAY['Chính sách thuế vận tải & nền tảng', 'Kiểm soát doanh thu và chi phí', 'Báo cáo tài chính cho Giám đốc'],
   ARRAY['Claude'], '33333333-3333-4333-8333-000000000001'),
  ('33333333-3333-4333-8333-000000000016', 'AI Kế toán thuế', 'Thuế & hóa đơn',
   ARRAY['Tính VAT/TNCN theo luồng chuyến', 'Ma trận hóa đơn', 'Rà soát căn cứ pháp lý'],
   ARRAY['Claude'], '33333333-3333-4333-8333-000000000015'),
  ('33333333-3333-4333-8333-000000000017', 'AI Đối soát', 'Đối soát chuyến & chia sẻ doanh thu đối tác',
   ARRAY['Đối soát giao dịch – hóa đơn – ngân hàng', 'Tính chia sẻ doanh thu Partner/Taxi/HTX', 'Theo dõi affiliate 0,5%'],
   ARRAY['Claude'], '33333333-3333-4333-8333-000000000015')
) AS v(id, name, role, skills, tools, manager)
JOIN public.departments d
  ON d.company_id = '11111111-1111-4111-8111-111111111111' AND d.code = 'finance'
ON CONFLICT (id) DO NOTHING;

-- AI Giám đốc dự án (không thuộc phòng nào, báo cáo AI CEO)
INSERT INTO public.agents (id, company_id, department_id, name, role, skills, tools, status, manager_agent_id, created_by) VALUES
  ('33333333-3333-4333-8333-000000000018', '11111111-1111-4111-8111-111111111111', NULL, 'AI Giám đốc dự án',
   'Quản lý dự án liên phòng, pháp lý & hợp đồng',
   ARRAY['Điều phối dự án liên phòng', 'Ma trận pháp lý và hợp đồng', 'Theo dõi tiến độ & rủi ro'],
   ARRAY['ChatGPT'], 'active', '33333333-3333-4333-8333-000000000001', 'director')
ON CONFLICT (id) DO NOTHING;

-- Khối Sales: phân tích CRM & hành vi khách giao Claude (anh Hải, 11/12/2026)
UPDATE public.agents
SET skills = CASE WHEN 'Phân tích CRM & hành vi khách' = ANY(skills) THEN skills ELSE skills || ARRAY['Phân tích CRM & hành vi khách'] END,
    tools = ARRAY['Claude', 'ChatGPT', 'CRM']
WHERE id IN ('33333333-3333-4333-8333-000000000012', '33333333-3333-4333-8333-000000000013', '33333333-3333-4333-8333-000000000014');
