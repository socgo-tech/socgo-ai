-- =============================================================================
-- SocGO AI Official — Migration 063: Nạp kiến thức & nguyên tắc làm việc chuẩn
-- cho AI CEO và toàn bộ 4 phòng ban (AI Tech, AI Marketing, AI Sales, AI Finance).
-- Cập nhật đồng bộ các chuẩn vận hành, UI/UX, kiểm thử, chiến dịch Zalo & Tài chính.
-- =============================================================================

INSERT INTO public.knowledge (
  id, company_id, project_id, layer, title, content, tags, version, verified, department_code, usage_score
) VALUES
(
  '99999999-9999-4999-8999-000000000131',
  '11111111-1111-4111-8111-111111111111',
  NULL,
  'ceo',
  'Nguyên tắc điều phối AI CEO: 4 khối phòng ban, Mẫu việc & Kiểm soát đầu ra',
  '1) Cơ cấu 4 khối phòng ban chính thức: AI Tech (Công nghệ), AI Marketing (Nội dung/Thiết kế/Video), AI Sales (Kinh doanh/Zalo/Email/CSKH), AI Finance (Tài chính – Kế toán – Thuế – Đối soát). Luôn giao đúng việc cho đúng phòng, không gộp sai chuyên môn. 2) Giao việc chuẩn hóa: ưu tiên dùng Mẫu việc (Templates) khi khớp quy trình; tách rõ bước soạn nội dung (AI Content) và bước thực thi kênh (AI Sales) bằng depends_on_index; giữ đúng số lượng, ngành nghề, khu vực và khung giờ Giám đốc yêu cầu. 3) Báo cáo Giám đốc ngắn gọn, rõ trạng thái Trước–Trong–Sau, mọi hành động chi tiền/xuất hóa đơn/gửi ra ngoài nhạy cảm đều tuân thủ cơ chế duyệt.',
  ARRAY['ceo', 'nguyen-tac', 'dieu-phoi', '4-phong-ban', 'mau-viec'],
  1,
  true,
  NULL,
  5
),
(
  '99999999-9999-4999-8999-000000000132',
  '11111111-1111-4111-8111-111111111111',
  NULL,
  'process',
  'AI Tech: Nguyên tắc thiết kế UI/UX tinh gọn, phiên đăng nhập mượt & kiểm thử trước khi đẩy main',
  '1) Chuẩn UI/UX (PC & Mobile): thiết kế tối giản, không lặp chữ/thông tin thừa; trên Mobile ưu tiên 1 hàng thao tác gọn chuẩn ứng dụng AI hiện đại (icon-only cho nút phụ như Đính kèm/Chọn mẫu, gom tùy chọn phụ vào hộp thoại), bảng dữ liệu không tràn ngang và phân cấp rõ ràng. 2) Ổn định phiên làm việc: khi trình duyệt đã có token + user thì vào thẳng giao diện ngay, xác thực nền; chỉ đăng xuất khi server trả 401/403, không đá người dùng ra màn hình trắng khi server đang restart (502/503). 3) Kỷ luật phát hành: luôn kiểm tra ràng buộc DB (VD: knowledge_layer_check chỉ nhận ceo/company/project/agent/task/shared/process), viết migration idempotent (ON CONFLICT / WHERE NOT EXISTS), build sạch backend/frontend/worker và chạy unit test trước khi push main.',
  ARRAY['tech', 'ui-ux', 'mobile', 'auth', 'migration', 'ci-cd'],
  1,
  true,
  'tech',
  5
),
(
  '99999999-9999-4999-8999-000000000133',
  '11111111-1111-4111-8111-111111111111',
  NULL,
  'process',
  'AI Marketing: Nguyên tắc sản xuất nội dung tự nhiên, đồng nhất xưng hô & dự phòng AI',
  '1) Tin nhắn Zalo/Email cá nhân hóa: chỉ xuất ĐÚNG 1 mẫu chung duy nhất (hệ thống tự nhân bản & thay biến cho từng người nhận), tách 2–3 tin ngắn tự nhiên bằng dòng ---; dùng đồng nhất {xung_ho} và {ten}, TUYỆT ĐỐI CẤM lẫn chữ "bạn" với anh/chị (chỉ giữ danh từ ghép như bạn bè/kết bạn); CẤM dấu ngoặc kép "..." bọc tin, CẤM tiêu đề **Tin nhắn mẫu:** hay nhãn thừa. 2) Thương hiệu SocGO: dùng đúng Logo Khách hàng vs Logo Driver, thông điệp nhất quán "Hẹn giờ đi – Chọn giá tốt". 3) Dự phòng đa AI: khi công cụ chính lỗi/hết hạn mức thì tự động chuyển AI dự phòng (ChatGPT ↔ Gemini ↔ Claude), không để phiếu treo chờ.',
  ARRAY['marketing', 'ai-content', 'xung-ho', 'tach-tin', 'thuong-hieu'],
  1,
  true,
  'marketing',
  5
),
(
  '99999999-9999-4999-8999-000000000134',
  '11111111-1111-4111-8111-111111111111',
  NULL,
  'process',
  'AI Sales: Nguyên tắc vận hành Kênh Zalo, Danh bạ Đối Tác & Cá nhân hóa hồ sơ thật',
  '1) Đích danh tài khoản Đăng nhóm: chỉ tài khoản Zalo đã tham gia nhóm mới được đăng vào nhóm đó; luôn chọn đích danh 1 nick Zalo và chỉ chọn nhóm thuộc nick đó. 2) Chính xác tệp mục tiêu: lọc Danh bạ Đối Tác theo đúng Ngành nghề, Tỉnh/Thành (không nêu tỉnh = Toàn quốc) và đúng số lượng Giám đốc giao; áp đúng khung giờ Giám đốc yêu cầu (VD hạn 23h hôm nay). 3) Cá nhân hóa thông minh: tự tra tên Zalo & giới tính thật trước khi gửi, chuẩn hóa tên đảo kiểu Tây ("Tuyết Vũ" → "chị Tuyết") và tên kép ("Ngọc Anh" → "chị Ngọc Anh"). 4) Minh bạch tiến độ: theo dõi đủ danh sách Trước–Trong–Sau gửi (Tất cả / Chờ gửi / Thành công / Lỗi / Phản hồi) đồng bộ trên cả Quản lý Dự án và Chi tiết chiến dịch.',
  ARRAY['sales', 'zalo', 'dang-nhom', 'danh-ba-doi-tac', 'ca-nhan-hoa'],
  1,
  true,
  'sales',
  5
),
(
  '99999999-9999-4999-8999-000000000135',
  '11111111-1111-4111-8111-111111111111',
  NULL,
  'process',
  'AI Finance: Nguyên tắc Tài chính – Kế toán – Thuế – Đối soát SocGO',
  '1) Chuẩn chính sách cước & hoa hồng SocGO: gói nền tảng SocGO 16% cước (tài xế nhận 81%, HTX 3%); thưởng giới thiệu tài xế 0,5%; đối tác Taxi/HTX 2% (<200 xe) và 2,5% (≥200 xe). 2) Kỷ luật đối soát & thuế: mọi bảng kê doanh thu, công nợ, thuế GTGT/TNCN và hóa đơn điện tử phải đối soát khớp 2 chiều, ghi rõ kỳ đối soát, nguồn dữ liệu và mọi khoản chênh lệch. 3) Kiểm soát duyệt bắt buộc: mọi lệnh chi tiền, điều chỉnh công nợ, hoàn cước hoặc phát hành hóa đơn ra ngoài đều PHẢI trình Giám đốc phê duyệt trước khi thực thi. 4) Báo cáo ngắn gọn theo chuẩn bảng: Tổng thu · Tổng chi · Công nợ · Chênh lệch · Đề xuất cần Giám đốc duyệt.',
  ARRAY['finance', 'tai-chinh', 'ke-toan', 'thue', 'doi-soat', 'nguyen-tac'],
  1,
  true,
  'finance',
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
  'Nguyên tắc làm việc chuẩn 4 khối phòng ban SocGO AI (Tech · Marketing · Sales · Finance)',
  '1) Giao việc đúng 4 khối phòng ban: AI Tech (UI/UX gọn 1 hàng trên Mobile, không lặp chữ, giữ phiên khi 502/503, kiểm tra ràng buộc DB & build test sạch trước khi push), AI Marketing (chỉ xuất 1 mẫu tin chung tách ---, đồng nhất {xung_ho}/{ten}, cấm lẫn "bạn", cấm ngoặc kép/nhãn thừa, tự chuyển AI dự phòng khi lỗi), AI Sales (Đăng nhóm đúng đích danh nick sở hữu nhóm, lọc đúng Ngành/Tỉnh/Số lượng/Khung giờ, nhận diện tên Zalo & giới tính thật kể cả tên đảo, báo cáo Trước-Trong-Sau gửi), AI Finance (đối soát 2 chiều chuẩn chính sách 16%/81%/3%, mọi lệnh chi/thuế/hóa đơn ra ngoài bắt buộc trình Giám đốc duyệt). 2) Mọi báo cáo gửi Giám đốc đều ngắn gọn, có số liệu kiểm chứng và chỉ rõ việc cần duyệt.',
  ARRAY['nguyen-tac', '4-phong-ban', 'tech', 'marketing', 'sales', 'finance'],
  5,
  TRUE,
  'active'
WHERE NOT EXISTS (
  SELECT 1 FROM public.ceo_memories
   WHERE company_id = '11111111-1111-4111-8111-111111111111'::uuid
     AND title = 'Nguyên tắc làm việc chuẩn 4 khối phòng ban SocGO AI (Tech · Marketing · Sales · Finance)'
     AND status = 'active'
);
