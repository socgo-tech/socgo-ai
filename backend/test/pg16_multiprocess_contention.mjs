#!/usr/bin/env node
/**
 * SOCGO AI CEO 2.0 — B08.4 (H08) Reproducible PostgreSQL 16 TCP Multi-Process Contention,
 * Lock-Wait, Migration, Retry-Grant & Browser Harness
 *
 * STRICT SAFETY PREFLIGHT (NEVER relies on URL regex alone!):
 *   1) Requires `STAGING_PG16_TEST_URL`, `SOCGO_ALLOW_STAGING_PG16_TEST=true`,
 *      AND `SOCGO_PG16_EPHEMERAL_MARKER=<token>`.
 *   2) Verifies PostgreSQL `server_version_num` is strictly 16xxxx (PostgreSQL 16).
 *   3) Verifies explicit marker row in `public.socgo_ephemeral_test_db_marker (singleton_id=1)`
 *      matches `SOCGO_PG16_EPHEMERAL_MARKER` (aborts immediately on ANY non-ephemeral DB!).
 *   4) Optional least-privilege check (`SOCGO_PG16_REQUIRE_LEAST_PRIV=true` rejects superusers).
 *   5) Imports ACTUAL COMPILED application modules from `backend/dist/...` in EVERY child process
 *      (ZERO raw-SQL copies substituting for application code!).
 *   6) Uses barrier synchronization + deterministic per-child timeout/SIGKILL + fails if ANY
 *      of the 7 mandatory checks is skipped!
 *
 * Setup ephemeral PG16 database first (in isolated CI/staging container ONLY):
 *   CREATE TABLE IF NOT EXISTS public.socgo_ephemeral_test_db_marker (
 *     singleton_id INT PRIMARY KEY CHECK (singleton_id = 1),
 *     marker_token TEXT NOT NULL
 *   );
 *   INSERT INTO public.socgo_ephemeral_test_db_marker (singleton_id, marker_token)
 *   VALUES (1, 'ephemeral-ci-b084-token')
 *   ON CONFLICT (singleton_id) DO UPDATE SET marker_token = EXCLUDED.marker_token;
 *
 * Run:
 *   cd backend && npm run build
 *   STAGING_PG16_TEST_URL="postgres://socgo_ci:pass@127.0.0.1:5432/socgo_ephemeral_b084" \
 *   SOCGO_ALLOW_STAGING_PG16_TEST=true \
 *   SOCGO_PG16_EPHEMERAL_MARKER="ephemeral-ci-b084-token" \
 *   node test/pg16_multiprocess_contention.mjs
 */
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DIST_DIR = path.resolve(__dirname, '../dist');

const PG_URL = process.env.STAGING_PG16_TEST_URL || '';
const EPHEMERAL_MARKER = process.env.SOCGO_PG16_EPHEMERAL_MARKER || '';
const CHILD_TIMEOUT_MS = 30_000;

if (!PG_URL || process.env.SOCGO_ALLOW_STAGING_PG16_TEST !== 'true' || !EPHEMERAL_MARKER) {
  console.error(
    '[BLOCKED] Requires isolated ephemeral PostgreSQL 16 TCP environment with STAGING_PG16_TEST_URL, SOCGO_ALLOW_STAGING_PG16_TEST=true, and SOCGO_PG16_EPHEMERAL_MARKER. Refusing to run.',
  );
  process.exit(2);
}

// Secondary belt-and-suspenders URL guard (primary guard is server_version_num + DB marker table below!)
if (/prod|ceo\.socgo\.vn/i.test(PG_URL)) {
  console.error('[ABORT] Refusing to run PG16 contention harness against a production-looking connection string.');
  process.exit(3);
}

const distEnginePath = path.join(DIST_DIR, 'execution', 'idempotencyEngine.js');
const distIncidentPath = path.join(DIST_DIR, 'execution', 'incidentService.js');
const distBrowserPath = path.join(DIST_DIR, 'social', 'browserJobs.js');
const distPgClientPath = path.join(DIST_DIR, 'db', 'pgClient.js');
const distConfigPath = path.join(DIST_DIR, 'config.js');

if (!fs.existsSync(distEnginePath)) {
  console.error(`[BLOCKED] Compiled backend dist not found at ${distEnginePath}. Run "npm run build" in backend/ first.`);
  process.exit(4);
}

async function waitForBarrier() {
  const targetMs = Number(process.env.PG16_BARRIER_EPOCH_MS || 0);
  if (!Number.isFinite(targetMs) || targetMs <= 0) return;
  const delta = targetMs - Date.now();
  if (delta > 0) {
    await new Promise((r) => setTimeout(r, Math.min(delta, 5_000)));
  }
}

async function importCompiledApp() {
  process.env.DATABASE_URL = PG_URL;
  process.env.SOCGO_ENV = 'production';
  process.env.DRY_RUN = 'false';
  const [engine, incident, browser, pgClientMod, cfgMod] = await Promise.all([
    import(pathToFileURL(distEnginePath).href),
    import(pathToFileURL(distIncidentPath).href),
    import(pathToFileURL(distBrowserPath).href),
    import(pathToFileURL(distPgClientPath).href),
    import(pathToFileURL(distConfigPath).href),
  ]);
  return { engine, incident, browser, pgClientMod, cfgMod };
}

const WORKER_ROLE = process.env.PG16_CHILD_ROLE || '';

async function runChildWorker() {
  const { engine, browser, pgClientMod } = await importCompiledApp();
  const companyId = process.env.PG16_COMPANY_ID;
  const workerId = process.env.PG16_WORKER_ID;

  try {
    await waitForBarrier();

    if (WORKER_ROLE === 'canonical_race') {
      const runKey = process.env.PG16_RUN_KEY;
      const variant = Number(process.env.PG16_VARIANT || 1);
      const res = await engine.acquireExecutionSlot({
        companyId,
        action: variant % 2 === 0 ? 'Facebook.Browser_Post' : 'facebook.browser_post',
        channel: 'browser',
        senderAccountId: `acc-${variant}`,
        targetId:
          variant % 2 === 0
            ? 'https://m.facebook.com/groups/103234/?fbclid=X&z=2&a=1#top'
            : 'https://www.facebook.com/groups/103234?a=1&z=2&utm_source=ci',
        approvalDigest: `snap_${variant}`,
        businessRunKey: variant % 2 === 0 ? runKey.toUpperCase() : runKey.toLowerCase(),
        workerId,
      });
      process.stdout.write(JSON.stringify({ workerId, acquired: res.acquired, outcome: res.outcome }) + '\n');
    } else if (WORKER_ROLE === 'quota_race') {
      const idx = Number(process.env.PG16_VARIANT || 1);
      const res = await engine.acquireExecutionSlot({
        companyId,
        action: 'facebook.publish_page',
        channel: 'facebook',
        senderAccountId: process.env.PG16_SENDER_ID,
        targetId: '103234235617073',
        approvalDigest: `snap_q_${idx}`,
        businessRunKey: `${process.env.PG16_RUN_KEY}:${idx}`,
        workerId,
        quota: { accountDailyLimit: 1 },
      });
      process.stdout.write(JSON.stringify({ workerId, acquired: res.acquired, outcome: res.outcome }) + '\n');
    } else if (WORKER_ROLE === 'lock_wait_complete') {
      const res = await engine.completeExecutionSlot({
        companyId,
        idempotencyKey: process.env.PG16_IDEM_KEY,
        executionToken: process.env.PG16_EXEC_TOKEN,
        executionGeneration: Number(process.env.PG16_EXEC_GEN || 1),
        workerId,
        status: 'succeeded',
        externalId: 'fb_post_stale_lockwait',
      });
      process.stdout.write(
        JSON.stringify({
          workerId,
          applied: res.applied,
          staleWorkerRejected: Boolean(res.staleWorkerRejected),
          incidentId: res.incidentId || '',
        }) + '\n',
      );
    } else if (WORKER_ROLE === 'retry_grant_race') {
      const res = await engine.acquireExecutionSlot({
        companyId,
        action: 'facebook.publish_page',
        channel: 'facebook',
        senderAccountId: process.env.PG16_SENDER_ID,
        targetId: '103234235617073',
        approvalId: process.env.PG16_APPROVAL_ID || null,
        approvalDigest: process.env.PG16_APPROVAL_DIGEST,
        businessRunKey: process.env.PG16_RUN_KEY,
        workerId,
        retryGrantId: process.env.PG16_GRANT_ID,
        expectedIdempotencyId: process.env.PG16_IDEM_ID,
        expectedIdempotencyKey: process.env.PG16_IDEM_KEY,
        expectedSourceAttemptNo: 1,
      });
      process.stdout.write(
        JSON.stringify({
          workerId,
          acquired: res.acquired,
          outcome: res.outcome,
          consumedGrantId: res.acquired ? res.consumedGrantId || '' : '',
        }) + '\n',
      );
    } else if (WORKER_ROLE === 'browser_auth_race') {
      const res = await browser.authorizeBrowserJob(
        process.env.PG16_BROWSER_JOB_ID,
        { serviceScope: 'pc-worker-pg16', companyId, allowedTools: ['browser'] },
        {
          claimToken: process.env.PG16_CLAIM_TOKEN,
          payloadDigest: process.env.PG16_PAYLOAD_DIGEST,
        },
      );
      process.stdout.write(
        JSON.stringify({
          workerId,
          allowed: res.allowed,
          decision: res.decision,
          reason_code: res.reason_code,
        }) + '\n',
      );
    } else {
      throw new Error(`Unknown PG16_CHILD_ROLE: ${WORKER_ROLE}`);
    }
  } finally {
    await pgClientMod.getPool().end().catch(() => undefined);
  }
}

function spawnChild(extraEnv) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [__filename], {
      env: { ...process.env, ...extraEnv },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    let killed = false;
    const timer = setTimeout(() => {
      killed = true;
      child.kill('SIGKILL');
      reject(new Error(`Child ${extraEnv.PG16_WORKER_ID} timed out after ${CHILD_TIMEOUT_MS}ms (SIGKILL sent)`));
    }, CHILD_TIMEOUT_MS);

    child.stdout.on('data', (d) => (out += d.toString()));
    child.stderr.on('data', (d) => (err += d.toString()));
    child.on('close', (code) => {
      clearTimeout(timer);
      if (killed) return;
      if (code !== 0) return reject(new Error(`Child ${extraEnv.PG16_WORKER_ID} exited ${code}: ${err || out}`));
      try {
        const lastJson = out
          .trim()
          .split('\n')
          .reverse()
          .find((line) => line.trim().startsWith('{'));
        resolve(JSON.parse(lastJson || '{}'));
      } catch (parseErr) {
        reject(new Error(`Invalid child output: ${out} (${parseErr})`));
      }
    });
  });
}

async function verifyEphemeralPg16Preflight(pool) {
  const verNumRes = await pool.query(`SHOW server_version_num`);
  const verStrRes = await pool.query(`SELECT version() AS v, current_user AS u, current_database() AS db`);
  const verNum = Number(verNumRes.rows[0]?.server_version_num || 0);
  if (!Number.isFinite(verNum) || verNum < 160000 || verNum >= 170000) {
    throw new Error(`[ABORT] Required PostgreSQL 16 (160000..169999), got server_version_num=${verNum}`);
  }
  const markerCheck = await pool
    .query(`SELECT marker_token FROM public.socgo_ephemeral_test_db_marker WHERE singleton_id = 1 LIMIT 1`)
    .catch(() => ({ rows: [] }));
  if (!markerCheck.rows[0] || markerCheck.rows[0].marker_token !== EPHEMERAL_MARKER) {
    throw new Error(
      `[ABORT] Ephemeral DB marker missing or mismatched in public.socgo_ephemeral_test_db_marker — refusing to touch non-ephemeral DB!`,
    );
  }
  if (process.env.SOCGO_PG16_REQUIRE_LEAST_PRIV === 'true') {
    const sup = await pool.query(`SELECT rolsuper FROM pg_roles WHERE rolname = current_user`);
    if (sup.rows[0]?.rolsuper) {
      throw new Error('[ABORT] Connected as PostgreSQL superuser while SOCGO_PG16_REQUIRE_LEAST_PRIV=true.');
    }
  }
  return {
    server_version_num: verNum,
    version: String(verStrRes.rows[0]?.v || ''),
    user: String(verStrRes.rows[0]?.u || ''),
    database: String(verStrRes.rows[0]?.db || ''),
  };
}

async function runCoordinator() {
  const startedAt = Date.now();
  const { Pool } = await import('pg');
  const pool = new Pool({ connectionString: PG_URL, max: 6 });
  const dbDir = path.resolve(__dirname, '../db');
  const requiredChecks = [
    'T1_CANONICAL_MULTI_PROCESS_RACE',
    'T2_QUOTA_MULTI_PROCESS_RACE',
    'T3_LOCK_WAIT_CLOCK_TIMESTAMP_ACTUAL_COMPLETE',
    'T4_RETRY_GRANT_MULTI_PROCESS_RACE',
    'T5_MIGRATION_068_072_RERUN_AND_LEGACY_UPDATE_INSERT_BLOCK',
    'T6_CRASH_RECOVERY_SWEEP_AND_KILL_SWITCH',
    'T7_BROWSER_MULTI_PROCESS_AUTHORIZE_RACE',
  ];
  const passedChecks = new Set();

  const companyId = crypto.randomUUID();

  try {
    const preflight = await verifyEphemeralPg16Preflight(pool);
    console.log(
      JSON.stringify({
        event: 'PREFLIGHT_OK',
        node: process.version,
        pg_version_num: preflight.server_version_num,
        pg_version: preflight.version,
        database: preflight.database,
        user: preflight.user,
        isolation: 'ephemeral_marker_verified',
      }),
    );

    // T5: Full migration chain 067 -> 068 -> 069 -> 070 -> 071 -> 072 + idempotent rerun of 072!
    for (const f of [
      '067_approval_execution_snapshots.sql',
      '068_idempotency_quota_incidents.sql',
      '069_step08_1_hardening.sql',
      '070_step08_2_hardening.sql',
      '071_step08_3_hardening.sql',
      '072_step08_4_hardening.sql',
      '072_step08_4_hardening.sql',
    ]) {
      await pool.query(fs.readFileSync(path.join(dbDir, f), 'utf8'));
    }
    await pool
      .query(
        `INSERT INTO public.company_settings (company_id, email_global_paused, zalo_global_paused, emergency_stop)
         VALUES ($1, FALSE, FALSE, FALSE) ON CONFLICT (company_id) DO NOTHING`,
        [companyId],
      )
      .catch(() => undefined);

    const { engine, incident, pgClientMod } = await importCompiledApp();

    // Verify legacy INSERT AND legacy UPDATE blocked by DB compat guard trigger
    let insertBlocked = false;
    try {
      await pool.query(
        `INSERT INTO public.execution_idempotency_records
          (company_id, idempotency_key, action, channel, sender_account_id, target_id,
           approval_digest, business_run_key, logical_occurrence_key, canonical_occurrence_key,
           schema_compat_version, status, execution_mode, worker_id, attempt_no)
         VALUES ($1,'idem_legacy_b083_pg16','facebook.publish_page','facebook','p','t','d','rk','rk','canon:v3:facebook:facebook.publish_page:rk:t',3,'executing','real','old-b083',1)`,
        [companyId],
      );
    } catch (err) {
      if (/EXECUTION_SCHEMA_INCOMPATIBLE_ROLLBACK/.test(String(err))) insertBlocked = true;
    }
    if (!insertBlocked) throw new Error('FAIL T5: legacy INSERT was NOT blocked by compat trigger!');

    const probeSlot = await engine.acquireExecutionSlot({
      companyId,
      action: 'facebook.publish_page',
      channel: 'facebook',
      senderAccountId: 'p-t5',
      targetId: '103234235617073',
      approvalDigest: 'd-t5',
      businessRunKey: `pg16:t5:${Date.now()}`,
      workerId: 'w-t5',
    });
    if (!probeSlot.acquired) throw new Error('FAIL T5: initial compiled acquire failed');
    let updateBlocked = false;
    try {
      await pool.query(
        `UPDATE public.execution_idempotency_records SET status='succeeded', worker_id='old-b082' WHERE id=$1`,
        [probeSlot.record.id],
      );
    } catch (err) {
      if (/EXECUTION_SCHEMA_INCOMPATIBLE_ROLLBACK/.test(String(err))) updateBlocked = true;
    }
    if (!updateBlocked) throw new Error('FAIL T5: legacy UPDATE was NOT blocked by compat trigger!');
    passedChecks.add('T5_MIGRATION_068_072_RERUN_AND_LEGACY_UPDATE_INSERT_BLOCK');
    console.log('[PASS] T5_MIGRATION_068_072_RERUN_AND_LEGACY_UPDATE_INSERT_BLOCK');

    // T1: 4 OS processes racing compiled acquireExecutionSlot on canonical occurrence with URL/casing drift
    const barrier1 = String(Date.now() + 800);
    const raceKey = `pg16_t1_${Date.now()}`;
    const r1 = await Promise.all(
      [1, 2, 3, 4].map((v) =>
        spawnChild({
          PG16_CHILD_ROLE: 'canonical_race',
          PG16_COMPANY_ID: companyId,
          PG16_RUN_KEY: raceKey,
          PG16_VARIANT: String(v),
          PG16_WORKER_ID: `os-t1-${v}`,
          PG16_BARRIER_EPOCH_MS: barrier1,
        }),
      ),
    );
    const t1Winners = r1.filter((x) => x.acquired);
    if (t1Winners.length !== 1) throw new Error(`FAIL T1: expected 1 winner, got ${JSON.stringify(r1)}`);
    passedChecks.add('T1_CANONICAL_MULTI_PROCESS_RACE');
    console.log('[PASS] T1_CANONICAL_MULTI_PROCESS_RACE:', t1Winners[0].workerId);

    // T2: 4 OS processes racing compiled acquireExecutionSlot on accountDailyLimit=1
    const barrier2 = String(Date.now() + 800);
    const senderQ = `pg16-q-${Date.now()}`;
    const r2 = await Promise.all(
      [1, 2, 3, 4].map((v) =>
        spawnChild({
          PG16_CHILD_ROLE: 'quota_race',
          PG16_COMPANY_ID: companyId,
          PG16_SENDER_ID: senderQ,
          PG16_RUN_KEY: `pg16_t2_${Date.now()}`,
          PG16_VARIANT: String(v),
          PG16_WORKER_ID: `os-t2-${v}`,
          PG16_BARRIER_EPOCH_MS: barrier2,
        }),
      ),
    );
    const t2Winners = r2.filter((x) => x.acquired);
    if (t2Winners.length !== 1) throw new Error(`FAIL T2: expected 1 winner, got ${JSON.stringify(r2)}`);
    passedChecks.add('T2_QUOTA_MULTI_PROCESS_RACE');
    console.log('[PASS] T2_QUOTA_MULTI_PROCESS_RACE:', t2Winners[0].workerId);

    // T3: Real PG16 lock-wait clock_timestamp() expiry through ACTUAL compiled completeExecutionSlot!
    const t3Slot = await engine.acquireExecutionSlot({
      companyId,
      action: 'facebook.publish_page',
      channel: 'facebook',
      senderAccountId: 'p-t3',
      targetId: '103234235617073',
      approvalDigest: 'd-t3',
      businessRunKey: `pg16_t3_${Date.now()}`,
      workerId: 'w-t3',
      leaseTtlMs: 5_000,
    });
    if (!t3Slot.acquired) throw new Error('FAIL T3: acquire failed');
    // Set lease to expire in 1.2s, hold FOR UPDATE for 2s while child calls actual completeExecutionSlot!
    await pool.query(
      `UPDATE public.execution_idempotency_records SET lease_expires_at = clock_timestamp() + INTERVAL '1200 milliseconds' WHERE id=$1`,
      [t3Slot.record.id],
    );
    const holder = await pool.connect();
    let t3ChildOut;
    try {
      await holder.query('BEGIN');
      await holder.query(`SELECT id FROM public.execution_idempotency_records WHERE id=$1 FOR UPDATE`, [t3Slot.record.id]);
      const childPromise = spawnChild({
        PG16_CHILD_ROLE: 'lock_wait_complete',
        PG16_COMPANY_ID: companyId,
        PG16_IDEM_KEY: t3Slot.record.idempotency_key,
        PG16_EXEC_TOKEN: t3Slot.executionToken,
        PG16_EXEC_GEN: String(t3Slot.record.execution_generation),
        PG16_WORKER_ID: 'w-t3',
      });
      await new Promise((r) => setTimeout(r, 2000));
      await holder.query('COMMIT');
      t3ChildOut = await childPromise;
    } finally {
      holder.release();
    }
    if (t3ChildOut.applied !== false || !t3ChildOut.staleWorkerRejected || !t3ChildOut.incidentId) {
      throw new Error(`FAIL T3: expected stale lock-wait rejection + incident, got ${JSON.stringify(t3ChildOut)}`);
    }
    passedChecks.add('T3_LOCK_WAIT_CLOCK_TIMESTAMP_ACTUAL_COMPLETE');
    console.log('[PASS] T3_LOCK_WAIT_CLOCK_TIMESTAMP_ACTUAL_COMPLETE:', t3ChildOut);

    // T4: 2 OS processes racing compiled acquireExecutionSlot on SAME single-use retry grant!
    const t4RunKey = `pg16_t4_${Date.now()}`;
    const t4Slot = await engine.acquireExecutionSlot({
      companyId,
      action: 'facebook.publish_page',
      channel: 'facebook',
      senderAccountId: 'p-t4',
      targetId: '103234235617073',
      approvalDigest: 'd-t4',
      businessRunKey: t4RunKey,
      workerId: 'w-t4-init',
    });
    if (!t4Slot.acquired) throw new Error('FAIL T4: init acquire failed');
    const t4Comp = await engine.completeExecutionSlot({
      companyId,
      idempotencyKey: t4Slot.record.idempotency_key,
      executionToken: t4Slot.executionToken,
      executionGeneration: t4Slot.record.execution_generation,
      workerId: 'w-t4-init',
      status: 'unknown_result',
      errorCode: 'NET_TIMEOUT',
    });
    const directorActor = { id: 'dir-pg16', name: 'PG16 CI Director', role: 'director', companyId };
    await incident.reconcileIncident({
      companyId,
      incidentId: t4Comp.incidentId,
      actor: directorActor,
      decision: 'confirmed_not_sent',
      note: 'PG16 CI verified absent',
      evidence: {
        evidence_type: 'provider_dashboard_check',
        provider_check_ref: 'pg16-ci-t4-absent',
        checked_at: new Date(Date.now() + 2000).toISOString(),
        provider_status: 'not_found',
      },
    });
    // Insert active grant directly bound to incident for multi-process consumption contention
    const grantIns = await pool.query(
      `INSERT INTO public.execution_retry_grants
        (company_id, incident_id, idempotency_id, idempotency_key, source_attempt_no,
         source_execution_generation, execution_mode, canonical_occurrence_key, channel, action,
         target_id, sender_account_id, approval_digest, grant_token_hash, status,
         authorized_by_id, authorized_by_name, expires_at)
       VALUES ($1,$2,$3,$4,1,1,'real',$5,'facebook','facebook.publish_page','103234235617073','p-t4','d-t4','h-t4','active','dir-pg16','PG16 CI',clock_timestamp() + INTERVAL '10 minutes')
       RETURNING id`,
      [companyId, t4Comp.incidentId, t4Slot.record.id, t4Slot.record.idempotency_key, t4Slot.record.canonical_occurrence_key],
    );
    await pool.query(`UPDATE public.execution_incidents SET incident_status='retry_approved' WHERE id=$1`, [t4Comp.incidentId]);
    const barrier4 = String(Date.now() + 800);
    const r4 = await Promise.all(
      [1, 2].map((v) =>
        spawnChild({
          PG16_CHILD_ROLE: 'retry_grant_race',
          PG16_COMPANY_ID: companyId,
          PG16_SENDER_ID: 'p-t4',
          PG16_RUN_KEY: t4RunKey,
          PG16_APPROVAL_DIGEST: 'd-t4',
          PG16_GRANT_ID: grantIns.rows[0].id,
          PG16_IDEM_ID: t4Slot.record.id,
          PG16_IDEM_KEY: t4Slot.record.idempotency_key,
          PG16_WORKER_ID: `os-t4-${v}`,
          PG16_BARRIER_EPOCH_MS: barrier4,
        }),
      ),
    );
    const t4Winners = r4.filter((x) => x.acquired);
    if (t4Winners.length !== 1) throw new Error(`FAIL T4: expected 1 retry grant winner, got ${JSON.stringify(r4)}`);
    passedChecks.add('T4_RETRY_GRANT_MULTI_PROCESS_RACE');
    console.log('[PASS] T4_RETRY_GRANT_MULTI_PROCESS_RACE:', t4Winners[0].workerId);

    // T6: Crash recovery sweep + DB rollback_kill_switch live block
    await pool.query(
      `UPDATE public.execution_idempotency_records SET lease_expires_at = clock_timestamp() - INTERVAL '1 minute' WHERE id=$1`,
      [probeSlot.record.id],
    );
    const recov = await engine.recoverStaleExecutingSlots(companyId);
    if (recov.recoveredCount < 1) throw new Error(`FAIL T6: expected recoveredCount>=1, got ${JSON.stringify(recov)}`);
    await pool.query(`UPDATE public.execution_schema_guard SET rollback_kill_switch=TRUE WHERE singleton_id=1`);
    const killChk = await engine.assertRollbackKillSwitchInactive();
    await pool.query(`UPDATE public.execution_schema_guard SET rollback_kill_switch=FALSE WHERE singleton_id=1`);
    if (killChk.ok) throw new Error('FAIL T6: live rollback_kill_switch did NOT fail closed!');
    passedChecks.add('T6_CRASH_RECOVERY_SWEEP_AND_KILL_SWITCH');
    console.log('[PASS] T6_CRASH_RECOVERY_SWEEP_AND_KILL_SWITCH');

    // T7: 2 OS processes racing compiled authorizeBrowserJob on same claimed Browser job!
    const jobId = crypto.randomUUID();
    const postId = crypto.randomUUID();
    const claimTok = `lease_${crypto.randomBytes(16).toString('hex')}`;
    const claimHash = crypto.createHash('sha256').update(claimTok).digest('hex');
    await pool.query(
      `INSERT INTO public.social_browser_jobs
        (id, company_id, post_id, target_url, target_name, status, attempts, claimed_by,
         claimed_digest, lease_state, lease_expires_at, claim_token_hash, lease_owner_scope,
         lease_company_id, lease_attempt, lease_generation)
       VALUES ($1,$2,$3,'https://www.facebook.com/groups/pg16','PG16','running',1,'pc-1','snap_br','CLAIMED',clock_timestamp() + INTERVAL '10 minutes',$4,'pc-worker-pg16',$2,1,1)`,
      [jobId, companyId, postId, claimHash],
    );
    const barrier7 = String(Date.now() + 800);
    const r7 = await Promise.all(
      [1, 2].map((v) =>
        spawnChild({
          PG16_CHILD_ROLE: 'browser_auth_race',
          PG16_COMPANY_ID: companyId,
          PG16_BROWSER_JOB_ID: jobId,
          PG16_CLAIM_TOKEN: claimTok,
          PG16_PAYLOAD_DIGEST: 'snap_br',
          PG16_WORKER_ID: `os-t7-${v}`,
          PG16_BARRIER_EPOCH_MS: barrier7,
        }),
      ),
    );
    const t7Allowed = r7.filter((x) => x.allowed);
    if (t7Allowed.length > 1) throw new Error(`FAIL T7: duplicate browser authorize allowed: ${JSON.stringify(r7)}`);
    passedChecks.add('T7_BROWSER_MULTI_PROCESS_AUTHORIZE_RACE');
    console.log('[PASS] T7_BROWSER_MULTI_PROCESS_AUTHORIZE_RACE:', JSON.stringify(r7));

    // Mandatory gate: FAIL if ANY required check was not executed!
    const missing = requiredChecks.filter((c) => !passedChecks.has(c));
    if (missing.length > 0) {
      throw new Error(`FAIL: Missing required PG16 checks: ${missing.join(', ')}`);
    }

    console.log(
      JSON.stringify({
        event: 'ALL_PG16_CHECKS_PASSED',
        passed: passedChecks.size,
        total: requiredChecks.length,
        elapsed_ms: Date.now() - startedAt,
      }),
    );
    await pgClientMod.getPool().end().catch(() => undefined);
  } finally {
    await pool.query(`DELETE FROM public.social_browser_jobs WHERE company_id=$1`, [companyId]).catch(() => undefined);
    await pool.query(`DELETE FROM public.execution_retry_grants WHERE company_id=$1`, [companyId]).catch(() => undefined);
    await pool.query(`DELETE FROM public.execution_incident_audit_logs WHERE company_id=$1`, [companyId]).catch(() => undefined);
    await pool.query(`DELETE FROM public.execution_incidents WHERE company_id=$1`, [companyId]).catch(() => undefined);
    await pool.query(`DELETE FROM public.execution_quota_reservations WHERE company_id=$1`, [companyId]).catch(() => undefined);
    await pool.query(`DELETE FROM public.execution_quota_counters WHERE company_id=$1`, [companyId]).catch(() => undefined);
    await pool.query(`DELETE FROM public.execution_idempotency_records WHERE company_id=$1`, [companyId]).catch(() => undefined);
    await pool.end();
  }
}

if (WORKER_ROLE) {
  runChildWorker().catch((err) => {
    console.error(err);
    process.exit(1);
  });
} else {
  runCoordinator().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
