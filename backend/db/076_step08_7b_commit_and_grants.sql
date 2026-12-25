-- SOCGO AI CEO 2.0 — Step 08.7b BOUNDED AUDIT & DIRECT-GRANT HARDENING MIGRATION (K02)
-- Strictly additive & idempotent forward-only migration (NEVER edits already-applied 075!):
-- 1) Installs `BEFORE UPDATE OR DELETE` + `BEFORE TRUNCATE` immutability triggers on
--    `public.execution_incident_audit_logs` (`INCIDENT_AUDIT_IMMUTABLE`), completing full
--    DB-level append-only immutability across all 3 execution audit/history tables:
--      - public.execution_attempt_history
--      - public.execution_reconciliation_evidences
--      - public.execution_incident_audit_logs
-- 2) Revokes direct `DELETE` and `TRUNCATE` privileges on all 3 append-only tables not only
--    from `PUBLIC`, but also dynamically from EVERY non-superuser role that is not the table owner.
--
-- Security scope note: Protects against ordinary application roles (non-superuser, non-owner).
-- Does NOT claim resistance against PostgreSQL superusers (`rolsuper = true`).

-- =============================================================================
-- 1. APPEND-ONLY IMMUTABILITY TRIGGERS ON `public.execution_incident_audit_logs`
-- =============================================================================
CREATE OR REPLACE FUNCTION public.enforce_execution_incident_audit_immutable()
RETURNS TRIGGER AS $$
BEGIN
  IF TG_OP = 'TRUNCATE' THEN
    RAISE EXCEPTION 'INCIDENT_AUDIT_IMMUTABLE: Execution incident audit log table cannot be truncated.';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'INCIDENT_AUDIT_IMMUTABLE: Execution incident audit log rows cannot be deleted.';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'INCIDENT_AUDIT_IMMUTABLE: Execution incident audit log rows cannot be modified.';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_exec_incident_audit_immutable ON public.execution_incident_audit_logs;
CREATE TRIGGER trg_exec_incident_audit_immutable
  BEFORE UPDATE OR DELETE ON public.execution_incident_audit_logs
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_execution_incident_audit_immutable();

DROP TRIGGER IF EXISTS trg_exec_incident_audit_no_truncate ON public.execution_incident_audit_logs;
CREATE TRIGGER trg_exec_incident_audit_no_truncate
  BEFORE TRUNCATE ON public.execution_incident_audit_logs
  FOR EACH STATEMENT
  EXECUTE FUNCTION public.enforce_execution_incident_audit_immutable();

-- =============================================================================
-- 2. REVOKE DIRECT `DELETE` & `TRUNCATE` GRANTS FROM ALL NON-SUPERUSER NON-OWNER ROLES
-- =============================================================================
REVOKE DELETE, TRUNCATE ON public.execution_attempt_history FROM PUBLIC;
REVOKE DELETE, TRUNCATE ON public.execution_reconciliation_evidences FROM PUBLIC;
REVOKE DELETE, TRUNCATE ON public.execution_incident_audit_logs FROM PUBLIC;

DO $$
DECLARE
  v_tbl TEXT;
  v_owner OID;
  v_role RECORD;
BEGIN
  FOREACH v_tbl IN ARRAY ARRAY[
    'execution_attempt_history',
    'execution_reconciliation_evidences',
    'execution_incident_audit_logs'
  ] LOOP
    SELECT c.relowner
      INTO v_owner
      FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public'
       AND c.relname = v_tbl;

    IF v_owner IS NOT NULL THEN
      FOR v_role IN
        SELECT rolname
          FROM pg_catalog.pg_roles
         WHERE NOT rolsuper
           AND oid <> v_owner
           AND rolname NOT LIKE 'pg_%'
      LOOP
        EXECUTE format('REVOKE DELETE, TRUNCATE ON TABLE public.%I FROM %I', v_tbl, v_role.rolname);
      END LOOP;
    END IF;
  END LOOP;
END $$;
