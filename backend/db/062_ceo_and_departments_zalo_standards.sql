-- =============================================================================
-- SocGO AI Official — Migration 062: Nạp đầy đủ kiến thức & nguyên tắc chuẩn mới
-- cho AI CEO, AI Marketing (Content) và AI Sales về hệ thống Chiến dịch Zalo:
-- 1) Đăng nhóm theo đích danh tài khoản sở hữu nhóm
-- 2) Tách 2-3 tin nhắn ngắn tường minh (---) & cấm gộp nhiều mẫu đánh số
-- 3) Nhận diện tên Zalo & giới tính thật, đồng nhất xưng hô (không lẫn "bạn"/"chị")
-- 4) Khung giờ linh hoạt theo câu lệnh Giám đốc (VD: hạn 23h)
-- 5) Danh sách người nhận Trước-Trong-Sau gửi & đồng bộ Quản lý Dự án
-- =============================================================================

INSERT INTO public.knowledge (
  id, company_id, project_id, layer, title, content, tags, version, verified, department_code, usage_score
) VALUES
(
  '99999999-9999-4999-8999-000000000128',
  '11111111-1111-4111-8111-111111111111',
  NULL,
  'ceo',
  'Zalo: Nguyên tắc Đăng nhóm theo đích danh tài khoản & Khung giờ linh hoạt',
  '1) ĐĂNG NHÓM (post): Tài khoản Zalo nào là thành viên của nhóm nào mới được đăng bài vào nhóm đó. Khi tạo chiến dịch Đăng nhóm phải chọn đích danh 1 tài khoản Zalo và chỉ chọn nhóm thuộc tài khoản đó (backend chặn cứng nếu nick chưa tham gia nhóm). 2) KHUNG GIỜ: Mặc định 07:00–21:00; khi Giám đốc giao giờ ngoài khung (vd "hạn 23h hôm nay", "đến 22h30", "11h tối"), hệ thống tự cập nhật Giờ kết thúc và chạy đúng theo khung giờ đã giao.',
  ARRAY['zalo', 'đăng nhóm', 'tài khoản', 'khung giờ', 'nguyên tắc'],
  1,
  true,
  NULL,
  5
),
(
  '99999999-9999-4999-8999-000000000129',
  '11111111-1111-4111-8111-111111111111',
  NULL,
  'department',
  'AI Marketing / AI Content: Chuẩn soạn tin nhắn Zalo tách 2–3 tin ngắn & đồng nhất xưng hô',
  'Khi soạn nội dung chiến dịch Zalo: (1) CHỈ viết ĐÚNG 1 MẪU TIN NHẮN CHUNG DUY NHẤT (hệ thống tự thay biến cho tất cả người nhận), CẤM viết nhiều mẫu đánh số "1. Doanh nghiệp A / 2. Doanh nghiệp B" hay danh sách tên/SĐT/UID. (2) Tách 2–3 tin nhắn ngắn tự nhiên như người bạn cách nhau bằng dòng --- (gửi nối tiếp 2–5s). (3) Dùng ĐỒNG NHẤT {ten} và {xung_ho} xuyên suốt, TUYỆT ĐỐI CẤM lẫn chữ "bạn" với anh/chị (chỉ giữ "bạn bè"/"kết bạn"). (4) CẤM bọc tin nhắn trong dấu ngoặc kép "...", CẤM tiêu đề **Tin nhắn mẫu:** hay nhãn thừa như "Chúc ngủ ngon".',
  ARRAY['zalo', 'ai content', 'marketing', 'tách tin ngắn', 'xưng hô'],
  1,
  true,
  'marketing',
  5
),
(
  '99999999-9999-4999-8999-000000000130',
  '11111111-1111-4111-8111-111111111111',
  NULL,
  'department',
  'AI Sales: Chuẩn vận hành Chiến dịch Zalo, Cá nhân hóa hồ sơ thật & Theo dõi Trước-Trong-Sau gửi',
  'Khi chạy chiến dịch Zalo: (1) Danh bạ Đối Tác lọc theo đúng Ngành nghề & Tỉnh (không nêu tỉnh = Toàn quốc) và đúng số lượng Giám đốc yêu cầu (vd 50/250 danh bạ). (2) Hệ thống tự tra hồ sơ Zalo thật (displayName + giới tính gender) TRƯỚC khi gửi: nhận diện chuẩn tên đảo kiểu Tây ("Tuyết Vũ" → "chị Tuyết"), tên kép ("Ngọc Anh" → "chị Ngọc Anh"), tên công ty ("anh/chị"). (3) Theo dõi đầy đủ danh sách người nhận Trước-Trong-Sau gửi (Tất cả / Chờ gửi / Thành công / Lỗi / Phản hồi) đồng bộ tại cả Chi tiết chiến dịch và Quản lý Dự án.',
  ARRAY['zalo', 'sales', 'danh bạ đối tác', 'cá nhân hóa', 'theo dõi'],
  1,
  true,
  'sales',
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
  'Nguyên tắc chuẩn Chiến dịch Zalo: Đích danh nick đăng nhóm, Xưng hô đồng nhất & Khung giờ linh hoạt',
  '1) ĐĂNG NHÓM: Chỉ tài khoản Zalo là thành viên của nhóm mới được đăng nhóm đó — luôn chọn đích danh 1 nick Zalo và chỉ chọn nhóm thuộc nick đó. 2) SOẠN TIN & TÁCH TIN: AI Content chỉ xuất ĐÚNG 1 mẫu tin nhắn chung duy nhất tách 2–3 tin ngắn bằng dòng --- (CẤM nhiều mẫu đánh số, CẤM dấu ngoặc kép "...", CẤM tiêu đề/nhãn thừa, CẤM lẫn chữ "bạn" với anh/chị — phải dùng {ten} và {xung_ho} đồng nhất; hệ thống tự lấy tên Zalo thật + giới tính thật, chuẩn hóa tên đảo như Tuyết Vũ → chị Tuyết). 3) KHUNG GIỜ: Mặc định 07:00–21:00; khi Giám đốc giao giờ ngoài khung (vd hạn 23h hôm nay) thì tự áp đúng khung giờ đó.',
  ARRAY['zalo', 'dang-nhom', 'xung-ho', 'tach-tin-ngan', 'khung-gio'],
  5,
  TRUE,
  'active'
WHERE NOT EXISTS (
  SELECT 1 FROM public.ceo_memories
   WHERE company_id = '11111111-1111-4111-8111-111111111111'::uuid
     AND title = 'Nguyên tắc chuẩn Chiến dịch Zalo: Đích danh nick đăng nhóm, Xưng hô đồng nhất & Khung giờ linh hoạt'
     AND status = 'active'
);
