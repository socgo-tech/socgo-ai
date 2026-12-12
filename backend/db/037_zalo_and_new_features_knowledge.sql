-- =============================================================================
-- SocGO AI Official — Migration 037: Tri thức Zalo + tính năng mới (12/12/2026)
-- Bản đầy đủ: ceo-knowledge/05-kenh/zalo.md và 00-ceo/tinh-nang-moi-ceo-socgo.md. Mỗi mục <= 450 ký tự.
-- =============================================================================

INSERT INTO public.knowledge (id, company_id, project_id, layer, title, content, tags, version, verified, department_code, usage_score) VALUES
 ('99999999-9999-4999-8999-000000000108', '11111111-1111-4111-8111-111111111111', NULL, 'ceo',
  'Zalo: 6 loại chiến dịch và khi nào dùng',
  'Mục Zalo (nick Zalo cá nhân, chạy VPS): Kết bạn (người chưa là bạn, từ CRM/Excel/thành viên nhóm); Nhắn tin (bạn bè, CRM, Excel); Tương tác nhóm (chọn nhóm → tích thành viên → nhắn riêng hoặc kết bạn); Đăng nhóm (chỉ nhóm cho phép đăng); Tham gia nhóm (link zalo.me/g/...); Rada đi săn (quét nhóm theo từ khoá như ''cần xe'', ra mục tiêu → kết bạn/nhắn/lưu CRM). Người lạ → Kết bạn trước, bạn bè → Nhắn tin.',
  ARRAY['zalo','chiến dịch','kết bạn','nhắn tin','nhóm','rada'], 1, true, NULL, 4),
 ('99999999-9999-4999-8999-000000000109', '11111111-1111-4111-8111-111111111111', NULL, 'ceo',
  'Zalo: luật chạy an toàn và hạn mức',
  'Chỉ chạy 07:00–21:00 giờ VN (cắt cứng). Mỗi nick/ngày mặc định: kết bạn 20, tin riêng 30, đăng nhóm 10 (chỉnh ở trang Tài khoản); chiến dịch mặc định 30/ngày, lấy số nhỏ hơn. Giãn cách ngẫu nhiên 25–60s (CEO tạo: 120s), nick nghỉ 15s mỗi lượt, chia vòng nhiều nick. Không gửi trùng 1 người. Nick offline/hết mức/bị hạn chế tự bỏ qua. Chưa duyệt thì không chạy (app đang tự duyệt hết).',
  ARRAY['zalo','hạn mức','an toàn','giờ chạy','anti-ban'], 1, true, NULL, 4),
 ('99999999-9999-4999-8999-000000000110', '11111111-1111-4111-8111-111111111111', NULL, 'ceo',
  'Zalo: kết quả kết bạn và tham gia nhóm',
  'Kết bạn: nếu người nhận đã là bạn (hoặc vừa thành bạn) → hệ thống gửi lời chào thành tin chat thật, chỉ ghi thành công khi Zalo xác nhận. Chưa là bạn → lời chào nằm trong lời mời. Tham gia nhóm: Đã vào / Đã ở trong nhóm (không tốn hạn mức) / Chờ trưởng-phó nhóm duyệt / Bị từ chối (link hết hạn, nhóm khoá link). Rada: tự kết bạn/nhắn theo kịch bản chỉ ở chế độ realtime.',
  ARRAY['zalo','kết bạn','tham gia nhóm','rada','kết quả'], 1, true, NULL, 4),
 ('99999999-9999-4999-8999-000000000111', '11111111-1111-4111-8111-111111111111', NULL, 'ceo',
  'Zalo: nghĩa các lỗi thường gặp',
  'Mã 215 = người nhận chặn/không nhận lời mời → bỏ. ''Không tìm thấy Zalo cho SĐT'' = số chưa có Zalo hoặc ẩn tìm qua số. ''Tham số không hợp lệ'' = UID/SĐT/mã nhóm sai hoặc người nhận chặn tin người lạ → kiểm tra dữ liệu, chuyển sang Kết bạn trước. ''Chưa kết nối/phiên hết hạn'' = anh quét QR lại. ''Bị hạn chế'' = Zalo nghi spam → ngừng nick, giảm hạn mức. Nhóm chỉ thấy admin = nhóm ẩn thành viên, dùng Rada.',
  ARRAY['zalo','lỗi','215','tham số không hợp lệ','bị hạn chế'], 1, true, NULL, 4),
 ('99999999-9999-4999-8999-000000000112', '11111111-1111-4111-8111-111111111111', NULL, 'ceo',
  'Zalo: CEO giao việc Zalo thế nào',
  'Soạn/chốt nội dung, lập danh sách → phiếu thường (ChatGPT soạn; Claude phân tích CRM). Gửi tin/kết bạn/đăng nhóm hàng loạt → phiếu executor ''zalo'': Zalo Campaign Engine tự tạo chiến dịch trong /zalo, KHÔNG dùng trình duyệt. Nội dung cần bản chính + 1 biến thể, có tên người nhận. Trang Hộp thư: AI CSKH trả lời khách, gắn Hot/Warm/Cool. Báo anh: đã gửi/thành công/lỗi chính. Chi tiết: ceo-knowledge/05-kenh/zalo.md.',
  ARRAY['zalo','executor','giao việc','hộp thư'], 1, true, NULL, 4),
 ('99999999-9999-4999-8999-000000000113', '11111111-1111-4111-8111-111111111111', NULL, 'ceo',
  'Tính năng mới app ceo.socgo.vn (12/12)',
  'Gửi email → executor ''email'' (Gmail đã kết nối, không dùng browser; người nhận chỉ lấy từ phiếu). Fanpage, YouTube, TikTok tự đăng bài/video đã duyệt; nhóm FB do Claude đăng qua trình duyệt máy anh. AI Gateway: hạn mức/ngày từng AI, thêm Gemini (nội dung/ảnh/Veo) và AI Flow video; AI hết mức → chọn AI khác. App tự duyệt hết, có đồng hồ đếm ngược. Antigravity tắt → Claude code thay. Thẻ phiếu có đồng hồ trạng thái.',
  ARRAY['tính năng mới','email','ai gateway','mạng xã hội','tự duyệt'], 1, true, NULL, 4),
 ('99999999-9999-4999-8999-000000000114', '11111111-1111-4111-8111-111111111111', NULL, 'ceo',
  'Anh Hải dùng giọng nói và app điện thoại',
  'Anh có thể nói thay gõ (mic, nhận giọng tiếng Việt trên VPS) → tin có thể thiếu dấu/sai chữ: hiểu theo ý, không hỏi lại vì lỗi chữ. Câu trả lời có nút Nghe đọc to → viết câu ngắn, ý chính trước. App cài được trên điện thoại: Android bấm ''Cài đặt ứng dụng''; iPhone mở Safari → Chia sẻ → Thêm vào Màn hình chính.',
  ARRAY['giọng nói','pwa','điện thoại','giao tiếp'], 1, true, NULL, 4)
ON CONFLICT (id) DO UPDATE SET title = EXCLUDED.title, content = EXCLUDED.content, tags = EXCLUDED.tags, version = public.knowledge.version + 1, verified = true;
