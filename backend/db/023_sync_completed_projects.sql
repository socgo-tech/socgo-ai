-- Migration 023: tự động đồng bộ trạng thái 'done' (Xong) cho các dự án đã hoàn thành 100% phiếu công việc
UPDATE public.projects p
SET status = 'done'
WHERE p.status = 'active'
  AND EXISTS (
    SELECT 1 FROM public.tasks t WHERE t.project_id = p.id
  )
  AND NOT EXISTS (
    SELECT 1 FROM public.tasks t WHERE t.project_id = p.id AND t.status <> 'COMPLETED'
  );
