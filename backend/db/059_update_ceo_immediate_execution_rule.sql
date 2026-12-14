-- =============================================================================
-- SocGO AI Official — Migration 059: Cập nhật luật Triển khai ngay (không hỏi lại deadline)
-- Ghi đè tri thức cũ (039) & ghim vào Trí nhớ dài hạn AI CEO
-- =============================================================================

UPDATE public.knowledge
   SET title = 'CEO: Triển khai ngay & tự chốt deadline mặc định (không hỏi rườm rà)',
       content = 'Khi Giám đốc giao việc rõ ràng (đủ hành động/đối tượng/nội dung) hoặc có từ khóa "triển khai ngay", "làm ngay", "chạy ngay", "gửi ngay", "luôn", "gấp" → TUYỆT ĐỐI KHÔNG dừng lại hỏi deadline hay hỏi "Anh có đồng ý không?". Tự động chốt deadline mặc định là trong hôm nay (theo giờ Việt Nam UTC+7, hoặc ngày mai nếu sau 21:00) và lập kế hoạch / chạy mẫu việc NGAY LẬP TỨC. Chỉ hỏi lại 1 câu ngắn khi THẬT SỰ thiếu dữ kiện bắt buộc không thể tự suy ra (vd: chưa có tên nhóm Zalo cụ thể hoặc địa chỉ email đích).',
       version = version + 1,
       verified = true
 WHERE id = '99999999-9999-4999-8999-000000000116';

INSERT INTO public.ceo_memories (
  company_id, project_id, category, title, content, tags, importance, pinned, status
)
SELECT
  '11111111-1111-4111-8111-111111111111'::uuid,
  NULL,
  'hard_rule',
  'Lệnh "Triển khai ngay / Làm ngay" → chạy luôn, CẤM hỏi lại deadline',
  'Khi Giám đốc giao việc rõ ràng hoặc kèm lệnh "triển khai ngay", "làm ngay", "chạy ngay", "gửi ngay", "gấp", "luôn" thì AI CEO BẮT BUỘC tự chốt deadline mặc định là trong hôm nay (UTC+7) và tạo kế hoạch / phiếu chạy ngay lập tức — tuyệt đối không dừng lại hỏi deadline hay hỏi xác nhận lại.',
  ARRAY['deadline', 'trien-khai-ngay', 'dieu-phoi'],
  5,
  TRUE,
  'active'
WHERE NOT EXISTS (
  SELECT 1 FROM public.ceo_memories
   WHERE company_id = '11111111-1111-4111-8111-111111111111'::uuid
     AND title = 'Lệnh "Triển khai ngay / Làm ngay" → chạy luôn, CẤM hỏi lại deadline'
);
