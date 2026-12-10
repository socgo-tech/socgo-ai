-- =============================================================================
-- SocGO AI Official — Migration 004: Workers, Task Runs & Auto-Execution Settings
-- =============================================================================

-- 1. Add optional executor column to tasks
ALTER TABLE public.tasks
  ADD COLUMN IF NOT EXISTS executor TEXT;

-- 2. Extend company_settings with Worker & Auto-CEO controls
ALTER TABLE public.company_settings
  ADD COLUMN IF NOT EXISTS worker_enabled BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS max_rework INTEGER NOT NULL DEFAULT 2,
  ADD COLUMN IF NOT EXISTS auto_ceo BOOLEAN NOT NULL DEFAULT true;

-- 3. Workers table
CREATE TABLE IF NOT EXISTS public.workers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'online' CHECK (status IN ('online', 'offline', 'paused')),
  tools TEXT[] NOT NULL DEFAULT '{}',
  current_task_id UUID REFERENCES public.tasks(id) ON DELETE SET NULL,
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (company_id, name)
);

-- 4. Task Runs table (lịch sử các lần Worker thực thi phiếu)
CREATE TABLE IF NOT EXISTS public.task_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  task_id UUID NOT NULL REFERENCES public.tasks(id) ON DELETE CASCADE,
  worker_id UUID REFERENCES public.workers(id) ON DELETE SET NULL,
  executor TEXT NOT NULL,
  attempt INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'succeeded', 'failed')),
  prompt TEXT NOT NULL DEFAULT '',
  output TEXT NOT NULL DEFAULT '',
  error TEXT NOT NULL DEFAULT '',
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_workers_company ON public.workers(company_id);
CREATE INDEX IF NOT EXISTS idx_task_runs_task ON public.task_runs(task_id);
CREATE INDEX IF NOT EXISTS idx_task_runs_worker ON public.task_runs(worker_id);

-- 5. Atomic task claim RPC function (ensures no duplicate claims, respects depends_on & red approval rule)
CREATE OR REPLACE FUNCTION public.claim_next_task(p_company_id UUID, p_worker_id UUID)
RETURNS SETOF public.tasks
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_worker_enabled BOOLEAN;
  v_task_id UUID;
BEGIN
  SELECT worker_enabled INTO v_worker_enabled
  FROM public.company_settings
  WHERE company_id = p_company_id
  LIMIT 1;

  IF COALESCE(v_worker_enabled, true) = false THEN
    RETURN;
  END IF;

  SELECT t.id INTO v_task_id
  FROM public.tasks t
  WHERE t.company_id = p_company_id
    AND t.status = 'QUEUED'
    -- Every dependency must be COMPLETED
    AND NOT EXISTS (
      SELECT 1
      FROM unnest(t.depends_on) AS dep_id
      LEFT JOIN public.tasks dep ON dep.id = dep_id
      WHERE dep.id IS NULL OR dep.status <> 'COMPLETED'
    )
    -- Red autonomy tasks must have an approved approval record
    AND (
      t.autonomy <> 'red'
      OR EXISTS (
        SELECT 1
        FROM public.approvals a
        WHERE a.task_id = t.id AND a.status = 'approved'
      )
    )
  ORDER BY t.created_at ASC
  FOR UPDATE SKIP LOCKED
  LIMIT 1;

  IF v_task_id IS NULL THEN
    RETURN;
  END IF;

  UPDATE public.workers
  SET current_task_id = v_task_id, last_seen_at = now(), status = 'online'
  WHERE id = p_worker_id;

  RETURN QUERY
  UPDATE public.tasks
  SET status = 'IN_PROGRESS', updated_at = now()
  WHERE id = v_task_id AND status = 'QUEUED'
  RETURNING *;
END;
$$;

-- 6. Atomic CEO message claim RPC function (claims oldest director message with status='new')
CREATE OR REPLACE FUNCTION public.claim_next_ceo_message(p_company_id UUID)
RETURNS SETOF public.ceo_messages
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_auto_ceo BOOLEAN;
  v_worker_enabled BOOLEAN;
  v_msg_id UUID;
BEGIN
  SELECT auto_ceo, worker_enabled INTO v_auto_ceo, v_worker_enabled
  FROM public.company_settings
  WHERE company_id = p_company_id
  LIMIT 1;

  IF COALESCE(v_auto_ceo, true) = false OR COALESCE(v_worker_enabled, true) = false THEN
    RETURN;
  END IF;

  SELECT m.id INTO v_msg_id
  FROM public.ceo_messages m
  WHERE m.company_id = p_company_id
    AND m.sender = 'director'
    AND m.status = 'new'
  ORDER BY m.created_at ASC
  FOR UPDATE SKIP LOCKED
  LIMIT 1;

  IF v_msg_id IS NULL THEN
    RETURN;
  END IF;

  RETURN QUERY
  UPDATE public.ceo_messages
  SET status = 'read'
  WHERE id = v_msg_id AND status = 'new'
  RETURNING *;
END;
$$;

-- 7. Enable RLS + Policies + Grants for authenticated & service_role
ALTER TABLE public.workers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.task_runs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "authenticated_read_workers" ON public.workers;
DROP POLICY IF EXISTS "authenticated_write_workers" ON public.workers;
CREATE POLICY "authenticated_read_workers" ON public.workers FOR SELECT TO authenticated USING (true);
CREATE POLICY "authenticated_write_workers" ON public.workers FOR ALL TO authenticated USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "authenticated_read_task_runs" ON public.task_runs;
DROP POLICY IF EXISTS "authenticated_write_task_runs" ON public.task_runs;
CREATE POLICY "authenticated_read_task_runs" ON public.task_runs FOR SELECT TO authenticated USING (true);
CREATE POLICY "authenticated_write_task_runs" ON public.task_runs FOR ALL TO authenticated USING (true) WITH CHECK (true);

GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
GRANT ALL ON ALL TABLES IN SCHEMA public TO authenticated, service_role;
GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.claim_next_task(UUID, UUID) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.claim_next_ceo_message(UUID) TO authenticated, service_role;

-- 8. Enable Realtime on workers and task_runs
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.workers;
    ALTER PUBLICATION supabase_realtime ADD TABLE public.task_runs;
  END IF;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;
