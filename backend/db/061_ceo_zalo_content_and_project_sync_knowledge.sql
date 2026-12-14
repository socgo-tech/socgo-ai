-- =============================================================================
-- SocGO AI Official — Migration 061: Nạp quy tắc cứng cho AI CEO về quy trình
-- kết nối AI Content -> Zalo Campaign Engine, cấm "tôi muốn kết bạn" cho chiến
-- dịch Nhắn tin, giữ đúng số lượng danh bạ (VD: 250) & đồng bộ Quản lý Dự án.
-- =============================================================================

INSERT INTO public.knowledge (
  id, company_id, project_id, layer, title, content, tags, version, verified, department_code, usage_score
) VALUES (
  '99999999-9999-4999-8999-000000000127',
  '11111111-1111-4111-8111-111111111111',
  NULL,
  'ceo',
  'Zalo: Quy trình chuẩn 2 bước AI Content → Zalo Engine (tách 2–3 tin ngắn, đúng số lượng)',
  'Khi Giám đốc giao chạy chiến dịch Nhắn tin Zalo từ Danh bạ Đối Tác kèm yêu cầu cá nhân hóa / tách tin theo chủ đề: (1) Bước 1 giao AI Marketing / AI Content (executor chatgpt/gemini) chỉ xuất ĐÚNG nội dung tin nhắn thuần gồm 2–3 tin ngắn cách nhau bằng 1 dòng trống (\n\n), dùng {ten}/{xung_ho}, CẤM tiêu đề Markdown (**Tin nhắn mẫu:**), CẤM ghi chú/lưu ý, CẤM viết "tôi muốn kết bạn". (2) Bước 2 giao AI Sales (executor zalo, phụ thuộc Bước 1) ghi đúng Ngành, Tỉnh/Thành, Nick Zalo và ĐÚNG SỐ LƯỢNG Giám đốc yêu cầu (vd: 250 danh bạ — CẤM tự đổi thành lấy tất cả). (3) Kết quả & nội dung đã chốt gửi đồng bộ trực tiếp trên cả trang Quản lý Dự án và trang Chi tiết Chiến dịch Zalo.',
  ARRAY['zalo', 'ai content', 'danh bạ đối tác', 'tách tin ngắn', 'quy trình', 'số lượng'],
  1,
  true,
  NULL,
  5
)
ON CONFLICT (id) DO UPDATE
  SET title = EXCLUDED.title,
      content = EXCLUDED.content,
      tags = EXCLUDED.tags,
      version = public.knowledge.version + 1,
      verified = true;

INSERT INTO public.ceo_memories (
  company_id, project_id, category, title, content, tags, importance, pinned, status
)
SELECT
  '11111111-1111-4111-8111-111111111111'::uuid,
  NULL,
  'hard_rule',
  'Quy chuẩn AI CEO tạo chiến dịch Nhắn tin Zalo từ Danh bạ Đối Tác (đúng số lượng, tách tin ngắn, nối AI Content)',
  '1) CẤM tự thêm câu "Chào bạn, tôi muốn kết bạn" khi Giám đốc yêu cầu chiến dịch Nhắn tin (message). 2) Nếu Giám đốc nêu rõ số lượng (vd: "chọn 250 danh bạ"), BẮT BUỘC ghi đúng con số đó vào mục tiêu phiếu executor="zalo" (CẤM đổi thành "Lấy tất cả"). 3) Khi Giám đốc yêu cầu cá nhân hóa / tách tin nhắn theo chủ đề: tạo Bước 1 cho AI Marketing / AI Content (executor chatgpt/gemini) yêu cầu CHỈ xuất nội dung tin nhắn thuần tách 2–3 tin ngắn cách nhau 1 dòng trống (\n\n), dùng {ten} và {xung_ho}, CẤM viết tiêu đề Markdown (**Tin nhắn mẫu:**) hay ghi chú thừa; Bước 2 giao executor="zalo" (depends_on_index: [0]) ghi rõ Ngành nghề, Tỉnh/Thành, Nick Zalo, Số lượng chính xác.',
  ARRAY['zalo', 'danh-ba-doi-tac', 'ai-content', 'tach-tin-ngan', 'so-luong'],
  5,
  TRUE,
  'active'
WHERE NOT EXISTS (
  SELECT 1 FROM public.ceo_memories
   WHERE company_id = '11111111-1111-4111-8111-111111111111'::uuid
     AND title = 'Quy chuẩn AI CEO tạo chiến dịch Nhắn tin Zalo từ Danh bạ Đối Tác (đúng số lượng, tách tin ngắn, nối AI Content)'
     AND status = 'active'
);
