-- SOCGO AI CEO 2.0 — Step 08/48 (B08.1, B08.2, B08.3, B08.4):
-- PostgreSQL Idempotency Engine, Atomic Quota/Cooldown/Budget Counters,
-- Incident & Reconciliation Tracking, Audit Logs, and Durable DB Browser Leases.
-- Pure PostgreSQL (no Redis/BullMQ).

CREATE TABLE IF NOT EXISTS public.execution_idempotency_records (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL,
  idempotency_key TEXT NOT NULL,
  action TEXT NOT NULL,
  channel TEXT NOT NULL CHECK (channel IN ('email', 'zalo', 'facebook', 'youtube', 'tiktok', 'browser')),
  sender_account_id TEXT NOT NULL DEFAULT '',
  target_id TEXT NOT NULL DEFAULT '',
  task_id UUID,
  approval_id UUID,
  approval_digest TEXT NOT NULL DEFAULT '',
  entity_type TEXT NOT NULL DEFAULT '',
  entity_id TEXT NOT NULL DEFAULT '',
  business_run_key TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK (
    status IN (
      'not_executed',
      'executing',
      'succeeded',
      'failed_no_side_effect',
      'unknown_result',
      'pending_reconciliation'
    )
  ),
  execution_token TEXT NOT NULL DEFAULT '',
  worker_id TEXT NOT NULL DEFAULT '',
  attempt_no INT NOT NULL DEFAULT 1,
  quota_charged BOOLEAN NOT NULL DEFAULT FALSE,
  quota_window_key TEXT NOT NULL DEFAULT '',
  quota_cost_vnd BIGINT NOT NULL DEFAULT 0,
  external_id TEXT NOT NULL DEFAULT '',
  result_url TEXT NOT NULL DEFAULT '',
  result_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  evidence_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  error_code TEXT NOT NULL DEFAULT '',
  error_message TEXT NOT NULL DEFAULT '',
  started_at TIMESTAMPTZ,
  finished_at TIMESTAMPTZ,
  lease_expires_at TIMESTAMPTZ,
  reconciled_status TEXT NOT NULL DEFAULT '' CHECK (
    reconciled_status IN ('', 'confirmed_sent', 'confirmed_not_sent', 'cancelled')
  ),
  reconciled_by_id TEXT NOT NULL DEFAULT '',
  reconciled_by_name TEXT NOT NULL DEFAULT '',
  reconciled_at TIMESTAMPTZ,
  reconciled_note TEXT NOT NULL DEFAULT '',
  retry_authorized_by_id TEXT NOT NULL DEFAULT '',
  retry_authorized_by_name TEXT NOT NULL DEFAULT '',
  retry_authorized_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (company_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_exec_idem_company_status
  ON public.execution_idempotency_records (company_id, status, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_exec_idem_task
  ON public.execution_idempotency_records (company_id, task_id)
  WHERE task_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_exec_idem_entity
  ON public.execution_idempotency_records (company_id, entity_type, entity_id)
  WHERE entity_id <> '';

CREATE INDEX IF NOT EXISTS idx_exec_idem_lease_exp
  ON public.execution_idempotency_records (company_id, lease_expires_at)
  WHERE status = 'executing';

-- Atomic concurrent Quota / Cooldown / Budget counters (B08.2)
CREATE TABLE IF NOT EXISTS public.execution_quota_counters (
  company_id UUID NOT NULL,
  scope_type TEXT NOT NULL CHECK (scope_type IN ('account', 'channel', 'budget')),
  scope_key TEXT NOT NULL,
  window_key TEXT NOT NULL,
  used_count INT NOT NULL DEFAULT 0 CHECK (used_count >= 0),
  used_budget_vnd BIGINT NOT NULL DEFAULT 0 CHECK (used_budget_vnd >= 0),
  last_executed_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (company_id, scope_type, scope_key, window_key)
);

-- Durable Execution Incidents & Director Reconciliation Queue (B08.3 & B08.4)
CREATE TABLE IF NOT EXISTS public.execution_incidents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL,
  idempotency_id UUID REFERENCES public.execution_idempotency_records(id) ON DELETE SET NULL,
  idempotency_key TEXT NOT NULL DEFAULT '',
  channel TEXT NOT NULL CHECK (channel IN ('email', 'zalo', 'facebook', 'youtube', 'tiktok', 'browser')),
  action TEXT NOT NULL DEFAULT '',
  task_id UUID,
  approval_id UUID,
  entity_type TEXT NOT NULL DEFAULT '',
  entity_id TEXT NOT NULL DEFAULT '',
  sender_account_id TEXT NOT NULL DEFAULT '',
  target_id TEXT NOT NULL DEFAULT '',
  attempt_no INT NOT NULL DEFAULT 1,
  execution_state TEXT NOT NULL CHECK (
    execution_state IN (
      'not_executed',
      'executing',
      'succeeded',
      'failed_no_side_effect',
      'unknown_result',
      'pending_reconciliation'
    )
  ),
  incident_status TEXT NOT NULL DEFAULT 'open' CHECK (
    incident_status IN ('open', 'reconciled_sent', 'reconciled_not_sent', 'retry_approved', 'resolved', 'cancelled')
  ),
  severity TEXT NOT NULL DEFAULT 'high' CHECK (severity IN ('low', 'medium', 'high', 'critical')),
  reason_code TEXT NOT NULL DEFAULT '',
  summary TEXT NOT NULL DEFAULT '',
  evidence_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  reconciled_by_id TEXT NOT NULL DEFAULT '',
  reconciled_by_name TEXT NOT NULL DEFAULT '',
  reconciled_at TIMESTAMPTZ,
  reconciled_note TEXT NOT NULL DEFAULT '',
  retry_authorized_by_id TEXT NOT NULL DEFAULT '',
  retry_authorized_by_name TEXT NOT NULL DEFAULT '',
  retry_authorized_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_exec_incidents_company_status
  ON public.execution_incidents (company_id, incident_status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_exec_incidents_idem_key
  ON public.execution_incidents (company_id, idempotency_key)
  WHERE idempotency_key <> '';

-- Full immutable audit log for every incident creation, reconciliation & retry decision (B08.4)
CREATE TABLE IF NOT EXISTS public.execution_incident_audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL,
  incident_id UUID NOT NULL REFERENCES public.execution_incidents(id) ON DELETE CASCADE,
  actor_id TEXT NOT NULL,
  actor_name TEXT NOT NULL,
  actor_role TEXT NOT NULL,
  action TEXT NOT NULL,
  previous_status TEXT NOT NULL DEFAULT '',
  next_status TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_exec_incident_audit_lookup
  ON public.execution_incident_audit_logs (company_id, incident_id, created_at ASC);

-- Durable DB Browser Job Lease persistence for multi-Backend / multi-Worker & restart safety (B08.3)
ALTER TABLE public.social_browser_jobs
  ADD COLUMN IF NOT EXISTS claim_token_hash TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS lease_owner_scope TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS lease_company_id UUID,
  ADD COLUMN IF NOT EXISTS lease_attempt INT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS lease_denied_reason TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS idempotency_key TEXT NOT NULL DEFAULT '';
