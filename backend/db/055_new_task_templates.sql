-- ============================================================================
-- 055_new_task_templates.sql
-- Bo sung 7 Mau viec moi dong bo voi cac tinh nang moi nhat:
--   1. EMAIL_DOI_TAC     - Chien dich Email Danh ba Doi Tac (Nganh & Khu vuc)
--   2. ZALO_DOI_TAC      - Chien dich Zalo Danh ba Doi Tac (SDT di dong sach)
--   3. ZALO_NHOM         - Chien dich Tuong tac thanh vien Nhom Zalo
--   4. KHO_NOI_DUNG_MXH  - San xuat lo bai nap vao Kho noi dung MXH
--   5. LICH_DANG_MXH     - Thiet lap Lich dang bai MXH dinh ky (tu boc tu Kho)
--   6. EMAIL_NHANH       - Gui Email nhanh toi khach hang / doi tac cu the
--   7. BAO_CAO_CEO       - Bao cao dieu hanh & Ra soat tien do toan cong ty
-- + Cap nhat mau FANPAGE dong bo luong Kho noi dung -> Lich dang.
-- + Nap tri thuc 12 mau viec cho AI CEO.
-- ============================================================================

INSERT INTO task_templates (
  code, name, description, category, steps, estimated_minutes, required_vars, enabled
) VALUES
(
  'EMAIL_DOI_TAC',
  'Chiến dịch Email Danh bạ Đối Tác (Ngành & Khu vực)',
  'Lọc email sạch từ Danh bạ Đối Tác theo ngành {nganh_nghe} tại {khu_vuc} (tự bỏ trùng 7 ngày), soạn nội dung theo chủ đề {chu_de} và chạy chiến dịch gửi rải đều từng ngày ({so_luong}).',
  'email',
  '[
    {
      "title": "Soạn nội dung Email tiếp cận đối tác {nganh_nghe} ({khu_vuc}): {chu_de}",
      "department": "AI Marketing",
      "assignee_name": "AI Content",
      "executor": "chatgpt",
      "prompt_template": "Soạn 1 mẫu email B2B chuyên nghiệp, ngắn gọn, tỷ lệ mở cao gửi tới đối tác ngành \"{nganh_nghe}\" khu vực \"{khu_vuc}\" với chủ đề: {chu_de}. Gồm tiêu đề thu hút, lời chào cá nhân hóa theo tên công ty, giá trị SocGO mang lại và CTA rõ ràng. Không bịa ưu đãi chưa duyệt.",
      "expected_output": "Tiêu đề email + nội dung email hoàn chỉnh sẵn sàng nạp vào chiến dịch Email.",
      "autonomy": "green",
      "depends_on_index": []
    },
    {
      "title": "Tạo & chạy chiến dịch Email Danh bạ Đối Tác ({nganh_nghe} · {khu_vuc} · {so_luong})",
      "department": "AI Marketing",
      "assignee_name": "AI Marketing",
      "executor": "claude",
      "prompt_template": "Dùng nội dung email đã soạn ở bước trước để tạo và chạy chiến dịch Email trong hệ thống SocGO, nguồn người nhận lấy từ Danh bạ Đối Tác lọc đúng Ngành nghề: \"{nganh_nghe}\", Khu vực/Tỉnh thành: \"{khu_vuc}\", số lượng: {so_luong} (nếu là tất cả thì lấy toàn bộ và để hệ thống tự gửi rải đều theo hạn mức từng ngày đến khi hết). Tự động lọc email rác và bỏ trùng 7 ngày.",
      "expected_output": "Chiến dịch Email đã tạo và kích hoạt thành công, báo cáo mã chiến dịch EM-xxx và số lượng người nhận sạch.",
      "autonomy": "red",
      "depends_on_index": [0]
    }
  ]'::jsonb,
  20,
  ARRAY['nganh_nghe', 'khu_vuc', 'chu_de', 'so_luong'],
  TRUE
),
(
  'ZALO_DOI_TAC',
  'Chiến dịch Zalo Danh bạ Đối Tác (SĐT di động sạch)',
  'Lọc SĐT di động sạch từ Danh bạ Đối Tác ngành {nganh_nghe} tại {khu_vuc} (loại máy bàn/tổng đài), dùng nick {tai_khoan_zalo} chạy kết bạn/nhắn tin theo chủ đề {chu_de} ({so_luong}).',
  'zalo_campaign',
  '[
    {
      "title": "Soạn tin nhắn Zalo tiếp cận đối tác {nganh_nghe} ({khu_vuc}): {chu_de}",
      "department": "AI Sales",
      "assignee_name": "AI Sales",
      "executor": "chatgpt",
      "prompt_template": "Soạn mẫu tin nhắn Zalo và lời mời kết bạn ngắn gọn, tự nhiên (2-4 câu) gửi tới đối tác ngành \"{nganh_nghe}\" khu vực \"{khu_vuc}\" về chủ đề: {chu_de}. Có thể cá nhân hóa bằng tên công ty/người nhận.",
      "expected_output": "Mẫu lời mời kết bạn + tin nhắn Zalo ngắn gọn, đúng ngữ cảnh ngành nghề.",
      "autonomy": "green",
      "depends_on_index": []
    },
    {
      "title": "Chạy chiến dịch Zalo Danh bạ Đối Tác ({tai_khoan_zalo} · {nganh_nghe} · {khu_vuc})",
      "department": "AI Sales",
      "assignee_name": "AI Sales",
      "executor": "claude",
      "prompt_template": "Dùng nội dung bước trước tạo và chạy chiến dịch Zalo bằng đúng tài khoản \"{tai_khoan_zalo}\", nguồn đối tượng lấy SĐT di động sạch từ Danh bạ Đối Tác lọc Ngành: \"{nganh_nghe}\", Khu vực: \"{khu_vuc}\", số lượng: {so_luong} (nếu chọn tất cả thì hệ thống tự chạy rải đều 30 tin/ngày/nick đến khi hoàn thành). Tuyệt đối bỏ số máy bàn và không gửi trùng 14 ngày.",
      "expected_output": "Chiến dịch Zalo ZL-xxx đã kích hoạt với đúng nick {tai_khoan_zalo} và danh sách SĐT di động sạch.",
      "autonomy": "red",
      "depends_on_index": [0]
    }
  ]'::jsonb,
  20,
  ARRAY['tai_khoan_zalo', 'nganh_nghe', 'khu_vuc', 'chu_de', 'so_luong'],
  TRUE
),
(
  'ZALO_NHOM',
  'Chiến dịch Tương tác thành viên Nhóm Zalo',
  'Dùng nick {tai_khoan_zalo} quét đúng thành viên nhóm Zalo "{ten_nhom}", soạn tin nhắn thân thiện theo chủ đề {chu_de} và gửi tới {so_luong} thành viên.',
  'zalo_campaign',
  '[
    {
      "title": "Soạn nội dung tương tác thành viên nhóm {ten_nhom}: {chu_de}",
      "department": "AI Sales",
      "assignee_name": "AI Sales",
      "executor": "chatgpt",
      "prompt_template": "Soạn tin nhắn Zalo thân thiện, tự nhiên (không mang tính spam) gửi riêng cho thành viên trong nhóm Zalo \"{ten_nhom}\" với nội dung/chủ đề: {chu_de}. Giữ đúng ý Giám đốc, ngắn gọn 1-3 câu.",
      "expected_output": "Nội dung tin nhắn Zalo hoàn chỉnh cho thành viên nhóm {ten_nhom}.",
      "autonomy": "green",
      "depends_on_index": []
    },
    {
      "title": "Chạy chiến dịch tương tác nhóm \"{ten_nhom}\" bằng nick {tai_khoan_zalo} ({so_luong} người)",
      "department": "AI Sales",
      "assignee_name": "AI Sales",
      "executor": "claude",
      "prompt_template": "Tạo và chạy chiến dịch Zalo Tương tác nhóm (source_type=group_members) trên đúng tài khoản \"{tai_khoan_zalo}\", chọn chính xác nhóm \"{ten_nhom}\", số lượng {so_luong} thành viên, nội dung từ bước trước. Bắt buộc ghi rõ tên nhóm đã chọn và kết quả vào báo cáo.",
      "expected_output": "Chiến dịch tương tác nhóm ZL-xxx đã chạy đúng nhóm {ten_nhom} trên nick {tai_khoan_zalo}.",
      "autonomy": "red",
      "depends_on_index": [0]
    }
  ]'::jsonb,
  15,
  ARRAY['tai_khoan_zalo', 'ten_nhom', 'chu_de', 'so_luong'],
  TRUE
),
(
  'KHO_NOI_DUNG_MXH',
  'Sản xuất lô bài nạp vào Kho nội dung MXH',
  'Viết {so_luong} bài cho nền tảng {nen_tang} về chủ đề {chu_de}, thiết kế ảnh minh họa đồng bộ và lưu vào Kho nội dung trạng thái Sẵn sàng.',
  'bai_fanpage',
  '[
    {
      "title": "Viết {so_luong} bài {nen_tang} chủ đề: {chu_de}",
      "department": "AI Marketing",
      "assignee_name": "AI Content",
      "executor": "chatgpt",
      "prompt_template": "Viết {so_luong} bài đăng chất lượng cao cho nền tảng {nen_tang} về chủ đề \"{chu_de}\" cho thương hiệu SocGO. Mỗi bài gồm: tiêu đề SEO, nội dung/caption hấp dẫn, CTA và bộ hashtag chuẩn (không trùng lặp ý giữa các bài).",
      "expected_output": "{so_luong} bài viết hoàn chỉnh kèm mô tả ý tưởng hình ảnh cho từng bài.",
      "autonomy": "green",
      "depends_on_index": []
    },
    {
      "title": "Thiết kế bộ ảnh minh họa cho {so_luong} bài {nen_tang}: {chu_de}",
      "department": "AI Marketing",
      "assignee_name": "AI Designer",
      "executor": "gemini",
      "prompt_template": "Dựa trên {so_luong} bài viết ở bước trước về \"{chu_de}\" cho nền tảng {nen_tang}, thiết kế bộ {so_luong} ảnh minh họa đẹp, đồng bộ nhận diện SocGO.",
      "expected_output": "Bộ {so_luong} tệp ảnh minh họa sắc nét đính kèm.",
      "autonomy": "green",
      "depends_on_index": [0]
    },
    {
      "title": "Nạp {so_luong} bài & ảnh vào Kho nội dung MXH ({nen_tang})",
      "department": "AI Marketing",
      "assignee_name": "AI Marketing",
      "executor": "claude",
      "prompt_template": "Tổng hợp {so_luong} bài viết và ảnh từ 2 bước trước, lưu vào Kho nội dung Mạng xã hội (nền tảng {nen_tang}, chủ đề {chu_de}, trạng thái Sẵn sàng/draft) để Lịch đăng định kỳ tự động bốc dần.",
      "expected_output": "{so_luong} bài đã nằm trong Kho nội dung (/social/posts) ở trạng thái Sẵn sàng.",
      "autonomy": "green",
      "depends_on_index": [0, 1]
    }
  ]'::jsonb,
  30,
  ARRAY['nen_tang', 'chu_de', 'so_luong'],
  TRUE
),
(
  'LICH_DANG_MXH',
  'Thiết lập Lịch đăng bài MXH định kỳ (tự bốc từ Kho)',
  'Thiết lập lịch đăng tự động trên {nen_tang} theo lịch {lich_chay}, tự bốc lần lượt bài Sẵn sàng trong Kho nội dung về chủ đề {chu_de} (hết kho AI tự soạn mới).',
  'bai_fanpage',
  '[
    {
      "title": "Cấu hình Lịch đăng {nen_tang} định kỳ ({lich_chay}) — chủ đề {chu_de}",
      "department": "AI Marketing",
      "assignee_name": "AI Marketing",
      "executor": "claude",
      "prompt_template": "Tạo việc định kỳ & lịch đăng Mạng xã hội cho nền tảng {nen_tang} theo tần suất/giờ chạy: {lich_chay}. Nguồn nội dung: Lấy lần lượt bài Sẵn sàng từ Kho nội dung (Nền tảng: {nen_tang} · Chủ đề: {chu_de}), hết kho → AI tự soạn mới. Gắn đúng link kênh {nen_tang} đã lưu trong hệ thống.",
      "expected_output": "Lịch đăng định kỳ đã bật thành công, đồng bộ giữa Mạng xã hội → Lịch đăng và Việc định kỳ.",
      "autonomy": "green",
      "depends_on_index": []
    }
  ]'::jsonb,
  5,
  ARRAY['nen_tang', 'chu_de', 'lich_chay'],
  TRUE
),
(
  'EMAIL_NHANH',
  'Gửi Email nhanh tới khách hàng / đối tác cụ thể',
  'Soạn nội dung email gọn rõ về {chu_de} và gửi ngay tới {doi_tuong} qua kênh Gmail đã kết nối.',
  'email',
  '[
    {
      "title": "Soạn email gửi {doi_tuong}: {chu_de}",
      "department": "AI Marketing",
      "assignee_name": "AI Content",
      "executor": "chatgpt",
      "prompt_template": "Soạn 1 email ngắn gọn, lịch sự, đi thẳng vào trọng tâm gửi tới \"{doi_tuong}\" với nội dung/chủ đề: {chu_de}. Gồm tiêu đề rõ ràng và nội dung chuẩn tiếng Việt.",
      "expected_output": "Tiêu đề và nội dung email hoàn chỉnh.",
      "autonomy": "green",
      "depends_on_index": []
    },
    {
      "title": "Gửi email tới {doi_tuong}: {chu_de}",
      "department": "AI Marketing",
      "assignee_name": "AI Marketing",
      "executor": "claude",
      "prompt_template": "Sử dụng nội dung bước trước, tạo chiến dịch Email và gửi ngay tới đúng đối tượng \"{doi_tuong}\" qua tài khoản Gmail đã kết nối trong hệ thống SocGO.",
      "expected_output": "Email đã gửi thành công tới {doi_tuong} kèm mã chiến dịch EM-xxx.",
      "autonomy": "red",
      "depends_on_index": [0]
    }
  ]'::jsonb,
  10,
  ARRAY['doi_tuong', 'chu_de'],
  TRUE
),
(
  'BAO_CAO_CEO',
  'Báo cáo điều hành & Rà soát tiến độ toàn công ty',
  'AI CEO tổng hợp số liệu thực tế từ Dự án, Công việc, Zalo, Email, Mạng xã hội theo trọng tâm: {chu_de}.',
  'khac',
  '[
    {
      "title": "Tổng hợp báo cáo điều hành: {chu_de}",
      "department": "AI CEO",
      "assignee_name": "AI CEO",
      "executor": "claude",
      "prompt_template": "Rà soát dữ liệu thực tế trong hệ thống (Dự án đang chạy/xong, công việc tồn đọng/chờ duyệt, chiến dịch Zalo & Email, Kho nội dung & Lịch đăng MXH) xoay quanh trọng tâm: {chu_de}. Trình bày báo cáo 4 mục ngắn gọn, trung thực số liệu và đề xuất 2-3 việc ưu tiên tiếp theo cho Giám đốc.",
      "expected_output": "Báo cáo điều hành 4 mục gọn rõ dựa trên số liệu thực tế trong hệ thống.",
      "autonomy": "green",
      "depends_on_index": []
    }
  ]'::jsonb,
  10,
  ARRAY['chu_de'],
  TRUE
)
ON CONFLICT (company_id, code) DO NOTHING;

-- Dong bo mo ta mau FANPAGE cu sang luong Kho noi dung -> Lich dang moi
UPDATE task_templates
   SET description = 'Viết {so_luong} bài Fanpage theo {chu_de}, thiết kế bộ ảnh minh họa và đưa vào Kho nội dung / Lịch đăng Mạng xã hội.',
       updated_at = NOW()
 WHERE code = 'FANPAGE';

-- Nap tri thuc 12 Mau viec san cho AI CEO (khong tao trung neu da co)
INSERT INTO public.knowledge (company_id, layer, title, content, tags, verified)
SELECT
  '11111111-1111-4111-8111-111111111111'::uuid,
  'ceo',
  'Danh mục 12 Mẫu việc chuẩn SocGO (/templates) & cách kích hoạt theo Deadline',
  'Hệ thống có 12 Mẫu việc chuẩn sẵn sàng chạy 1 chạm hoặc gọi bằng mã trong chat:
1) VIDEO8, VIDEO30, VIDEO_TUY_CHON (Video AI Flow 8–120s).
2) FANPAGE (Chuỗi bài Fanpage kèm ảnh).
3) KHO_NOI_DUNG_MXH (Sản xuất lô bài + ảnh nạp vào Kho nội dung trạng thái Sẵn sàng).
4) LICH_DANG_MXH (Thiết lập Lịch đăng định kỳ tự bốc bài từ Kho nội dung, hết kho AI tự soạn mới).
5) ZALO (Nhắn tin Zalo đúng đối tượng chỉ định).
6) ZALO_NHOM (Tương tác thành viên đúng Nhóm Zalo trên nick chỉ định).
7) ZALO_DOI_TAC (Lọc SĐT di động sạch từ Danh bạ Đối Tác theo Ngành & Khu vực, chạy rải 30/ngày/nick).
8) EMAIL_NHANH (Gửi email nhanh tới 1 địa chỉ/nhóm cụ thể).
9) EMAIL_DOI_TAC (Lọc email sạch từ Danh bạ Đối Tác theo Ngành & Khu vực, tự bỏ trùng 7 ngày, gửi rải theo ngày).
10) BAO_CAO_CEO (Tổng hợp báo cáo điều hành 4 mục theo số liệu thật).
Khi Giám đốc nhắc mã mẫu hoặc chọn mẫu kèm deadline (Gấp / Hôm nay / Ngày mai / Giờ cụ thể), AI CEO PHẢI áp đúng quy trình, đúng nhân sự AI và bám sát deadline đã chốt.',
  ARRAY['mau-viec', 'templates', 'deadline'],
  TRUE
WHERE NOT EXISTS (
  SELECT 1 FROM public.knowledge
   WHERE company_id = '11111111-1111-4111-8111-111111111111'::uuid
     AND title = 'Danh mục 12 Mẫu việc chuẩn SocGO (/templates) & cách kích hoạt theo Deadline'
);
