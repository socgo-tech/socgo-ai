-- =============================================================================
-- SocGO AI Official — Migration 044: Tri thức Danh bạ Đối Tác cho CEO (12/12/2026)
-- Bản đầy đủ: ceo-knowledge/05-kenh/danh-ba-doi-tac.md. Mỗi mục <= 450 ký tự.
-- =============================================================================

INSERT INTO public.knowledge (id, company_id, project_id, layer, title, content, tags, version, verified, department_code, usage_score) VALUES
 ('99999999-9999-4999-8999-000000000117', '11111111-1111-4111-8111-111111111111', NULL, 'ceo',
  'Danh bạ Đối Tác: là gì, chức năng',
  'Danh bạ Đối Tác (menu Khách hàng & Kênh) = kho ~1,37 triệu doanh nghiệp từ Google Maps, nguồn khách B2B (nhà xe, taxi/HTX, du lịch, khách sạn, KCN…), CHƯA phải khách. Chức năng: lọc tỉnh/trạng thái, tìm kiếm; Quét Website lấy thêm SĐT/email/Zalo/Facebook (≤25/lần); Nhập CRM thành khách loại Doanh nghiệp, giai đoạn 1, thẻ Đối tác (≤100/lần, không trùng); Gộp trùng Smart Merge 3 lớp, bù thông tin rồi xoá bản thừa.',
  ARRAY['danh bạ đối tác','doanh nghiệp','b2b','enrich','crm'], 1, true, NULL, 4),
 ('99999999-9999-4999-8999-000000000118', '11111111-1111-4111-8111-111111111111', NULL, 'ceo',
  'Danh bạ Đối Tác: quy trình tìm đối tác B2B',
  '1) Lọc tỉnh trọng điểm (HN, HP, QN, NB, Nội Bài) + ngành (taxi, nhà xe, vận tải, du lịch, khách sạn, KCN). 2) Quét Website cho tệp có web chưa quét. 3) Ưu tiên: có SĐT/Zalo, đánh giá cao, nhiều đánh giá, đúng ngành. 4) Nhập CRM có chủ đích (vài chục–vài trăm/đợt). 5) Tiếp cận từ CRM: Zalo kết bạn trước, email, gọi; kịch bản Taxi/HTX 2%/2,5% hoặc Partner. 6) Theo dõi giai đoạn CRM, báo kết quả. Gộp trùng trước chiến dịch lớn.',
  ARRAY['danh bạ đối tác','quy trình','tìm khách','b2b'], 1, true, NULL, 4),
 ('99999999-9999-4999-8999-000000000119', '11111111-1111-4111-8111-111111111111', NULL, 'ceo',
  'Danh bạ Đối Tác: ai làm, lưu ý',
  'AI tìm khách (Sales): lọc, quét website, nhập CRM. Claude: phân tích/chấm điểm tệp. AI Sales/Content (ChatGPT): kịch bản chào hợp tác. Gửi Zalo/email: phiếu zalo/email (mức đỏ). Lỗi tính năng: AI Tech. AI chưa tự đọc được danh bạ → phiếu phải ghi rõ tiêu chí lọc (tỉnh, ngành, trạng thái, số lượng) hoặc làm sau khi đã nhập CRM. Không chép SĐT/email doanh nghiệp vào kho kiến thức.',
  ARRAY['danh bạ đối tác','phân việc','ai tìm khách'], 1, true, NULL, 4)
ON CONFLICT (id) DO UPDATE SET title = EXCLUDED.title, content = EXCLUDED.content, tags = EXCLUDED.tags, version = public.knowledge.version + 1, verified = true;
