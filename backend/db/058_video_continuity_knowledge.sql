-- ============================================================================
-- 058_video_continuity_knowledge.sql
-- Nap bo kien thuc & Prompt chuan 3 lop giu DONG NHAT NHAN VAT & LIEN MACH BOI CANH
-- cho AI CEO, AI Content, AI Video (AI Flow Veo 3.1):
--   1. public.knowledge (layer 'ceo' & 'agent')
--   2. public.ceo_memories (hard_rule, ghim vinh vien, uu tien 5/5)
--   3. Cap nhat truc tiep 3 mau viec VIDEO8, VIDEO30, VIDEO_TUY_CHON
-- ============================================================================

-- 1. Kho tri thuc tang CEO (nghiệm thu & điều phối video)
INSERT INTO public.knowledge (company_id, layer, title, content, tags, verified)
SELECT
  '11111111-1111-4111-8111-111111111111'::uuid,
  'ceo',
  'Tiêu chuẩn AI CEO điều phối & nghiệm thu Video đồng nhất nhân vật – liền mạch bối cảnh',
  'Mọi dự án làm video (AI Flow Veo 3.1 / Gemini Veo) BẮT BUỘC tuân thủ 4 nguyên tắc vàng:
1) CHARACTER BIBLE (Hồ sơ nhân vật khóa cứng — tiếng Anh): Cố định tuổi, giới tính, khuôn mặt, kiểu tóc, dáng người, trang phục 100% không đổi (và thú cưng/phụ kiện đi kèm nếu có). Bắt buộc copy NGUYÊN VĂN khối này vào đầu MỌI cảnh, cấm viết tắt hay đổi từ đồng nghĩa.
2) ENVIRONMENT & STYLE BIBLE (Bối cảnh, Ánh sáng & Phong cách khóa cứng — tiếng Anh): Cố định 1 phong cách duy nhất (VD: Pixar 3D hoặc cinematic live-action 35mm), cùng thời điểm trong ngày, ánh sáng, tông màu và không gian chính xuyên suốt video.
3) CONTINUITY ANCHOR (Cầu nối chuyển cảnh): Cảnh 2..N phải mở đầu bằng câu nối trực tiếp từ khung hình cuối cảnh trước ("Continuing seamlessly from the end of Scene k-1, keeping the exact same character face, outfit, lighting, and camera tone..."). Khi dựng trên AI Flow ưu tiên Cảnh 1 chuẩn rồi dùng Extend (~7s/lần) hoặc Scenebuilder + Reference để nối thành 1 MP4 liền mạch.
4) KỶ LUẬT 8 GIÂY / CẢNH: Mỗi cảnh ≤ 8 giây chỉ chứa 1 hành động chính + 1 chuyển động máy quay mượt + tối đa 1 câu thoại ngắn ≤ 12-15 từ.

CHECKLIST NGHIỆM THU BẮT BUỘC CHO AI CEO (thiếu bất kỳ mục nào → trả REWORK ngay):
- Kịch bản có đủ 2 khối CHARACTER BIBLE & ENVIRONMENT BIBLE khóa cứng bằng tiếng Anh chưa?
- Mô tả nhân vật có được lặp NGUYÊN VĂN qua tất cả các cảnh không?
- Cảnh 2..N có câu nối liền mạch từ khung hình cuối cảnh trước không?
- Mỗi cảnh có gọn trong 8 giây (không nhồi nhiều sự kiện làm vỡ hình) không?
- File MP4 đầu ra có giữ đúng khuôn mặt, trang phục, xe/bối cảnh và tông màu xuyên suốt không?',
  ARRAY['video', 'ai-flow', 'character-consistency', 'continuity', 'ceo-review'],
  TRUE
WHERE NOT EXISTS (
  SELECT 1 FROM public.knowledge
   WHERE company_id = '11111111-1111-4111-8111-111111111111'::uuid
     AND title = 'Tiêu chuẩn AI CEO điều phối & nghiệm thu Video đồng nhất nhân vật – liền mạch bối cảnh'
);

-- 2. Kho tri thuc tang Agent (cho AI Content & AI Video thuc thi)
INSERT INTO public.knowledge (company_id, layer, title, content, tags, verified)
SELECT
  '11111111-1111-4111-8111-111111111111'::uuid,
  'agent',
  'Bộ Prompt chuẩn cho AI Content & AI Video (Đồng nhất nhân vật & Bối cảnh trên AI Flow Veo 3.1)',
  '=== LỚP 1: CHUẨN SOẠN KỊCH BẢN & PROMPT CHO AI CONTENT ===
Mỗi phiếu viết kịch bản video dài N giây (so_canh = ceil(N/8) cảnh) BẮT BUỘC xuất đủ 4 phần:
[1] CHARACTER BIBLE (English, locked verbatim):
- Mô tả cố định từng nhân vật (age, gender, facial features, hairstyle, build, exact outfit with colors/logos, accessories/pets). Dùng NGUYÊN VĂN 100% cho mọi cảnh.
[2] ENVIRONMENT & STYLE BIBLE (English, locked verbatim):
- Visual style (1 phong cách duy nhất), lighting, color palette, main setting/vehicle details, aspect ratio (9:16 hoặc 16:9), voice/audio tone.
[3] SCENE-BY-SCENE PROMPTS (Scene 1..N, mỗi cảnh ≤ 8s):
- Scene 1 (Establishing): [Paste verbatim CHARACTER BIBLE] + [Paste verbatim ENVIRONMENT & STYLE BIBLE] + 1 hành động mở đầu + góc máy mượt + lời thoại/phụ đề tiếng Việt (≤ 15 từ).
- Scene 2..N (Extend/Continuity): "Continuing seamlessly from the end of Scene {k-1}, keeping the exact same character face, outfit, lighting, and visual style: " + [Paste verbatim CHARACTER BIBLE] + hành động tiếp nối tự nhiên từ vị trí cuối cảnh trước + góc máy mượt + lời thoại tiếng Việt (≤ 15 từ).
[4] CONTINUITY SELF-CHECK: Xác nhận không đổi mặt/áo/phong cách/ánh sáng giữa các cảnh.

=== LỚP 2: CHUẨN DỰNG VIDEO CHO AI VIDEO (AI FLOW VEO 3.1) ===
1) Đọc kỹ CHARACTER BIBLE & ENVIRONMENT BIBLE từ bước kịch bản.
2) Tạo Scene 1 chuẩn nhất (rõ mặt, đúng trang phục, đúng bối cảnh, không lỗi tay/chữ).
3) Với Scene 2..N: Ưu tiên dùng Extend (~7s/lần) trực tiếp từ cảnh trước hoặc Scenebuilder với Reference/Ingredients để nối thành 1 file MP4 liền mạch.
4) Tuyệt đối không ghép các cảnh bị đổi mặt, đổi màu áo, đổi kiểu xe hoặc lệch phong cách 2D/3D/người thật.',
  ARRAY['video', 'prompt-template', 'ai-content', 'ai-video', 'ai-flow'],
  TRUE
WHERE NOT EXISTS (
  SELECT 1 FROM public.knowledge
   WHERE company_id = '11111111-1111-4111-8111-111111111111'::uuid
     AND title = 'Bộ Prompt chuẩn cho AI Content & AI Video (Đồng nhất nhân vật & Bối cảnh trên AI Flow Veo 3.1)'
);

-- 3. Ghim vinh vien vao Tri nho dai han AI CEO (hard_rule, uu tien 5/5)
INSERT INTO public.ceo_memories (
  company_id, project_id, category, title, content, tags, importance, pinned, status
)
SELECT
  '11111111-1111-4111-8111-111111111111'::uuid,
  NULL,
  'hard_rule',
  'Làm video bắt buộc đồng nhất nhân vật (Character Bible) & liền mạch bối cảnh',
  'Mọi kịch bản và video trên AI Flow (Veo 3.1) BẮT BUỘC khóa cứng khối CHARACTER BIBLE (mô tả ngoại hình/trang phục cố định bằng tiếng Anh, copy nguyên văn vào mọi cảnh) + ENVIRONMENT & STYLE BIBLE (1 phong cách & ánh sáng duy nhất) + câu nối CONTINUITY ANCHOR từ khung hình cuối cảnh trước (ưu tiên Extend/Scenebuilder). Thiếu nhất quán phải trả REWORK ngay.',
  ARRAY['video', 'ai-flow', 'dong-nhat-nhan-vat'],
  5,
  TRUE,
  'active'
WHERE NOT EXISTS (
  SELECT 1 FROM public.ceo_memories m
   WHERE m.company_id = '11111111-1111-4111-8111-111111111111'::uuid
     AND m.title = 'Làm video bắt buộc đồng nhất nhân vật (Character Bible) & liền mạch bối cảnh'
     AND m.status = 'active'
);

-- 4. Cap nhat 3 Mau viec Video (VIDEO8, VIDEO30, VIDEO_TUY_CHON) ap dung truc tiep chuan moi
UPDATE task_templates
   SET steps = '[
     {
       "title": "Viết prompt cảnh video 8 giây (chuẩn Character & Style Bible): {chu_de}",
       "department": "AI Marketing",
       "assignee_name": "AI Content",
       "executor": "chatgpt",
       "prompt_template": "Viết prompt chi tiết cho 1 cảnh video AI Flow (Veo 3.1) tối đa 8 giây về chủ đề: {chu_de}. BẮT BUỘC gồm đủ: [1] CHARACTER BIBLE (tiếng Anh khóa cứng ngoại hình, tuổi, tóc, trang phục), [2] ENVIRONMENT & STYLE BIBLE (tiếng Anh khóa cứng 1 phong cách duy nhất, ánh sáng, tông màu, khung hình), [3] SCENE 1 PROMPT ghép nguyên văn 2 khối trên + đúng 1 hành động chính + 1 chuyển động máy quay mượt + tối đa 1 câu thoại ngắn ≤ 15 từ.",
       "expected_output": "Bộ CHARACTER BIBLE + ENVIRONMENT BIBLE + Prompt Cảnh 1 hoàn chỉnh (≤ 8 giây) sẵn sàng đưa vào AI Flow.",
       "autonomy": "green",
       "depends_on_index": []
     },
     {
       "title": "Tạo video 8 giây đồng nhất bằng AI Flow: {chu_de}",
       "department": "AI Marketing",
       "assignee_name": "AI Video",
       "executor": "flow",
       "prompt_template": "Dùng nguyên văn CHARACTER BIBLE, ENVIRONMENT BIBLE và prompt cảnh 8 giây từ bước trước để tạo 1 video MP4 (tối đa 8 giây) bằng AI Flow (Veo 3.1) về chủ đề: {chu_de}. Kiểm tra rõ mặt nhân vật, đúng trang phục, không vỡ hình. Dự phòng: nếu Flow lỗi thì dùng Gemini Veo (≤ 8s/cảnh), cuối cùng xuất PDF gói kịch bản + prompt chi tiết.",
       "expected_output": "1 tệp video MP4 hoàn chỉnh (8 giây) đồng nhất nhân vật & bối cảnh để CEO nghiệm thu.",
       "autonomy": "green",
       "depends_on_index": [0]
     }
   ]'::jsonb,
       updated_at = NOW()
 WHERE code = 'VIDEO8';

UPDATE task_templates
   SET steps = '[
     {
       "title": "Lập Character Bible & kịch bản 4 cảnh liền mạch (30s): {chu_de}",
       "department": "AI Marketing",
       "assignee_name": "AI Content",
       "executor": "chatgpt",
       "prompt_template": "Chia kịch bản video 30 giây về chủ đề \"{chu_de}\" thành đúng 4 cảnh cho AI Flow (Veo 3.1), mỗi cảnh ≤ 8 giây. BẮT BUỘC xuất đủ 4 phần: [1] CHARACTER BIBLE (tiếng Anh khóa cứng khuôn mặt, tuổi, tóc, trang phục chi tiết, phụ kiện/thú cưng), [2] ENVIRONMENT & STYLE BIBLE (tiếng Anh khóa cứng 1 phong cách hình ảnh, ánh sáng, tông màu duy nhất), [3] 4 SCENE PROMPTS — copy NGUYÊN VĂN 100% CHARACTER BIBLE vào đầu CẢ 4 CẢNH; từ Cảnh 2 đến Cảnh 4 bắt buộc mở đầu bằng câu nối \"Continuing seamlessly from the end of Scene k-1, keeping the exact same character face, outfit, lighting, and camera tone...\", mỗi cảnh chỉ 1 hành động chính + thoại ≤ 15 từ, [4] Checklist kiểm tra nhất quán.",
       "expected_output": "CHARACTER BIBLE + ENVIRONMENT BIBLE + 4 prompt tiếng Anh nối cảnh liền mạch (mỗi cảnh ≤ 8 giây, đồng nhất 100% nhân vật).",
       "autonomy": "green",
       "depends_on_index": []
     },
     {
       "title": "Dựng & nối 4 cảnh video 30s liền mạch bằng AI Flow: {chu_de}",
       "department": "AI Marketing",
       "assignee_name": "AI Video",
       "executor": "flow",
       "prompt_template": "Dựa vào CHARACTER BIBLE và kịch bản 4 cảnh từ bước trước về \"{chu_de}\": tạo Cảnh 1 (≤ 8s) chuẩn mặt & bối cảnh trên AI Flow (Veo 3.1), sau đó ưu tiên dùng Extend (~7s/lần) hoặc Scenebuilder giữ nguyên nhân vật/bối cảnh nối đủ 4 cảnh thành 1 tệp MP4 liền mạch (~30 giây). Tuyệt đối không ghép cảnh bị lệch mặt, đổi áo hay đổi phong cách. Dự phòng: Gemini Veo hoặc xuất PDF gói kịch bản + prompt.",
       "expected_output": "1 tệp video MP4 hoàn chỉnh (~30 giây) đồng nhất nhân vật & liền mạch bối cảnh để CEO nghiệm thu.",
       "autonomy": "green",
       "depends_on_index": [0]
     }
   ]'::jsonb,
       updated_at = NOW()
 WHERE code = 'VIDEO30';

UPDATE task_templates
   SET steps = '[
     {
       "title": "Lập Character Bible & kịch bản {so_canh} cảnh liền mạch ({thoi_luong}s): {chu_de}",
       "department": "AI Marketing",
       "assignee_name": "AI Content",
       "executor": "chatgpt",
       "prompt_template": "Chia kịch bản video dài {thoi_luong} giây về chủ đề \"{chu_de}\" thành đúng {so_canh} cảnh cho AI Flow (Veo 3.1), mỗi cảnh ≤ 8 giây. BẮT BUỘC xuất đủ 4 phần: [1] CHARACTER BIBLE (tiếng Anh khóa cứng khuôn mặt, tuổi, tóc, trang phục, phụ kiện/thú cưng — không đổi dù 1 chi tiết), [2] ENVIRONMENT & STYLE BIBLE (tiếng Anh khóa cứng 1 phong cách duy nhất, ánh sáng, tông màu, không gian), [3] {so_canh} SCENE PROMPTS — copy NGUYÊN VĂN 100% CHARACTER BIBLE vào đầu MỌI CẢNH; từ Cảnh 2 trở đi bắt buộc mở đầu bằng câu nối \"Continuing seamlessly from the end of Scene k-1, keeping the exact same character face, outfit, lighting, and camera tone...\", mỗi cảnh chỉ 1 hành động chính + thoại ≤ 15 từ, [4] Checklist kiểm tra nhất quán.",
       "expected_output": "CHARACTER BIBLE + ENVIRONMENT BIBLE + {so_canh} prompt nối cảnh liền mạch (mỗi cảnh ≤ 8s, đồng nhất 100% nhân vật & bối cảnh).",
       "autonomy": "green",
       "depends_on_index": []
     },
     {
       "title": "Dựng video {thoi_luong}s ({so_canh} cảnh liền mạch) bằng AI Flow: {chu_de}",
       "department": "AI Marketing",
       "assignee_name": "AI Video",
       "executor": "flow",
       "prompt_template": "Dựa vào CHARACTER BIBLE và {so_canh} cảnh từ bước trước về \"{chu_de}\": tạo Cảnh 1 (≤ 8s) chốt chuẩn nhân vật & bối cảnh trên AI Flow (Veo 3.1), sau đó ưu tiên dùng Extend (~7s/lần) hoặc Scenebuilder nối đủ {so_canh} cảnh thành 1 file MP4 liền mạch (~{thoi_luong} giây), giữ đồng nhất tuyệt đối nhân vật, trang phục, ánh sáng và phong cách. Dự phòng: Gemini Veo hoặc xuất PDF gói kịch bản + prompt.",
       "expected_output": "1 tệp video MP4 hoàn chỉnh dài ~{thoi_luong} giây đồng nhất nhân vật & bối cảnh để CEO nghiệm thu.",
       "autonomy": "green",
       "depends_on_index": [0]
     }
   ]'::jsonb,
       updated_at = NOW()
 WHERE code = 'VIDEO_TUY_CHON';
