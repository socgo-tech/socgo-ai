-- ============================================================================
-- 056_seed_ceo_core_memories.sql
-- Nap san 12 ky uc & quy tac cot loi cua Giam doc vao bang ceo_memories.
-- Chi chen neu chua ton tai tieu de tuong ung (khong ghi de chinh sua cua Giam doc).
-- ============================================================================

-- Chuan hoa company_id default va du lieu cu (neu 054 da chay truoc do)
ALTER TABLE public.ceo_memories
  ALTER COLUMN company_id SET DEFAULT '11111111-1111-4111-8111-111111111111';
ALTER TABLE public.ceo_memory_summaries
  ALTER COLUMN company_id SET DEFAULT '11111111-1111-4111-8111-111111111111';
UPDATE public.ceo_memories
   SET company_id = '11111111-1111-4111-8111-111111111111'::uuid
 WHERE company_id = '11111111-1111-4111-8111-000000000001'::uuid;
UPDATE public.ceo_memory_summaries
   SET company_id = '11111111-1111-4111-8111-111111111111'::uuid
 WHERE company_id = '11111111-1111-4111-8111-000000000001'::uuid
   AND NOT EXISTS (
     SELECT 1 FROM public.ceo_memory_summaries s2
      WHERE s2.company_id = '11111111-1111-4111-8111-111111111111'::uuid
        AND s2.thread_key = public.ceo_memory_summaries.thread_key
   );

INSERT INTO public.ceo_memories (
  company_id, project_id, category, title, content, tags, importance, pinned, status
)
SELECT
  '11111111-1111-4111-8111-111111111111'::uuid,
  NULL,
  v.category,
  v.title,
  v.content,
  v.tags,
  v.importance,
  v.pinned,
  'active'
FROM (
  VALUES
    -- 5 QUY TAC CUNG (hard_rule, ghim vinh vien, uu tien 5/5)
    (
      'hard_rule',
      'Không tự ý gộp dự án mới vào dự án cũ',
      'Mỗi lệnh giao việc mới tại luồng Toàn công ty BẮT BUỘC tạo một dự án mới riêng biệt. Chỉ được gộp vào dự án đang chạy khi Giám đốc yêu cầu rõ ràng hoặc nhắn trực tiếp trong phòng chat của dự án đó.',
      ARRAY['du-an', 'dieu-phoi'],
      5,
      TRUE
    ),
    (
      'hard_rule',
      'Không bao giờ chặn cứng công việc',
      'Tuyệt đối không có việc nào bị chặn cứng trừ khi Giám đốc bật Dừng khẩn cấp. Việc mức đỏ phải hiển thị Popup/báo trợ lý để Giám đốc chọn hoặc tự động duyệt theo cài đặt (duyệt ngay / tự duyệt sau X phút).',
      ARRAY['phe-duyet', 'tu-duyet'],
      5,
      TRUE
    ),
    (
      'hard_rule',
      'Phân công đúng công cụ — không giao việc phi kỹ thuật cho Antigravity',
      'Việc lập trình/UI/API/fix lỗi hệ thống giao AI Tech (Antigravity / Claude). Việc Marketing, nội dung, ảnh, video, Zalo, Email giao đúng AI Marketing hoặc AI Sales (ChatGPT / Gemini / AI Flow / module nội bộ), không bao giờ đẩy sang Antigravity.',
      ARRAY['phan-cong', 'cong-cu'],
      5,
      TRUE
    ),
    (
      'hard_rule',
      'Báo cáo trung thực 100% số liệu & ghi rõ nhóm/đối tượng đã chạy',
      'Tuyệt đối không suy đoán số liệu chưa kiểm chứng. Chiến dịch Zalo tương tác nhóm bắt buộc ghi rõ tên nhóm đã chọn và tài khoản gửi; chiến dịch Email ghi rõ nguồn lọc và số lượng thực tế.',
      ARRAY['bao-cao', 'trung-thuc'],
      5,
      TRUE
    ),
    (
      'hard_rule',
      'Luôn bám sát giờ Việt Nam (UTC+7) khi chốt Deadline',
      'Mọi mốc thời gian và hạn chót phải đối chiếu đúng giờ hiện tại tại Việt Nam (UTC+7). Không bao giờ đề xuất deadline lùi về quá khứ (ví dụ 20h không được đề xuất xong trước 17h cùng ngày).',
      ARRAY['deadline', 'thoi-gian'],
      5,
      TRUE
    ),

    -- 3 THOI QUEN & PHONG CACH GIAM DOC (director_preference)
    (
      'director_preference',
      'Phong cách báo cáo ngắn gọn, đi thẳng vào trọng tâm',
      'Trả lời súc tích, rõ ràng 4 ý: việc đang làm, kết quả thực tế, deadline cam kết và điểm cần Giám đốc quyết định. Tránh viết dài dòng hoặc lặp lại thông tin thừa.',
      ARRAY['bao-cao', 'phong-cach'],
      5,
      TRUE
    ),
    (
      'director_preference',
      'Chiến dịch Danh bạ Đối Tác ưu tiên chế độ "Lấy tất cả" chạy rải đều',
      'Cả Email (Danh bạ Đối Tác >22.000 email sạch) và Zalo (SĐT di động sạch) đều ưu tiên chọn lọc theo Ngành nghề & Khu vực rồi chạy toàn bộ, hệ thống tự gửi rải đều theo hạn mức từng ngày đến khi hoàn thành.',
      ARRAY['danh-ba', 'email', 'zalo'],
      4,
      TRUE
    ),
    (
      'director_preference',
      'Chuẩn giọng đọc AI & hiển thị Trợ lý ảo',
      'Nút Nghe trong khung chat AI CEO dùng giọng nữ tiếng Việt tự nhiên. Trợ lý ảo chỉ hiển thị tin nhắn chữ ngắn gọn, không tự phát giọng nói và không che mặt nhân vật.',
      ARRAY['tro-ly', 'giong-doc'],
      4,
      FALSE
    ),

    -- 4 SU THAT VAN HANH HE THONG (entity_fact)
    (
      'entity_fact',
      'Chọn đúng tài khoản Zalo & thành viên Nhóm Zalo được chỉ định',
      'Khi Giám đốc chỉ định nick Zalo cụ thể (VD: Hải Socgo hoặc Nhật Socgo), phải dùng chính xác nick đó, không tự đổi sang nick khác. Chiến dịch tương tác nhóm phải quét đúng danh sách thành viên của nhóm đã chọn.',
      ARRAY['zalo', 'nhom-zalo'],
      4,
      TRUE
    ),
    (
      'entity_fact',
      'Mạng xã hội tách riêng 2 luồng Kho nội dung & Lịch đăng',
      'Kho nội dung (/social/posts) chỉ lưu kho bài viết + ảnh/video theo chủ đề ở trạng thái Sẵn sàng. Lịch đăng (/social/schedule) và Việc định kỳ (/recurring) tự bốc lần lượt bài Sẵn sàng (FIFO) kèm link kênh đã lưu; hết kho AI Marketing tự soạn mới.',
      ARRAY['mang-xa-hoi', 'kho-noi-dung', 'lich-dang'],
      4,
      FALSE
    ),
    (
      'entity_fact',
      'Kênh Facebook / TikTok / YouTube dùng đúng danh sách link đã lưu',
      'Các kênh Mạng xã hội được lưu gọn gồm Tên kênh và Link kênh. Khi Giám đốc yêu cầu đăng bài hoặc truy cập kênh, dùng đúng danh sách link đã lưu trong hệ thống.',
      ARRAY['facebook', 'tiktok', 'youtube'],
      4,
      FALSE
    ),
    (
      'entity_fact',
      '12 Mẫu việc chuẩn (/templates) & kích hoạt bám sát Deadline',
      'Hệ thống có sẵn 12 Mẫu việc (EMAIL_DOI_TAC, ZALO_DOI_TAC, ZALO_NHOM, KHO_NOI_DUNG_MXH, LICH_DANG_MXH, EMAIL_NHANH, BAO_CAO_CEO, VIDEO8, VIDEO30, VIDEO_TUY_CHON, FANPAGE, ZALO). Khi Giám đốc gọi mã mẫu kèm deadline, AI CEO áp đúng quy trình và nhân sự chuẩn.',
      ARRAY['mau-viec', 'quy-trinh'],
      4,
      FALSE
    )
) AS v(category, title, content, tags, importance, pinned)
WHERE NOT EXISTS (
  SELECT 1
    FROM public.ceo_memories m
   WHERE m.company_id = '11111111-1111-4111-8111-111111111111'::uuid
     AND m.title = v.title
     AND m.status = 'active'
);
