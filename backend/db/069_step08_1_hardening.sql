-- SOCGO AI CEO 2.0 — Step 08.1/48 Hardening:
-- 1. Single-use server-issued retry grants (`execution_retry_grants`) with partial unique index.
-- 2. Exact per-scope/per-window/per-attempt quota reservation ledger (`execution_quota_reservations`).
-- 3. Cross-midnight date-independent cooldown + company/campaign scopes on `execution_quota_counters`.
-- 4. Generation fencing, terminal `is_cancelled`, structured reconciliation evidence, and durable incident outbox.
-- 5. Browser lease generation + ledger linkage on `social_browser_jobs`.

ALTER TABLE public.execution_idempotency_records
  ADD COLUMN IF NOT EXISTS execution_generation INT NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS is_cancelled BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS logical_occurrence_key TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS retry_context_json JSONB NOT NULL DEFAULT '{}'::jsonb;

-- Expand quota counter scope_type to support company, campaign, and date-independent cooldown
DO $$
DECLARE
  c_name TEXT;
BEGIN
  FOR c_name IN
    SELECT con.conname
      FROM pg_constraint con
      JOIN pg_class rel ON rel.oid = con.conrelid
      JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
     WHERE nsp.nspname = 'public'
       AND rel.relname = 'execution_quota_counters'
       AND con.contype = 'c'
       AND pg_get_constraintdef(con.oid) LIKE '%scope_type%'
  LOOP
    EXECUTE format('ALTER TABLE public.execution_quota_counters DROP CONSTRAINT IF EXISTS %I;', c_name);
  END LOOP;
END$$;

ALTER TABLE public.execution_quota_counters
  ADD CONSTRAINT execution_quota_counters_scope_type_check
  CHECK (scope_type IN ('company', 'channel', 'account', 'campaign', 'budget', 'cooldown'));

-- Exact per-scope, per-window, per-attempt reservation ledger (prevents cross-request over-refund!)
CREATE TABLE IF NOT EXISTS public.execution_quota_reservations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL,
  idempotency_id UUID NOT NULL REFERENCES public.execution_idempotency_records(id) ON DELETE CASCADE,
  idempotency_key TEXT NOT NULL,
  attempt_no INT NOT NULL,
  scope_type TEXT NOT NULL CHECK (scope_type IN ('company', 'channel', 'account', 'campaign', 'budget')),
  scope_key TEXT NOT NULL,
  window_key TEXT NOT NULL,
  amount_count INT NOT NULL DEFAULT 1 CHECK (amount_count >= 0),
  amount_budget_vnd BIGINT NOT NULL DEFAULT 0 CHECK (amount_budget_vnd >= 0),
  status TEXT NOT NULL DEFAULT 'reserved' CHECK (status IN ('reserved', 'refunded')),
  refunded_at TIMESTAMPTZ,
  refund_reason TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (company_id, idempotency_key, attempt_no, scope_type, scope_key)
);

CREATE INDEX IF NOT EXISTS idx_exec_quota_res_lookup
  ON public.execution_quota_reservations (company_id, idempotency_key, attempt_no, status);

-- Single-use server-issued retry authorizations (bound to company, incident, key, source attempt, approval & digest)
CREATE TABLE IF NOT EXISTS public.execution_retry_grants (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL,
  incident_id UUID NOT NULL REFERENCES public.execution_incidents(id) ON DELETE CASCADE,
  idempotency_id UUID NOT NULL REFERENCES public.execution_idempotency_records(id) ON DELETE CASCADE,
  idempotency_key TEXT NOT NULL,
  source_attempt_no INT NOT NULL,
  approval_id UUID,
  approval_digest TEXT NOT NULL DEFAULT '',
  grant_token_hash TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'consumed', 'revoked', 'expired')),
  authorized_by_id TEXT NOT NULL,
  authorized_by_name TEXT NOT NULL,
  consumed_at TIMESTAMPTZ,
  consumed_attempt_no INT,
  consumed_by_worker TEXT NOT NULL DEFAULT '',
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_exec_retry_grant_active
  ON public.execution_retry_grants (company_id, idempotency_key)
  WHERE status = 'active';

CREATE INDEX IF NOT EXISTS idx_exec_retry_grant_incident
  ON public.execution_retry_grants (company_id, incident_id, created_at DESC);

-- Structured reconciliation evidence columns on execution_incidents
ALTER TABLE public.execution_incidents
  ADD COLUMN IF NOT EXISTS reconciliation_evidence_type TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS reconciliation_evidence_ref TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS reconciliation_evidence_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS source_approval_digest TEXT NOT NULL DEFAULT '';

-- Durable outbox for non-swallowed incident recording recovery
CREATE TABLE IF NOT EXISTS public.execution_incident_outbox (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL,
  payload_json JSONB NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processed', 'failed')),
  attempts INT NOT NULL DEFAULT 0,
  last_error TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  processed_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_exec_incident_outbox_pending
  ON public.execution_incident_outbox (status, created_at ASC)
  WHERE status = 'pending';

-- Browser durable lease generation + ledger linkage
ALTER TABLE public.social_browser_jobs
  ADD COLUMN IF NOT EXISTS lease_generation INT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS idempotency_record_id UUID,
  ADD COLUMN IF NOT EXISTS execution_token TEXT NOT NULL DEFAULT '';
