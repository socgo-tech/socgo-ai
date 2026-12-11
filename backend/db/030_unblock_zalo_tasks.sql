-- =============================================================================
-- SocGO AI Official — Migration 030: Unblock & route Zalo campaign tasks
-- =============================================================================
-- Khắc phục lỗi các phiếu chuẩn bị/chạy chiến dịch Zalo bị chặn nhầm sang trình duyệt
-- ("Giao AI CEO làm bằng trình duyệt"):
-- 1) Gắn executor='zalo', task_category='zalo' cho các phiếu chạy chiến dịch gửi tin/kết bạn Zalo.
-- 2) Mở khóa các phiếu chuẩn bị (chốt nội dung, lập danh sách bạn bè Zalo...) đang BLOCKED về QUEUED.
-- 3) Mở khóa các phiếu chiến dịch Zalo đang BLOCKED về QUEUED NẾU đã có phê duyệt approved (hoặc không phải red).

WITH blocked_zalo_prep AS (
  UPDATE public.tasks t
     SET status = 'QUEUED',
         executor = CASE WHEN COALESCE(t.executor, '') IN ('', 'browser', 'chatgpt') THEN 'claude' ELSE t.executor END,
         task_category = CASE WHEN t.task_category IN ('browser', 'content') THEN 'general' ELSE t.task_category END,
         antigravity_doc_path = NULL,
         updated_at = now()
   WHERE t.status = 'BLOCKED'
     AND t.autonomy <> 'red'
     AND t.title ~* 'zalo'
     AND t.title ~* '^\s*(\[[^\]]+\]\s*)?(viết|soạn|chốt\s+nội\s+dung|chốt\s+danh\s+sách|lập\s+danh\s+sách|lên\s+danh\s+sách|chuẩn\s+bị|tổng\s+hợp|phân\s+tích|đề\s+xuất)'
     AND EXISTS (
       SELECT 1
         FROM public.task_logs l
        WHERE l.task_id = t.id
          AND l.note ILIKE '%trình duyệt%'
     )
   RETURNING t.id, t.company_id
)
INSERT INTO public.task_logs (company_id, task_id, actor, action, note)
SELECT company_id,
       id,
       'system-migration-030',
       'AUTO_REQUEUE_ZALO_PREP',
       'Mở khóa phiếu chuẩn bị Zalo bị chặn nhầm sang trình duyệt → đưa lại QUEUED để Worker thực thi với dữ liệu bạn bè Zalo đã đồng bộ.'
  FROM blocked_zalo_prep;

-- Gắn executor = 'zalo' cho các phiếu thực thi chiến dịch gửi tin / kết bạn Zalo chưa hoàn thành
UPDATE public.tasks t
   SET executor = 'zalo',
       task_category = 'zalo',
       antigravity_doc_path = NULL,
       updated_at = now()
 WHERE t.status IN ('PENDING_APPROVAL', 'QUEUED', 'BLOCKED', 'WAITING_CHATGPT')
   AND t.title ~* 'zalo'
   AND NOT (t.title ~* '^\s*(\[[^\]]+\]\s*)?(viết|soạn|chốt\s+nội\s+dung|chốt\s+danh\s+sách|lập\s+danh\s+sách|lên\s+danh\s+sách|chuẩn\s+bị|tổng\s+hợp|phân\s+tích|đề\s+xuất)')
   AND (
     t.title ~* '(chiến\s+dịch|gửi\s+tin|nhắn\s+tin|kết\s+bạn|đăng\s+bài)'
     OR t.goal ~* '(chiến\s+dịch|gửi\s+tin|nhắn\s+tin|kết\s+bạn)'
   );

-- Chỉ mở khóa phiếu chiến dịch Zalo đang BLOCKED nếu không phải mức red HOẶC đã có quyết định approved
WITH blocked_zalo_campaigns AS (
  UPDATE public.tasks t
     SET status = 'QUEUED',
         updated_at = now()
   WHERE t.status = 'BLOCKED'
     AND t.executor = 'zalo'
     AND (
       t.autonomy <> 'red'
       OR EXISTS (
         SELECT 1
           FROM public.approvals a
          WHERE a.task_id = t.id
            AND a.status = 'approved'
       )
     )
   RETURNING t.id, t.company_id
)
INSERT INTO public.task_logs (company_id, task_id, actor, action, note)
SELECT company_id,
       id,
       'system-migration-030',
       'AUTO_REQUEUE_ZALO_CAMPAIGN',
       'Mở khóa phiếu chiến dịch Zalo → giao Zalo Campaign Engine tự động tạo và chạy chiến dịch trong /zalo.'
  FROM blocked_zalo_campaigns;
