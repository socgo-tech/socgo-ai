-- Migration 014: thêm trạng thái WAITING_CHATGPT (chờ làm content/hình ảnh qua ChatGPT)
DO $$
DECLARE
  c_name TEXT;
BEGIN
  SELECT con.conname INTO c_name
  FROM pg_constraint con
  JOIN pg_class rel ON rel.oid = con.conrelid
  JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
  WHERE nsp.nspname = 'public' AND rel.relname = 'tasks' AND con.contype = 'c'
    AND pg_get_constraintdef(con.oid) ILIKE '%status%';
  IF c_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.tasks DROP CONSTRAINT %I;', c_name);
  END IF;
END $$;

ALTER TABLE public.tasks
  ADD CONSTRAINT tasks_status_check CHECK (
    status IN ('NEW','PLANNING','PENDING_APPROVAL','QUEUED','IN_PROGRESS','REVIEWING','CEO_REVIEW','REWORK','WAITING_ANTIGRAVITY','WAITING_CHATGPT','COMPLETED','BLOCKED','FAILED')
  );
