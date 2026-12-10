-- =============================================================================
-- SocGO AI Official — Migration 003: Dữ liệu mẫu ban đầu (theo SPEC.md)
-- Công ty SocGO, 3 phòng ban, 14 nhân sự AI, dự án mẫu "SocGO – Nền tảng đặt xe"
-- =============================================================================

-- Fixed deterministic UUIDs for clean idempotent seeding
INSERT INTO public.companies (id, name)
VALUES ('11111111-1111-4111-8111-111111111111', 'SocGO')
ON CONFLICT (id) DO NOTHING;

-- 3 Departments
INSERT INTO public.departments (id, company_id, code, name) VALUES
  ('22222222-2222-4222-8222-000000000001', '11111111-1111-4111-8111-111111111111', 'tech', 'AI Tech'),
  ('22222222-2222-4222-8222-000000000002', '11111111-1111-4111-8111-111111111111', 'marketing', 'AI Marketing'),
  ('22222222-2222-4222-8222-000000000003', '11111111-1111-4111-8111-111111111111', 'sales', 'AI Sales')
ON CONFLICT (id) DO NOTHING;

-- AI CEO (cấp công ty)
INSERT INTO public.agents (id, company_id, department_id, name, role, skills, tools, status, manager_agent_id, created_by) VALUES
  ('33333333-3333-4333-8333-000000000001', '11111111-1111-4111-8111-111111111111', NULL, 'AI CEO', 'Điều phối toàn công ty',
   ARRAY['Lập kế hoạch chiến lược', 'Điều phối 3 phòng ban', 'Kiểm soát chất lượng', 'Trình duyệt rủi ro'],
   ARRAY['SocGO Portal', 'Kho tri thức', 'Phê duyệt'], 'active', NULL, 'director')
ON CONFLICT (id) DO NOTHING;

-- 3 Trưởng phòng (báo cáo trực tiếp AI CEO)
INSERT INTO public.agents (id, company_id, department_id, name, role, skills, tools, status, manager_agent_id, created_by) VALUES
  ('33333333-3333-4333-8333-000000000002', '11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-000000000001', 'AI Tech', 'Trưởng phòng Kỹ thuật & PM Tech',
   ARRAY['Kiến trúc hệ thống', 'Quản lý tiến độ kỹ thuật', 'Review mã nguồn'],
   ARRAY['GitHub', 'Supabase', 'Antigravity'], 'active', '33333333-3333-4333-8333-000000000001', 'director'),
  ('33333333-3333-4333-8333-000000000008', '11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-000000000002', 'AI Marketing', 'Trưởng phòng Marketing',
   ARRAY['Chiến lược ra mắt', 'Kế hoạch truyền thông', 'Tối ưu chuyển đổi'],
   ARRAY['ChatGPT', 'Kho tri thức', 'Analytics'], 'active', '33333333-3333-4333-8333-000000000001', 'director'),
  ('33333333-3333-4333-8333-000000000012', '11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-000000000003', 'AI Sales', 'Trưởng phòng Kinh doanh',
   ARRAY['Phát triển đối tác vận tải', 'Xây dựng Sale Kit', 'Quản lý pipeline'],
   ARRAY['CRM', 'ChatGPT', 'Worker tài liệu'], 'active', '33333333-3333-4333-8333-000000000001', 'director')
ON CONFLICT (id) DO NOTHING;

-- Nhân sự chuyên môn thuộc 3 phòng (đúng danh sách SPEC.md)
INSERT INTO public.agents (id, company_id, department_id, name, role, skills, tools, status, manager_agent_id, created_by) VALUES
  -- AI Tech
  ('33333333-3333-4333-8333-000000000003', '11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-000000000001', 'AI BA', 'Phân tích nghiệp vụ',
   ARRAY['Đặc tả yêu cầu', 'Luồng đặt xe', 'Tiêu chí nghiệm thu'],
   ARRAY['Kho tri thức', 'ChatGPT'], 'active', '33333333-3333-4333-8333-000000000002', 'ceo'),
  ('33333333-3333-4333-8333-000000000004', '11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-000000000001', 'AI UI/UX', 'Thiết kế giao diện & Trải nghiệm',
   ARRAY['UI Design & Design System', 'Responsive Web', 'UX Research', 'Accessibility'],
   ARRAY['Figma', 'HTML Worker', 'GitHub'], 'active', '33333333-3333-4333-8333-000000000002', 'ceo'),
  ('33333333-3333-4333-8333-000000000005', '11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-000000000001', 'AI Frontend', 'Phát triển giao diện React/Web',
   ARRAY['React & TypeScript', 'Tailwind CSS', 'Realtime UI', 'Mobile Web'],
   ARRAY['Antigravity', 'GitHub', 'Vite'], 'active', '33333333-3333-4333-8333-000000000002', 'ceo'),
  ('33333333-3333-4333-8333-000000000006', '11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-000000000001', 'AI Backend', 'Phát triển API & Cơ sở dữ liệu',
   ARRAY['Node.js & Express', 'PostgreSQL & Supabase', 'Bảo mật JWT & RLS'],
   ARRAY['Antigravity', 'Supabase', 'GitHub'], 'active', '33333333-3333-4333-8333-000000000002', 'ceo'),
  ('33333333-3333-4333-8333-000000000007', '11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-000000000001', 'AI Tester', 'Kiểm thử & Nghiệm thu chất lượng',
   ARRAY['Kiểm thử E2E', 'Kiểm thử API', 'Báo cáo lỗi & minh chứng'],
   ARRAY['Worker kiểm thử', 'GitHub (đọc)'], 'active', '33333333-3333-4333-8333-000000000002', 'ceo'),

  -- AI Marketing
  ('33333333-3333-4333-8333-000000000009', '11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-000000000002', 'AI Content', 'Sáng tạo nội dung & Thông điệp',
   ARRAY['Copywriting', 'Nội dung chiến dịch', 'SEO bài viết'],
   ARRAY['ChatGPT', 'Kho tri thức'], 'active', '33333333-3333-4333-8333-000000000008', 'ceo'),
  ('33333333-3333-4333-8333-000000000010', '11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-000000000002', 'AI Designer', 'Thiết kế ấn phẩm truyền thông',
   ARRAY['Banner quảng cáo', 'Social kit', 'Nhận diện thương hiệu'],
   ARRAY['Figma', 'Image Worker'], 'active', '33333333-3333-4333-8333-000000000008', 'ceo'),
  ('33333333-3333-4333-8333-000000000011', '11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-000000000002', 'AI Video', 'Sản xuất kịch bản & Video ngắn',
   ARRAY['Kịch bản TikTok/Reels', 'Video giới thiệu app', 'Biên tập ngắn'],
   ARRAY['Video Worker', 'ChatGPT'], 'active', '33333333-3333-4333-8333-000000000008', 'ceo'),

  -- AI Sales
  ('33333333-3333-4333-8333-000000000013', '11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-000000000003', 'AI tìm khách', 'Nghiên cứu & Tìm kiếm khách hàng tiềm năng',
   ARRAY['Nghiên cứu thị trường', 'Danh sách đối tác vận tải', 'Phân loại lead'],
   ARRAY['Search Worker', 'CRM'], 'active', '33333333-3333-4333-8333-000000000012', 'ceo'),
  ('33333333-3333-4333-8333-000000000014', '11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-000000000003', 'AI CSKH', 'Chăm sóc & Tổng hợp phản hồi khách hàng',
   ARRAY['Kịch bản hỗ trợ', 'Phân tích phản hồi', 'Xử lý sự cố tài xế'],
   ARRAY['CRM', 'Kho tri thức'], 'active', '33333333-3333-4333-8333-000000000012', 'ceo')
ON CONFLICT (id) DO NOTHING;

-- Sample Project (theo SPEC.md)
INSERT INTO public.projects (id, company_id, code, name, goal, status, pm_agent_id, start_date, due_date) VALUES
  ('44444444-4444-4444-8444-000000000001', '11111111-1111-4111-8111-111111111111', 'PRJ-001',
   'SocGO – Nền tảng đặt xe',
   'Hoàn thiện nền tảng kết nối vận tải và đặt xe SocGO bản MVP, tối ưu hành trình đặt xe, vận hành và trải nghiệm tài xế.',
   'active', '33333333-3333-4333-8333-000000000002', '2026-12-01', '2026-12-20')
ON CONFLICT (id) DO NOTHING;

-- Sample Tasks (phiếu giao việc đầy đủ trạng thái)
INSERT INTO public.tasks (
  id, company_id, code, project_id, title, goal, assignee_agent_id,
  inputs, expected_output, acceptance_criteria, tools, due_date,
  autonomy, depends_on, status, rework_count, output_text, output_files
) VALUES
  ('55555555-5555-4555-8555-000000000001', '11111111-1111-4111-8111-111111111111', 'SG-001',
   '44444444-4444-4444-8444-000000000001', 'Rà soát API đặt xe trọng yếu',
   'Rà soát toàn bộ các API đặt xe, định vị và tính giá cước bản MVP.',
   '33333333-3333-4333-8333-000000000006',
   'Đặc tả API và danh sách route đặt xe.',
   'Báo cáo rà soát API kèm danh sách rủi ro hiệu năng.',
   'Có minh chứng đo thời gian phản hồi; ghi rõ rủi ro; đủ route chính.',
   ARRAY['GitHub (đọc)', 'Supabase'], '2026-12-09', 'green', '{}', 'COMPLETED', 0,
   'Đã hoàn thành rà soát 14 endpoint đặt xe; tất cả phản hồi dưới 180ms.', ARRAY['bao-cao-api-sg001.pdf']),

  ('55555555-5555-4555-8555-000000000002', '11111111-1111-4111-8111-111111111111', 'SG-002',
   '44444444-4444-4444-8444-000000000001', 'Tổng hợp phản hồi khách hàng thử nghiệm',
   'Phân nhóm phản hồi từ 50 người dùng và tài xế chạy thử nghiệm.',
   '33333333-3333-4333-8333-000000000014',
   'Dữ liệu khảo sát đợt chạy thử đầu tiên.',
   'Báo cáo phân nhóm vấn đề và đề xuất ưu tiên xử lý.',
   'Có số lượng theo nhóm; nêu rõ 3 điểm nghẽn lớn nhất; có đề xuất hành động.',
   ARRAY['CRM', 'Worker tài liệu'], '2026-12-09', 'green', '{}', 'COMPLETED', 0,
   'Tổng hợp xong 50 phiếu: 88% hài lòng tốc độ tìm xe, đề xuất cải thiện bước chọn điểm đón.', ARRAY['phan-hoi-khach-hang.pdf']),

  ('55555555-5555-4555-8555-000000000003', '11111111-1111-4111-8111-111111111111', 'SG-003',
   '44444444-4444-4444-8444-000000000001', 'Điều chỉnh luồng đăng nhập theo phản hồi QA',
   'Khắc phục lỗi tràn màn hình mobile và làm rõ thông báo sai mật khẩu.',
   '33333333-3333-4333-8333-000000000005',
   'Phiếu lỗi QA và bản thiết kế màn hình đăng nhập.',
   'Bản sửa giao diện kèm ảnh chụp đối chiếu desktop và mobile.',
   'Không tràn màn hình 390px; thông báo lỗi tiếng Việt rõ ràng; đạt lại kiểm thử QA.',
   ARRAY['Antigravity', 'GitHub'], '2026-12-10', 'green', ARRAY['55555555-5555-4555-8555-000000000001']::uuid[], 'REWORK', 1,
   'Đang điều chỉnh padding màn hình 390px và kiểm tra lại focus ring.', '{}'),

  ('55555555-5555-4555-8555-000000000004', '11111111-1111-4111-8111-111111111111', 'SG-004',
   '44444444-4444-4444-8444-000000000001', 'Kiểm thử luồng đặt xe đầu-cuối',
   'Xác minh luồng đặt xe từ lúc chọn điểm đến khi hoàn thành cuốc hoạt động đúng yêu cầu.',
   '33333333-3333-4333-8333-000000000007',
   'Đặc tả MVP, dữ liệu thử nghiệm và bản build kiểm thử.',
   'Báo cáo kiểm thử kèm minh chứng và danh sách lỗi.',
   'Đủ các ca kiểm thử chính; có minh chứng tái hiện; không còn lỗi nghiêm trọng.',
   ARRAY['Worker kiểm thử', 'GitHub (đọc)'], '2026-12-10', 'green', ARRAY['55555555-5555-4555-8555-000000000001']::uuid[], 'REVIEWING', 0,
   'Đã chạy 24 ca kiểm thử đặt xe, 23/24 đạt, còn 1 lưu ý nhỏ về hiển thị cước giờ cao điểm.', ARRAY['test-report-sg004.md']),

  ('55555555-5555-4555-8555-000000000005', '11111111-1111-4111-8111-111111111111', 'SG-005',
   '44444444-4444-4444-8444-000000000001', 'Thiết kế landing page ra mắt SocGO',
   'Thiết kế giao diện landing page ra mắt ứng dụng đặt xe responsive cho PC và Mobile.',
   '33333333-3333-4333-8333-000000000004',
   'Bộ nhận diện SocGO, thông điệp chiến dịch và đặc tả chuyển đổi.',
   'Prototype HTML và thiết kế desktop/mobile đạt chuẩn Design System.',
   'Đúng màu xanh dương + cam SocGO; hiển thị đẹp trên mobile; CTA tải app nổi bật.',
   ARRAY['Figma', 'HTML Worker'], '2026-12-11', 'green', ARRAY['55555555-5555-4555-8555-000000000001']::uuid[], 'IN_PROGRESS', 0,
   '', '{}'),

  ('55555555-5555-4555-8555-000000000006', '11111111-1111-4111-8111-111111111111', 'SG-006',
   '44444444-4444-4444-8444-000000000001', 'Lập ngân sách quảng cáo ra mắt (15 triệu đ)',
   'Xây dựng kế hoạch phân bổ ngân sách quảng cáo Facebook/Google/TikTok cho đợt ra mắt.',
   '33333333-3333-4333-8333-000000000008',
   'Mục tiêu số lượt cài đặt và hạn mức ngân sách đề xuất.',
   'Bảng phân bổ ngân sách chi tiết và dự báo KPI theo kênh.',
   'Có giả định chi phí mỗi lượt cài; có hạn mức trần; chưa phát sinh chi tiền trước khi duyệt.',
   ARRAY['ChatGPT', 'Kho tri thức'], '2026-12-12', 'red', '{}', 'PENDING_APPROVAL', 0,
   '', '{}'),

  ('55555555-5555-4555-8555-000000000007', '11111111-1111-4111-8111-111111111111', 'SG-007',
   '44444444-4444-4444-8444-000000000001', 'Rà soát thông điệp chiến dịch ra mắt',
   'Kiểm duyệt toàn bộ nội dung bài đăng, kịch bản video và slogan ra mắt.',
   '33333333-3333-4333-8333-000000000009',
   'Bộ thông điệp nháp và hướng dẫn nhận diện SocGO.',
   'Bộ nội dung đã hiệu chỉnh sẵn sàng đăng tải.',
   'Đúng chính tả tiếng Việt; thống nhất thông điệp; chưa đăng công khai khi chưa duyệt.',
   ARRAY['Kho tri thức', 'ChatGPT'], '2026-12-12', 'yellow', '{}', 'REVIEWING', 0,
   'Đã hiệu chỉnh 12 bài đăng và 3 kịch bản video ngắn, chờ nghiệm thu.', ARRAY['noi-dung-chien-dich.docx']),

  ('55555555-5555-4555-8555-000000000008', '11111111-1111-4111-8111-111111111111', 'SG-008',
   '44444444-4444-4444-8444-000000000001', 'Chuẩn bị bộ Sale Kit cho đối tác vận tải',
   'Biên soạn tài liệu giới thiệu lợi ích và chính sách chiết khấu cho hợp tác xã và tài xế.',
   '33333333-3333-4333-8333-000000000012',
   'Mô hình kinh doanh, nhận diện SocGO và bảng quyền lợi đối tác.',
   'Sale kit PDF 8 trang và kịch bản tư vấn qua điện thoại.',
   'Đúng nhận diện; số liệu minh bạch; đủ câu hỏi thường gặp của tài xế.',
   ARRAY['Worker tài liệu', 'Kho tri thức'], '2026-12-14', 'green', ARRAY['55555555-5555-4555-8555-000000000001']::uuid[], 'QUEUED', 0,
   '', '{}'),

  ('55555555-5555-4555-8555-000000000009', '11111111-1111-4111-8111-111111111111', 'SG-009',
   '44444444-4444-4444-8444-000000000001', 'Lập danh sách 100 đối tác vận tải tiềm năng',
   'Nghiên cứu và tổng hợp danh sách 100 đội xe, hợp tác xã tại khu vực thí điểm.',
   '33333333-3333-4333-8333-000000000013',
   'Tiêu chí khu vực triển khai và quy mô đội xe mục tiêu.',
   'Bảng danh sách đối tác có phân loại mức độ ưu tiên A/B/C.',
   'Đủ 100 đơn vị; có thông tin liên hệ hợp lệ; không trùng lặp.',
   ARRAY['Search Worker', 'CRM'], '2026-12-15', 'green', '{}', 'NEW', 0,
   '', '{}')
ON CONFLICT (id) DO NOTHING;

-- Task Logs
INSERT INTO public.task_logs (id, company_id, task_id, actor, action, note) VALUES
  ('66666666-6666-4666-8666-000000000001', '11111111-1111-4111-8111-111111111111', '55555555-5555-4555-8555-000000000001', 'ceo', 'CREATE_TASK', 'AI CEO giao phiếu rà soát API đặt xe.'),
  ('66666666-6666-4666-8666-000000000002', '11111111-1111-4111-8111-111111111111', '55555555-5555-4555-8555-000000000001', 'AI Backend', 'SUBMIT_OUTPUT', 'Hoàn thành rà soát 14 endpoint và đính kèm báo cáo.'),
  ('66666666-6666-4666-8666-000000000003', '11111111-1111-4111-8111-111111111111', '55555555-5555-4555-8555-000000000001', 'ceo', 'REVIEW_PASS', 'Đạt nghiệm thu ngay lần đầu.'),
  ('66666666-6666-4666-8666-000000000004', '11111111-1111-4111-8111-111111111111', '55555555-5555-4555-8555-000000000003', 'AI Tester', 'REVIEW_REWORK', 'Phát hiện tràn lề phải ở màn hình 390px, yêu cầu làm lại.'),
  ('66666666-6666-4666-8666-000000000005', '11111111-1111-4111-8111-111111111111', '55555555-5555-4555-8555-000000000004', 'AI Tester', 'SUBMIT_OUTPUT', 'Gửi báo cáo 24 ca kiểm thử luồng đặt xe.')
ON CONFLICT (id) DO NOTHING;

-- Approvals (Trung tâm phê duyệt)
INSERT INTO public.approvals (id, company_id, project_id, task_id, title, content, plan_version, level, status, director_note) VALUES
  ('77777777-7777-4777-8777-000000000001', '11111111-1111-4111-8111-111111111111',
   '44444444-4444-4444-8444-000000000001', '55555555-5555-4555-8555-000000000006',
   'Duyệt ngân sách chiến dịch ra mắt (15.000.000 đ)',
   'AI Marketing đề xuất phân bổ 15.000.000 đ cho chiến dịch ra mắt ứng dụng đặt xe SocGO trong 10 ngày đầu. Chưa phát sinh chi tiền trước khi Giám đốc phê duyệt.',
   1, 'red', 'pending', ''),
  ('77777777-7777-4777-8777-000000000002', '11111111-1111-4111-8111-111111111111',
   '44444444-4444-4444-8444-000000000001', NULL,
   'Duyệt kế hoạch ra mắt SocGO MVP (KH-001)',
   'Kế hoạch phối hợp 3 phòng AI Tech (4 việc), AI Marketing (3 việc), AI Sales (2 việc) trong 10 ngày cho bản MVP SocGO – Nền tảng đặt xe.',
   1, 'yellow', 'pending', ''),
  ('77777777-7777-4777-8777-000000000003', '11111111-1111-4111-8111-111111111111',
   '44444444-4444-4444-8444-000000000001', '55555555-5555-4555-8555-000000000004',
   'Cấp quyền đọc kho mã nguồn cho AI Tester',
   'AI Tester cần quyền chỉ đọc repository đặt xe để đối chiếu ca kiểm thử tích hợp. Không cấp quyền ghi.',
   1, 'yellow', 'pending', '')
ON CONFLICT (id) DO NOTHING;

-- CEO Messages (kèm thẻ kế hoạch liên kết approval)
INSERT INTO public.ceo_messages (id, company_id, project_id, sender, content, attachments, status, plan_data, approval_id) VALUES
  ('88888888-8888-4888-8888-000000000001', '11111111-1111-4111-8111-111111111111',
   '44444444-4444-4444-8444-000000000001', 'director',
   'Lập kế hoạch ra mắt SocGO – Nền tảng đặt xe bản MVP trong 10 ngày. Phân chia công việc cho 3 phòng và gửi anh duyệt.',
   '{}', 'read', NULL, NULL),
  ('88888888-8888-4888-8888-000000000002', '11111111-1111-4111-8111-111111111111',
   '44444444-4444-4444-8444-000000000001', 'ceo',
   'Em đã phân tích yêu cầu của anh. Đề xuất 9 đầu việc cho 3 phòng AI Tech, AI Marketing và AI Sales. Các công việc cần ngân sách hoặc quyền mới đã được tách riêng để anh phê duyệt.',
   '{}', 'done',
   '{
     "code": "KH-001",
     "title": "Kế hoạch triển khai SocGO MVP",
     "goal": "Sẵn sàng phát hành bản MVP nền tảng đặt xe trong 10 ngày.",
     "level": "yellow",
     "allocations": [
       {"department": "AI Tech", "summary": "Rà soát API, chỉnh luồng đăng nhập, kiểm thử đặt xe · 4 việc", "timeline": "Ngày 1–5", "color": "blue"},
       {"department": "AI Marketing", "summary": "Landing page, thông điệp chiến dịch, đề xuất ngân sách · 3 việc", "timeline": "Ngày 2–7", "color": "orange"},
       {"department": "AI Sales", "summary": "Sale kit đối tác vận tải và danh sách 100 đội xe · 2 việc", "timeline": "Ngày 5–10", "color": "green"}
     ]
   }'::jsonb,
   '77777777-7777-4777-8777-000000000002')
ON CONFLICT (id) DO NOTHING;

-- Knowledge (đủ 6 tầng bộ nhớ theo SPEC.md)
INSERT INTO public.knowledge (id, company_id, project_id, layer, title, content, tags, version, verified) VALUES
  ('99999999-9999-4999-8999-000000000001', '11111111-1111-4111-8111-111111111111', NULL, 'ceo',
   'Nguyên tắc điều phối AI CEO SocGO',
   'Mọi yêu cầu từ Giám đốc đi qua duy nhất AI CEO. Công việc mức đỏ bắt buộc chờ phê duyệt trước khi đưa vào hàng đợi thực thi.',
   ARRAY['điều hành', 'phê duyệt', 'ceo'], 1, true),
  ('99999999-9999-4999-8999-000000000002', '11111111-1111-4111-8111-111111111111', NULL, 'company',
   'Bộ nhận diện thương hiệu SocGO',
   'Màu chính xanh dương #2563EB, điểm nhấn cam #F97316, font Inter, giao diện sáng tối giản và tiếng Việt tự nhiên.',
   ARRAY['thương hiệu', 'design-system'], 2, true),
  ('99999999-9999-4999-8999-000000000003', '11111111-1111-4111-8111-111111111111', '44444444-4444-4444-8444-000000000001', 'project',
   'Quy ước trạng thái cuốc đặt xe MVP',
   'Một cuốc xe đi qua các trạng thái: REQUESTED → MATCHED → ARRIVING → IN_TRIP → COMPLETED / CANCELLED.',
   ARRAY['đặt xe', 'mvp', 'api'], 1, true),
  ('99999999-9999-4999-8999-000000000004', '11111111-1111-4111-8111-111111111111', NULL, 'agent',
   'Checklist nghiệm thu giao diện Mobile Web',
   'Kiểm tra độ rộng 390px, thanh menu dưới cùng không che nội dung, không tràn ngang, nút bấm tối thiểu 38-44px.',
   ARRAY['ui', 'mobile', 'qa'], 2, true),
  ('99999999-9999-4999-8999-000000000005', '11111111-1111-4111-8111-111111111111', '44444444-4444-4444-8444-000000000001', 'task',
   'Bài học tối ưu hiệu năng API đặt xe SG-001',
   'Bổ sung index trên tọa độ và trạng thái tài xế giúp giảm thời gian tìm xe gần nhất từ 420ms xuống 140ms.',
   ARRAY['hiệu năng', 'database'], 1, false),
  ('99999999-9999-4999-8999-000000000006', '11111111-1111-4111-8111-111111111111', NULL, 'shared',
   'Mẫu phiếu giao việc chuẩn SocGO',
   'Mỗi phiếu giao việc bắt buộc có: Mục tiêu, Đầu vào, Đầu ra kỳ vọng, Tiêu chí nghiệm thu, Công cụ, Hạn và Mức quyền tự chủ.',
   ARRAY['quy trình', 'mẫu chuẩn'], 1, true)
ON CONFLICT (id) DO NOTHING;

-- Skills (Kho kỹ năng dùng lại)
INSERT INTO public.skills (id, company_id, name, description, steps, tools, quality_standard, output_template, version, department_code, usage_count) VALUES
  ('aaaaaaaa-aaaa-4aaa-8aaa-000000000001', '11111111-1111-4111-8111-111111111111',
   'Kiểm thử API chuẩn SocGO',
   'Rà soát hợp đồng dữ liệu, hiệu năng và bảo mật JWT cho các endpoint REST.',
   '1. Đọc đặc tả OpenAPI\n2. Chạy ca kiểm thử hợp lệ & lỗi 400/401/403\n3. Đo độ trễ p95\n4. Xuất báo cáo kèm log minh chứng',
   ARRAY['Worker kiểm thử', 'GitHub (đọc)'],
   '100% endpoint trọng yếu có test case, không còn lỗi 500, p95 < 250ms.',
   'Bảng kết quả theo endpoint + danh sách lỗi ưu tiên P0/P1/P2.', 2, 'tech', 12),
  ('aaaaaaaa-aaaa-4aaa-8aaa-000000000002', '11111111-1111-4111-8111-111111111111',
   'Viết nội dung chiến dịch ra mắt',
   'Soạn thông điệp truyền thông đa kênh phù hợp định vị SocGO.',
   '1. Xác định đối tượng mục tiêu\n2. Soạn thông điệp chính & 3 góc tiếp cận\n3. Rà soát chính tả và tuân thủ thương hiệu',
   ARRAY['ChatGPT', 'Kho tri thức'],
   'Đúng giọng điệu chuyên nghiệp, rõ lợi ích, CTA đo lường được.',
   'Bộ 5 bài mạng xã hội + 1 kịch bản video 30 giây.', 1, 'marketing', 19),
  ('aaaaaaaa-aaaa-4aaa-8aaa-000000000003', '11111111-1111-4111-8111-111111111111',
   'Tạo bộ Sale Kit đối tác vận tải',
   'Biên soạn hồ sơ năng lực và chính sách hợp tác thuyết phục đội xe tham gia nền tảng.',
   '1. Tổng hợp lợi ích nổi bật cho tài xế\n2. Trình bày bảng phí minh bạch\n3. Bổ sung quy trình đăng ký 3 bước',
   ARRAY['Worker tài liệu', 'CRM'],
   'Số liệu có nguồn kiểm chứng, bố cục dễ đọc trên điện thoại.',
   'Tài liệu PDF 6–8 trang + kịch bản tư vấn nhanh.', 2, 'sales', 8)
ON CONFLICT (id) DO NOTHING;

-- Company Settings (Cấu hình & Lịch vận hành)
INSERT INTO public.company_settings (
  company_id, workspace_name, timezone, language,
  allow_ceo_hire, auto_learning, monthly_budget, alert_threshold, schedules
) VALUES (
  '11111111-1111-4111-8111-111111111111',
  'SocGO AI Official',
  'Asia/Bangkok (UTC+7)',
  'Tiếng Việt',
  true,
  true,
  5000000,
  80,
  '[
    {"id": "sch-1", "name": "Báo cáo tổng hợp buổi sáng", "cron": "08:30 · Thứ 2 – Thứ 6", "owner": "AI CEO", "enabled": true},
    {"id": "sch-2", "name": "Rà soát phiếu quá hạn", "cron": "17:00 · Hàng ngày", "owner": "AI Tech", "enabled": true},
    {"id": "sch-3", "name": "Tổng kết hiệu suất tuần", "cron": "09:00 · Thứ 2 hàng tuần", "owner": "AI CEO", "enabled": false}
  ]'::jsonb
)
ON CONFLICT (company_id) DO NOTHING;
