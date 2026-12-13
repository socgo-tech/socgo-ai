-- 048: Bảng lưu lịch sử tự kiểm tra toàn hệ thống (System Self-Test & E2E)

CREATE TABLE IF NOT EXISTS public.test_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  trigger_type TEXT NOT NULL CHECK (trigger_type IN ('manual', 'scheduled', 'ci')),
  status TEXT NOT NULL CHECK (status IN ('running', 'passed', 'failed')),
  total_checks INT NOT NULL DEFAULT 0,
  passed_checks INT NOT NULL DEFAULT 0,
  failed_checks INT NOT NULL DEFAULT 0,
  duration_ms INT NOT NULL DEFAULT 0,
  summary TEXT NOT NULL DEFAULT '',
  details JSONB NOT NULL DEFAULT '[]'::jsonb,
  health_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
  error_screenshots TEXT[] NOT NULL DEFAULT '{}',
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at TIMESTAMPTZ,
  created_by TEXT NOT NULL DEFAULT 'system'
);

CREATE INDEX IF NOT EXISTS idx_test_runs_company_started
  ON public.test_runs(company_id, started_at DESC);
