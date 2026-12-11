-- Migration 019: Ghi lại thời điểm chuyển trạng thái của từng phiếu công việc
-- status_changed_at : lúc phiếu bước vào trạng thái hiện tại
-- completed_at      : lúc phiếu Hoàn thành (NULL nếu chưa xong / bị mở lại)
-- status_history    : danh sách [{ "status": "...", "at": "..." }] theo thứ tự thời gian
ALTER TABLE public.tasks
  ADD COLUMN IF NOT EXISTS status_changed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS completed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS status_history JSONB NOT NULL DEFAULT '[]'::jsonb;

-- Phiếu cũ chưa có lịch sử: lấy updated_at làm mốc gần đúng
UPDATE public.tasks
SET status_changed_at = COALESCE(status_changed_at, updated_at, created_at),
    completed_at = CASE WHEN status = 'COMPLETED' THEN COALESCE(completed_at, updated_at) ELSE completed_at END,
    status_history = CASE
      WHEN jsonb_array_length(status_history) = 0 THEN
        jsonb_build_array(jsonb_build_object('status', status, 'at', COALESCE(updated_at, created_at), 'approx', true))
      ELSE status_history
    END;

CREATE OR REPLACE FUNCTION public.track_task_status_timing()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.status_changed_at := COALESCE(NEW.status_changed_at, now());
    NEW.status_history := jsonb_build_array(jsonb_build_object('status', NEW.status, 'at', NEW.status_changed_at));
    IF NEW.status = 'COMPLETED' THEN
      NEW.completed_at := COALESCE(NEW.completed_at, NEW.status_changed_at);
    END IF;
  ELSIF NEW.status IS DISTINCT FROM OLD.status THEN
    NEW.status_changed_at := now();
    NEW.status_history := COALESCE(OLD.status_history, '[]'::jsonb)
      || jsonb_build_array(jsonb_build_object('status', NEW.status, 'at', NEW.status_changed_at));
    IF NEW.status = 'COMPLETED' THEN
      NEW.completed_at := NEW.status_changed_at;
    ELSE
      NEW.completed_at := NULL;
    END IF;
  ELSE
    -- Không đổi trạng thái: giữ nguyên các mốc thời gian
    NEW.status_changed_at := OLD.status_changed_at;
    NEW.completed_at := OLD.completed_at;
    NEW.status_history := OLD.status_history;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_tasks_status_timing ON public.tasks;
CREATE TRIGGER trg_tasks_status_timing
  BEFORE INSERT OR UPDATE ON public.tasks
  FOR EACH ROW EXECUTE FUNCTION public.track_task_status_timing();
