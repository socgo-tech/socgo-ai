-- ============================================================================
-- 051_perf_indexes.sql (Đợt 2 - Tối ưu Database: CHỈ THÊM index, không xóa cột/bảng)
-- ============================================================================

CREATE INDEX IF NOT EXISTS idx_tasks_company_status_updated
  ON public.tasks (company_id, status, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_task_runs_company_started
  ON public.task_runs (company_id, started_at DESC);

CREATE INDEX IF NOT EXISTS idx_task_runs_executor_started
  ON public.task_runs (LOWER(COALESCE(executor, '')), started_at DESC);

CREATE INDEX IF NOT EXISTS idx_task_logs_task_created
  ON public.task_logs (task_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_ceo_messages_company_project_created
  ON public.ceo_messages (company_id, project_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_approvals_company_created
  ON public.approvals (company_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_crm_customers_company_updated
  ON public.crm_customers (company_id, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_crm_customers_company_phone
  ON public.crm_customers (company_id, phone)
  WHERE COALESCE(TRIM(phone), '') <> '';

CREATE INDEX IF NOT EXISTS idx_crm_customers_company_email
  ON public.crm_customers (company_id, LOWER(email))
  WHERE COALESCE(TRIM(email), '') <> '';

CREATE INDEX IF NOT EXISTS idx_crm_customers_company_zalo_uid
  ON public.crm_customers (company_id, zalo_uid)
  WHERE COALESCE(TRIM(zalo_uid), '') <> '';
