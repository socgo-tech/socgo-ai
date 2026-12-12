-- ============================================================================
-- 044_recurring_tasks.sql
-- Giao viec dinh ky (Recurring Tasks) + Lich su cac lan da chay
-- ============================================================================

CREATE TABLE IF NOT EXISTS recurring_tasks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL DEFAULT '11111111-1111-4111-8111-111111111111',
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  department_id UUID,
  agent_id UUID,
  assignee_label TEXT NOT NULL DEFAULT '',
  frequency TEXT NOT NULL DEFAULT 'weekly'
    CHECK (frequency IN ('daily', 'weekly', 'monthly')),
  days_of_week INT[] NOT NULL DEFAULT '{1}',
  day_of_month INT,
  run_time TEXT NOT NULL DEFAULT '08:00',
  start_date DATE NOT NULL DEFAULT CURRENT_DATE,
  end_date DATE,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  last_run_at TIMESTAMPTZ,
  last_run_period TEXT NOT NULL DEFAULT '',
  next_run_at TIMESTAMPTZ,
  created_by TEXT NOT NULL DEFAULT 'director',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_recurring_tasks_company ON recurring_tasks(company_id);
CREATE INDEX IF NOT EXISTS idx_recurring_tasks_due
  ON recurring_tasks(enabled, next_run_at)
  WHERE enabled = TRUE AND next_run_at IS NOT NULL;

CREATE TABLE IF NOT EXISTS recurring_task_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  recurring_task_id UUID NOT NULL REFERENCES recurring_tasks(id) ON DELETE CASCADE,
  period_key TEXT NOT NULL,
  project_id UUID,
  task_id UUID,
  status TEXT NOT NULL DEFAULT 'created',
  note TEXT NOT NULL DEFAULT '',
  ran_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (recurring_task_id, period_key)
);

CREATE INDEX IF NOT EXISTS idx_recurring_task_runs_parent
  ON recurring_task_runs(recurring_task_id, ran_at DESC);
