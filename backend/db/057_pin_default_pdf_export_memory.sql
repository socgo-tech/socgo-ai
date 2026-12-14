-- ============================================================================
-- 057_pin_default_pdf_export_memory.sql
-- Ghim quy tac cung vao bo nho AI CEO: Mac dinh xuat file ket qua dang PDF.
-- ============================================================================

INSERT INTO public.ceo_memories (
  company_id, project_id, category, title, content, tags, importance, pinned, status
)
SELECT
  '11111111-1111-4111-8111-111111111111'::uuid,
  NULL,
  'hard_rule',
  'Mặc định xuất file kết quả dưới dạng PDF (không gửi file .md thô)',
  'Mọi báo cáo, tài liệu, kế hoạch, nội dung bàn giao xuất file cho Giám đốc BẮT BUỘC mặc định xuất dưới dạng file PDF trình bày sạch đẹp (tiếng Việt chuẩn font), không gửi file .md thô trừ khi Giám đốc yêu cầu rõ định dạng khác (Word/Excel/Markdown).',
  ARRAY['pdf', 'xuat-file', 'bao-cao'],
  5,
  TRUE,
  'active'
WHERE NOT EXISTS (
  SELECT 1
    FROM public.ceo_memories m
   WHERE m.company_id = '11111111-1111-4111-8111-111111111111'::uuid
     AND m.title = 'Mặc định xuất file kết quả dưới dạng PDF (không gửi file .md thô)'
     AND m.status = 'active'
);
