-- SOCGO AI CEO 2.0 — Step 08.4/48 SAFETY CLOSURE MIGRATION (H01–H07)
-- Strictly additive forward migration (DOES NOT rewrite 068–071; fully idempotent & rerun-safe):
-- 1) H01: Single versioned canonical codec v4 (`canon:v4:`) with exact TS/SQL parity
--    (RFC3986 query percent-encoding, tracking-param stripping, C-collation query sorting,
--     fragment stripping, trailing-slash & host normalization, mailto/Zalo namespace preservation,
--     and injective `%`/`%3A` segment framing eliminating `:` delimiter ambiguity).
-- 2) H01: Quarantines ambiguous query-stripped legacy URL rows (e.g. B08.1 `https://youtube.com/watch`),
--    detects/quarantines v4 canonical collisions, removes lossy B08.1 URL aliases, and upgrades
--    `trg_exec_idem_compat_guard` to block BOTH legacy `INSERT` AND legacy `UPDATE` (requiring
--    transaction-local `socgo.engine_compat_version >= 4`).
-- 3) H02: Fail-closed mode classification (`mode_provenance`): eliminates `LIKE 'sim_%'` wildcard
--    false positives (e.g. `simX_real_99`) and arbitrary text-regex flips; quarantines legacy rows
--    lacking reliable provenance as `legacy_unknown`; syncs `execution_mode` & backfills
--    `canonical_occurrence_key` across `execution_incidents`, `execution_retry_grants`,
--    `execution_quota_reservations`, `execution_quota_counters`, and `execution_idempotency_aliases`;
--    revokes incomplete/quarantined legacy active grants.
-- 4) H07: Append-only immutable `public.execution_reconciliation_evidences` table with DB trigger
--    forbidding UPDATE and DELETE (`RECONCILIATION_EVIDENCE_IMMUTABLE`).

-- =============================================================================
-- 1. CANONICAL CODEC V4 HELPERS (100% BYTE-FOR-BYTE PARITY WITH TYPESCRIPT)
-- =============================================================================
CREATE OR REPLACE FUNCTION public.socgo_escape_canon_segment(p_val TEXT)
RETURNS TEXT AS $$
BEGIN
  RETURN REPLACE(REPLACE(COALESCE(p_val, ''), '%', '%25'), ':', '%3A');
END;
$$ LANGUAGE plpgsql IMMUTABLE;

CREATE OR REPLACE FUNCTION public.socgo_url_decode_component(p_raw TEXT)
RETURNS TEXT AS $$
DECLARE
  v_src TEXT := REPLACE(COALESCE(p_raw, ''), '+', ' ');
  v_len INT := length(v_src);
  v_i INT := 1;
  v_ch TEXT;
  v_hex TEXT;
  v_out BYTEA := ''::bytea;
  v_b BYTEA;
BEGIN
  WHILE v_i <= v_len LOOP
    v_ch := substr(v_src, v_i, 1);
    IF v_ch = '%' THEN
      IF v_i + 2 > v_len THEN
        RAISE EXCEPTION 'INVALID_EXECUTION_IDENTITY: Truncated percent-encoding in query component.';
      END IF;
      v_hex := substr(v_src, v_i + 1, 2);
      IF v_hex !~ '^[0-9A-Fa-f]{2}$' THEN
        RAISE EXCEPTION 'INVALID_EXECUTION_IDENTITY: Malformed percent-encoding (%%%) in query component.', v_hex;
      END IF;
      IF UPPER(v_hex) = '00' THEN
        RAISE EXCEPTION 'INVALID_EXECUTION_IDENTITY: Encoded NUL byte (%%00) is forbidden in execution identity.';
      END IF;
      v_out := v_out || decode(v_hex, 'hex');
      v_i := v_i + 3;
      CONTINUE;
    END IF;
    v_b := convert_to(v_ch, 'UTF8');
    v_out := v_out || v_b;
    v_i := v_i + 1;
  END LOOP;
  BEGIN
    RETURN convert_from(v_out, 'UTF8');
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'INVALID_EXECUTION_IDENTITY: Invalid UTF-8 byte sequence in percent-encoded query component.';
  END;
END;
$$ LANGUAGE plpgsql IMMUTABLE;

CREATE OR REPLACE FUNCTION public.socgo_url_encode_component(p_val TEXT)
RETURNS TEXT AS $$
DECLARE
  v_bytes BYTEA := convert_to(COALESCE(p_val, ''), 'UTF8');
  v_len INT := octet_length(v_bytes);
  v_i INT := 0;
  v_b INT;
  v_out TEXT := '';
BEGIN
  WHILE v_i < v_len LOOP
    v_b := get_byte(v_bytes, v_i);
    -- Strict RFC3986 unreserved: A-Z (65-90), a-z (97-122), 0-9 (48-57), '-' (45), '.' (46), '_' (95), '~' (126)
    IF (v_b BETWEEN 65 AND 90)
       OR (v_b BETWEEN 97 AND 122)
       OR (v_b BETWEEN 48 AND 57)
       OR v_b IN (45, 46, 95, 126) THEN
      v_out := v_out || chr(v_b);
    ELSE
      v_out := v_out || '%' || upper(lpad(to_hex(v_b), 2, '0'));
    END IF;
    v_i := v_i + 1;
  END LOOP;
  RETURN v_out;
END;
$$ LANGUAGE plpgsql IMMUTABLE;

CREATE OR REPLACE FUNCTION public.socgo_normalize_target_v4(
  p_channel TEXT,
  p_action TEXT,
  p_target_id TEXT
) RETURNS TEXT AS $$
DECLARE
  v_ch TEXT := LOWER(TRIM(COALESCE(p_channel, '')));
  v_act TEXT := LOWER(TRIM(COALESCE(p_action, '')));
  v_raw TEXT := TRIM(COALESCE(p_target_id, ''));
  v_no_frag TEXT;
  v_scheme TEXT;
  v_rest TEXT;
  v_slash_pos INT;
  v_q_pos INT;
  v_auth TEXT;
  v_path_and_q TEXT;
  v_path TEXT;
  v_query TEXT;
  v_host TEXT;
  v_sorted_qs TEXT;
BEGIN
  IF v_raw = '' THEN
    RETURN '';
  END IF;

  IF v_ch = 'email' THEN
    RETURN LOWER(TRIM(REGEXP_REPLACE(v_raw, '^mailto:', '', 'i')));
  END IF;

  IF v_ch = 'zalo' THEN
    IF v_raw ~* '^group[:_]' THEN
      RETURN 'group:' || TRIM(REGEXP_REPLACE(v_raw, '^group[:_]', '', 'i'));
    ELSIF v_raw ~* '^(friend|peer|user)[:_]' THEN
      RETURN 'user:' || TRIM(REGEXP_REPLACE(v_raw, '^(friend|peer|user)[:_]', '', 'i'));
    ELSIF POSITION('group' IN v_act) > 0 THEN
      RETURN 'group:' || v_raw;
    ELSE
      RETURN 'user:' || v_raw;
    END IF;
  END IF;

  IF v_raw ~* '^https?://' THEN
    v_no_frag := split_part(v_raw, '#', 1);
    v_scheme := LOWER(split_part(v_no_frag, '://', 1));
    v_rest := substr(v_no_frag, length(v_scheme) + 4);

    v_slash_pos := strpos(v_rest, '/');
    v_q_pos := strpos(v_rest, '?');

    IF v_slash_pos = 0 AND v_q_pos = 0 THEN
      v_auth := v_rest;
      v_path := '';
      v_query := '';
    ELSIF v_slash_pos > 0 AND (v_q_pos = 0 OR v_slash_pos < v_q_pos) THEN
      v_auth := substr(v_rest, 1, v_slash_pos - 1);
      v_path_and_q := substr(v_rest, v_slash_pos);
      IF strpos(v_path_and_q, '?') > 0 THEN
        v_path := substr(v_path_and_q, 1, strpos(v_path_and_q, '?') - 1);
        v_query := substr(v_path_and_q, strpos(v_path_and_q, '?') + 1);
      ELSE
        v_path := v_path_and_q;
        v_query := '';
      END IF;
    ELSE
      v_auth := substr(v_rest, 1, v_q_pos - 1);
      v_path := '';
      v_query := substr(v_rest, v_q_pos + 1);
    END IF;

    v_host := LOWER(TRIM(v_auth));
    IF v_scheme = 'http' AND v_host ~ ':80$' THEN
      v_host := REGEXP_REPLACE(v_host, ':80$', '');
    ELSIF v_scheme = 'https' AND v_host ~ ':443$' THEN
      v_host := REGEXP_REPLACE(v_host, ':443$', '');
    END IF;

    IF v_host IN ('m.facebook.com', 'web.facebook.com', 'mbasic.facebook.com', 'facebook.com') THEN
      v_host := 'www.facebook.com';
    END IF;

    v_path := REGEXP_REPLACE(v_path, '/+$', '');

    v_sorted_qs := '';
    IF v_query <> '' THEN
      SELECT string_agg(enc_k || '=' || enc_v, '&' ORDER BY enc_k COLLATE "C" ASC, enc_v COLLATE "C" ASC)
        INTO v_sorted_qs
        FROM (
          SELECT
            public.socgo_url_encode_component(dec_k) AS enc_k,
            public.socgo_url_encode_component(dec_v) AS enc_v
          FROM (
            SELECT
              LOWER(public.socgo_url_decode_component(
                CASE WHEN strpos(part, '=') > 0 THEN substr(part, 1, strpos(part, '=') - 1) ELSE part END
              )) AS dec_k,
              public.socgo_url_decode_component(
                CASE WHEN strpos(part, '=') > 0 THEN substr(part, strpos(part, '=') + 1) ELSE '' END
              ) AS dec_v
            FROM unnest(string_to_array(v_query, '&')) AS part
            WHERE part <> ''
          ) parsed
          WHERE dec_k <> ''
            AND dec_k NOT LIKE 'utm\_%' ESCAPE '\'
            AND dec_k NOT IN (
              'fbclid', 'gclid', 'igshid', 'mibextid',
              'ref', 'ref_src', 'ref_url', 'si',
              'feature', 'pp', 's', 't'
            )
        ) filtered;
    END IF;

    IF COALESCE(v_sorted_qs, '') <> '' THEN
      RETURN v_scheme || '://' || v_host || v_path || '?' || v_sorted_qs;
    ELSE
      RETURN v_scheme || '://' || v_host || v_path;
    END IF;
  END IF;

  RETURN v_raw;
END;
$$ LANGUAGE plpgsql IMMUTABLE;

CREATE OR REPLACE FUNCTION public.socgo_compute_canonical_occurrence_key_v4(
  p_channel TEXT,
  p_action TEXT,
  p_business_run_key TEXT,
  p_target_id TEXT
) RETURNS TEXT AS $$
DECLARE
  v_ch TEXT := LOWER(TRIM(COALESCE(p_channel, '')));
  v_act TEXT := LOWER(TRIM(COALESCE(p_action, '')));
  v_occ TEXT := LOWER(TRIM(COALESCE(p_business_run_key, '')));
  v_tgt TEXT;
BEGIN
  v_tgt := public.socgo_normalize_target_v4(v_ch, v_act, p_target_id);
  IF v_ch = '' OR v_act = '' OR v_occ = '' OR v_tgt = '' THEN
    RAISE EXCEPTION 'INVALID_EXECUTION_IDENTITY: channel, action, business_run_key, and target_id must all be non-empty.';
  END IF;
  RETURN 'canon:v4:'
    || public.socgo_escape_canon_segment(v_ch) || ':'
    || public.socgo_escape_canon_segment(v_act) || ':'
    || public.socgo_escape_canon_segment(v_occ) || ':'
    || public.socgo_escape_canon_segment(v_tgt);
END;
$$ LANGUAGE plpgsql IMMUTABLE;

-- =============================================================================
-- 2. SCHEMA ADDITIONS & CONSTRAINT ALIGNMENT FOR CROSS-TABLE MODE SYNC (H02)
-- =============================================================================
ALTER TABLE public.execution_migration_collisions
  ADD COLUMN IF NOT EXISTS colliding_idempotency_key TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS colliding_status TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS resolution_action TEXT NOT NULL DEFAULT 'quarantined_v4';

ALTER TABLE public.execution_idempotency_records
  ADD COLUMN IF NOT EXISTS mode_provenance TEXT NOT NULL DEFAULT '';

ALTER TABLE public.execution_incidents
  DROP CONSTRAINT IF EXISTS chk_exec_incident_mode;
ALTER TABLE public.execution_incidents
  ADD CONSTRAINT chk_exec_incident_mode
  CHECK (execution_mode IN ('real', 'simulated', 'legacy_unknown'));

ALTER TABLE public.execution_retry_grants
  DROP CONSTRAINT IF EXISTS chk_exec_retry_grant_mode;
ALTER TABLE public.execution_retry_grants
  ADD CONSTRAINT chk_exec_retry_grant_mode
  CHECK (execution_mode IN ('real', 'simulated', 'legacy_unknown'));

ALTER TABLE public.execution_idempotency_aliases
  ADD COLUMN IF NOT EXISTS execution_mode TEXT NOT NULL DEFAULT 'real';
ALTER TABLE public.execution_idempotency_aliases
  DROP CONSTRAINT IF EXISTS chk_exec_idem_alias_mode;
ALTER TABLE public.execution_idempotency_aliases
  ADD CONSTRAINT chk_exec_idem_alias_mode
  CHECK (execution_mode IN ('real', 'simulated', 'legacy_unknown'));

ALTER TABLE public.execution_quota_counters
  ADD COLUMN IF NOT EXISTS execution_mode TEXT NOT NULL DEFAULT 'real';
ALTER TABLE public.execution_quota_counters
  DROP CONSTRAINT IF EXISTS chk_exec_quota_counter_mode;
ALTER TABLE public.execution_quota_counters
  ADD CONSTRAINT chk_exec_quota_counter_mode
  CHECK (execution_mode IN ('real', 'simulated', 'legacy_unknown'));

ALTER TABLE public.execution_quota_reservations
  ADD COLUMN IF NOT EXISTS execution_mode TEXT NOT NULL DEFAULT 'real';
ALTER TABLE public.execution_quota_reservations
  DROP CONSTRAINT IF EXISTS chk_exec_quota_res_mode;
ALTER TABLE public.execution_quota_reservations
  ADD CONSTRAINT chk_exec_quota_res_mode
  CHECK (execution_mode IN ('real', 'simulated', 'legacy_unknown'));

-- =============================================================================
-- 3. APPEND-ONLY IMMUTABLE RECONCILIATION EVIDENCE TABLE (H07)
-- =============================================================================
CREATE TABLE IF NOT EXISTS public.execution_reconciliation_evidences (
  id                     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id             UUID NOT NULL,
  incident_id            UUID NOT NULL REFERENCES public.execution_incidents(id) ON DELETE RESTRICT,
  idempotency_id         UUID REFERENCES public.execution_idempotency_records(id) ON DELETE RESTRICT,
  idempotency_key        TEXT NOT NULL DEFAULT '',
  canonical_occurrence_key TEXT NOT NULL DEFAULT '',
  execution_mode         TEXT NOT NULL DEFAULT 'real' CHECK (execution_mode IN ('real', 'simulated', 'legacy_unknown')),
  attempt_no             INT NOT NULL DEFAULT 1,
  execution_generation   INT NOT NULL DEFAULT 1,
  channel                TEXT NOT NULL DEFAULT '',
  sender_account_id      TEXT NOT NULL DEFAULT '',
  target_id              TEXT NOT NULL DEFAULT '',
  decision               TEXT NOT NULL CHECK (decision IN ('confirmed_sent', 'confirmed_not_sent', 'cancel')),
  verification_source    TEXT NOT NULL CHECK (verification_source IN ('director_cancel', 'manual_director_attestation', 'provider_api_verified')),
  evidence_type          TEXT NOT NULL DEFAULT '',
  provider_check_ref     TEXT NOT NULL DEFAULT '',
  provider_status        TEXT NOT NULL DEFAULT '',
  checked_at             TIMESTAMPTZ,
  verified_external_id   TEXT NOT NULL DEFAULT '',
  verified_result_url    TEXT NOT NULL DEFAULT '',
  evidence_payload_json  JSONB NOT NULL DEFAULT '{}'::jsonb,
  evidence_digest        TEXT NOT NULL DEFAULT '',
  actor_id               TEXT NOT NULL DEFAULT '',
  actor_name             TEXT NOT NULL DEFAULT '',
  created_at             TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_exec_recon_evidences_incident
  ON public.execution_reconciliation_evidences (company_id, incident_id, created_at DESC);

CREATE OR REPLACE FUNCTION public.enforce_execution_reconciliation_evidence_immutable()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'RECONCILIATION_EVIDENCE_IMMUTABLE: Append-only reconciliation evidence rows cannot be modified or deleted (op=%).', TG_OP;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_exec_recon_evidences_immutable ON public.execution_reconciliation_evidences;
CREATE TRIGGER trg_exec_recon_evidences_immutable
  BEFORE UPDATE OR DELETE ON public.execution_reconciliation_evidences
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_execution_reconciliation_evidence_immutable();

-- =============================================================================
-- 4. IDEMPOTENT FAIL-CLOSED MODE RECLASSIFICATION, V4 CANONICAL BACKFILL,
--    AMBIGUOUS LEGACY URL & COLLISION QUARANTINE, AND CROSS-TABLE SYNC (H01–H03)
-- =============================================================================
DO $$
DECLARE
  v_row RECORD;
  v_v4_key TEXT;
  v_grp RECORD;
  v_winner UUID;
  v_loser RECORD;
BEGIN
  PERFORM set_config('socgo.migration_072_active', 'true', true);
  PERFORM set_config('socgo.engine_compat_version', '4', true);

  -- Drop unique index briefly while atomically upgrading v3 -> v4 & quarantining collisions
  DROP INDEX IF EXISTS public.uq_exec_idem_company_mode_canonical;

  -- 4a) H02 + I02: Reclassify ONLY pre-072 rows (`mode_provenance = ''`) with STRICT structural provenance!
  --     NEVER trust 071-inferred `execution_mode = 'simulated'` with empty external_id, NEVER use
  --     `LIKE 'sim_%'`, and NEVER treat arbitrary URL / failed_no_side_effect / manual reconcile alone
  --     as proof of real mode! Ambiguous rows -> fail-closed `legacy_unknown` quarantine.

  -- Already legacy_unknown -> lock quarantine & provenance
  UPDATE public.execution_idempotency_records
     SET legacy_quarantine_reason = COALESCE(NULLIF(legacy_quarantine_reason, ''), 'LEGACY_MODE_AMBIGUOUS_QUARANTINED'),
         mode_provenance = 'migration_072_quarantined'
   WHERE mode_provenance = ''
     AND execution_mode = 'legacy_unknown';

  -- Definite structural simulated provenance ONLY:
  -- 1) Anchored simulator external_id (`^sim_(email|fb_post|...)_` or `<sim_...@sandbox.local>`), OR
  -- 2) Explicit top-level JSON boolean `result_payload->'simulated' = true` with NO conflicting real external_id or result_url.
  UPDATE public.execution_idempotency_records
     SET execution_mode = 'simulated',
         mode_provenance = 'migration_072_verified_simulated'
   WHERE mode_provenance = ''
     AND (
       external_id ~ '^sim_(email|fb_post|youtube|tiktok|zalo_msg|zalo_vid|uid)_[A-Za-z0-9._-]+$'
       OR external_id ~ '^<sim_(email|ctrl)_[A-Za-z0-9._-]+@sandbox\.local>$'
       OR (
         jsonb_typeof(result_payload->'simulated') = 'boolean'
         AND (result_payload->>'simulated') = 'true'
         AND (
           COALESCE(external_id, '') = ''
           OR external_id ~ '^sim_(email|fb_post|youtube|tiktok|zalo_msg|zalo_vid|uid)_[A-Za-z0-9._-]+$'
           OR external_id ~ '^<sim_(email|ctrl)_[A-Za-z0-9._-]+@sandbox\.local>$'
         )
         AND COALESCE(result_url, '') = ''
       )
     );

  -- Catch 071 misclassifications (including `simX_real_99` or `execution_mode='simulated'` without structural proof) -> quarantine!
  UPDATE public.execution_idempotency_records
     SET execution_mode = 'legacy_unknown',
         legacy_quarantine_reason = COALESCE(NULLIF(legacy_quarantine_reason, ''), 'LEGACY_MODE_AMBIGUOUS_QUARANTINED'),
         mode_provenance = 'migration_072_quarantined'
   WHERE mode_provenance = ''
     AND execution_mode = 'simulated';

  -- Definite verified real provenance ONLY: non-empty provider external_id that does NOT look simulated!
  UPDATE public.execution_idempotency_records
     SET execution_mode = 'real',
         mode_provenance = 'migration_072_verified_real'
   WHERE mode_provenance = ''
     AND execution_mode = 'real'
     AND COALESCE(TRIM(external_id), '') <> ''
     AND external_id !~ '^sim_(email|fb_post|youtube|tiktok|zalo_msg|zalo_vid|uid)_'
     AND external_id !~ '^<sim_'
     AND external_id !~ '@sandbox\.local>?$';

  -- Any remaining pre-072 row lacking verifiable real/simulated provenance -> fail-closed `legacy_unknown` quarantine!
  UPDATE public.execution_idempotency_records
     SET execution_mode = 'legacy_unknown',
         legacy_quarantine_reason = COALESCE(NULLIF(legacy_quarantine_reason, ''), 'LEGACY_MODE_AMBIGUOUS_QUARANTINED'),
         mode_provenance = 'migration_072_quarantined'
   WHERE mode_provenance = '';

  -- 4b) H01 + I01: Recompute canonical_occurrence_key using strict v4 codec; quarantine any corrupt legacy row!
  FOR v_row IN
    SELECT id, channel, action, business_run_key, entity_type, entity_id, target_id
      FROM public.execution_idempotency_records
     WHERE canonical_occurrence_key NOT LIKE 'canon:v4:%'
        OR COALESCE(schema_compat_version, 0) < 4
  LOOP
    BEGIN
      v_v4_key := public.socgo_compute_canonical_occurrence_key_v4(
        v_row.channel,
        v_row.action,
        COALESCE(
          NULLIF(TRIM(v_row.business_run_key), ''),
          COALESCE(NULLIF(TRIM(v_row.entity_type), ''), 'entity') || ':' || COALESCE(NULLIF(TRIM(v_row.entity_id), ''), v_row.id::text)
        ),
        v_row.target_id
      );
      UPDATE public.execution_idempotency_records
         SET canonical_occurrence_key = v_v4_key,
             schema_compat_version = GREATEST(COALESCE(schema_compat_version, 0), 4)
       WHERE id = v_row.id;
    EXCEPTION WHEN OTHERS THEN
      UPDATE public.execution_idempotency_records
         SET canonical_occurrence_key = 'canon:v4:quarantined:' || v_row.id::text,
             legacy_quarantine_reason = COALESCE(NULLIF(legacy_quarantine_reason, ''), 'INVALID_LEGACY_IDENTITY_QUARANTINED'),
             schema_compat_version = GREATEST(COALESCE(schema_compat_version, 0), 4)
       WHERE id = v_row.id;
    END;
  END LOOP;

  -- 4c) H01: Quarantine ambiguous B08.1 query-stripped URL legacy rows whose URL endpoint requires query identity
  UPDATE public.execution_idempotency_records
     SET legacy_quarantine_reason = COALESCE(NULLIF(legacy_quarantine_reason, ''), 'AMBIGUOUS_LEGACY_TARGET_QUARANTINED')
   WHERE mode_provenance <> 'engine_v4_verified'
     AND legacy_quarantine_reason = ''
     AND target_id ~* '^https?://[^?]+/(watch|permalink\.php|story\.php|photo\.php|video\.php|profile\.php)/?$';

  -- 4d) H01: Detect & quarantine any v4 canonical collisions while preserving ALL raw rows & history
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

  -- 4e) H02 + H03: Sync execution_mode & canonical_occurrence_key across incidents, grants, quotas, aliases
  UPDATE public.execution_incidents i
     SET execution_mode = r.execution_mode,
         idempotency_id = COALESCE(i.idempotency_id, r.id),
         canonical_occurrence_key = r.canonical_occurrence_key
    FROM public.execution_idempotency_records r
   WHERE (i.idempotency_id = r.id OR (i.idempotency_id IS NULL AND i.company_id = r.company_id AND i.idempotency_key = r.idempotency_key))
     AND (
       i.execution_mode IS DISTINCT FROM r.execution_mode
       OR i.idempotency_id IS NULL
       OR COALESCE(i.canonical_occurrence_key, '') <> r.canonical_occurrence_key
     );

  -- Backfill any orphan incidents lacking canonical_occurrence_key (safely handling dirty historical targets)
  FOR v_row IN
    SELECT id, channel, action, entity_type, entity_id, idempotency_key, target_id
      FROM public.execution_incidents
     WHERE COALESCE(TRIM(canonical_occurrence_key), '') = ''
  LOOP
    BEGIN
      v_v4_key := public.socgo_compute_canonical_occurrence_key_v4(
        v_row.channel,
        v_row.action,
        COALESCE(NULLIF(v_row.entity_type || ':' || v_row.entity_id, ':'), v_row.idempotency_key),
        v_row.target_id
      );
      UPDATE public.execution_incidents SET canonical_occurrence_key = v_v4_key WHERE id = v_row.id;
    EXCEPTION WHEN OTHERS THEN
      UPDATE public.execution_incidents
         SET canonical_occurrence_key = 'canon:v4:quarantined:' || v_row.id::text
       WHERE id = v_row.id;
    END;
  END LOOP;

  -- Sync retry grants from linked ledger records
  UPDATE public.execution_retry_grants g
     SET execution_mode = r.execution_mode,
         canonical_occurrence_key = COALESCE(NULLIF(r.canonical_occurrence_key, ''), g.canonical_occurrence_key),
         channel = COALESCE(NULLIF(r.channel, ''), g.channel),
         action = COALESCE(NULLIF(r.action, ''), g.action),
         target_id = COALESCE(NULLIF(r.target_id, ''), g.target_id),
         sender_account_id = COALESCE(NULLIF(r.sender_account_id, ''), g.sender_account_id)
    FROM public.execution_idempotency_records r
   WHERE r.id = g.idempotency_id
     AND (
       g.execution_mode IS DISTINCT FROM r.execution_mode
       OR COALESCE(g.canonical_occurrence_key, '') <> r.canonical_occurrence_key
       OR COALESCE(g.channel, '') = ''
       OR COALESCE(g.action, '') = ''
       OR COALESCE(g.target_id, '') = ''
       OR COALESCE(g.sender_account_id, '') = ''
     );

  -- H02 + H03: Revoke ANY active legacy retry grant whose ledger is quarantined / legacy_unknown / missing,
  -- OR lacks required non-empty binding fields, OR lacks a live matching retry_approved incident!
  UPDATE public.execution_retry_grants g
     SET status = 'revoked'
   WHERE g.status = 'active'
     AND (
       COALESCE(TRIM(g.canonical_occurrence_key), '') = ''
       OR COALESCE(TRIM(g.channel), '') = ''
       OR COALESCE(TRIM(g.action), '') = ''
       OR COALESCE(TRIM(g.target_id), '') = ''
       OR COALESCE(TRIM(g.sender_account_id), '') = ''
       OR g.execution_mode = 'legacy_unknown'
       OR NOT EXISTS (
         SELECT 1 FROM public.execution_idempotency_records r
          WHERE r.id = g.idempotency_id
            AND r.company_id = g.company_id
            AND r.legacy_quarantine_reason = ''
            AND r.execution_mode = g.execution_mode
            AND r.execution_mode IN ('real', 'simulated')
       )
       OR NOT EXISTS (
         SELECT 1 FROM public.execution_incidents i
          WHERE i.id = g.incident_id
            AND i.company_id = g.company_id
            AND i.incident_status = 'retry_approved'
            AND i.execution_mode = g.execution_mode
            AND i.attempt_no = g.source_attempt_no
            AND COALESCE(TRIM(i.reconciliation_evidence_type), '') <> ''
            AND COALESCE(TRIM(i.reconciliation_evidence_ref), '') <> ''
       )
     );

  -- Sync execution_mode on quota reservations & quota counters (conservative: never discard real usage!)
  UPDATE public.execution_quota_reservations q
     SET execution_mode = r.execution_mode
    FROM public.execution_idempotency_records r
   WHERE r.id = q.idempotency_id
     AND q.execution_mode IS DISTINCT FROM r.execution_mode;

  UPDATE public.execution_quota_counters
     SET execution_mode = CASE WHEN scope_key LIKE 'sim::%' THEN 'simulated' ELSE 'real' END
   WHERE execution_mode IS DISTINCT FROM (CASE WHEN scope_key LIKE 'sim::%' THEN 'simulated' ELSE 'real' END);

  -- Sync aliases execution_mode & remove lossy B08.1 query-stripped URL aliases
  UPDATE public.execution_idempotency_aliases a
     SET execution_mode = r.execution_mode
    FROM public.execution_idempotency_records r
   WHERE r.id = a.primary_record_id
     AND a.execution_mode IS DISTINCT FROM r.execution_mode;

  DELETE FROM public.execution_idempotency_aliases a
   USING public.execution_idempotency_records r
   WHERE r.id = a.primary_record_id
     AND a.alias_kind = 'legacy_b081_alias'
     AND r.target_id LIKE '%?%';

  -- Refresh canonical mode alias for active non-quarantined v4 rows
  INSERT INTO public.execution_idempotency_aliases (company_id, alias_key, primary_record_id, alias_kind, execution_mode)
  SELECT company_id, canonical_occurrence_key || '::' || execution_mode, id, 'canonical_v4_mode_alias', execution_mode
    FROM public.execution_idempotency_records
   WHERE canonical_occurrence_key LIKE 'canon:v4:%'
     AND legacy_quarantine_reason = ''
     AND execution_mode IN ('real', 'simulated')
  ON CONFLICT (company_id, alias_key) DO NOTHING;

  -- Recreate strict unique canonical index on active (non-quarantined) rows
  CREATE UNIQUE INDEX IF NOT EXISTS uq_exec_idem_company_mode_canonical
    ON public.execution_idempotency_records (company_id, execution_mode, canonical_occurrence_key)
    WHERE canonical_occurrence_key <> '' AND legacy_quarantine_reason = '';
END $$;

-- After migrating pre-072 rows, default all newly inserted v4 rows to 'engine_v4_verified'
ALTER TABLE public.execution_idempotency_records
  ALTER COLUMN mode_provenance SET DEFAULT 'engine_v4_verified';

-- =============================================================================
-- 5. UPGRADED ROLLBACK COMPATIBILITY GUARD TRIGGER (BLOCKS LEGACY INSERT & UPDATE!)
-- =============================================================================
INSERT INTO public.execution_schema_guard (singleton_id, min_compatible_engine_version, rollback_kill_switch, reason)
VALUES (1, 4, FALSE, 'B08.4 canonical codec v4 + strict INSERT/UPDATE rollback guard active')
ON CONFLICT (singleton_id) DO UPDATE
  SET min_compatible_engine_version = GREATEST(public.execution_schema_guard.min_compatible_engine_version, 4),
      reason = CASE
        WHEN public.execution_schema_guard.rollback_kill_switch THEN public.execution_schema_guard.reason
        ELSE 'B08.4 canonical codec v4 + strict INSERT/UPDATE rollback guard active'
      END,
      updated_at = NOW();

CREATE OR REPLACE FUNCTION public.enforce_execution_idempotency_compat_guard()
RETURNS TRIGGER AS $$
DECLARE
  v_min_ver INT := 4;
  v_kill BOOLEAN := FALSE;
  v_sess_ver INT := 0;
  v_mig_active BOOLEAN := FALSE;
  v_is_lifecycle_mutation BOOLEAN := FALSE;
BEGIN
  v_mig_active := COALESCE(current_setting('socgo.migration_072_active', true), '') = 'true';
  IF v_mig_active THEN
    RETURN NEW;
  END IF;

  SELECT min_compatible_engine_version, rollback_kill_switch
    INTO v_min_ver, v_kill
    FROM public.execution_schema_guard
   WHERE singleton_id = 1;

  v_min_ver := COALESCE(v_min_ver, 4);
  v_kill := COALESCE(v_kill, FALSE);

  -- Persistent DB rollback kill switch blocks BOTH INSERT and UPDATE entering/refreshing executing state!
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
