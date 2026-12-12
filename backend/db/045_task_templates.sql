-- ============================================================================
-- 045_task_templates.sql
-- Mau viec san (Task Templates) + 5 mau dung san (VIDEO8, VIDEO30, VIDEO_TUY_CHON, FANPAGE, ZALO)
-- ============================================================================

CREATE TABLE IF NOT EXISTS task_templates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL DEFAULT '11111111-1111-4111-8111-111111111111',
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT 'khac'
    CHECK (category IN ('video', 'bai_fanpage', 'zalo_campaign', 'email', 'khac')),
  steps JSONB NOT NULL DEFAULT '[]'::jsonb,
  estimated_minutes INT NOT NULL DEFAULT 15,
  required_vars TEXT[] NOT NULL DEFAULT '{}',
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  usage_count INT NOT NULL DEFAULT 0,
  last_used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (company_id, code)
);

CREATE INDEX IF NOT EXISTS idx_task_templates_company_enabled
  ON task_templates (company_id, enabled, category);

INSERT INTO task_templates (
  code, name, description, category, steps, estimated_minutes, required_vars, enabled
) VALUES
(
  'VIDEO8',
  'Video ngắn 8 giây (1 cảnh Flow)',
  'Tạo nhanh 1 video 8 giây (1 cảnh duy nhất) bằng AI Flow (Veo 3.1) theo chủ đề, nghiệm thu và hiển thị ngay trong chat CEO.',
  'video',
  '[
    {
      "title": "Viết prompt cảnh video 8 giây: {chu_de}",
      "department": "AI Marketing",
      "assignee_name": "AI Content",
      "executor": "chatgpt",
      "prompt_template": "Viết prompt chi tiết cho 1 cảnh video AI Flow (Veo 3.1) tối đa 8 giây về chủ đề: {chu_de}. Mô tả rõ nhân vật, bối cảnh, ánh sáng, chuyển động máy quay, lời thoại/âm thanh ngắn gọn trong 8 giây.",
      "expected_output": "Prompt hoàn chỉnh cho 1 cảnh video 8 giây sẵn sàng đưa vào AI Flow.",
      "autonomy": "green",
      "depends_on_index": []
    },
    {
      "title": "Tạo video 8 giây bằng AI Flow: {chu_de}",
      "department": "AI Marketing",
      "assignee_name": "AI Video",
      "executor": "flow",
      "prompt_template": "Dùng prompt cảnh 8 giây từ bước trước để tạo 1 video MP4 (tối đa 8 giây) bằng AI Flow (Veo 3.1) về chủ đề: {chu_de}. Dự phòng: nếu Flow lỗi thì dùng Gemini Veo (tối đa 8s/cảnh), cuối cùng Claude xuất gói kịch bản + prompt chi tiết.",
      "expected_output": "1 tệp video MP4 hoàn chỉnh (8 giây) đính kèm kết quả để CEO nghiệm thu và hiển thị trong chat CEO.",
      "autonomy": "green",
      "depends_on_index": [0]
    }
  ]'::jsonb,
  12,
  ARRAY['chu_de'],
  TRUE
),
(
  'VIDEO30',
  'Video 30 giây (4 cảnh nối Extend/Scenebuilder)',
  'Sản xuất video khoảng 30 giây gồm 4 cảnh (mỗi cảnh tối đa 8 giây, giữ đồng nhất nhân vật) nối bằng Extend/Scenebuilder xuất 1 file MP4.',
  'video',
  '[
    {
      "title": "Chia kịch bản 4 cảnh (30s) đồng nhất nhân vật: {chu_de}",
      "department": "AI Marketing",
      "assignee_name": "AI Content",
      "executor": "chatgpt",
      "prompt_template": "Chia kịch bản video 30 giây về chủ đề \"{chu_de}\" thành đúng 4 cảnh cho AI Flow (Veo 3.1), mỗi cảnh tối đa 8 giây. BẮT BUỘC giữ mô tả ngoại hình/trang phục nhân vật GIỐNG HỆT NHAU ở cả 4 cảnh để nhất quán hình ảnh; ghi rõ chuyển cảnh nối tiếp nhau cho Extend/Scenebuilder.",
      "expected_output": "Kịch bản + 4 prompt tiếng Anh/Việt chi tiết cho 4 cảnh (mỗi cảnh ≤ 8 giây, đồng nhất nhân vật).",
      "autonomy": "green",
      "depends_on_index": []
    },
    {
      "title": "Tạo & nối 4 cảnh video 30 giây bằng AI Flow: {chu_de}",
      "department": "AI Marketing",
      "assignee_name": "AI Video",
      "executor": "flow",
      "prompt_template": "Dựa vào kịch bản 4 cảnh từ bước trước về \"{chu_de}\": tạo cảnh đầu (≤ 8s) trên AI Flow (Veo 3.1), sau đó dùng Extend (~7s/lần) hoặc ghép 4 cảnh trong Scenebuilder để xuất 1 tệp MP4 liền mạch (~30 giây). Dự phòng: nếu Flow lỗi thì dùng Gemini Veo (≤ 8s/cảnh), cuối cùng Claude làm gói kịch bản + prompt từng cảnh.",
      "expected_output": "1 tệp video MP4 hoàn chỉnh (~30 giây) để CEO nghiệm thu và phát trực tiếp trong chat CEO.",
      "autonomy": "green",
      "depends_on_index": [0]
    }
  ]'::jsonb,
  25,
  ARRAY['chu_de'],
  TRUE
),
(
  'VIDEO_TUY_CHON',
  'Video tùy chọn thời lượng (8–120 giây)',
  'Tự động chia số cảnh = làm tròn lên (thời lượng / 8), tối đa 120 giây (15 cảnh), tạo bằng AI Flow Extend/Scenebuilder xuất 1 file MP4.',
  'video',
  '[
    {
      "title": "Chia kịch bản {so_canh} cảnh ({thoi_luong}s): {chu_de}",
      "department": "AI Marketing",
      "assignee_name": "AI Content",
      "executor": "chatgpt",
      "prompt_template": "Chia kịch bản video dài {thoi_luong} giây về chủ đề \"{chu_de}\" thành đúng {so_canh} cảnh (mỗi cảnh tối đa 8 giây theo giới hạn Flow Veo 3.1). BẮT BUỘC giữ mô tả nhân vật giống hệt nhau xuyên suốt {so_canh} cảnh và thiết kế mạch nối mượt cho Extend/Scenebuilder.",
      "expected_output": "Kịch bản chi tiết {so_canh} cảnh (mỗi cảnh ≤ 8 giây) với mô tả nhân vật thống nhất.",
      "autonomy": "green",
      "depends_on_index": []
    },
    {
      "title": "Dựng video {thoi_luong}s ({so_canh} cảnh) bằng AI Flow: {chu_de}",
      "department": "AI Marketing",
      "assignee_name": "AI Video",
      "executor": "flow",
      "prompt_template": "Tạo cảnh đầu (≤ 8s) từ kịch bản bước trước về \"{chu_de}\", sau đó dùng Extend (~7s/lần) hoặc ghép đủ {so_canh} cảnh trong Scenebuilder thành 1 file MP4 dài khoảng {thoi_luong} giây. Dự phòng: nếu Flow lỗi thì dùng Gemini Veo (≤ 8s/cảnh), cuối cùng Claude làm gói kịch bản + prompt từng cảnh.",
      "expected_output": "1 tệp video MP4 hoàn chỉnh dài ~{thoi_luong} giây đính kèm cho CEO nghiệm thu.",
      "autonomy": "green",
      "depends_on_index": [0]
    }
  ]'::jsonb,
  30,
  ARRAY['chu_de', 'thoi_luong'],
  TRUE
),
(
  'FANPAGE',
  'Chuỗi bài đăng Fanpage kèm ảnh',
  'Viết {so_luong} bài Fanpage theo {chu_de}, thiết kế bộ ảnh minh họa và đưa vào lịch đăng Mạng xã hội.',
  'bai_fanpage',
  '[
    {
      "title": "Viết {so_luong} bài Fanpage chủ đề: {chu_de}",
      "department": "AI Marketing",
      "assignee_name": "AI Content",
      "executor": "chatgpt",
      "prompt_template": "Viết hoàn chỉnh {so_luong} bài đăng Facebook Fanpage SocGO về chủ đề: {chu_de}. Mỗi bài gồm tiêu đề thu hút, nội dung rõ ràng, CTA và bộ hashtag chuẩn thương hiệu SocGO.",
      "expected_output": "{so_luong} bài viết Fanpage hoàn chỉnh kèm gợi ý ý tưởng hình ảnh từng bài.",
      "autonomy": "green",
      "depends_on_index": []
    },
    {
      "title": "Thiết kế bộ ảnh cho {so_luong} bài Fanpage: {chu_de}",
      "department": "AI Marketing",
      "assignee_name": "AI Thiết kế",
      "executor": "gemini",
      "prompt_template": "Thiết kế {so_luong} hình ảnh minh họa đồng bộ thương hiệu SocGO tương ứng với {so_luong} bài Fanpage ở bước trước về chủ đề: {chu_de}.",
      "expected_output": "Bộ {so_luong} ảnh minh họa chuẩn tỉ lệ đăng Facebook Fanpage.",
      "autonomy": "green",
      "depends_on_index": [0]
    },
    {
      "title": "Lên lịch đăng {so_luong} bài Fanpage: {chu_de}",
      "department": "AI Marketing",
      "assignee_name": "AI Marketing",
      "executor": "claude",
      "prompt_template": "Tổng hợp {so_luong} bài viết và bộ ảnh từ 2 bước trước về \"{chu_de}\", đưa vào Kho bài & Lịch đăng Mạng xã hội (trạng thái chờ duyệt đăng công khai).",
      "expected_output": "Danh sách {so_luong} bài đã lên lịch đăng trong mục Mạng xã hội.",
      "autonomy": "red",
      "depends_on_index": [0, 1]
    }
  ]'::jsonb,
  20,
  ARRAY['chu_de', 'so_luong'],
  TRUE
),
(
  'ZALO',
  'Chiến dịch nhắn tin Zalo đúng đối tượng',
  'AI Sales soạn nội dung cá nhân hóa theo {chu_de} và chạy chiến dịch Zalo CHỈ gửi tới đúng {doi_tuong} đã chỉ định.',
  'zalo_campaign',
  '[
    {
      "title": "Soạn tin nhắn Zalo & chốt danh sách {doi_tuong}: {chu_de}",
      "department": "AI Sales",
      "assignee_name": "AI Sales",
      "executor": "claude",
      "prompt_template": "Soạn nội dung tin nhắn Zalo cá nhân hóa về chủ đề \"{chu_de}\" gửi riêng tới nhóm đối tượng: {doi_tuong}. Rà soát và liệt kê chính xác danh sách người nhận theo đúng yêu cầu {doi_tuong}. QUY TẮC BẮT BUỘC: CHỈ gửi đúng người nhận đã ghi, TUYỆT ĐỐI KHÔNG gửi toàn bộ danh sách bạn bè.",
      "expected_output": "Mẫu tin nhắn hoàn chỉnh và danh sách chính xác người nhận thuộc nhóm {doi_tuong}.",
      "autonomy": "green",
      "depends_on_index": []
    },
    {
      "title": "Chạy chiến dịch Zalo tới {doi_tuong}: {chu_de}",
      "department": "AI Sales",
      "assignee_name": "AI Sales",
      "executor": "zalo",
      "prompt_template": "Khởi tạo và chạy chiến dịch Zalo gửi tin nhắn đã soạn ở bước trước về \"{chu_de}\" CHỈ tới đúng danh sách người nhận {doi_tuong} đã chốt. TUYỆT ĐỐI KHÔNG gửi cả danh sách bạn bè.",
      "expected_output": "Chiến dịch Zalo được tạo đúng danh sách người nhận và báo cáo kết quả gửi.",
      "autonomy": "red",
      "depends_on_index": [0]
    }
  ]'::jsonb,
  15,
  ARRAY['chu_de', 'doi_tuong'],
  TRUE
)
ON CONFLICT (company_id, code) DO NOTHING;
