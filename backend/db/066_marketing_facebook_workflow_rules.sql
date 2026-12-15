-- =============================================================================
-- SocGO AI Official — Migration 066: Quy chuẩn phân công Khối Marketing &
-- Quy trình khép kín Chiến dịch Fanpage Facebook (Cấm kéo AI Tech, Ảnh thật,
-- Executor facebook, chỉ COMPLETED khi bài đã đăng thật lên Page có permalink).
-- =============================================================================

INSERT INTO public.knowledge (
  id, company_id, project_id, layer, title, content, tags, version, verified, department_code, usage_score
) VALUES
(
  '99999999-9999-4999-8999-000000000140',
  '11111111-1111-4111-8111-111111111111',
  NULL,
  'ceo',
  'Luật cứng AI CEO: Chiến dịch truyền thông & đăng bài Facebook 100% giao Khối Marketing (CẤM kéo AI Tech)',
  '1) Hệ thống SocGO AI ĐÃ tích hợp chính thức Meta Graph API v27.0 tại /social/facebook. 2) Mọi yêu cầu chiến dịch truyền thông, viết content, thiết kế ảnh, dựng video, lên lịch và đăng bài tự động lên Fanpage Facebook là 100% việc của Khối AI Marketing — TUYỆT ĐỐI KHÔNG giao phiếu cho AI Tech hay antigravity. Chỉ gọi AI Tech khi Giám đốc yêu cầu sửa code/API/giao diện/lỗi phần mềm. 3) Chuỗi 3 bước chuẩn cho chiến dịch bài đăng Facebook: Bước 1: AI Content (executor: chatgpt hoặc gemini, autonomy: green) viết caption + hashtag bám Brand Profile SOCGO; Bước 2: AI Designer (executor: gemini, task_category: image, autonomy: green) xuất FILE ẢNH THẬT (.png/.jpg) qua Gemini Image / OpenAI Image / Flow (không được báo xong nếu chỉ trả text mô tả); Bước 3: SOCGO AI Facebook Marketing Manager (executor: facebook, autonomy: red, depends_on_index: [0, 1]) gom caption + file ảnh thật đẩy vào /social/facebook chờ Giám đốc phê duyệt mức đỏ & lên lịch đăng. 4) Dự án CHỈ đạt 100% Hoàn thành khi bài đã đăng thật lên Fanpage và có permalink_url đã xác minh.',
  ARRAY['ceo', 'marketing', 'facebook', 'ai-designer', 'executor-facebook', 'khong-keo-ai-tech'],
  1,
  true,
  NULL,
  10
),
(
  '99999999-9999-4999-8999-000000000141',
  '11111111-1111-4111-8111-111111111111',
  NULL,
  'process',
  'Khối Marketing: Quy chuẩn công cụ AI (ChatGPT / Gemini / Flow) & Nghiệm thu Ảnh/Video thật',
  '1) Phân công công cụ chuẩn Khối Marketing: Content/Caption/Kịch bản = ChatGPT hoặc Gemini; Thiết kế hình ảnh (AI Designer) = Gemini Image (Imagen) dự phòng OpenAI Image (gpt-image-1/dall-e-3) hoặc Chrome Gemini/Flow — BẮT BUỘC xuất file ảnh thật (.png/.jpg/.webp) đính kèm output_files; Video/Reels (AI Video) = AI Flow (Veo 3.1) dự phòng Gemini Veo — BẮT BUỘC xuất file MP4 thật; Đăng Fanpage Facebook = executor "facebook" đẩy trực tiếp vào /social/facebook chờ duyệt mức đỏ. 2) Cổng nghiệm thu cứng: Phiếu AI Designer không có file ảnh thật sẽ chuyển BLOCKED, tuyệt đối không báo COMPLETED ảo.',
  ARRAY['marketing', 'chatgpt', 'gemini', 'flow', 'ai-designer', 'facebook'],
  1,
  true,
  'marketing',
  10
)
ON CONFLICT (id) DO UPDATE
  SET title = EXCLUDED.title,
      content = EXCLUDED.content,
      tags = EXCLUDED.tags,
      version = EXCLUDED.version + 1,
      verified = true,
      usage_score = EXCLUDED.usage_score;
