-- SOCGO AI CEO 2.0 — Step 08.7/48 BOUNDED FINAL GATE REPAIR MIGRATION (K02)
-- Strictly additive & idempotent forward-only migration (NEVER silently edits already-applied 074!):
-- 1) K02 (History Integrity): Removes the session-GUC DELETE exception from
--    `public.enforce_execution_attempt_history_immutable()` completely (`execution_attempt_history`
--    is strictly append-only; no user-controlled GUC can authorize DELETE!).
--    Preserves ON DELETE RESTRICT FK, immutable identity columns, immutable finalized outcomes,
--    TRUNCATE block, and valid executing -> terminal lifecycle transitions (including stale recovery).
--    Revokes DELETE/TRUNCATE on append-only audit/history tables from PUBLIC as defense-in-depth.
-- 2) K02 (Compatibility & Kill-Switch Guard Authorization): Replaces GUC-only migration bypass in
--    `public.enforce_execution_idempotency_compat_guard()` with PostgreSQL role-verified owner check
--    (`pg_has_role(current_user, v_table_owner, 'MEMBER') AND pg_has_role(session_user, v_table_owner, 'MEMBER')`).
--    An ordinary non-superuser non-owner runtime role CANNOT bypass `min_compatible_engine_version`
--    or `rollback_kill_switch` by setting ANY custom `socgo.migration_*_active` GUC!
--    Moreover, `rollback_kill_switch` ALWAYS blocks `NEW.status = 'executing'` regardless of flags.
-- 3) Bumps `public.execution_schema_guard.min_compatible_engine_version = 7` matching engine v7
--    (which enforces K01 post-lock + final-CAS VN day/month quota window boundaries).
--
-- Security scope note: Enforces protection against ordinary application runtime roles (non-superuser,
-- non-owner). Does NOT claim resistance against PostgreSQL superusers (`rolsuper = true`).

-- =============================================================================
-- 1. K02: REMOVE GUC DELETE BYPASS FROM `execution_attempt_history` TRIGGER
-- =============================================================================
CREATE OR REPLACE FUNCTION public.enforce_execution_attempt_history_immutable()
RETURNS TRIGGER AS $$
BEGIN
  IF TG_OP = 'TRUNCATE' THEN
    RAISE EXCEPTION 'ATTEMPT_HISTORY_IMMUTABLE: Execution attempt history table cannot be truncated.';
  END IF;

  IF TG_OP = 'DELETE' THEN
    -- K02: Strictly NO custom-GUC DELETE exception! History is append-only.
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

-- Defense-in-depth: revoke destructive privileges from PUBLIC on append-only audit tables
REVOKE DELETE, TRUNCATE ON public.execution_attempt_history FROM PUBLIC;
REVOKE DELETE, TRUNCATE ON public.execution_reconciliation_evidences FROM PUBLIC;
REVOKE DELETE, TRUNCATE ON public.execution_incident_audit_logs FROM PUBLIC;

-- =============================================================================
-- 2. K02: ROLE-VERIFIED COMPATIBILITY & KILL-SWITCH GUARD (NO GUC-ONLY BYPASS!)
-- =============================================================================
INSERT INTO public.execution_schema_guard (singleton_id, min_compatible_engine_version, rollback_kill_switch, reason)
VALUES (1, 7, FALSE, 'B08.7 K01 post-lock/CAS window guard + K02 role-verified compat/history immutability v7 active')
ON CONFLICT (singleton_id) DO UPDATE
  SET min_compatible_engine_version = GREATEST(public.execution_schema_guard.min_compatible_engine_version, 7),
      reason = CASE
        WHEN public.execution_schema_guard.rollback_kill_switch THEN public.execution_schema_guard.reason
        ELSE 'B08.7 K01 post-lock/CAS window guard + K02 role-verified compat/history immutability v7 active'
      END,
      updated_at = NOW();

ALTER TABLE public.execution_idempotency_records
  ALTER COLUMN mode_provenance SET DEFAULT 'engine_v7_verified';

CREATE OR REPLACE FUNCTION public.enforce_execution_idempotency_compat_guard()
RETURNS TRIGGER AS $$
DECLARE
  v_min_ver INT := 7;
  v_kill BOOLEAN := FALSE;
  v_sess_ver INT := 0;
  v_table_owner OID := NULL;
  v_is_trusted_migration_role BOOLEAN := FALSE;
  v_mig_phase_flag BOOLEAN := FALSE;
  v_is_lifecycle_mutation BOOLEAN := FALSE;
BEGIN
  SELECT min_compatible_engine_version, rollback_kill_switch
    INTO v_min_ver, v_kill
    FROM public.execution_schema_guard
   WHERE singleton_id = 1;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'EXECUTION_SCHEMA_GUARD_MISSING: Singleton row (singleton_id=1) is missing from public.execution_schema_guard.';
  END IF;

  v_min_ver := COALESCE(v_min_ver, 7);
  v_kill := COALESCE(v_kill, FALSE);

  -- Kill switch ALWAYS blocks entering `executing` state regardless of ANY session flag or role!
  IF v_kill AND NEW.status = 'executing' THEN
    RAISE EXCEPTION 'EXECUTION_ROLLBACK_KILL_SWITCH_ACTIVE: Persistent rollback kill switch is enabled — blocking execution state write until reconciliation completes.';
  END IF;

  -- K02: Migration phase flags are ONLY honored when PostgreSQL independently verifies BOTH
  -- current_user AND session_user are members of the table owner role (never trust session GUCs alone!).
  SELECT c.relowner
    INTO v_table_owner
    FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = 'public'
     AND c.relname = 'execution_idempotency_records';

  v_is_trusted_migration_role := (
    v_table_owner IS NOT NULL
    AND pg_catalog.pg_has_role(current_user, v_table_owner, 'MEMBER')
    AND pg_catalog.pg_has_role(session_user, v_table_owner, 'MEMBER')
  );

  v_mig_phase_flag := (
    COALESCE(current_setting('socgo.migration_075_active', true), '') = 'true'
    OR COALESCE(current_setting('socgo.migration_074_active', true), '') = 'true'
    OR COALESCE(current_setting('socgo.migration_073_active', true), '') = 'true'
    OR COALESCE(current_setting('socgo.migration_072_active', true), '') = 'true'
  );

  IF v_is_trusted_migration_role AND v_mig_phase_flag THEN
    RETURN NEW;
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
    RETURN NEW;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_exec_idem_compat_guard ON public.execution_idempotency_records;
CREATE TRIGGER trg_exec_idem_compat_guard
  BEFORE INSERT OR UPDATE ON public.execution_idempotency_records
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_execution_idempotency_compat_guard();
