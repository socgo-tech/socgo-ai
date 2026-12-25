-- SOCGO AI CEO 2.0 — Step 08.6/48 TARGETED SAFETY REPAIR MIGRATION (J01, J03, J04)
-- Strictly additive & idempotent forward-only migration (safe on BOTH fresh 067->072->073->074
-- installs AND databases that already applied old B08.4 072 + old B08.5 073):
-- 1) J01: Fixes SQL 3-valued logic (`NOT NULL -> NULL`) in 073 re-audit using explicit `IS NOT TRUE`
--         predicates with `COALESCE(...)` so ALL ambiguous old-072 simulated rows (payload `{}`,
--         missing `'simulated'`, JSON `null`, `false`, string `"true"`) AND conflicting-evidence rows
--         (sim ID + real URL, or real ID + `simulated:true`) are quarantined to `legacy_unknown`,
--         stale active grants revoked, aliases/incidents synced, and conservative counters preserved.
-- 2) J03: Adds exact server-derived cooldown ownership columns (`last_owner_idempotency_id`,
--         `last_owner_attempt_no`, `last_owner_generation`) to `public.execution_quota_counters`
--         eliminating approximate `±100ms` timestamp heuristics.
-- 3) J04: Hardens `public.execution_attempt_history` audit integrity: replaces `ON DELETE CASCADE`
--         FK with `ON DELETE RESTRICT` and installs `BEFORE UPDATE OR DELETE` + `BEFORE TRUNCATE`
--         triggers forbidding identity rewrites, finalized terminal-row overwrites, deletes, and
--         truncates through ordinary application paths.
-- 4) Bumps `public.execution_schema_guard.min_compatible_engine_version = 6`.

-- =============================================================================
-- 1. J03: EXACT COOLDOWN OWNERSHIP ATTRIBUTION COLUMNS ON QUOTA COUNTERS
-- =============================================================================
ALTER TABLE public.execution_quota_counters
  ADD COLUMN IF NOT EXISTS last_owner_idempotency_id UUID,
  ADD COLUMN IF NOT EXISTS last_owner_attempt_no INT,
  ADD COLUMN IF NOT EXISTS last_owner_generation INT;

-- =============================================================================
-- 2. J04: HARDEN `execution_attempt_history` FK TO `ON DELETE RESTRICT` + IMMUTABILITY TRIGGERS
-- =============================================================================
DO $$
DECLARE
  v_con RECORD;
BEGIN
  -- Replace any CASCADE / SET NULL foreign key on execution_attempt_history(idempotency_id) with ON DELETE RESTRICT
  FOR v_con IN
    SELECT c.conname
      FROM pg_constraint c
      JOIN pg_class t ON t.oid = c.conrelid
      JOIN pg_namespace n ON n.oid = t.relnamespace
     WHERE n.nspname = 'public'
       AND t.relname = 'execution_attempt_history'
       AND c.contype = 'f'
       AND c.confdeltype <> 'r'
  LOOP
    EXECUTE format('ALTER TABLE public.execution_attempt_history DROP CONSTRAINT IF EXISTS %I', v_con.conname);
  END LOOP;

  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint c
      JOIN pg_class t ON t.oid = c.conrelid
      JOIN pg_namespace n ON n.oid = t.relnamespace
     WHERE n.nspname = 'public'
       AND t.relname = 'execution_attempt_history'
       AND c.contype = 'f'
       AND c.confdeltype = 'r'
  ) THEN
    ALTER TABLE public.execution_attempt_history
      ADD CONSTRAINT fk_exec_attempt_history_idem_restrict
      FOREIGN KEY (idempotency_id)
      REFERENCES public.execution_idempotency_records(id)
      ON DELETE RESTRICT;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.enforce_execution_attempt_history_immutable()
RETURNS TRIGGER AS $$
BEGIN
  IF TG_OP = 'TRUNCATE' THEN
    RAISE EXCEPTION 'ATTEMPT_HISTORY_IMMUTABLE: Execution attempt history table cannot be truncated.';
  END IF;

  IF TG_OP = 'DELETE' THEN
    IF COALESCE(current_setting('socgo.migration_074_active', true), '') = 'true' THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'ATTEMPT_HISTORY_IMMUTABLE: Execution attempt history rows cannot be deleted.';
  END IF;

  IF TG_OP = 'UPDATE' THEN
    -- Identity columns are strictly immutable forever (even while executing)
    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW.company_id IS DISTINCT FROM OLD.company_id
       OR NEW.idempotency_id IS DISTINCT FROM OLD.idempotency_id
       OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key
       OR NEW.canonical_occurrence_key IS DISTINCT FROM OLD.canonical_occurrence_key
       OR NEW.execution_mode IS DISTINCT FROM OLD.execution_mode
       OR NEW.attempt_no IS DISTINCT FROM OLD.attempt_no
       OR NEW.execution_generation IS DISTINCT FROM OLD.execution_generation
       OR NEW.channel IS DISTINCT FROM OLD.channel
       OR NEW.action IS DISTINCT FROM OLD.action
       OR NEW.sender_account_id IS DISTINCT FROM OLD.sender_account_id
       OR NEW.target_id IS DISTINCT FROM OLD.target_id
       OR NEW.approval_id IS DISTINCT FROM OLD.approval_id
       OR NEW.approval_digest IS DISTINCT FROM OLD.approval_digest
       OR NEW.worker_id IS DISTINCT FROM OLD.worker_id
       OR NEW.retry_grant_id IS DISTINCT FROM OLD.retry_grant_id
       OR NEW.started_at IS DISTINCT FROM OLD.started_at
       OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
      RAISE EXCEPTION 'ATTEMPT_HISTORY_IDENTITY_IMMUTABLE: Attempt history identity fields cannot be modified.';
    END IF;

    -- Finalized terminal rows cannot have their outcome rewritten; reconciliation is recorded in append-only evidence/audit tables
    IF OLD.status IN ('succeeded', 'failed_no_side_effect', 'unknown_result', 'pending_reconciliation') THEN
      RAISE EXCEPTION 'ATTEMPT_HISTORY_FINALIZED_IMMUTABLE: Finalized attempt history row (status=%) cannot be overwritten.', OLD.status;
    END IF;

    RETURN NEW;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_exec_attempt_history_immutable ON public.execution_attempt_history;
CREATE TRIGGER trg_exec_attempt_history_immutable
  BEFORE UPDATE OR DELETE ON public.execution_attempt_history
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_execution_attempt_history_immutable();

DROP TRIGGER IF EXISTS trg_exec_attempt_history_no_truncate ON public.execution_attempt_history;
CREATE TRIGGER trg_exec_attempt_history_no_truncate
  BEFORE TRUNCATE ON public.execution_attempt_history
  FOR EACH STATEMENT
  EXECUTE FUNCTION public.enforce_execution_attempt_history_immutable();

-- =============================================================================
-- 3. J01: EXPLICIT 3-VALUED-SAFE (`IS NOT TRUE`) MODE PROVENANCE RE-AUDIT
-- =============================================================================
DO $$
DECLARE
  v_grp RECORD;
  v_winner UUID;
  v_loser RECORD;
BEGIN
  PERFORM set_config('socgo.migration_074_active', 'true', true);
  PERFORM set_config('socgo.migration_073_active', 'true', true);
  PERFORM set_config('socgo.migration_072_active', 'true', true);
  PERFORM set_config('socgo.engine_compat_version', '6', true);

  DROP INDEX IF EXISTS public.uq_exec_idem_company_mode_canonical;

  -- 3a) Re-audit ALL `migration_072_verified_simulated` rows with explicit `IS NOT TRUE` & `COALESCE(...)`
  --     so SQL NULL (e.g. result_payload='{}' / missing 'simulated' / JSON null) NEVER escapes re-audit!
  --     Also quarantines conflicting rows (anchored sim ID combined with real result_url or simulated=false).
  UPDATE public.execution_idempotency_records
     SET execution_mode = 'legacy_unknown',
         legacy_quarantine_reason = COALESCE(NULLIF(legacy_quarantine_reason, ''), 'LEGACY_MODE_AMBIGUOUS_QUARANTINED'),
         mode_provenance = 'migration_074_quarantined'
   WHERE mode_provenance = 'migration_072_verified_simulated'
     AND (
       (
         (
           COALESCE(external_id, '') ~ '^sim_(email|fb_post|youtube|tiktok|zalo_msg|zalo_vid|uid)_[A-Za-z0-9._-]+$'
           OR COALESCE(external_id, '') ~ '^<sim_(email|ctrl)_[A-Za-z0-9._-]+@sandbox\.local>$'
         )
         AND COALESCE(TRIM(result_url), '') = ''
         AND COALESCE(result_payload->>'simulated', '') <> 'false'
       )
       OR (
         COALESCE(jsonb_typeof(result_payload->'simulated'), '') = 'boolean'
         AND COALESCE(result_payload->>'simulated', '') = 'true'
         AND (
           COALESCE(external_id, '') = ''
           OR COALESCE(external_id, '') ~ '^sim_(email|fb_post|youtube|tiktok|zalo_msg|zalo_vid|uid)_[A-Za-z0-9._-]+$'
           OR COALESCE(external_id, '') ~ '^<sim_(email|ctrl)_[A-Za-z0-9._-]+@sandbox\.local>$'
         )
         AND COALESCE(TRIM(result_url), '') = ''
       )
     ) IS NOT TRUE;

  -- 3b) Re-audit ALL `migration_072_verified_real` rows with explicit `IS NOT TRUE` & conflicting-evidence check!
  UPDATE public.execution_idempotency_records
     SET execution_mode = 'legacy_unknown',
         legacy_quarantine_reason = COALESCE(NULLIF(legacy_quarantine_reason, ''), 'LEGACY_MODE_AMBIGUOUS_QUARANTINED'),
         mode_provenance = 'migration_074_quarantined'
   WHERE mode_provenance = 'migration_072_verified_real'
     AND (
       COALESCE(TRIM(external_id), '') <> ''
       AND COALESCE(external_id, '') !~ '^sim_(email|fb_post|youtube|tiktok|zalo_msg|zalo_vid|uid)_'
       AND COALESCE(external_id, '') !~ '^<sim_'
       AND COALESCE(external_id, '') !~ '@sandbox\.local>?$'
       AND COALESCE(result_payload->>'simulated', '') <> 'true'
     ) IS NOT TRUE;

  -- 3c) Any row still lacking provenance -> fail-closed quarantine
  UPDATE public.execution_idempotency_records
     SET execution_mode = 'legacy_unknown',
         legacy_quarantine_reason = COALESCE(NULLIF(legacy_quarantine_reason, ''), 'LEGACY_MODE_AMBIGUOUS_QUARANTINED'),
         mode_provenance = 'migration_074_quarantined'
   WHERE COALESCE(TRIM(mode_provenance), '') = '';

  -- 3d) Bump schema_compat_version to >= 6
  UPDATE public.execution_idempotency_records
     SET schema_compat_version = GREATEST(COALESCE(schema_compat_version, 0), 6)
   WHERE COALESCE(schema_compat_version, 0) < 6;

  -- 3e) Quarantine any collisions created by mode reclassification without data loss
  FOR v_grp IN
    SELECT company_id, execution_mode, canonical_occurrence_key
      FROM public.execution_idempotency_records
     WHERE canonical_occurrence_key <> ''
       AND legacy_quarantine_reason = ''
     GROUP BY company_id, execution_mode, canonical_occurrence_key
    HAVING COUNT(*) > 1
  LOOP
    SELECT id INTO v_winner
      FROM public.execution_idempotency_records
     WHERE company_id = v_grp.company_id
       AND execution_mode = v_grp.execution_mode
       AND canonical_occurrence_key = v_grp.canonical_occurrence_key
       AND legacy_quarantine_reason = ''
     ORDER BY
       CASE status
         WHEN 'succeeded' THEN 1
         WHEN 'executing' THEN 2
         WHEN 'unknown_result' THEN 3
         WHEN 'pending_reconciliation' THEN 4
         ELSE 5
       END ASC,
       created_at ASC,
       id ASC
     LIMIT 1;

    FOR v_loser IN
      SELECT id, idempotency_key, status
        FROM public.execution_idempotency_records
       WHERE company_id = v_grp.company_id
         AND execution_mode = v_grp.execution_mode
         AND canonical_occurrence_key = v_grp.canonical_occurrence_key
         AND legacy_quarantine_reason = ''
         AND id <> v_winner
    LOOP
      UPDATE public.execution_idempotency_records
         SET legacy_quarantine_reason = 'CANONICAL_COLLISION_QUARANTINED:' || v_winner::text
       WHERE id = v_loser.id;

      INSERT INTO public.execution_migration_collisions
        (company_id, execution_mode, canonical_occurrence_key, winning_record_id, colliding_record_id, colliding_idempotency_key, colliding_status, resolution_action)
      SELECT v_grp.company_id, v_grp.execution_mode, v_grp.canonical_occurrence_key, v_winner, v_loser.id, v_loser.idempotency_key, v_loser.status, 'quarantined_v4'
       WHERE NOT EXISTS (
         SELECT 1 FROM public.execution_migration_collisions c
          WHERE c.winning_record_id = v_winner AND c.colliding_record_id = v_loser.id
       );
    END LOOP;
  END LOOP;

  -- 3f) Sync execution_mode to incidents & aliases; revoke stale active grants for newly quarantined rows!
  --     Quota counters are preserved conservatively (NEVER erased!).
  UPDATE public.execution_incidents i
     SET execution_mode = r.execution_mode,
         canonical_occurrence_key = r.canonical_occurrence_key
    FROM public.execution_idempotency_records r
   WHERE i.idempotency_id = r.id
     AND (
       i.execution_mode IS DISTINCT FROM r.execution_mode
       OR COALESCE(i.canonical_occurrence_key, '') <> r.canonical_occurrence_key
     );

  UPDATE public.execution_retry_grants g
     SET status = 'revoked'
   WHERE g.status = 'active'
     AND EXISTS (
       SELECT 1 FROM public.execution_idempotency_records r
        WHERE r.id = g.idempotency_id
          AND (r.legacy_quarantine_reason <> '' OR r.execution_mode = 'legacy_unknown')
     );

  UPDATE public.execution_idempotency_aliases a
     SET execution_mode = r.execution_mode
    FROM public.execution_idempotency_records r
   WHERE r.id = a.primary_record_id
     AND a.execution_mode IS DISTINCT FROM r.execution_mode;

  CREATE UNIQUE INDEX IF NOT EXISTS uq_exec_idem_company_mode_canonical
    ON public.execution_idempotency_records (company_id, execution_mode, canonical_occurrence_key)
    WHERE canonical_occurrence_key <> '' AND legacy_quarantine_reason = '';
END $$;

ALTER TABLE public.execution_idempotency_records
  ALTER COLUMN mode_provenance SET DEFAULT 'engine_v6_verified';

-- =============================================================================
-- 4. BUMP MANDATORY SCHEMA GUARD TO ENGINE V6
-- =============================================================================
INSERT INTO public.execution_schema_guard (singleton_id, min_compatible_engine_version, rollback_kill_switch, reason)
VALUES (1, 6, FALSE, 'B08.6 J01 null-safe re-audit + J02/J03 fenced quota/cooldown + J04 attempt history integrity v6 active')
ON CONFLICT (singleton_id) DO UPDATE
  SET min_compatible_engine_version = GREATEST(public.execution_schema_guard.min_compatible_engine_version, 6),
      reason = CASE
        WHEN public.execution_schema_guard.rollback_kill_switch THEN public.execution_schema_guard.reason
        ELSE 'B08.6 J01 null-safe re-audit + J02/J03 fenced quota/cooldown + J04 attempt history integrity v6 active'
      END,
      updated_at = NOW();

CREATE OR REPLACE FUNCTION public.enforce_execution_idempotency_compat_guard()
RETURNS TRIGGER AS $$
DECLARE
  v_min_ver INT := 6;
  v_kill BOOLEAN := FALSE;
  v_sess_ver INT := 0;
  v_mig_active BOOLEAN := FALSE;
  v_is_lifecycle_mutation BOOLEAN := FALSE;
BEGIN
  v_mig_active := COALESCE(current_setting('socgo.migration_074_active', true), '') = 'true'
               OR COALESCE(current_setting('socgo.migration_073_active', true), '') = 'true'
               OR COALESCE(current_setting('socgo.migration_072_active', true), '') = 'true';
  IF v_mig_active THEN
    RETURN NEW;
  END IF;

  SELECT min_compatible_engine_version, rollback_kill_switch
    INTO v_min_ver, v_kill
    FROM public.execution_schema_guard
   WHERE singleton_id = 1;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'EXECUTION_SCHEMA_GUARD_MISSING: Singleton row (singleton_id=1) is missing from public.execution_schema_guard.';
  END IF;

  v_min_ver := COALESCE(v_min_ver, 6);
  v_kill := COALESCE(v_kill, FALSE);

  IF v_kill AND NEW.status = 'executing' THEN
    RAISE EXCEPTION 'EXECUTION_ROLLBACK_KILL_SWITCH_ACTIVE: Persistent rollback kill switch is enabled — blocking execution state write until reconciliation completes.';
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF COALESCE(NEW.schema_compat_version, 0) < v_min_ver
       OR COALESCE(TRIM(NEW.canonical_occurrence_key), '') NOT LIKE 'canon:v4:%' THEN
      RAISE EXCEPTION 'EXECUTION_SCHEMA_INCOMPATIBLE_ROLLBACK: Legacy engine INSERT (schema_compat_version=%, canonical_occurrence_key=%) blocked by DB guard (min required v%).',
        COALESCE(NEW.schema_compat_version, 0),
        COALESCE(NEW.canonical_occurrence_key, ''),
        v_min_ver;
    END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    v_is_lifecycle_mutation := (
      NEW.status IS DISTINCT FROM OLD.status
      OR NEW.attempt_no IS DISTINCT FROM OLD.attempt_no
      OR NEW.execution_generation IS DISTINCT FROM OLD.execution_generation
      OR NEW.execution_token_hash IS DISTINCT FROM OLD.execution_token_hash
      OR NEW.worker_id IS DISTINCT FROM OLD.worker_id
      OR NEW.reconciled_status IS DISTINCT FROM OLD.reconciled_status
      OR NEW.is_cancelled IS DISTINCT FROM OLD.is_cancelled
      OR NEW.external_id IS DISTINCT FROM OLD.external_id
      OR NEW.sender_account_id IS DISTINCT FROM OLD.sender_account_id
      OR NEW.approval_digest IS DISTINCT FROM OLD.approval_digest
    );
    IF v_is_lifecycle_mutation THEN
      BEGIN
        v_sess_ver := COALESCE(NULLIF(current_setting('socgo.engine_compat_version', true), ''), '0')::int;
      EXCEPTION WHEN OTHERS THEN
        v_sess_ver := 0;
      END;
      IF v_sess_ver < v_min_ver OR COALESCE(NEW.schema_compat_version, 0) < v_min_ver THEN
        RAISE EXCEPTION 'EXECUTION_SCHEMA_INCOMPATIBLE_ROLLBACK: Legacy engine UPDATE (session engine_compat_version=%, row schema_compat_version=%) blocked by DB guard (min required v%).',
          v_sess_ver,
          COALESCE(NEW.schema_compat_version, 0),
          v_min_ver;
      END IF;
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
