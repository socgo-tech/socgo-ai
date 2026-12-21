-- SOCGO AI CEO 2.0 — Step 08.2/48 FINAL HARDENING MIGRATION
-- Closes findings F01–F09 from B08.1 Independent Review:
-- 1) Hashed execution tokens (`execution_token_hash`) on ledger & Browser jobs (never store raw tokens).
-- 2) Environment segregation (`execution_mode`: 'real' | 'simulated') on ledger, grants & incidents so
--    sandbox/dry-run simulations can NEVER consume real retry grants or resolve real incidents.
-- 3) Legacy B08.0 (v2026.08.1) & B08.1 (v2026.08.2) migration backfill + `execution_idempotency_aliases`
--    so existing SUCCEEDED/UNKNOWN/EXECUTING/CANCELLED records remain deduplicated across upgrade/rollback.
-- 4) Per-action quota scope (`account_action`) for Zalo distinct limits (stranger / friend / group).
-- 5) Browser server-side retry binding (`pending_retry_grant_id`) and reconciliation provenance (`verification_source`).

-- =============================================================================
-- 1. EXECUTION IDEMPOTENCY RECORDS — HASHED TOKEN, MODE & LOGICAL OCCURRENCE BACKFILL
-- =============================================================================
ALTER TABLE public.execution_idempotency_records
  ADD COLUMN IF NOT EXISTS execution_token_hash TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS execution_mode TEXT NOT NULL DEFAULT 'real';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_exec_idem_mode'
  ) THEN
    ALTER TABLE public.execution_idempotency_records
      ADD CONSTRAINT chk_exec_idem_mode CHECK (execution_mode IN ('real', 'simulated'));
  END IF;
END $$;

-- Backfill logical_occurrence_key for pre-existing B08.0 rows that had empty string ''
UPDATE public.execution_idempotency_records
   SET logical_occurrence_key =
     'occ:v1:' || LOWER(TRIM(channel)) || ':' || LOWER(TRIM(action)) || ':' ||
     LOWER(TRIM(COALESCE(NULLIF(business_run_key, ''), COALESCE(NULLIF(entity_type, ''), 'entity') || ':' || COALESCE(NULLIF(entity_id, ''), id::text)))) || ':' ||
     CASE
       WHEN LOWER(TRIM(channel)) = 'email' THEN LOWER(TRIM(target_id))
       ELSE TRIM(target_id)
     END
 WHERE COALESCE(TRIM(logical_occurrence_key), '') = '';

-- Table mapping legacy / alternate idempotency keys (e.g. v2026.08.1 / v2026.08.2) to primary ledger records
CREATE TABLE IF NOT EXISTS public.execution_idempotency_aliases (
  company_id        UUID NOT NULL,
  alias_key         TEXT NOT NULL,
  primary_record_id UUID NOT NULL REFERENCES public.execution_idempotency_records(id) ON DELETE CASCADE,
  alias_kind        TEXT NOT NULL DEFAULT 'legacy_key',
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (company_id, alias_key)
);

CREATE INDEX IF NOT EXISTS idx_exec_idem_aliases_primary
  ON public.execution_idempotency_aliases (primary_record_id);

-- Backfill existing primary idempotency keys into alias table so dual-lookup works across versions
INSERT INTO public.execution_idempotency_aliases (company_id, alias_key, primary_record_id, alias_kind)
SELECT company_id, idempotency_key, id, 'primary_backfill'
  FROM public.execution_idempotency_records
ON CONFLICT (company_id, alias_key) DO NOTHING;

CREATE INDEX IF NOT EXISTS idx_exec_idem_company_logical_occ
  ON public.execution_idempotency_records (company_id, logical_occurrence_key)
  WHERE logical_occurrence_key <> '';

-- =============================================================================
-- 2. EXECUTION RETRY GRANTS — MODE SEGREGATION & GENERATION PINNING
-- =============================================================================
ALTER TABLE public.execution_retry_grants
  ADD COLUMN IF NOT EXISTS execution_mode TEXT NOT NULL DEFAULT 'real',
  ADD COLUMN IF NOT EXISTS source_execution_generation INT NOT NULL DEFAULT 1;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_exec_retry_grant_mode'
  ) THEN
    ALTER TABLE public.execution_retry_grants
      ADD CONSTRAINT chk_exec_retry_grant_mode CHECK (execution_mode IN ('real', 'simulated'));
  END IF;
END $$;

-- =============================================================================
-- 3. EXECUTION INCIDENTS — MODE SEGREGATION & RECONCILIATION PROVENANCE TIER
-- =============================================================================
ALTER TABLE public.execution_incidents
  ADD COLUMN IF NOT EXISTS execution_mode TEXT NOT NULL DEFAULT 'real',
  ADD COLUMN IF NOT EXISTS verification_source TEXT NOT NULL DEFAULT '';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_exec_incident_mode'
  ) THEN
    ALTER TABLE public.execution_incidents
      ADD CONSTRAINT chk_exec_incident_mode CHECK (execution_mode IN ('real', 'simulated'));
  END IF;
END $$;

-- =============================================================================
-- 4. EXPAND QUOTA SCOPES TO SUPPORT PER-ACTION ACCOUNT LIMITS (`account_action`)
-- =============================================================================
ALTER TABLE public.execution_quota_counters
  DROP CONSTRAINT IF EXISTS execution_quota_counters_scope_type_check;
ALTER TABLE public.execution_quota_counters
  ADD CONSTRAINT execution_quota_counters_scope_type_check
  CHECK (scope_type IN ('company', 'channel', 'account', 'account_action', 'campaign', 'budget', 'cooldown'));

ALTER TABLE public.execution_quota_reservations
  DROP CONSTRAINT IF EXISTS execution_quota_reservations_scope_type_check;
ALTER TABLE public.execution_quota_reservations
  ADD CONSTRAINT execution_quota_reservations_scope_type_check
  CHECK (scope_type IN ('company', 'channel', 'account', 'account_action', 'campaign', 'budget', 'cooldown'));

-- =============================================================================
-- 5. SOCIAL BROWSER JOBS — HASHED EXECUTION TOKEN & RETRY GRANT BINDING
-- =============================================================================
ALTER TABLE public.social_browser_jobs
  ADD COLUMN IF NOT EXISTS execution_token_hash TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS pending_retry_grant_id UUID REFERENCES public.execution_retry_grants(id) ON DELETE SET NULL;

-- Scrub any finished legacy rows that previously persisted plaintext execution_token
UPDATE public.social_browser_jobs
   SET execution_token = ''
 WHERE status IN ('done', 'failed', 'pending_review')
   AND COALESCE(execution_token, '') <> '';
