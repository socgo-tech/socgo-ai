-- =============================================================================
-- SocGO AI Official — Migration 012: CEO Orchestration, Monitoring & Learning
-- =============================================================================

-- 1. Extend tasks.status CHECK constraint to support CEO_REVIEW and WAITING_ANTIGRAVITY
DO $$
DECLARE
  c_name TEXT;
BEGIN
  SELECT con.conname INTO c_name
  FROM pg_constraint con
  JOIN pg_class rel ON rel.oid = con.conrelid
  JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
  WHERE nsp.nspname = 'public'
    AND rel.relname = 'tasks'
    AND con.contype = 'c'
    AND pg_get_constraintdef(con.oid) ILIKE '%status%';

  IF c_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.tasks DROP CONSTRAINT %I;', c_name);
  END IF;
END $$;

ALTER TABLE public.tasks
  ADD CONSTRAINT tasks_status_check CHECK (
    status IN (
      'NEW',
      'PLANNING',
      'PENDING_APPROVAL',
      'QUEUED',
      'IN_PROGRESS',
      'REVIEWING',
      'CEO_REVIEW',
      'REWORK',
      'WAITING_ANTIGRAVITY',
      'COMPLETED',
      'BLOCKED',
      'FAILED'
    )
  );

ALTER TABLE public.tasks
  ADD COLUMN IF NOT EXISTS plan_code TEXT,
  ADD COLUMN IF NOT EXISTS ceo_rework_count INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS ceo_review_note TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS antigravity_doc_path TEXT,
  ADD COLUMN IF NOT EXISTS task_category TEXT;

CREATE INDEX IF NOT EXISTS idx_tasks_plan_code ON public.tasks(company_id, plan_code);

-- 2. Extend knowledge.layer CHECK constraint to support 'process' + learning metadata
DO $$
DECLARE
  c_name TEXT;
BEGIN
  SELECT con.conname INTO c_name
  FROM pg_constraint con
  JOIN pg_class rel ON rel.oid = con.conrelid
  JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
  WHERE nsp.nspname = 'public'
    AND rel.relname = 'knowledge'
    AND con.contype = 'c'
    AND pg_get_constraintdef(con.oid) ILIKE '%layer%';

  IF c_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.knowledge DROP CONSTRAINT %I;', c_name);
  END IF;
END $$;

ALTER TABLE public.knowledge
  ADD CONSTRAINT knowledge_layer_check CHECK (
    layer IN ('ceo', 'company', 'project', 'agent', 'task', 'shared', 'process')
  );

ALTER TABLE public.knowledge
  ADD COLUMN IF NOT EXISTS department_code TEXT,
  ADD COLUMN IF NOT EXISTS task_category TEXT,
  ADD COLUMN IF NOT EXISTS usage_score INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS source_plan_code TEXT;

-- 3. Extend company_settings with CEO monitor interval
ALTER TABLE public.company_settings
  ADD COLUMN IF NOT EXISTS monitor_interval_minutes INTEGER NOT NULL DEFAULT 15,
  ADD COLUMN IF NOT EXISTS last_monitor_run_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS last_monitor_status TEXT NOT NULL DEFAULT 'ok';

-- 4. CEO Monitor Logs table
CREATE TABLE IF NOT EXISTS public.ceo_monitor_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'ok' CHECK (status IN ('ok', 'incident', 'resolved', 'escalated')),
  incidents_count INTEGER NOT NULL DEFAULT 0,
  used_llm BOOLEAN NOT NULL DEFAULT false,
  summary TEXT NOT NULL DEFAULT '',
  action_taken TEXT NOT NULL DEFAULT '',
  raw_findings JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_ceo_monitor_logs_company_created
  ON public.ceo_monitor_logs(company_id, created_at DESC);

-- 5. Process Upgrades table (learning loop proposals awaiting Director approval)
CREATE TABLE IF NOT EXISTS public.process_upgrades (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  knowledge_id UUID REFERENCES public.knowledge(id) ON DELETE SET NULL,
  plan_code TEXT,
  title TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'process' CHECK (category IN ('prompt', 'criteria', 'routing', 'process', 'executor')),
  department_code TEXT,
  current_behavior TEXT NOT NULL DEFAULT '',
  proposed_change TEXT NOT NULL DEFAULT '',
  expected_impact TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  director_note TEXT NOT NULL DEFAULT '',
  decided_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_process_upgrades_company_status
  ON public.process_upgrades(company_id, status, created_at DESC);

-- 6. Grants & RLS for authenticated and service_role
GRANT ALL ON TABLE public.ceo_monitor_logs TO authenticated, service_role;
GRANT ALL ON TABLE public.process_upgrades TO authenticated, service_role;

ALTER TABLE public.ceo_monitor_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.process_upgrades ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "authenticated_read_ceo_monitor_logs" ON public.ceo_monitor_logs;
DROP POLICY IF EXISTS "authenticated_write_ceo_monitor_logs" ON public.ceo_monitor_logs;
CREATE POLICY "authenticated_read_ceo_monitor_logs"
  ON public.ceo_monitor_logs FOR SELECT TO authenticated USING (true);
CREATE POLICY "authenticated_write_ceo_monitor_logs"
  ON public.ceo_monitor_logs FOR ALL TO authenticated USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "authenticated_read_process_upgrades" ON public.process_upgrades;
DROP POLICY IF EXISTS "authenticated_write_process_upgrades" ON public.process_upgrades;
CREATE POLICY "authenticated_read_process_upgrades"
  ON public.process_upgrades FOR SELECT TO authenticated USING (true);
CREATE POLICY "authenticated_write_process_upgrades"
  ON public.process_upgrades FOR ALL TO authenticated USING (true) WITH CHECK (true);

-- 7. Realtime publication
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.ceo_monitor_logs;
    ALTER PUBLICATION supabase_realtime ADD TABLE public.process_upgrades;
  END IF;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;
