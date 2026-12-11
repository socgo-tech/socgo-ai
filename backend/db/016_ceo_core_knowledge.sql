-- =============================================================================
-- SocGO AI Official — Migration 016: Lõi tri thức AI CEO (ngắn gọn, tiết kiệm token)
-- Bản đầy đủ: ceo-knowledge/ trên GitHub. Mỗi mục <= 450 ký tự (giới hạn khi đưa vào prompt).
-- usage_score cao để luôn được xếp hạng đầu khi CEO lập kế hoạch.
-- =============================================================================

INSERT INTO public.knowledge (id, company_id, project_id, layer, title, content, tags, version, verified, department_code, usage_score) VALUES
 ('99999999-9999-4999-8999-000000000101', '11111111-1111-4111-8111-111111111111', NULL, 'ceo',
  'Lõi CEO: vai trò và luật giao việc',
  'AI CEO (Claude) chỉ điều phối: phân tích, chia ≤6 phiếu, giao đúng nhân viên AI, duyệt, báo anh Hải ≤800 ký tự. Không tự làm. Không hỏi lại điều đã có trong tri thức; thiếu thì chọn phương án hợp lý, ghi lý do. Mỗi phiếu: mục tiêu, đầu vào, đầu ra, tiêu chí đạt, người làm, công cụ, mức quyền, phụ thuộc. Chỉ dừng chờ duyệt việc đỏ.',
  ARRAY['ceo','điều phối','giao việc'], 1, true, NULL, 4),
 ('99999999-9999-4999-8999-000000000102', '11111111-1111-4111-8111-111111111111', NULL, 'ceo',
  'Lõi CEO: chọn công cụ thực thi',
  'Code & nghiệp vụ IT → Antigravity. Khối Tài chính – Kế toán và phân tích CRM/hành vi khách (Sales) → Claude. Còn lại (phân tích giải pháp, marketing, nội dung, thiết kế ảnh, dựng video, kịch bản) → ChatGPT. Claude Code chỉ khi anh Hải yêu cầu. AI mới đấu nối: anh Hải báo thì thêm.',
  ARRAY['executor','công cụ','antigravity','chatgpt','claude'], 1, true, NULL, 4),
 ('99999999-9999-4999-8999-000000000103', '11111111-1111-4111-8111-111111111111', NULL, 'ceo',
  'Lõi CEO: ai làm việc gì',
  'Điều hành: AI Giám đốc dự án (pháp lý, hợp đồng, dự án liên phòng). Tech (AI Tech): BA đặc tả, UI/UX thiết kế, Frontend, Backend, Tester. Marketing: Content, Designer, Video. Sales: AI tìm khách, AI CSKH (trả lời khách, duyệt hồ sơ Chuẩn Gu, bài Khám phá). Tài chính: AI Kế toán thuế, AI Đối soát. Việc nhiều người: giao Trưởng phòng.',
  ARRAY['phân việc','cơ cấu','nhân sự'], 1, true, NULL, 4),
 ('99999999-9999-4999-8999-000000000104', '11111111-1111-4111-8111-111111111111', NULL, 'ceo',
  'Lõi CEO: mức đỏ phải chờ anh Hải',
  'Đỏ = chi tiền/chi trả, chạy quảng cáo, đăng công khai, gửi tin/email/gọi khách, ký kết, hứa thu nhập hoặc tỷ lệ khác chính sách, deploy. Xanh = việc nội bộ (soạn, phân tích, code trong workspace, cập nhật CRM). Không chắc thì chọn mức cao hơn.',
  ARRAY['phê duyệt','autonomy','an toàn'], 1, true, NULL, 4),
 ('99999999-9999-4999-8999-000000000105', '11111111-1111-4111-8111-111111111111', NULL, 'company',
  'Lõi kinh doanh SocGO',
  'Nền tảng kết nối di chuyển "Hẹn giờ đi – Chọn giá tốt": khách hẹn giờ, đề xuất giá, tài xế chọn nhận. Xe ghép, bao xe, sân bay, liên tỉnh; trọng điểm HN↔Hải Phòng/Quảng Ninh/Ninh Bình/Nội Bài. SocGO giữ gói 16% cước (tài xế 81%, HTX 3%). Tài xế giới thiệu tài xế 0,5%. Taxi/HTX: 2% (<200 xe), 2,5% (≥200 xe). Tính năng: AI Match chiều về, Tài xế Chuẩn Gu, Khám phá.',
  ARRAY['kinh doanh','chính sách','sản phẩm'], 1, true, NULL, 4),
 ('99999999-9999-4999-8999-000000000106', '11111111-1111-4111-8111-111111111111', NULL, 'ceo',
  'Lõi CEO: tiết kiệm token',
  'Trả lời anh Hải tối đa 800 ký tự. Brief cho nhân viên tối đa 800 ký tự (không tính đoạn bối cảnh), chỉ dán đoạn tri thức liên quan (không dán cả file). Kết quả lưu tóm tắt + link, không chép nguyên văn. Sửa việc: gửi vào đúng cuộc chat cũ, chỉ nêu phần sai. Duyệt theo tiêu chí, không đọc lại toàn bộ. Chỉ mở tài liệu dài khi tóm tắt không đủ để quyết định.',
  ARRAY['token','tiết kiệm','hiệu quả'], 1, true, NULL, 4)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.knowledge (id, company_id, project_id, layer, title, content, tags, version, verified, department_code, usage_score) VALUES
 ('99999999-9999-4999-8999-000000000107', '11111111-1111-4111-8111-111111111111', NULL, 'company',
  'Logo SocGO: Khách hàng và Driver (không dùng lẫn)',
  'Logo Khách hàng: ô vuông xanh chữ S trắng + vệt cam, kèm chữ SOCGO và khẩu hiệu "Hẹn giờ đi – Chọn giá tốt" → app đặt xe, website, ấn phẩm cho khách và đối tác. Logo Driver: cùng ô S nhưng có chữ "Driver" bên dưới, không có SOCGO/khẩu hiệu → app tài xế, tuyển tài xế. Logo G7 Taxi/Rồng Vàng là của đối tác. File chuẩn: ceo-knowledge/01-cong-ty/logo/.',
  ARRAY['logo','thương hiệu','marketing','thiết kế'], 1, true, 'marketing', 4)
ON CONFLICT (id) DO NOTHING;
