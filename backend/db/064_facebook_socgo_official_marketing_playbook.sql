-- =============================================================================
-- SocGO AI Official — Migration 064: Nạp quy chuẩn quản trị Fanpage chính thức
-- https://www.facebook.com/socgo.official/ cho AI CEO & Phòng Marketing,
-- kèm 3 Mẫu việc chuẩn (FB_SOCGO_POST, FB_SOCGO_REELS, FB_SOCGO_WEEKLY_PLAN).
-- =============================================================================

INSERT INTO public.knowledge (
  id, company_id, project_id, layer, title, content, tags, version, verified, department_code, usage_score
) VALUES
(
  '99999999-9999-4999-8999-000000000136',
  '11111111-1111-4111-8111-111111111111',
  NULL,
  'ceo',
  'Fanpage chính thức SocGO Official (facebook.com/socgo.official): Phân công Phòng Marketing & Quy trình vận hành',
  '1) Fanpage chính thức: https://www.facebook.com/socgo.official/ (giao trực tiếp cho Phòng Marketing vận hành qua Kênh Mạng xã hội > Facebook, kết nối bằng Graph API v21.0 System User Token không hết hạn với 3 quyền pages_show_list, pages_read_engagement, pages_manage_posts). 2) Cơ chế xuất bản: mọi bài đăng công khai lên Fanpage đi qua Kho bài đăng (/social/posts) -> Phê duyệt (hoặc Tự duyệt theo cấu hình) -> Hệ thống tự đăng đúng giờ vàng và tự kéo chỉ số Like/Comment/Share mỗi 30 phút. 3) Phân công: AI Marketing lập lịch tuần & đọc báo cáo sáng Thứ 2; AI Content viết caption/kịch bản; AI Designer làm ảnh/carousel đúng Logo Khách hàng SocGO; AI Video dựng Reels 15-30s.',
  ARRAY['facebook', 'fanpage', 'socgo.official', 'marketing', 'ceo', 'quy-trinh'],
  1,
  true,
  NULL,
  5
),
(
  '99999999-9999-4999-8999-000000000137',
  '11111111-1111-4111-8111-111111111111',
  NULL,
  'process',
  'Phòng Marketing: Playbook nội dung, 4 trụ cột & lịch đăng 7 ngày Fanpage SocGO Official',
  '1) 4 trụ cột nội dung chuẩn cho facebook.com/socgo.official: (a) Chuyển đổi Khách đi xe 40% (Hẹn giờ đi – Chọn giá tốt, Tài xế Chuẩn Gu, AI Match chiều về, tuyến trọng điểm HN↔Nội Bài/Hải Phòng/Quảng Ninh/Ninh Bình); (b) Tuyển Tài xế & Đối tác HTX 25% (tài xế nhận 81%, thưởng giới thiệu 0,5%, Taxi/HTX 2%–2,5%); (c) Cẩm nang & Khám phá du lịch 20%; (d) Thương hiệu & Bằng chứng xã hội 15%. 2) Lịch vàng 5–7 bài/tuần (giới hạn an toàn 3–5 bài/ngày): T2 08:30 (Đặt xe đi làm/sân bay), T3 11:30 (Tuyển tài xế), T4 19:30 (Reels tính năng), T5 11:30 (Cẩm nang tuyến), T6 17:30 (Đặt xe cuối tuần), T7 09:00 (Reels/Review), CN 19:30 (Tương tác/Hỏi đáp). 3) Chuẩn thương hiệu: bài khách đi xe dùng Logo Khách hàng SocGO, bài tuyển tài xế dùng Logo Driver; hashtag chuẩn #SocGO #HenGioDiChonGiaTot #XeGhep #XeSanBay.',
  ARRAY['facebook', 'socgo.official', 'marketing', 'content', 'lich-dang', 'reels'],
  1,
  true,
  'marketing',
  5
)
ON CONFLICT (id) DO UPDATE
  SET title = EXCLUDED.title,
      content = EXCLUDED.content,
      tags = EXCLUDED.tags,
      department_code = EXCLUDED.department_code,
      version = public.knowledge.version + 1,
      verified = true;

INSERT INTO public.ceo_memories (
  company_id, project_id, category, title, content, tags, importance, pinned, status
)
SELECT
  '11111111-1111-4111-8111-111111111111'::uuid,
  NULL,
  'hard_rule',
  'Quản trị Fanpage Facebook SocGO Official (facebook.com/socgo.official) thuộc Phòng Marketing',
  'Fanpage chính thức https://www.facebook.com/socgo.official/ do Phòng Marketing phụ trách vận hành (AI Marketing điều phối, AI Content viết bài, AI Designer thiết kế ảnh chuẩn Logo SocGO, AI Video dựng Reels 15-30s). Chia 4 trụ cột: Khách đi xe 40% · Tuyển tài xế/HTX 25% · Cẩm nang tuyến 20% · Thương hiệu/Review 15%. Xuất bản qua Kho bài đăng Facebook Graph API (/social/posts), lịch chuẩn 5-7 bài/tuần (trong đó ≥2 Reels), báo cáo KPI tương tác sáng Thứ 2 hàng tuần.',
  ARRAY['facebook', 'socgo.official', 'marketing', 'fanpage'],
  5,
  TRUE,
  'active'
WHERE NOT EXISTS (
  SELECT 1 FROM public.ceo_memories
   WHERE company_id = '11111111-1111-4111-8111-111111111111'::uuid
     AND title = 'Quản trị Fanpage Facebook SocGO Official (facebook.com/socgo.official) thuộc Phòng Marketing'
     AND status = 'active'
);

INSERT INTO public.task_templates (
  code, name, description, category, steps, estimated_minutes, required_vars, enabled
) VALUES
(
  'FB_SOCGO_POST',
  'Soạn & đăng bài Fanpage SocGO Official (Chữ + Ảnh)',
  'Phòng Marketing soạn nội dung chuẩn thương hiệu, thiết kế ảnh minh họa và đưa vào Kho bài đăng để tự động đăng lên facebook.com/socgo.official.',
  'bai_fanpage',
  '[
    {
      "title": "Soạn caption bài Fanpage SocGO Official: {chu_de}",
      "department": "AI Marketing",
      "assignee_name": "AI Content",
      "executor": "chatgpt",
      "prompt_template": "Soạn 1 bài đăng Facebook hoàn chỉnh cho Fanpage chính thức SocGO Official (https://www.facebook.com/socgo.official/) về chủ đề: {chu_de}. Giọng văn gần gũi, rõ lợi ích, bám khẩu hiệu \"Hẹn giờ đi – Chọn giá tốt\", có CTA tải App / nhắn tin và 4-5 hashtag chuẩn (#SocGO #HenGioDiChonGiaTot). Kèm 1 mô tả ngắn ý tưởng hình ảnh minh họa cho AI Designer.",
      "expected_output": "Bài đăng Facebook hoàn chỉnh sẵn sàng xuất bản + brief ảnh 1-2 dòng cho AI Designer.",
      "autonomy": "green",
      "depends_on_index": []
    },
    {
      "title": "Thiết kế ảnh bài Fanpage SocGO Official: {chu_de}",
      "department": "AI Marketing",
      "assignee_name": "AI Designer",
      "executor": "gemini",
      "prompt_template": "Dựa trên nội dung và brief ảnh từ bước trước về \"{chu_de}\", thiết kế 1 ảnh vuông/4:5 sắc nét, hiện đại theo nhận diện thương hiệu SocGO (tông xanh dương #0056E0 & cam #F9A10B, sạch sẽ, không rối chữ) để đăng kèm bài trên Fanpage SocGO Official.",
      "expected_output": "1 tệp hình ảnh thiết kế chuẩn kích thước Facebook sẵn sàng đính kèm bài đăng.",
      "autonomy": "green",
      "depends_on_index": [0]
    },
    {
      "title": "Lên lịch đăng lên Fanpage SocGO Official: {chu_de}",
      "department": "AI Marketing",
      "assignee_name": "AI Marketing",
      "executor": "claude",
      "prompt_template": "Tổng hợp caption bước 1 và ảnh bước 2, kiểm tra chuẩn thương hiệu SocGO (không sai chính sách cước/logo) và tạo bài chờ xuất bản trong Kho bài đăng Facebook cho Page SocGO Official (https://www.facebook.com/socgo.official/) vào khung giờ vàng gần nhất.",
      "expected_output": "Bài đăng đã được đưa vào lịch xuất bản Facebook Page SocGO Official chờ duyệt/tự đăng.",
      "autonomy": "red",
      "depends_on_index": [0, 1]
    }
  ]'::jsonb,
  15,
  ARRAY['chu_de'],
  TRUE
),
(
  'FB_SOCGO_REELS',
  'Sản xuất & đăng Video Reels Fanpage SocGO Official',
  'Lên kịch bản ngắn 15–30s, dựng video MP4 bằng AI Flow và chuẩn bị đăng Reels lên facebook.com/socgo.official.',
  'bai_fanpage',
  '[
    {
      "title": "Viết kịch bản Reels & caption Fanpage SocGO Official: {chu_de}",
      "department": "AI Marketing",
      "assignee_name": "AI Content",
      "executor": "chatgpt",
      "prompt_template": "Viết kịch bản video ngắn Reels (15-24 giây, chia 2-3 cảnh mỗi cảnh <= 8 giây, giữ đồng nhất nhân vật) và caption ngắn hấp dẫn kèm hashtag chuẩn cho Fanpage SocGO Official (https://www.facebook.com/socgo.official/) về chủ đề: {chu_de}.",
      "expected_output": "Kịch bản phân cảnh Reels + prompt tạo video + caption đăng Facebook Reels.",
      "autonomy": "green",
      "depends_on_index": []
    },
    {
      "title": "Dựng video MP4 Reels bằng AI Flow: {chu_de}",
      "department": "AI Marketing",
      "assignee_name": "AI Video",
      "executor": "flow",
      "prompt_template": "Dùng kịch bản từ bước trước về \"{chu_de}\" để tạo 1 video MP4 ngắn (tỷ lệ dọc/chuẩn Reels) bằng AI Flow (dự phòng Gemini Veo -> Claude gói sản xuất). Xuất file MP4 sẵn sàng đăng lên Fanpage SocGO Official.",
      "expected_output": "1 tệp video MP4 hoàn chỉnh cho Facebook Reels.",
      "autonomy": "green",
      "depends_on_index": [0]
    },
    {
      "title": "Lên lịch đăng Reels lên Fanpage SocGO Official: {chu_de}",
      "department": "AI Marketing",
      "assignee_name": "AI Marketing",
      "executor": "claude",
      "prompt_template": "Kiểm duyệt video bước 2 + caption bước 1 và lên lịch xuất bản lên Fanpage SocGO Official (https://www.facebook.com/socgo.official/) vào khung giờ vàng (19:30 hoặc 09:00 cuối tuần).",
      "expected_output": "Bài Reels đã lên lịch xuất bản trên Fanpage SocGO Official.",
      "autonomy": "red",
      "depends_on_index": [0, 1]
    }
  ]'::jsonb,
  25,
  ARRAY['chu_de'],
  TRUE
),
(
  'FB_SOCGO_WEEKLY_PLAN',
  'Lập kế hoạch & lịch đăng 7 ngày Fanpage SocGO Official',
  'AI Marketing lập kế hoạch nội dung 7 ngày theo đúng 4 trụ cột chuẩn cho facebook.com/socgo.official để Giám đốc duyệt.',
  'bai_fanpage',
  '[
    {
      "title": "Lập kế hoạch nội dung 7 ngày Fanpage SocGO Official: {chu_de}",
      "department": "AI Marketing",
      "assignee_name": "AI Marketing",
      "executor": "chatgpt",
      "prompt_template": "Lập kế hoạch nội dung 7 ngày (Thứ 2 đến Chủ nhật) cho Fanpage chính thức SocGO Official (https://www.facebook.com/socgo.official/) với trọng tâm tuần này: {chu_de}. Bám sát 4 trụ cột (Khách đi xe 40%, Tuyển tài xế/HTX 25%, Cẩm nang tuyến trọng điểm 20%, Thương hiệu/Tương tác 15%), tối thiểu 2 bài Reels, ghi rõ: Thứ · Giờ vàng · Trụ cột · Tiêu đề · Định dạng (Ảnh/Carousel/Reels) · CTA · Nhân sự phụ trách.",
      "expected_output": "Bảng lịch nội dung 7 ngày chi tiết, rõ ràng, sẵn sàng để Giám đốc duyệt và giao AI Content/Designer/Video sản xuất.",
      "autonomy": "yellow",
      "depends_on_index": []
    }
  ]'::jsonb,
  10,
  ARRAY['chu_de'],
  TRUE
)
ON CONFLICT (company_id, code) DO UPDATE
  SET name = EXCLUDED.name,
      description = EXCLUDED.description,
      category = EXCLUDED.category,
      steps = EXCLUDED.steps,
      estimated_minutes = EXCLUDED.estimated_minutes,
      required_vars = EXCLUDED.required_vars,
      enabled = TRUE,
      updated_at = NOW();
