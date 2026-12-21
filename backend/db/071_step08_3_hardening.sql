-- SOCGO AI CEO 2.0 — Step 08.3/48 TARGETED SAFETY & REGRESSION CLOSURE MIGRATION
-- Closes G01–G07 from B08.2 Independent Review:
-- G01: Full B08.0 + B08.1 (non-empty raw logical_occurrence_key) + B08.2 canonical backfill,
--      collision detection/quarantine table, DB-level UNIQUE index on
--      (company_id, execution_mode, canonical_occurrence_key), and DB rollback compatibility guard trigger.
-- G02: Mode-scoped unique ledger + legacy simulated reclassification + `legacy_unknown` quarantine mode.
-- G03: Exact retry grant binding columns (`canonical_occurrence_key`, `channel`, `action`, `target_id`,
--      `sender_account_id`, `consumed_generation`).
-- G05: Browser retry linkage (`consumed_retry_grant_id`, `consumed_retry_incident_id`, `execution_generation`).
-- G07: Immutable reconciliation evidence digest (`reconciliation_evidence_digest`).

-- =============================================================================
-- 1. EXECUTION IDEMPOTENCY RECORDS — CANONICAL IDENTITY, QUARANTINE & MODE
-- =============================================================================
ALTER TABLE public.execution_idempotency_records
  ADD COLUMN IF NOT EXISTS canonical_occurrence_key TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS legacy_quarantine_reason TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS schema_compat_version INT NOT NULL DEFAULT 0;

-- Allow explicit `legacy_unknown` mode for ambiguous pre-upgrade records (fail-closed quarantine!)
ALTER TABLE public.execution_idempotency_records
  DROP CONSTRAINT IF EXISTS chk_exec_idem_mode;
ALTER TABLE public.execution_idempotency_records
  ADD CONSTRAINT chk_exec_idem_mode
  CHECK (execution_mode IN ('real', 'simulated', 'legacy_unknown'));

-- Reclassify pre-071 legacy rows that clearly hold simulation proofs so they NEVER satisfy or block real runs
UPDATE public.execution_idempotency_records
   SET execution_mode = 'simulated'
 WHERE schema_compat_version < 3
   AND execution_mode = 'real'
   AND (
     external_id LIKE 'sim_%'
     OR external_id LIKE '%@sandbox.local%'
     OR result_payload::text ~* '(sim_fb_|sim_youtube_|sim_tiktok_|sim_zalo_|@sandbox\.local|"simulated"\s*:\s*true)'
   );

-- Quarantine ambiguous pre-071 legacy rows explicitly flagged as unverified mode
UPDATE public.execution_idempotency_records
   SET execution_mode = 'legacy_unknown',
       legacy_quarantine_reason = CASE
         WHEN legacy_quarantine_reason = '' THEN 'AMBIGUOUS_LEGACY_EXECUTION_MODE'
         ELSE legacy_quarantine_reason
       END
 WHERE schema_compat_version < 3
   AND (
     evidence_json->>'legacy_mode_unverified' = 'true'
     OR execution_mode = 'legacy_unknown'
   );

-- Deterministic SQL canonical occurrence normalizer matching TypeScript `buildCanonicalOccurrenceKey`
CREATE OR REPLACE FUNCTION public.socgo_compute_canonical_occurrence_key(
  p_channel TEXT,
  p_action TEXT,
  p_business_run_key TEXT,
  p_logical_occurrence_key TEXT,
  p_entity_type TEXT,
  p_entity_id TEXT,
  p_row_id UUID,
  p_target_id TEXT
) RETURNS TEXT AS $$
DECLARE
  v_ch TEXT := LOWER(TRIM(COALESCE(p_channel, '')));
  v_act TEXT := LOWER(TRIM(COALESCE(p_action, '')));
  v_occ TEXT;
  v_raw_target TEXT := TRIM(COALESCE(p_target_id, ''));
  v_norm_target TEXT;
  v_prefix TEXT;
BEGIN
  v_occ := LOWER(TRIM(COALESCE(
    NULLIF(TRIM(COALESCE(p_business_run_key, '')), ''),
    NULLIF(TRIM(COALESCE(p_logical_occurrence_key, '')), ''),
    COALESCE(NULLIF(TRIM(COALESCE(p_entity_type, '')), ''), 'entity') || ':' ||
      COALESCE(NULLIF(TRIM(COALESCE(p_entity_id, '')), ''), p_row_id::text)
  )));

  -- If business_run_key was empty and logical_occurrence_key already had occ:v1/v2 prefix, unwrap it cleanly
  v_prefix := 'occ:v1:' || v_ch || ':' || v_act || ':';
  IF LEFT(v_occ, LENGTH(v_prefix)) = v_prefix THEN
    v_occ := SUBSTRING(v_occ FROM LENGTH(v_prefix) + 1);
  END IF;
  v_prefix := 'occ:v2:' || v_ch || ':' || v_act || ':';
  IF LEFT(v_occ, LENGTH(v_prefix)) = v_prefix THEN
    v_occ := SUBSTRING(v_occ FROM LENGTH(v_prefix) + 1);
  END IF;

  IF v_ch = 'email' THEN
    v_norm_target := LOWER(TRIM(REGEXP_REPLACE(v_raw_target, '^mailto:', '', 'i')));
  ELSIF v_ch = 'zalo' THEN
    IF v_raw_target ~* '^group[:_]' THEN
      v_norm_target := 'group:' || TRIM(REGEXP_REPLACE(v_raw_target, '^group[:_]', '', 'i'));
    ELSIF v_raw_target ~* '^(friend|peer|user)[:_]' THEN
      v_norm_target := 'user:' || TRIM(REGEXP_REPLACE(v_raw_target, '^(friend|peer|user)[:_]', '', 'i'));
    ELSIF v_act LIKE '%group%' THEN
      v_norm_target := 'group:' || v_raw_target;
    ELSE
      v_norm_target := 'user:' || v_raw_target;
    END IF;
  ELSIF v_raw_target ~* '^https?://' THEN
    v_norm_target := REGEXP_REPLACE(
      REGEXP_REPLACE(
        REGEXP_REPLACE(v_raw_target, '^https?://(m|web|mbasic)\.facebook\.com', 'https://www.facebook.com', 'i'),
        '^https?://facebook\.com', 'https://www.facebook.com', 'i'
      ),
      '/+$', ''
    );
    -- Lowercase scheme + host segment only
    v_norm_target := LOWER(SUBSTRING(v_norm_target FROM '^https?://[^/?#]+')) ||
      SUBSTRING(v_norm_target FROM LENGTH(SUBSTRING(v_norm_target FROM '^https?://[^/?#]+')) + 1);
  ELSE
    v_norm_target := v_raw_target;
  END IF;

  RETURN 'canon:v3:' || v_ch || ':' || v_act || ':' || v_occ || ':' || v_norm_target;
END;
$$ LANGUAGE plpgsql IMMUTABLE;

-- Backfill canonical_occurrence_key for ALL rows (B08.0 empty, B08.1 non-empty raw, B08.2 occ:v1/v2!)
UPDATE public.execution_idempotency_records
   SET canonical_occurrence_key = public.socgo_compute_canonical_occurrence_key(
     channel,
     action,
     business_run_key,
     logical_occurrence_key,
     entity_type,
     entity_id,
     id,
     target_id
   )
 WHERE COALESCE(TRIM(canonical_occurrence_key), '') = '';

-- =============================================================================
-- 2. COLLISION AUDIT TABLE & DETERMINISTIC QUARANTINE BEFORE UNIQUE INDEX
-- =============================================================================
CREATE TABLE IF NOT EXISTS public.execution_migration_collisions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL,
  execution_mode TEXT NOT NULL,
  canonical_occurrence_key TEXT NOT NULL,
  winning_record_id UUID NOT NULL REFERENCES public.execution_idempotency_records(id) ON DELETE CASCADE,
  colliding_record_id UUID NOT NULL REFERENCES public.execution_idempotency_records(id) ON DELETE CASCADE,
  reason TEXT NOT NULL DEFAULT 'DUPLICATE_LEGACY_CANONICAL_OCCURRENCE',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (winning_record_id, colliding_record_id)
);

-- Detect & quarantine duplicate legacy rows mapping to the same (company_id, execution_mode, canonical_occurrence_key)
DO $$
DECLARE
  rec RECORD;
BEGIN
  FOR rec IN
    WITH ranked AS (
      SELECT
        id,
        company_id,
        execution_mode,
        canonical_occurrence_key,
        idempotency_key,
        FIRST_VALUE(id) OVER (
          PARTITION BY company_id, execution_mode, canonical_occurrence_key
          ORDER BY
            CASE
              WHEN status = 'succeeded' THEN 1
              WHEN status = 'executing' THEN 2
              WHEN status = 'unknown_result' THEN 3
              WHEN status = 'pending_reconciliation' THEN 4
              WHEN is_cancelled THEN 5
              ELSE 6
            END ASC,
            created_at ASC,
            id ASC
        ) AS winner_id,
        ROW_NUMBER() OVER (
          PARTITION BY company_id, execution_mode, canonical_occurrence_key
          ORDER BY
            CASE
              WHEN status = 'succeeded' THEN 1
              WHEN status = 'executing' THEN 2
              WHEN status = 'unknown_result' THEN 3
              WHEN status = 'pending_reconciliation' THEN 4
              WHEN is_cancelled THEN 5
              ELSE 6
            END ASC,
            created_at ASC,
            id ASC
        ) AS rn
      FROM public.execution_idempotency_records
      WHERE canonical_occurrence_key <> '' AND legacy_quarantine_reason = ''
    )
    SELECT * FROM ranked WHERE rn > 1
  LOOP
    INSERT INTO public.execution_migration_collisions
      (company_id, execution_mode, canonical_occurrence_key, winning_record_id, colliding_record_id, reason)
    VALUES
      (rec.company_id, rec.execution_mode, rec.canonical_occurrence_key, rec.winner_id, rec.id, 'DUPLICATE_LEGACY_CANONICAL_OCCURRENCE')
    ON CONFLICT (winning_record_id, colliding_record_id) DO NOTHING;

    -- Point the colliding legacy key alias to the highest-protection winner so future lookups ALWAYS fail-closed
    INSERT INTO public.execution_idempotency_aliases (company_id, alias_key, primary_record_id, alias_kind)
    VALUES (rec.company_id, rec.idempotency_key, rec.winner_id, 'collision_redirect')
    ON CONFLICT (company_id, alias_key) DO UPDATE SET primary_record_id = EXCLUDED.primary_record_id;

    UPDATE public.execution_idempotency_records
       SET legacy_quarantine_reason = 'MIGRATION_COLLISION_QUARANTINED',
           updated_at = NOW()
     WHERE id = rec.id;
  END LOOP;
END $$;

-- Backfill aliases for BOTH idempotency_key AND canonical_occurrence_key (plus raw legacy logical_occurrence_key)
INSERT INTO public.execution_idempotency_aliases (company_id, alias_key, primary_record_id, alias_kind)
SELECT company_id, idempotency_key, id, 'primary_backfill_071'
  FROM public.execution_idempotency_records
 WHERE legacy_quarantine_reason = ''
ON CONFLICT (company_id, alias_key) DO NOTHING;

INSERT INTO public.execution_idempotency_aliases (company_id, alias_key, primary_record_id, alias_kind)
SELECT company_id, canonical_occurrence_key || '::' || execution_mode, id, 'canonical_mode_alias'
  FROM public.execution_idempotency_records
 WHERE canonical_occurrence_key <> '' AND legacy_quarantine_reason = ''
ON CONFLICT (company_id, alias_key) DO NOTHING;

-- Stamp all cleanly migrated rows with schema_compat_version = 3
UPDATE public.execution_idempotency_records
   SET schema_compat_version = 3
 WHERE schema_compat_version < 3;

-- DB-LEVEL UNIQUE CONSTRAINT on (company_id, execution_mode, canonical_occurrence_key)!
CREATE UNIQUE INDEX IF NOT EXISTS uq_exec_idem_company_mode_canonical
  ON public.execution_idempotency_records (company_id, execution_mode, canonical_occurrence_key)
  WHERE canonical_occurrence_key <> '' AND legacy_quarantine_reason = '';

CREATE INDEX IF NOT EXISTS idx_exec_idem_company_canon_any_mode
  ON public.execution_idempotency_records (company_id, canonical_occurrence_key)
  WHERE canonical_occurrence_key <> '';

-- =============================================================================
-- 3. DB ROLLBACK COMPATIBILITY GUARD & PERSISTENT ROLLBACK KILL SWITCH (G01)
-- =============================================================================
CREATE TABLE IF NOT EXISTS public.execution_schema_guard (
  singleton_id INT PRIMARY KEY CHECK (singleton_id = 1),
  min_compatible_engine_version INT NOT NULL DEFAULT 3,
  rollback_kill_switch BOOLEAN NOT NULL DEFAULT FALSE,
  reason TEXT NOT NULL DEFAULT '',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO public.execution_schema_guard (singleton_id, min_compatible_engine_version, rollback_kill_switch, reason)
VALUES (1, 3, FALSE, 'B08.3 canonical occurrence schema v3 active')
ON CONFLICT (singleton_id) DO UPDATE
  SET min_compatible_engine_version = GREATEST(public.execution_schema_guard.min_compatible_engine_version, 3),
      updated_at = NOW();

CREATE OR REPLACE FUNCTION public.enforce_execution_idempotency_compat_guard()
RETURNS TRIGGER AS $$
DECLARE
  v_min_ver INT := 3;
  v_kill BOOLEAN := FALSE;
BEGIN
  SELECT min_compatible_engine_version, rollback_kill_switch
    INTO v_min_ver, v_kill
    FROM public.execution_schema_guard
   WHERE singleton_id = 1;

  IF COALESCE(v_kill, FALSE) AND NEW.status = 'executing' THEN
    RAISE EXCEPTION 'EXECUTION_ROLLBACK_KILL_SWITCH_ACTIVE: Persistent rollback kill switch is enabled — blocking new execution until reconciliation completes.';
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF COALESCE(NEW.schema_compat_version, 0) < COALESCE(v_min_ver, 3)
       OR COALESCE(TRIM(NEW.canonical_occurrence_key), '') = '' THEN
      RAISE EXCEPTION 'EXECUTION_SCHEMA_INCOMPATIBLE_ROLLBACK: Legacy engine write (schema_compat_version=%, canonical_occurrence_key=%) blocked by DB guard (min required v%).',
        COALESCE(NEW.schema_compat_version, 0),
        COALESCE(NEW.canonical_occurrence_key, ''),
        COALESCE(v_min_ver, 3);
    END IF;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_exec_idem_compat_guard ON public.execution_idempotency_records;
CREATE TRIGGER trg_exec_idem_compat_guard
  BEFORE INSERT OR UPDATE ON public.execution_idempotency_records
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_execution_idempotency_compat_guard();

-- =============================================================================
-- 4. G03: STRICT RETRY GRANT BINDING COLUMNS
-- =============================================================================
ALTER TABLE public.execution_retry_grants
  ADD COLUMN IF NOT EXISTS canonical_occurrence_key TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS channel TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS action TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS target_id TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS sender_account_id TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS consumed_generation INT;

-- Backfill new retry grant binding columns from linked ledger records
UPDATE public.execution_retry_grants g
   SET canonical_occurrence_key = COALESCE(NULLIF(g.canonical_occurrence_key, ''), r.canonical_occurrence_key),
       channel = COALESCE(NULLIF(g.channel, ''), r.channel),
       action = COALESCE(NULLIF(g.action, ''), r.action),
       target_id = COALESCE(NULLIF(g.target_id, ''), r.target_id),
       sender_account_id = COALESCE(NULLIF(g.sender_account_id, ''), r.sender_account_id)
  FROM public.execution_idempotency_records r
 WHERE r.id = g.idempotency_id
   AND (g.canonical_occurrence_key = '' OR g.channel = '' OR g.action = '');

-- =============================================================================
-- 5. G05 & G07: BROWSER RETRY RESOLUTION LINKAGE & IMMUTABLE EVIDENCE DIGEST
-- =============================================================================
ALTER TABLE public.social_browser_jobs
  ADD COLUMN IF NOT EXISTS consumed_retry_grant_id UUID REFERENCES public.execution_retry_grants(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS consumed_retry_incident_id UUID REFERENCES public.execution_incidents(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS execution_generation INT NOT NULL DEFAULT 0;

ALTER TABLE public.execution_incidents
  ADD COLUMN IF NOT EXISTS reconciliation_evidence_digest TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS canonical_occurrence_key TEXT NOT NULL DEFAULT '';

ALTER TABLE public.execution_incidents
  DROP CONSTRAINT IF EXISTS chk_exec_incident_mode;
ALTER TABLE public.execution_incidents
  ADD CONSTRAINT chk_exec_incident_mode
  CHECK (execution_mode IN ('real', 'simulated', 'legacy_unknown'));
