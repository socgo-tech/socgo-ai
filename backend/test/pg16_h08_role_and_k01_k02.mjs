#!/usr/bin/env node
/**
 * SOCGO AI CEO 2.0 — Gate H08 Live PostgreSQL 16 TCP Verification:
 *   1) K02 on REAL PostgreSQL 16 TCP with SEPARATE non-superuser `socgo_mig_owner` (table owner)
 *      and `socgo_app_runtime` (non-superuser, non-owner, NOT member of migration owner):
 *      - Verifies direct AND inherited group-role DELETE/TRUNCATE grants are revoked by migration 076
 *        when executed by non-superuser table owner `socgo_mig_owner`.
 *      - Verifies `pg_auth_members`, `has_table_privilege`, `information_schema.role_table_grants`,
 *        `SET ROLE` denial, GUC bypass denial (compat guard + kill switch + history DELETE),
 *        trigger immutability across all 3 append-only tables, AND full runtime lifecycle positive controls.
 *   2) K01 on REAL PostgreSQL 16 TCP:
 *      - Real 2-connection row lock-wait on `execution_quota_counters FOR UPDATE` proved via `pg_stat_activity`
 *        (`wait_event_type='Lock'`) on real DB clock (positive control: +1 exact, 0 double charge).
 *      - Real 2-connection row lock-wait crossing `lease_expires_at` (proved via `pg_stat_activity`) ->
 *        final conditional ledger CAS returns 0 rows -> ROLLBACK, `used_count=0`, 0 orphan reservations.
 *      - Post-COMMIT / Pre-Transport VN midnight rollover (labeled `CLOCK_INJECTED_TEST`) ->
 *        Step 4c `verifyActiveExecutionLease` blocks `QUOTA_WINDOW_ROLLED_OVER`, `abortPreSend` refunds
 *        committed Day-1 reservation to `used_count=0`, 0 mock transport calls.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DIST_DIR = path.resolve(__dirname, '../dist');
const DB_DIR = path.resolve(__dirname, '../db');

const MIG_URL = process.env.STAGING_PG16_MIG_URL || '';
const RUNTIME_URL = process.env.STAGING_PG16_RUNTIME_URL || '';
const EPHEMERAL_MARKER = process.env.SOCGO_PG16_EPHEMERAL_MARKER || '';

if (!MIG_URL || !RUNTIME_URL || process.env.SOCGO_ALLOW_STAGING_PG16_TEST !== 'true' || !EPHEMERAL_MARKER) {
  console.error(
    '[BLOCKED] Requires STAGING_PG16_MIG_URL, STAGING_PG16_RUNTIME_URL, SOCGO_ALLOW_STAGING_PG16_TEST=true, and SOCGO_PG16_EPHEMERAL_MARKER. Refusing to run (0 writes).',
  );
  process.exit(2);
}
if (/prod|ceo\.socgo\.vn/i.test(MIG_URL) || /prod|ceo\.socgo\.vn/i.test(RUNTIME_URL)) {
  console.error('[ABORT] Refusing to run against production-looking DSN.');
  process.exit(3);
}

async function verifyRolePreflight(pool, expectedNonSuper, label) {
  const vNum = Number((await pool.query('SHOW server_version_num')).rows[0]?.server_version_num || 0);
  if (!Number.isFinite(vNum) || vNum < 160000 || vNum >= 170000) {
    throw new Error(`[ABORT:${label}] Required PG16 (16xxxx), got ${vNum}`);
  }
  const marker = await pool
    .query('SELECT marker_token FROM public.socgo_ephemeral_test_db_marker WHERE singleton_id = 1 LIMIT 1')
    .catch(() => ({ rows: [] }));
  if (marker.rows[0]?.marker_token !== EPHEMERAL_MARKER) {
    throw new Error(`[ABORT:${label}] Ephemeral DB marker missing/mismatched (0 writes).`);
  }
  const info = (
    await pool.query(`
      SELECT
        version() AS pg_version,
        current_database() AS db,
        current_user AS cu,
        session_user AS su,
        (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) AS is_super,
        pg_has_role(current_user, (SELECT relowner FROM pg_class WHERE oid = 'public.execution_idempotency_records'::regclass), 'MEMBER') AS is_owner
    `)
  ).rows[0];
  if (expectedNonSuper && info.is_super) {
    throw new Error(`[ABORT:${label}] Role ${info.cu} has rolsuper=true! Must be non-superuser.`);
  }
  return { server_version_num: vNum, ...info };
}

async function main() {
  const { Pool } = await import('pg');
  const migPool = new Pool({ connectionString: MIG_URL, max: 4 });
  const rtPool = new Pool({ connectionString: RUNTIME_URL, max: 6 });

  try {
    const migPre = await verifyRolePreflight(migPool, true, 'mig_owner');
    const rtPre = await verifyRolePreflight(rtPool, true, 'app_runtime');

    if (!migPre.is_owner) {
      throw new Error(`FAIL K02-PREFLIGHT: migration role ${migPre.cu} is NOT owner of execution_idempotency_records!`);
    }
    if (rtPre.is_owner) {
      throw new Error(`FAIL K02-PREFLIGHT: runtime role ${rtPre.cu} MUST NOT be owner/member of table owner!`);
    }
    if (rtPre.cu !== rtPre.su) {
      throw new Error(`FAIL K02-PREFLIGHT: runtime current_user (${rtPre.cu}) !== session_user (${rtPre.su})`);
    }

    // Verify pg_auth_members shows ZERO membership of runtime role in migration owner
    const memCheck = await rtPool.query(
      `SELECT m.roleid::regrole::text AS grp, m.member::regrole::text AS mbr
         FROM pg_auth_members m
        WHERE m.member = (SELECT oid FROM pg_roles WHERE rolname = current_user)
          AND m.roleid = (SELECT relowner FROM pg_class WHERE oid = 'public.execution_idempotency_records'::regclass)`,
    );
    if (memCheck.rows.length !== 0) {
      throw new Error(`FAIL K02: runtime role has membership in migration owner: ${JSON.stringify(memCheck.rows)}`);
    }

    console.log(
      JSON.stringify({
        event: 'H08_PG16_ROLE_PREFLIGHT_OK',
        pg_version_num: rtPre.server_version_num,
        pg_version: rtPre.pg_version,
        database: rtPre.db,
        migration_role: { cu: migPre.cu, su: migPre.su, is_super: migPre.is_super, is_owner: migPre.is_owner },
        runtime_role: { cu: rtPre.cu, su: rtPre.su, is_super: rtPre.is_super, is_owner: rtPre.is_owner, owner_memberships: 0 },
      }),
    );

    // =========================================================================
    // 1) K02 LIVE PG16: Direct + Inherited Group Grants -> Run Migration 076 as NON-SUPERUSER Owner -> Verify Revoked!
    // =========================================================================
    // Grant direct DELETE/TRUNCATE to socgo_direct_probe AND to inherited group role socgo_inherited_grp
    await migPool.query(`
      GRANT SELECT, INSERT, UPDATE, DELETE, TRUNCATE ON public.execution_attempt_history TO socgo_direct_probe, socgo_inherited_grp;
      GRANT SELECT, INSERT, UPDATE, DELETE, TRUNCATE ON public.execution_reconciliation_evidences TO socgo_direct_probe, socgo_inherited_grp;
      GRANT SELECT, INSERT, UPDATE, DELETE, TRUNCATE ON public.execution_incident_audit_logs TO socgo_direct_probe, socgo_inherited_grp;
    `);
    const before076 = (
      await migPool.query(`
        SELECT
          has_table_privilege('socgo_direct_probe', 'public.execution_attempt_history', 'DELETE') AS probe_del_hist,
          has_table_privilege('socgo_direct_probe', 'public.execution_incident_audit_logs', 'DELETE') AS probe_del_aud,
          has_table_privilege('socgo_inherited_grp', 'public.execution_attempt_history', 'TRUNCATE') AS grp_trunc_hist
      `)
    ).rows[0];
    if (!before076.probe_del_hist || !before076.probe_del_aud || !before076.grp_trunc_hist) {
      throw new Error(`FAIL K02-SETUP: expected direct/inherited grants to be true before 076, got ${JSON.stringify(before076)}`);
    }

    // Run migration 076 TWICE as non-superuser owner `socgo_mig_owner`!
    const sql076 = fs.readFileSync(path.join(DB_DIR, '076_step08_7b_commit_and_grants.sql'), 'utf8');
    await migPool.query(sql076);
    await migPool.query(sql076);

    const after076 = (
      await migPool.query(`
        SELECT
          has_table_privilege('socgo_direct_probe', 'public.execution_attempt_history', 'DELETE') AS probe_del_hist,
          has_table_privilege('socgo_direct_probe', 'public.execution_attempt_history', 'TRUNCATE') AS probe_trunc_hist,
          has_table_privilege('socgo_direct_probe', 'public.execution_reconciliation_evidences', 'DELETE') AS probe_del_evid,
          has_table_privilege('socgo_direct_probe', 'public.execution_reconciliation_evidences', 'TRUNCATE') AS probe_trunc_evid,
          has_table_privilege('socgo_direct_probe', 'public.execution_incident_audit_logs', 'DELETE') AS probe_del_aud,
          has_table_privilege('socgo_direct_probe', 'public.execution_incident_audit_logs', 'TRUNCATE') AS probe_trunc_aud,
          has_table_privilege('socgo_inherited_grp', 'public.execution_attempt_history', 'DELETE') AS grp_del_hist,
          has_table_privilege('socgo_inherited_grp', 'public.execution_incident_audit_logs', 'TRUNCATE') AS grp_trunc_aud,
          has_table_privilege('socgo_app_runtime', 'public.execution_attempt_history', 'DELETE') AS rt_del_hist,
          has_table_privilege('socgo_app_runtime', 'public.execution_attempt_history', 'TRUNCATE') AS rt_trunc_hist,
          has_table_privilege('socgo_app_runtime', 'public.execution_reconciliation_evidences', 'DELETE') AS rt_del_evid,
          has_table_privilege('socgo_app_runtime', 'public.execution_incident_audit_logs', 'DELETE') AS rt_del_aud
      `)
    ).rows[0];
    const anyStillTrue = Object.entries(after076).filter(([, v]) => v !== false);
    if (anyStillTrue.length > 0) {
      throw new Error(`FAIL K02-076-REVOKE: expected ALL DELETE/TRUNCATE false after 076, got ${JSON.stringify(after076)}`);
    }

    const rtgCheck = await migPool.query(`
      SELECT grantee, table_name, privilege_type
        FROM information_schema.role_table_grants
       WHERE table_schema = 'public'
         AND table_name IN ('execution_attempt_history', 'execution_reconciliation_evidences', 'execution_incident_audit_logs')
         AND privilege_type IN ('DELETE', 'TRUNCATE')
         AND grantee IN ('socgo_app_runtime', 'socgo_direct_probe', 'socgo_inherited_grp', 'PUBLIC')
    `);
    if (rtgCheck.rows.length !== 0) {
      throw new Error(`FAIL K02-ROLE-TABLE-GRANTS: unexpected DELETE/TRUNCATE grants remained: ${JSON.stringify(rtgCheck.rows)}`);
    }
    console.log('[PASS] H08_K02_076_NON_SUPERUSER_DIRECT_AND_INHERITED_REVOKE:', JSON.stringify(after076));

    // =========================================================================
    // 2) K02 LIVE PG16 AS `socgo_app_runtime`: GUC bypasses, SET ROLE, Kill Switch, Positive Lifecycle!
    // =========================================================================
    process.env.DATABASE_URL = RUNTIME_URL;
    process.env.SOCGO_ENV = 'production';
    process.env.DRY_RUN = 'false';

    const [engine, incident, pgClientMod, cfgMod] = await Promise.all([
      import(pathToFileURL(path.join(DIST_DIR, 'execution', 'idempotencyEngine.js')).href),
      import(pathToFileURL(path.join(DIST_DIR, 'execution', 'incidentService.js')).href),
      import(pathToFileURL(path.join(DIST_DIR, 'db', 'pgClient.js')).href),
      import(pathToFileURL(path.join(DIST_DIR, 'config.js')).href),
    ]);
    const companyId = cfgMod.config.defaultCompanyId;

    // 2a) SET ROLE escalation attempt as socgo_app_runtime -> MUST FAIL
    let setRoleDenied = false;
    try {
      await rtPool.query(`SET ROLE ${migPre.cu}`);
    } catch (err) {
      if (/permission denied/i.test(String(err))) setRoleDenied = true;
    }
    if (!setRoleDenied) throw new Error('FAIL K02: SET ROLE to migration owner was NOT denied!');

    // 2b) GUC bypass attempt on compat guard as socgo_app_runtime -> MUST FAIL
    const gucClient = await rtPool.connect();
    let gucCompatBlocked = false;
    try {
      await gucClient.query('BEGIN');
      await gucClient.query(`SET LOCAL socgo.migration_072_active = 'true'`);
      await gucClient.query(`SET LOCAL socgo.migration_073_active = 'true'`);
      await gucClient.query(`SET LOCAL socgo.migration_074_active = 'true'`);
      await gucClient.query(`SET LOCAL socgo.migration_075_active = 'true'`);
      try {
        await gucClient.query(
          `INSERT INTO public.execution_idempotency_records
            (company_id, idempotency_key, action, channel, sender_account_id, target_id,
             approval_digest, business_run_key, logical_occurrence_key, canonical_occurrence_key,
             schema_compat_version, status, execution_mode, worker_id, attempt_no)
           VALUES ($1,$2,'facebook.publish_page','facebook','p','t','d','rk','rk','canon:v3:guc',3,'executing','real','old',1)`,
          [companyId, `idem_h08_guc_${Date.now()}`],
        );
      } catch (err) {
        if (/EXECUTION_SCHEMA_INCOMPATIBLE_ROLLBACK/.test(String(err))) gucCompatBlocked = true;
      }
      await gucClient.query('ROLLBACK');
    } finally {
      gucClient.release();
    }
    if (!gucCompatBlocked) throw new Error('FAIL K02: runtime GUC compat guard bypass was NOT blocked!');

    // 2c) GUC bypass attempt on rollback_kill_switch as socgo_app_runtime -> MUST FAIL
    await migPool.query(`UPDATE public.execution_schema_guard SET rollback_kill_switch = TRUE WHERE singleton_id = 1`);
    let gucKillBlocked = false;
    const killClient = await rtPool.connect();
    try {
      await killClient.query('BEGIN');
      await killClient.query(`SET LOCAL socgo.migration_074_active = 'true'`);
      await killClient.query(`SET LOCAL socgo.migration_075_active = 'true'`);
      try {
        await killClient.query(
          `INSERT INTO public.execution_idempotency_records
            (company_id, idempotency_key, action, channel, sender_account_id, target_id,
             approval_digest, business_run_key, logical_occurrence_key, canonical_occurrence_key,
             schema_compat_version, status, execution_mode, worker_id, attempt_no)
           VALUES ($1,$2,'facebook.publish_page','facebook','p','t','d','rk2','rk2','canon:v4:facebook:facebook.publish_page:rk2:t',7,'executing','real','rt',1)`,
          [companyId, `idem_h08_kill_${Date.now()}`],
        );
      } catch (err) {
        if (/EXECUTION_ROLLBACK_KILL_SWITCH_ACTIVE/.test(String(err))) gucKillBlocked = true;
      }
      await killClient.query('ROLLBACK');
    } finally {
      killClient.release();
      await migPool.query(`UPDATE public.execution_schema_guard SET rollback_kill_switch = FALSE WHERE singleton_id = 1`);
    }
    if (!gucKillBlocked) throw new Error('FAIL K02: runtime GUC kill-switch bypass was NOT blocked!');

    // 2d) Positive control: FULL compiled runtime lifecycle running strictly as `socgo_app_runtime`!
    const ready = await engine.verifyExecutionSchemaReadiness();
    if (!ready.ok) throw new Error(`FAIL K02-RUNTIME: schema readiness failed as runtime role: ${JSON.stringify(ready)}`);

    const rtSlot = await engine.acquireExecutionSlot({
      companyId,
      action: 'facebook.publish_page',
      channel: 'facebook',
      senderAccountId: `rt-pg16-${Date.now()}`,
      targetId: '103234235617073',
      approvalDigest: 'd-h08-rt',
      businessRunKey: `h08:rt:${Date.now()}`,
      workerId: 'w-h08-rt',
    });
    if (!rtSlot.acquired) throw new Error(`FAIL K02-RUNTIME: acquire failed: ${JSON.stringify(rtSlot)}`);
    const rtRecheck = await engine.recheckLiveQuotaLimits({
      companyId,
      channel: 'facebook',
      senderAccountId: rtSlot.record.sender_account_id,
      executionMode: 'real',
      liveQuota: { accountDailyLimit: 5 },
      idempotencyId: rtSlot.record.id,
      idempotencyKey: rtSlot.record.idempotency_key,
      attemptNo: rtSlot.record.attempt_no,
      executionGeneration: rtSlot.record.execution_generation,
      executionToken: rtSlot.executionToken,
      workerId: 'w-h08-rt',
    });
    if (!rtRecheck.ok) throw new Error(`FAIL K02-RUNTIME: recheck failed: ${JSON.stringify(rtRecheck)}`);
    const rtComp = await engine.completeExecutionSlot({
      companyId,
      idempotencyKey: rtSlot.record.idempotency_key,
      executionToken: rtSlot.executionToken,
      executionGeneration: rtSlot.record.execution_generation,
      workerId: 'w-h08-rt',
      status: 'unknown_result',
      errorCode: 'NET_TIMEOUT',
    });
    if (!rtComp.applied || !rtComp.incidentId) {
      throw new Error(`FAIL K02-RUNTIME: complete failed: ${JSON.stringify(rtComp)}`);
    }
    const rtRec = await incident.reconcileIncident({
      companyId,
      incidentId: rtComp.incidentId,
      actor: { id: 'dir-h08', name: 'H08 Dir', role: 'director', companyId },
      decision: 'confirmed_not_sent',
      note: 'H08 PG16 runtime positive control',
      evidence: {
        evidence_type: 'provider_dashboard_check',
        provider_check_ref: 'h08-pg16-ref-1',
        checked_at: new Date(Date.now() + 2000).toISOString(),
        provider_status: 'not_found',
      },
    });
    if (rtRec.incident.incident_status !== 'reconciled_not_sent') {
      throw new Error(`FAIL K02-RUNTIME: reconcile failed: ${JSON.stringify(rtRec)}`);
    }

    // Verify socgo_app_runtime CANNOT update/delete/truncate any of the 3 append-only tables!
    for (const badSql of [
      `DELETE FROM public.execution_attempt_history WHERE idempotency_id = '${rtSlot.record.id}'`,
      `TRUNCATE TABLE public.execution_attempt_history`,
      `UPDATE public.execution_attempt_history SET sender_account_id = 'tamper' WHERE idempotency_id = '${rtSlot.record.id}'`,
      `UPDATE public.execution_attempt_history SET status = 'succeeded' WHERE idempotency_id = '${rtSlot.record.id}'`,
      `DELETE FROM public.execution_reconciliation_evidences WHERE incident_id = '${rtComp.incidentId}'`,
      `DELETE FROM public.execution_incident_audit_logs WHERE incident_id = '${rtComp.incidentId}'`,
      `UPDATE public.execution_incident_audit_logs SET note = 'tamper' WHERE incident_id = '${rtComp.incidentId}'`,
    ]) {
      let blocked = false;
      try {
        await rtPool.query(badSql);
      } catch {
        blocked = true;
      }
      if (!blocked) throw new Error(`FAIL K02-RUNTIME: forbidden statement succeeded: ${badSql}`);
    }
    console.log('[PASS] H08_K02_RUNTIME_ROLE_ISOLATION_AND_POSITIVE_LIFECYCLE');

    // =========================================================================
    // 3) K01 LIVE PG16: Real 2-Connection Row Lock-Wait (pg_stat_activity) + Lease Expiry Rollback + Post-COMMIT Step 4c Refund!
    // =========================================================================
    const lockSender = `k01-lock-${Date.now()}`;
    const lockSlot = await engine.acquireExecutionSlot({
      companyId,
      action: 'facebook.publish_page',
      channel: 'facebook',
      senderAccountId: lockSender,
      targetId: '103234235617073',
      approvalDigest: 'd-k01-lock',
      businessRunKey: `h08:k01:lock:${Date.now()}`,
      workerId: 'w-k01-lock',
    });
    if (!lockSlot.acquired) throw new Error('FAIL K01-LOCK: acquire failed');

    // Pre-create quota counter row so Connection 1 can hold a REAL PG16 FOR UPDATE row lock on it!
    const dayWinNow = engine.vnDayWindowKey(Date.now());
    await rtPool.query(
      `INSERT INTO public.execution_quota_counters (company_id, scope_type, scope_key, window_key, used_count, used_budget_vnd, execution_mode)
       VALUES ($1, 'account', $2, $3, 0, 0, 'real')
       ON CONFLICT (company_id, scope_type, scope_key, window_key) DO NOTHING`,
      [companyId, `facebook:${lockSender}`, dayWinNow],
    );

    const holder1 = await rtPool.connect();
    let lockObserved = false;
    let recheckPosRes;
    try {
      await holder1.query('BEGIN');
      await holder1.query(
        `SELECT used_count FROM public.execution_quota_counters
          WHERE company_id=$1 AND scope_type='account' AND scope_key=$2 AND window_key=$3 FOR UPDATE`,
        [companyId, `facebook:${lockSender}`, dayWinNow],
      );
      const pRecheck = engine.recheckLiveQuotaLimits({
        companyId,
        channel: 'facebook',
        senderAccountId: lockSender,
        executionMode: 'real',
        liveQuota: { accountDailyLimit: 5 },
        idempotencyId: lockSlot.record.id,
        idempotencyKey: lockSlot.record.idempotency_key,
        attemptNo: lockSlot.record.attempt_no,
        executionGeneration: lockSlot.record.execution_generation,
        executionToken: lockSlot.executionToken,
        workerId: 'w-k01-lock',
      });
      const startPoll = Date.now();
      while (Date.now() - startPoll < 3000) {
        // Query pg_stat_activity as same non-superuser runtime role (PG16 hides other roles' wait_event from non-superusers!)
        const act = await rtPool.query(
          `SELECT pid, wait_event_type, wait_event FROM pg_stat_activity
            WHERE datname = current_database() AND usename = current_user AND wait_event_type = 'Lock'`,
        );
        if (act.rows.length > 0) {
          lockObserved = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 50));
      }
      await holder1.query('COMMIT');
      recheckPosRes = await pRecheck;
    } finally {
      holder1.release();
    }
    const posSnap = await engine.getQuotaCounterSnapshot({
      companyId,
      scopeType: 'account',
      scopeKey: `facebook:${lockSender}`,
      windowKey: dayWinNow,
    });
    if (!lockObserved || !recheckPosRes?.ok || posSnap.used_count !== 1) {
      throw new Error(`FAIL K01-REAL-LOCK-POS: ${JSON.stringify({ lockObserved, recheckPosRes, used: posSnap.used_count })}`);
    }
    console.log('[PASS] H08_K01_REAL_PG16_ROW_LOCK_WAIT_POSITIVE_CONTROL:', { lockObserved, used: posSnap.used_count });

    // 3b) Real PG16 row lock-wait crossing lease_expires_at -> final CAS fails -> ROLLBACK (0 orphan quota!)
    const expSender = `k01-exp-${Date.now()}`;
    const expSlot = await engine.acquireExecutionSlot({
      companyId,
      action: 'facebook.publish_page',
      channel: 'facebook',
      senderAccountId: expSender,
      targetId: '103234235617073',
      approvalDigest: 'd-k01-exp',
      businessRunKey: `h08:k01:exp:${Date.now()}`,
      workerId: 'w-k01-exp',
      leaseTtlMs: 5_000,
    });
    if (!expSlot.acquired) throw new Error('FAIL K01-EXP: acquire failed');
    await rtPool.query(
      `UPDATE public.execution_idempotency_records SET lease_expires_at = clock_timestamp() + INTERVAL '1500 milliseconds' WHERE id=$1`,
      [expSlot.record.id],
    );
    await rtPool.query(
      `INSERT INTO public.execution_quota_counters (company_id, scope_type, scope_key, window_key, used_count, used_budget_vnd, execution_mode)
       VALUES ($1, 'account', $2, $3, 0, 0, 'real')
       ON CONFLICT (company_id, scope_type, scope_key, window_key) DO NOTHING`,
      [companyId, `facebook:${expSender}`, dayWinNow],
    );
    const holder2 = await rtPool.connect();
    let expLockObserved = false;
    let expRecheckRes;
    try {
      await holder2.query('BEGIN');
      await holder2.query(
        `SELECT used_count FROM public.execution_quota_counters
          WHERE company_id=$1 AND scope_type='account' AND scope_key=$2 AND window_key=$3 FOR UPDATE`,
        [companyId, `facebook:${expSender}`, dayWinNow],
      );
      const pExp = engine.recheckLiveQuotaLimits({
        companyId,
        channel: 'facebook',
        senderAccountId: expSender,
        executionMode: 'real',
        liveQuota: { accountDailyLimit: 5 },
        idempotencyId: expSlot.record.id,
        idempotencyKey: expSlot.record.idempotency_key,
        attemptNo: expSlot.record.attempt_no,
        executionGeneration: expSlot.record.execution_generation,
        executionToken: expSlot.executionToken,
        workerId: 'w-k01-exp',
      });
      const pollT0 = Date.now();
      while (Date.now() - pollT0 < 1200) {
        const act = await rtPool.query(
          `SELECT pid, wait_event_type, wait_event FROM pg_stat_activity
            WHERE datname = current_database() AND usename = current_user AND wait_event_type = 'Lock'`,
        );
        if (act.rows.length > 0) {
          expLockObserved = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 50));
      }
      const rem = 1900 - (Date.now() - pollT0);
      if (rem > 0) await new Promise((r) => setTimeout(r, rem));
      await holder2.query('COMMIT');
      expRecheckRes = await pExp;
    } finally {
      holder2.release();
    }
    const expSnap = await engine.getQuotaCounterSnapshot({
      companyId,
      scopeType: 'account',
      scopeKey: `facebook:${expSender}`,
      windowKey: dayWinNow,
    });
    const expResCnt = Number(
      (await rtPool.query(`SELECT COUNT(*)::int AS c FROM public.execution_quota_reservations WHERE idempotency_id=$1`, [expSlot.record.id])).rows[0]?.c || 0,
    );
    if (!expLockObserved || expRecheckRes?.ok || expSnap.used_count !== 0 || expResCnt !== 0) {
      throw new Error(`FAIL K01-EXP-ROLLBACK: ${JSON.stringify({ expLockObserved, expRecheckRes, used: expSnap.used_count, expResCnt })}`);
    }
    console.log('[PASS] H08_K01_REAL_PG16_LOCK_WAIT_EXPIRY_ROLLBACK_ZERO_ORPHAN:', {
      expLockObserved,
      code: expRecheckRes.code,
      used: expSnap.used_count,
      reservations: expResCnt,
    });

    // 3c) Post-COMMIT / Pre-Transport VN midnight rollover (CLOCK_INJECTED_TEST on live PG16 TCP):
    //     Step 4c verifyActiveExecutionLease catches rollover, aborts pre-send & refunds Day-1 reservation to 0!
    process.env.NODE_ENV = 'test';
    const preMidMs = new Date('2026-12-25T16:59:59.000Z').getTime();
    const postMidMs = new Date('2026-12-25T17:00:01.000Z').getTime();
    const preMidWin = engine.vnDayWindowKey(preMidMs);
    const pcSender = `k01-pc-${Date.now()}`;
    const pcSlot = await engine.acquireExecutionSlot({
      companyId,
      action: 'facebook.publish_page',
      channel: 'facebook',
      senderAccountId: pcSender,
      targetId: '103234235617073',
      approvalDigest: 'd-k01-pc',
      businessRunKey: `h08:k01:pc:${Date.now()}`,
      workerId: 'w-k01-pc',
      leaseTtlMs: 60_000,
      quota: { nowMs: preMidMs },
    });
    if (!pcSlot.acquired) throw new Error('FAIL K01-PC: acquire failed');
    const pcCommit = await engine.recheckLiveQuotaLimits({
      companyId,
      channel: 'facebook',
      senderAccountId: pcSender,
      executionMode: 'real',
      liveQuota: { accountDailyLimit: 2, nowMs: preMidMs },
      idempotencyId: pcSlot.record.id,
      idempotencyKey: pcSlot.record.idempotency_key,
      attemptNo: pcSlot.record.attempt_no,
      executionGeneration: pcSlot.record.execution_generation,
      executionToken: pcSlot.executionToken,
      workerId: 'w-k01-pc',
      nowMs: preMidMs,
    });
    if (!pcCommit.ok) throw new Error(`FAIL K01-PC: expected commit on Day 1, got ${JSON.stringify(pcCommit)}`);
    const step4c = await engine.verifyActiveExecutionLease({
      companyId,
      idempotencyKey: pcSlot.record.idempotency_key,
      executionToken: pcSlot.executionToken,
      executionGeneration: pcSlot.record.execution_generation,
      workerId: 'w-k01-pc',
      executionMode: 'real',
      nowMs: postMidMs,
    });
    if (step4c.ok || step4c.reason_code !== 'QUOTA_WINDOW_ROLLED_OVER') {
      throw new Error(`FAIL K01-PC: expected Step 4c QUOTA_WINDOW_ROLLED_OVER, got ${JSON.stringify(step4c)}`);
    }
    const pcRefund = await engine.completeExecutionSlot({
      companyId,
      idempotencyKey: pcSlot.record.idempotency_key,
      executionToken: pcSlot.executionToken,
      executionGeneration: pcSlot.record.execution_generation,
      workerId: 'w-k01-pc',
      status: 'failed_no_side_effect',
      errorCode: 'QUOTA_WINDOW_ROLLED_OVER',
      nowMs: preMidMs,
    });
    const pcSnapAfter = await engine.getQuotaCounterSnapshot({
      companyId,
      scopeType: 'account',
      scopeKey: `facebook:${pcSender}`,
      windowKey: preMidWin,
    });
    if (!pcRefund.applied || pcSnapAfter.used_count !== 0) {
      throw new Error(`FAIL K01-PC-REFUND: expected refunded used_count=0, got ${JSON.stringify({ pcRefund, used: pcSnapAfter.used_count })}`);
    }
    console.log('[PASS] H08_K01_POST_COMMIT_STEP4C_ROLLOVER_AND_REFUND_CLOCK_INJECTED:', {
      clock_mode: 'CLOCK_INJECTED_TEST_ON_LIVE_PG16_TCP',
      step4c_code: step4c.reason_code,
      refunded_used_count: pcSnapAfter.used_count,
    });

    console.log(JSON.stringify({ event: 'ALL_H08_PG16_ROLE_AND_K01_K02_PASSED', ok: true }));
    await pgClientMod.getPool().end().catch(() => undefined);
  } finally {
    await migPool.end().catch(() => undefined);
    await rtPool.end().catch(() => undefined);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
