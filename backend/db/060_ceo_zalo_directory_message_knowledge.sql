-- =============================================================================
-- SocGO AI Official — Migration 060: Tri thức AI CEO về Chiến dịch Nhắn tin Zalo
-- chọn từ Danh bạ Đối Tác, tách 2-3 tin nhắn ngắn & cá nhân hóa doanh nghiệp/cá nhân.
-- =============================================================================

INSERT INTO public.knowledge (
  id, company_id, project_id, layer, title, content, tags, version, verified, department_code, usage_score
) VALUES (
  '99999999-9999-4999-8999-000000000125',
  '11111111-1111-4111-8111-111111111111',
  NULL,
  'ceo',
  'Zalo: Chiến dịch Nhắn tin (Bạn bè / Người lạ) chọn từ Danh bạ Đối Tác',
  'Mục Kênh Zalo → Tạo chiến dịch → Nhắn tin (Bạn bè / người lạ) hỗ trợ chọn trực tiếp nguồn Danh bạ Đối Tác (lọc Ngành nghề như Bất động sản, Du lịch, Vận tải… + Khu vực/Tỉnh thành; tự bỏ máy bàn 02x/tổng đài và SĐT đã liên hệ trong 14 ngày). Khi Giám đốc yêu cầu "nhắn tin bạn bè chọn từ danh bạ [ngành/tỉnh]", CEO tạo phiếu executor=zalo với task_type="message", target_mode="business_directory", ghi rõ ngành nghề/tỉnh thành, nick Zalo và số lượng (mặc định lấy tất cả chạy rải 30 tin/nick/ngày, giãn cách 90–100s). KHÔNG nhầm sang Tương tác nhóm và KHÔNG từ chối.',
  ARRAY['zalo', 'nhắn tin', 'danh bạ đối tác', 'chiến dịch', 'bất động sản'],
  1,
  true,
  NULL,
  5
), (
  '99999999-9999-4999-8999-000000000126',
  '11111111-1111-4111-8111-111111111111',
  NULL,
  'ceo',
  'Zalo: Soạn tin nhắn tách 2–3 tin ngắn tự nhiên & chuẩn cá nhân hóa {ten}/{xung_ho}',
  'Chiến dịch Zalo hỗ trợ tách 1 tin dài thành 2–3 tin nhắn ngắn nối tiếp (cách nhau 2–5 giây tự nhiên như người bạn) bằng cách để 1 dòng trống (\n\n) hoặc dòng --- giữa các đoạn. Khi soạn kịch bản nhắn tin Zalo, ưu tiên viết ngắn gọn 2–3 đoạn (VD: Đoạn 1 chào hỏi → Đoạn 2 giới thiệu ngắn → Đoạn 3 câu hỏi mở). Biến {ten}, {xung_ho}, {ten_don_vi} tự động nhận diện tên doanh nghiệp/dự án (KCN, Công ty, Căn hộ…) thành "anh/chị" và tên cá nhân thành "anh/chị + Tên".',
  ARRAY['zalo', 'tách tin ngắn', 'cá nhân hóa', 'nội dung', 'chiến dịch'],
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
  'entity_fact',
  'Chiến dịch Nhắn tin Zalo chọn từ Danh bạ Đối Tác & tách 2–3 tin ngắn',
  'Trong Kênh Zalo, chiến dịch Nhắn tin (Bạn bè / người lạ) chọn trực tiếp nguồn Danh bạ Đối Tác theo Ngành nghề (VD: Bất động sản, Du lịch, Vận tải…) và Khu vực/Tỉnh thành chạy hoàn toàn bình thường (tự lọc SĐT di động, bỏ máy bàn 02x và số đã liên hệ 14 ngày). Khi Giám đốc ra lệnh "chạy chiến dịch nhắn tin bạn bè từ danh bạ [ngành/tỉnh]", CEO lập phiếu executor=zalo với task_type="message", target_mode="business_directory", ghi rõ ngành nghề/tỉnh thành, nick Zalo được chọn (nếu có), mặc định chạy rải đều 30 tin/nick/ngày. Khi soạn nội dung, ưu tiên tách 2–3 tin nhắn ngắn bằng dòng trống (\n\n) để gửi nối tiếp 2–5 giây tự nhiên như bạn bè, dùng {ten}/{xung_ho} bình thường (hệ thống tự chuẩn hóa tên công ty/dự án thành anh/chị).',
  ARRAY['zalo', 'danh-ba-doi-tac', 'nhan-tin', 'tach-tin-ngan'],
  5,
  TRUE,
  'active'
WHERE NOT EXISTS (
  SELECT 1 FROM public.ceo_memories
   WHERE company_id = '11111111-1111-4111-8111-111111111111'::uuid
     AND title = 'Chiến dịch Nhắn tin Zalo chọn từ Danh bạ Đối Tác & tách 2–3 tin ngắn'
     AND status = 'active'
);
