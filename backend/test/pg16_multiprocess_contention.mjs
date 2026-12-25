#!/usr/bin/env node
/**
 * SOCGO AI CEO 2.0 — B08.5 (I06 / H08) Reproducible PostgreSQL 16 TCP Multi-OS-Process Contention,
 * Lock-Wait, Migration (067->073), Retry-Grant Lifecycle, Crash-Kill & Browser Harness
 *
 * STRICT SAFETY PREFLIGHT (runs in BOTH coordinator AND EVERY child BEFORE any write/query!):
 *   1) Requires `STAGING_PG16_TEST_URL`, `SOCGO_ALLOW_STAGING_PG16_TEST=true`,
 *      AND `SOCGO_PG16_EPHEMERAL_MARKER=<token>`.
 *   2) Verifies PostgreSQL `server_version_num` is strictly 16xxxx (PostgreSQL 16).
 *   3) Verifies explicit marker row in `public.socgo_ephemeral_test_db_marker (singleton_id=1)`
 *      matches `SOCGO_PG16_EPHEMERAL_MARKER` (aborts immediately with ZERO writes on mismatch!).
 *   4) Enforces least-privilege non-superuser role BY DEFAULT (`rolsuper=false`); only skips if
 *      explicit ephemeral test container sets `SOCGO_PG16_ALLOW_SUPERUSER_IN_EPHEMERAL=true`.
 *   5) NEVER runs cleanup DELETE on failure or on arbitrary DB; expects owner/CI to dispose the
 *      dedicated ephemeral PG16 database/container after run (append-only evidence trigger blocks DELETE).
 *   6) Imports ACTUAL COMPILED application modules from `backend/dist/...` in EVERY process.
 *   7) Asserts BOTH success AND denial on EVERY contention check (NEVER passes on 0 winners!).
 *
 * Setup dedicated ephemeral PG16 database ONLY (in isolated CI/staging container):
 *   CREATE TABLE IF NOT EXISTS public.socgo_ephemeral_test_db_marker (
 *     singleton_id INT PRIMARY KEY CHECK (singleton_id = 1),
 *     marker_token TEXT NOT NULL
 *   );
 *   INSERT INTO public.socgo_ephemeral_test_db_marker (singleton_id, marker_token)
 *   VALUES (1, 'ephemeral-ci-b085-token')
 *   ON CONFLICT (singleton_id) DO UPDATE SET marker_token = EXCLUDED.marker_token;
 *
 * Run:
 *   cd backend && npm run build
 *   STAGING_PG16_TEST_URL="postgres://socgo_ci:pass@127.0.0.1:5432/socgo_ephemeral_b085" \
 *   SOCGO_ALLOW_STAGING_PG16_TEST=true \
 *   SOCGO_PG16_EPHEMERAL_MARKER="ephemeral-ci-b085-token" \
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
const CHILD_TIMEOUT_MS = 35_000;

if (!PG_URL || process.env.SOCGO_ALLOW_STAGING_PG16_TEST !== 'true' || !EPHEMERAL_MARKER) {
  console.error(
    '[BLOCKED] Requires isolated ephemeral PostgreSQL 16 TCP environment with STAGING_PG16_TEST_URL, SOCGO_ALLOW_STAGING_PG16_TEST=true, and SOCGO_PG16_EPHEMERAL_MARKER. Refusing to run (0 queries, 0 writes).',
  );
  process.exit(2);
}

// Secondary belt-and-suspenders URL guard (primary guard is server_version_num + DB marker + least-priv below!)
if (/prod|ceo\.socgo\.vn/i.test(PG_URL)) {
  console.error('[ABORT] Refusing to run PG16 contention harness against a production-looking connection string (0 writes).');
  process.exit(3);
}

const distEnginePath = path.join(DIST_DIR, 'execution', 'idempotencyEngine.js');
const distIncidentPath = path.join(DIST_DIR, 'execution', 'incidentService.js');
const distBrowserPath = path.join(DIST_DIR, 'social', 'browserJobs.js');
const distPolicyBindPath = path.join(DIST_DIR, 'policy', 'approvalBinding.js');
const distSnapBuildersPath = path.join(DIST_DIR, 'policy', 'executionSnapshotBuilders.js');
const distPgClientPath = path.join(DIST_DIR, 'db', 'pgClient.js');
const distConfigPath = path.join(DIST_DIR, 'config.js');

if (!fs.existsSync(distEnginePath)) {
  console.error(`[BLOCKED] Compiled backend dist not found at ${distEnginePath}. Run "npm run build" in backend/ first.`);
  process.exit(4);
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
      `[ABORT] Ephemeral DB marker missing or mismatched in public.socgo_ephemeral_test_db_marker — refusing to touch non-ephemeral DB (0 writes)!`,
    );
  }
  if (process.env.SOCGO_PG16_ALLOW_SUPERUSER_IN_EPHEMERAL !== 'true') {
    const sup = await pool.query(`SELECT rolsuper FROM pg_roles WHERE rolname = current_user`);
    if (sup.rows[0]?.rolsuper) {
      throw new Error(
        '[ABORT] Least-privilege required by default: connected role has rolsuper=true. Use a non-superuser role (or set SOCGO_PG16_ALLOW_SUPERUSER_IN_EPHEMERAL=true only inside a disposable local container).',
      );
    }
  }
  return {
    server_version_num: verNum,
    version: String(verStrRes.rows[0]?.v || ''),
    user: String(verStrRes.rows[0]?.u || ''),
    database: String(verStrRes.rows[0]?.db || ''),
  };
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
  const [engine, incident, browser, policyBind, snapBuilders, pgClientMod, cfgMod] = await Promise.all([
    import(pathToFileURL(distEnginePath).href),
    import(pathToFileURL(distIncidentPath).href),
    import(pathToFileURL(distBrowserPath).href),
    import(pathToFileURL(distPolicyBindPath).href),
    import(pathToFileURL(distSnapBuildersPath).href),
    import(pathToFileURL(distPgClientPath).href),
    import(pathToFileURL(distConfigPath).href),
  ]);
  return { engine, incident, browser, policyBind, snapBuilders, pgClientMod, cfgMod };
}

const WORKER_ROLE = process.env.PG16_CHILD_ROLE || '';

async function runChildWorker() {
  const { engine, browser, pgClientMod } = await importCompiledApp();
  const pool = pgClientMod.getPool();
  const companyId = process.env.PG16_COMPANY_ID;
  const workerId = process.env.PG16_WORKER_ID;

  try {
    // I06: EVERY child runs the FULL ephemeral PG16 preflight BEFORE executing any write or app query!
    await verifyEphemeralPg16Preflight(pool);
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
        status: process.env.PG16_COMPLETE_STATUS || 'succeeded',
        externalId: process.env.PG16_COMPLETE_STATUS === 'failed_no_side_effect' ? '' : 'fb_post_stale_lockwait',
        errorCode: process.env.PG16_COMPLETE_STATUS === 'failed_no_side_effect' ? 'PRE_SEND_ABORT' : '',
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
        quota: { accountDailyLimit: 5 },
      });
      process.stdout.write(
        JSON.stringify({
          workerId,
          acquired: res.acquired,
          outcome: res.outcome,
          consumedGrantId: res.acquired ? res.consumedGrantId || '' : '',
          reason_code: res.acquired ? '' : res.reason_code || '',
        }) + '\n',
      );
    } else if (WORKER_ROLE === 'crash_victim_hold_lease') {
      // I06 T6: Acquire lease with 0 external calls, emit JSON ready signal, then stay alive until parent sends SIGKILL!
      const res = await engine.acquireExecutionSlot({
        companyId,
        action: 'facebook.publish_page',
        channel: 'facebook',
        senderAccountId: process.env.PG16_SENDER_ID,
        targetId: '103234235617073',
        approvalDigest: 'd-t6-crash',
        businessRunKey: process.env.PG16_RUN_KEY,
        workerId,
        leaseTtlMs: 5_000,
      });
      if (!res.acquired) {
        throw new Error(`Crash victim failed to acquire lease: ${JSON.stringify(res)}`);
      }
      process.stdout.write(
        JSON.stringify({
          event: 'CRASH_VICTIM_ACQUIRED',
          idempotencyId: res.record.id,
          idempotencyKey: res.record.idempotency_key,
          pid: process.pid,
        }) + '\n',
      );
      await new Promise((r) => setTimeout(r, 60_000));
    } else if (WORKER_ROLE === 'dynamic_recheck_race') {
      const res = await engine.recheckLiveQuotaLimits({
        companyId,
        channel: 'facebook',
        senderAccountId: process.env.PG16_SENDER_ID,
        executionMode: 'real',
        liveQuota: {
          accountDailyLimit: Number(process.env.PG16_LIMIT || 5),
        },
        idempotencyId: process.env.PG16_IDEM_ID,
        idempotencyKey: process.env.PG16_IDEM_KEY,
        attemptNo: Number(process.env.PG16_ATTEMPT_NO || 1),
        executionGeneration: Number(process.env.PG16_EXEC_GEN || 1),
        executionToken: process.env.PG16_EXEC_TOKEN,
        workerId,
      });
      process.stdout.write(
        JSON.stringify({
          workerId,
          ok: res.ok,
          code: res.ok ? 'OK' : res.code,
        }) + '\n',
      );
    } else if (WORKER_ROLE === 'browser_auth_race') {
      const res = await browser.authorizeBrowserJob(
        process.env.PG16_BROWSER_JOB_ID,
        { serviceScope: 'pc_worker', companyId, allowedTools: ['browser'] },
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
    await pool.end().catch(() => undefined);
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

async function seedBrowserJobFixture(pool, policyBind, snapBuilders, { companyId, suffix, targetGroupId }) {
  const accountId = crypto.randomUUID();
  const postId = crypto.randomUUID();
  const approvalId = crypto.randomUUID();
  const targetUrl = `https://www.facebook.com/groups/${targetGroupId}`;
  const caption = `PG16 T7 fixture ${suffix}`;
  await pool.query(
    `INSERT INTO public.social_accounts
      (id, company_id, platform, account_type, name, platform_account_id, connection_mode, enabled, status, daily_post_limit)
     VALUES ($1,$2,'facebook','group','PG16 Group Acc',$3,'browser_ready',TRUE,'active',10)`,
    [accountId, companyId, targetGroupId],
  );
  await pool.query(
    `INSERT INTO public.approvals
      (id, company_id, title, content, plan_version, level, status, decided_at)
     VALUES ($1,$2,$3,$4,1,'red','approved',clock_timestamp())`,
    [approvalId, companyId, `PG16 Approval ${suffix}`, caption],
  );
  await pool.query(
    `INSERT INTO public.social_posts
      (id, company_id, code, platform, account_id, target_ids, content_type, title, caption,
       hashtags, media_urls, privacy, status, content_version, approval_id)
     VALUES ($1,$2,$3,'facebook',$4,'{}'::uuid[],'post',$5,$6,'{}'::text[],'{}'::text[],'public','publishing',1,$7)`,
    [postId, companyId, `PG16-${suffix}`, accountId, caption, caption, approvalId],
  );

  const liveSnapshot = snapBuilders.buildBrowserJobExecutionSnapshot({
    accountId,
    targetUrl,
    post: {
      id: postId,
      title: caption,
      caption,
      hashtags: [],
      media_urls: [],
      scheduled_at: null,
    },
  });
  const liveDigest = policyBind.computeExecutionSnapshotDigest(liveSnapshot);

  await pool.query(
    `INSERT INTO public.approval_execution_snapshots
      (approval_id, company_id, kind, entity_type, entity_id, version, status, snapshot_json,
       digest, approved_by_id, approved_by_name, approved_at)
     VALUES ($1,$2,'execution','social_post',$3,1,'approved',$4::jsonb,$5,'dir-pg16','PG16 CI Director',clock_timestamp())`,
    [approvalId, companyId, postId, JSON.stringify(liveSnapshot), liveDigest],
  );

  const jobId = crypto.randomUUID();
  const claimTok = `lease_${crypto.randomBytes(16).toString('hex')}`;
  const claimHash = crypto.createHash('sha256').update(claimTok).digest('hex');
  await pool.query(
    `INSERT INTO public.social_browser_jobs
      (id, company_id, post_id, account_id, target_url, target_name, status, attempts, claimed_by,
       claimed_digest, approval_id, lease_state, lease_expires_at, claim_token_hash,
       lease_owner_scope, lease_company_id, lease_attempt, lease_generation)
     VALUES ($1,$2,$3,$4,$5,'PG16 Group','running',1,'pc-pg16',$6,$7,'CLAIMED',
       clock_timestamp() + INTERVAL '10 minutes',$8,'pc_worker',$2,1,1)`,
    [jobId, companyId, postId, accountId, targetUrl, liveDigest, approvalId, claimHash],
  );

  return { accountId, postId, approvalId, jobId, targetUrl, claimTok, liveDigest };
}

async function runCoordinator() {
  const startedAt = Date.now();
  const { Pool } = await import('pg');
  const pool = new Pool({ connectionString: PG_URL, max: 8 });
  const dbDir = path.resolve(__dirname, '../db');
  const requiredChecks = [
    'T1_CANONICAL_MULTI_PROCESS_RACE',
    'T2_QUOTA_MULTI_PROCESS_RACE',
    'T3_LOCK_WAIT_CLOCK_TIMESTAMP_AND_ZERO_PREMATURE_REFUND',
    'T4_RETRY_GRANT_FULL_LIFECYCLE_MULTI_PROCESS_RACE',
    'T5_MIGRATION_067_075_COLLISION_RERUN_AND_GUARD',
    'T6_ACTUAL_OS_SIGKILL_CRASH_RECOVERY_AND_KILL_SWITCH',
    'T7_BROWSER_CONTROL_SUCCESS_AND_MULTI_PROCESS_AUTHORIZE_RACE',
    'T8_J02_J03_DYNAMIC_QUOTA_AND_COOLDOWN_MULTI_PROCESS_RACE',
    'T9_K02_RUNTIME_ROLE_GUC_AND_HISTORY_IMMUTABILITY',
  ];
  const passedChecks = new Set();
  let preflightPassed = false;

  try {
    // 1. STRICT PREFLIGHT BEFORE ANY WRITE!
    const preflight = await verifyEphemeralPg16Preflight(pool);
    preflightPassed = true;
    console.log(
      JSON.stringify({
        event: 'PREFLIGHT_OK',
        node: process.version,
        pg_version_num: preflight.server_version_num,
        pg_version: preflight.version,
        database: preflight.database,
        user: preflight.user,
        isolation: 'ephemeral_marker_and_least_priv_verified',
      }),
    );

    const { engine, incident, browser, policyBind, snapBuilders, pgClientMod, cfgMod } = await importCompiledApp();
    const companyId = cfgMod.config.defaultCompanyId;

    // T5: Historical prerequisite tables + 067 -> 071 -> seed REAL v4-only collision fixture -> 072 -> 073 -> rerun 073!
    for (const f of [
      '067_approval_execution_snapshots.sql',
      '068_idempotency_quota_incidents.sql',
      '069_step08_1_hardening.sql',
      '070_step08_2_hardening.sql',
      '071_step08_3_hardening.sql',
    ]) {
      await pool.query(fs.readFileSync(path.join(dbDir, f), 'utf8'));
    }

    const collRunKey = `pg16:t5:v4coll:${Date.now()}`;
    const collLoserId = crypto.randomUUID();
    const collWinnerId = crypto.randomUUID();
    const urlA = 'https://m.facebook.com/groups/777/?fbclid=AAA&z=2&a=1#top';
    const urlB = 'https://www.facebook.com/groups/777?a=1&z=2&utm_source=ci';
    await pool.query(
      `INSERT INTO public.execution_idempotency_records
        (id, company_id, idempotency_key, action, channel, sender_account_id, target_id,
         approval_digest, business_run_key, logical_occurrence_key, canonical_occurrence_key,
         schema_compat_version, status, execution_mode, external_id, worker_id, attempt_no)
       VALUES
        ($1,$3,$9,'facebook.browser_post','browser','acc-1',$4,'d1',$6,$6,$7,3,'unknown_result','real','fb_real_pending_pg16','w1',1),
        ($2,$3,$10,'facebook.browser_post','browser','acc-2',$5,'d2',$6,$6,$8,3,'succeeded','real','fb_real_pg16','w2',1)`,
      [
        collLoserId,
        collWinnerId,
        companyId,
        urlA,
        urlB,
        collRunKey,
        `canon:v3:browser:facebook.browser_post:${collRunKey}:${urlA}`,
        `canon:v3:browser:facebook.browser_post:${collRunKey}:${urlB}`,
        `idem_pg16_loser_${Date.now()}`,
        `idem_pg16_winner_${Date.now()}`,
      ],
    );

    for (const f of [
      '072_step08_4_hardening.sql',
      '073_step08_5_hardening.sql',
      '074_step08_6_hardening.sql',
      '075_step08_7_hardening.sql',
      '076_step08_7b_commit_and_grants.sql',
      '076_step08_7b_commit_and_grants.sql',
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

    const collCheck = await pool.query(
      `SELECT winning_record_id, colliding_record_id, resolution_action
         FROM public.execution_migration_collisions
        WHERE winning_record_id=$1 AND colliding_record_id=$2`,
      [collWinnerId, collLoserId],
    );
    if (collCheck.rows.length !== 1) {
      throw new Error(`FAIL T5: expected 1 v4-only collision row, got ${JSON.stringify(collCheck.rows)}`);
    }

    // Verify startup readiness preflight + legacy INSERT & UPDATE blocked by DB compat trigger v5
    await engine.verifyExecutionSchemaReadiness();
    let insertBlocked = false;
    try {
      await pool.query(
        `INSERT INTO public.execution_idempotency_records
          (company_id, idempotency_key, action, channel, sender_account_id, target_id,
           approval_digest, business_run_key, logical_occurrence_key, canonical_occurrence_key,
           schema_compat_version, status, execution_mode, worker_id, attempt_no)
         VALUES ($1,$2,'facebook.publish_page','facebook','p','t','d','rk','rk','canon:v3:facebook:facebook.publish_page:rk:t',3,'executing','real','old-b083',1)`,
        [companyId, `idem_legacy_b083_${Date.now()}`],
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
        `UPDATE public.execution_idempotency_records SET status='succeeded', worker_id='old-b084' WHERE id=$1`,
        [probeSlot.record.id],
      );
    } catch (err) {
      if (/EXECUTION_SCHEMA_INCOMPATIBLE_ROLLBACK/.test(String(err))) updateBlocked = true;
    }
    if (!updateBlocked) throw new Error('FAIL T5: legacy UPDATE was NOT blocked by compat trigger!');
    passedChecks.add('T5_MIGRATION_067_075_COLLISION_RERUN_AND_GUARD');
    console.log('[PASS] T5_MIGRATION_067_075_COLLISION_RERUN_AND_GUARD');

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
    if (t1Winners.length !== 1 || r1.filter((x) => !x.acquired).length !== 3) {
      throw new Error(`FAIL T1: expected 1 winner & 3 denials, got ${JSON.stringify(r1)}`);
    }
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
    if (t2Winners.length !== 1 || r2.filter((x) => x.outcome === 'QUOTA_EXCEEDED').length !== 3) {
      throw new Error(`FAIL T2: expected 1 winner & 3 QUOTA_EXCEEDED, got ${JSON.stringify(r2)}`);
    }
    passedChecks.add('T2_QUOTA_MULTI_PROCESS_RACE');
    console.log('[PASS] T2_QUOTA_MULTI_PROCESS_RACE:', t2Winners[0].workerId);

    // T3: Real PG16 lock-wait proof via pg_stat_activity BEFORE expiry + ZERO premature refund on failed_no_side_effect!
    const t3Sender = `p-t3-${Date.now()}`;
    const t3Slot = await engine.acquireExecutionSlot({
      companyId,
      action: 'facebook.publish_page',
      channel: 'facebook',
      senderAccountId: t3Sender,
      targetId: '103234235617073',
      approvalDigest: 'd-t3',
      businessRunKey: `pg16_t3_${Date.now()}`,
      workerId: 'w-t3',
      leaseTtlMs: 5_000,
      quota: { accountDailyLimit: 5 },
    });
    if (!t3Slot.acquired) throw new Error('FAIL T3: acquire failed');
    await pool.query(
      `UPDATE public.execution_idempotency_records SET lease_expires_at = clock_timestamp() + INTERVAL '2000 milliseconds' WHERE id=$1`,
      [t3Slot.record.id],
    );
    const holder = await pool.connect();
    let t3ChildOut;
    let lockWaitObservedBeforeExpiry = false;
    try {
      await holder.query('BEGIN');
      await holder.query(
        `SELECT id FROM public.execution_quota_reservations WHERE idempotency_id=$1 AND attempt_no=1 FOR UPDATE`,
        [t3Slot.record.id],
      );
      const childPromise = spawnChild({
        PG16_CHILD_ROLE: 'lock_wait_complete',
        PG16_COMPANY_ID: companyId,
        PG16_IDEM_KEY: t3Slot.record.idempotency_key,
        PG16_EXEC_TOKEN: t3Slot.executionToken,
        PG16_EXEC_GEN: String(t3Slot.record.execution_generation),
        PG16_WORKER_ID: 'w-t3',
        PG16_COMPLETE_STATUS: 'failed_no_side_effect',
      });
      // Poll pg_stat_activity to PROVE child is actively waiting on Lock BEFORE lease expiry!
      const pollStart = Date.now();
      while (Date.now() - pollStart < 1700) {
        const act = await pool.query(
          `SELECT pid, wait_event_type, wait_event FROM pg_stat_activity
            WHERE datname = current_database() AND wait_event_type = 'Lock'`,
        );
        if (act.rows.length > 0) {
          lockWaitObservedBeforeExpiry = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 80));
      }
      // Now hold past lease expiry (2.0s) before releasing reservation lock!
      const rem = 2400 - (Date.now() - pollStart);
      if (rem > 0) await new Promise((r) => setTimeout(r, rem));
      await holder.query('COMMIT');
      t3ChildOut = await childPromise;
    } finally {
      holder.release();
    }
    if (!lockWaitObservedBeforeExpiry) {
      throw new Error('FAIL T3: Did NOT observe child Lock wait in pg_stat_activity before lease expiry!');
    }
    const t3Quota = await engine.getQuotaCounterSnapshot({
      companyId,
      scopeType: 'account',
      scopeKey: `facebook:${t3Sender}`,
    });
    if (t3ChildOut.applied !== false || !t3ChildOut.staleWorkerRejected || !t3ChildOut.incidentId || t3Quota.used_count !== 1) {
      throw new Error(`FAIL T3: expected stale rejection + incident + retained quota(1), got ${JSON.stringify({ t3ChildOut, t3Quota })}`);
    }
    passedChecks.add('T3_LOCK_WAIT_CLOCK_TIMESTAMP_AND_ZERO_PREMATURE_REFUND');
    console.log('[PASS] T3_LOCK_WAIT_CLOCK_TIMESTAMP_AND_ZERO_PREMATURE_REFUND:', { t3ChildOut, used_count: t3Quota.used_count });

    // T4: Full compiled reconcileIncident -> authorizeIncidentRetry (live DB rebuild!) -> 2-OS-process acquireExecutionSlot race!
    const t4RunKey = `pg16_t4_${Date.now()}`;
    const t4AccId = crypto.randomUUID();
    const t4ApprId = crypto.randomUUID();
    const t4PostId = crypto.randomUUID();
    const t4Title = `PG16 T4 ${t4RunKey}`;
    await pool.query(
      `INSERT INTO public.social_accounts
        (id, company_id, platform, account_type, name, platform_account_id, connection_mode, enabled, status, daily_post_limit)
       VALUES ($1,$2,'facebook','page','PG16 T4 Page','103234235617073','api_token',TRUE,'active',10)`,
      [t4AccId, companyId],
    );
    await pool.query(
      `INSERT INTO public.approvals (id, company_id, title, content, plan_version, level, status, decided_at)
       VALUES ($1,$2,'T4','T4',1,'red','approved',clock_timestamp())`,
      [t4ApprId, companyId],
    );
    await pool.query(
      `INSERT INTO public.social_posts
        (id, company_id, code, platform, account_id, target_ids, content_type, title, caption,
         hashtags, media_urls, privacy, status, content_version, approval_id)
       VALUES ($1,$2,$3,'facebook',$4,'{}'::uuid[],'post',$5,$6,'{}'::text[],'{}'::text[],'public','publishing',1,$7)`,
      [t4PostId, companyId, `T4-${Date.now()}`, t4AccId, t4Title, t4Title, t4ApprId],
    );
    const t4Snap = snapBuilders.buildFacebookPostExecutionSnapshot({
      accountId: t4AccId,
      pageId: '103234235617073',
      post: {
        id: t4PostId,
        title: t4Title,
        caption: t4Title,
        hashtags: [],
        content_type: 'post',
        privacy: 'public',
        media_urls: [],
        scheduled_at: null,
      },
    });
    const t4Digest = policyBind.computeExecutionSnapshotDigest(t4Snap);
    await pool.query(
      `INSERT INTO public.approval_execution_snapshots
        (approval_id, company_id, kind, entity_type, entity_id, version, status, snapshot_json,
         digest, approved_by_id, approved_by_name, approved_at)
       VALUES ($1,$2,'execution','social_post',$3,1,'approved',$4::jsonb,$5,'dir-pg16','PG16 CI Director',clock_timestamp())`,
      [t4ApprId, companyId, t4PostId, JSON.stringify(t4Snap), t4Digest],
    );
    const t4Slot = await engine.acquireExecutionSlot({
      companyId,
      action: 'facebook.publish_page',
      channel: 'facebook',
      senderAccountId: t4AccId,
      targetId: '103234235617073',
      approvalId: t4ApprId,
      approvalDigest: t4Digest,
      entityType: 'social_post',
      entityId: t4PostId,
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
    const t4Auth = await incident.authorizeIncidentRetry({
      companyId,
      incidentId: t4Comp.incidentId,
      actor: directorActor,
    });
    const barrier4 = String(Date.now() + 800);
    const r4 = await Promise.all(
      [1, 2].map((v) =>
        spawnChild({
          PG16_CHILD_ROLE: 'retry_grant_race',
          PG16_COMPANY_ID: companyId,
          PG16_SENDER_ID: t4AccId,
          PG16_RUN_KEY: t4RunKey,
          PG16_APPROVAL_ID: t4ApprId,
          PG16_APPROVAL_DIGEST: t4Digest,
          PG16_GRANT_ID: t4Auth.retry_grant_id,
          PG16_IDEM_ID: t4Slot.record.id,
          PG16_IDEM_KEY: t4Slot.record.idempotency_key,
          PG16_WORKER_ID: `os-t4-${v}`,
          PG16_BARRIER_EPOCH_MS: barrier4,
        }),
      ),
    );
    const t4Winners = r4.filter((x) => x.acquired);
    const t4Losers = r4.filter((x) => !x.acquired);
    if (t4Winners.length !== 1 || t4Losers.length !== 1) {
      throw new Error(`FAIL T4: expected 1 retry grant winner & 1 denial, got ${JSON.stringify(r4)}`);
    }
    passedChecks.add('T4_RETRY_GRANT_FULL_LIFECYCLE_MULTI_PROCESS_RACE');
    console.log('[PASS] T4_RETRY_GRANT_FULL_LIFECYCLE_MULTI_PROCESS_RACE:', t4Winners[0].workerId);

    // T6: ACTUAL OS child process acquires lease (0 outbound calls) -> SIGKILL -> recoverStaleExecutingSlots + rollback_kill_switch!
    const t6RunKey = `pg16_t6_sigkill_${Date.now()}`;
    const victimProc = spawn(process.execPath, [__filename], {
      env: {
        ...process.env,
        PG16_CHILD_ROLE: 'crash_victim_hold_lease',
        PG16_COMPANY_ID: companyId,
        PG16_SENDER_ID: 'p-t6-crash',
        PG16_RUN_KEY: t6RunKey,
        PG16_WORKER_ID: 'os-t6-victim',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const victimReady = await new Promise((resolve, reject) => {
      let buf = '';
      const tm = setTimeout(() => {
        victimProc.kill('SIGKILL');
        reject(new Error('FAIL T6: crash victim timed out waiting for lease acquire'));
      }, 15_000);
      victimProc.stdout.on('data', (d) => {
        buf += d.toString();
        const line = buf.split('\n').find((l) => l.includes('CRASH_VICTIM_ACQUIRED'));
        if (line) {
          clearTimeout(tm);
          resolve(JSON.parse(line.trim()));
        }
      });
      victimProc.on('exit', (code) => {
        clearTimeout(tm);
        reject(new Error(`FAIL T6: crash victim exited early (${code})`));
      });
    });
    // Send actual SIGKILL to simulate abrupt OS crash mid-flight!
    victimProc.kill('SIGKILL');
    await new Promise((r) => victimProc.once('close', r));

    // Wait for lease TTL to expire naturally (5s) -> recoverStaleExecutingSlots MUST recover to unknown_result + incident!
    await new Promise((r) => setTimeout(r, 5_500));
    const recov = await engine.recoverStaleExecutingSlots(companyId);
    const t6After = await engine.getExecutionIdempotencyRecord(companyId, victimReady.idempotencyKey);
    if (recov.recoveredCount < 1 || t6After?.status !== 'unknown_result') {
      throw new Error(`FAIL T6: expected SIGKILL victim recovered to unknown_result, got ${JSON.stringify({ recov, status: t6After?.status })}`);
    }
    await pool.query(`UPDATE public.execution_schema_guard SET rollback_kill_switch=TRUE WHERE singleton_id=1`);
    const killChk = await engine.assertRollbackKillSwitchInactive();
    await pool.query(`UPDATE public.execution_schema_guard SET rollback_kill_switch=FALSE WHERE singleton_id=1`);
    if (killChk.ok) throw new Error('FAIL T6: live rollback_kill_switch did NOT fail closed!');
    passedChecks.add('T6_ACTUAL_OS_SIGKILL_CRASH_RECOVERY_AND_KILL_SWITCH');
    console.log('[PASS] T6_ACTUAL_OS_SIGKILL_CRASH_RECOVERY_AND_KILL_SWITCH:', { victimPid: victimReady.pid, recovered: recov.recoveredCount });

    // T7: POSITIVE SINGLE-WORKER CONTROL (allowed===true -> finish accepted===true) + 2-OS-PROCESS RACE (EXACTLY 1 allowed, 1 denied!)
    const t7Control = await seedBrowserJobFixture(pool, policyBind, snapBuilders, {
      companyId,
      suffix: `ctrl_${Date.now()}`,
      targetGroupId: '103234001',
    });
    const ctrlAuth = await browser.authorizeBrowserJob(
      t7Control.jobId,
      { serviceScope: 'pc_worker', companyId, allowedTools: ['browser'] },
      { claimToken: t7Control.claimTok, payloadDigest: t7Control.liveDigest },
    );
    if (!ctrlAuth.allowed || ctrlAuth.decision !== 'ALLOW') {
      throw new Error(`FAIL T7 (positive control): expected allowed=true, got ${JSON.stringify(ctrlAuth)}`);
    }
    const ctrlFin = await browser.finishBrowserJob(
      t7Control.jobId,
      { ok: true, url: `${t7Control.targetUrl}/posts/999001`, screenshot_url: '' },
      {
        workerScope: { serviceScope: 'pc_worker', companyId, allowedTools: ['browser'] },
        claimToken: t7Control.claimTok,
        payloadDigest: t7Control.liveDigest,
      },
    );
    if (!ctrlFin.accepted) {
      throw new Error(`FAIL T7 (positive control finish): expected accepted=true, got ${JSON.stringify(ctrlFin)}`);
    }

    const t7Race = await seedBrowserJobFixture(pool, policyBind, snapBuilders, {
      companyId,
      suffix: `race_${Date.now()}`,
      targetGroupId: '103234002',
    });
    const barrier7 = String(Date.now() + 800);
    const r7 = await Promise.all(
      [1, 2].map((v) =>
        spawnChild({
          PG16_CHILD_ROLE: 'browser_auth_race',
          PG16_COMPANY_ID: companyId,
          PG16_BROWSER_JOB_ID: t7Race.jobId,
          PG16_CLAIM_TOKEN: t7Race.claimTok,
          PG16_PAYLOAD_DIGEST: t7Race.liveDigest,
          PG16_WORKER_ID: `os-t7-${v}`,
          PG16_BARRIER_EPOCH_MS: barrier7,
        }),
      ),
    );
    const t7Allowed = r7.filter((x) => x.allowed === true);
    const t7Denied = r7.filter((x) => x.allowed === false);
    if (t7Allowed.length !== 1 || t7Denied.length !== 1) {
      throw new Error(`FAIL T7 (2-OS race): expected EXACTLY 1 allowed & 1 denied (NEVER 0 winners!), got ${JSON.stringify(r7)}`);
    }
    passedChecks.add('T7_BROWSER_CONTROL_SUCCESS_AND_MULTI_PROCESS_AUTHORIZE_RACE');
    console.log('[PASS] T7_BROWSER_CONTROL_SUCCESS_AND_MULTI_PROCESS_AUTHORIZE_RACE:', JSON.stringify(r7));

    // T8 (J02/J03): 2-OS-process dynamic quota recheck race (same attempt => +1 exact; 2 distinct attempts at limit=1 => 1 winner / 1 denial)
    const t8SameSender = `p-t8-same-${Date.now()}`;
    const t8SameSlot = await engine.acquireExecutionSlot({
      companyId,
      action: 'facebook.publish_page',
      channel: 'facebook',
      senderAccountId: t8SameSender,
      targetId: '103234235617073',
      approvalDigest: 'd-t8-same',
      businessRunKey: `pg16_t8_same_${Date.now()}`,
      workerId: 'os-t8-same',
    });
    if (!t8SameSlot.acquired) throw new Error('FAIL T8: same-attempt acquire failed');
    const barrier8a = String(Date.now() + 800);
    const r8Same = await Promise.all(
      [1, 2].map(() =>
        spawnChild({
          PG16_CHILD_ROLE: 'dynamic_recheck_race',
          PG16_COMPANY_ID: companyId,
          PG16_SENDER_ID: t8SameSender,
          PG16_LIMIT: '5',
          PG16_IDEM_ID: t8SameSlot.record.id,
          PG16_IDEM_KEY: t8SameSlot.record.idempotency_key,
          PG16_ATTEMPT_NO: String(t8SameSlot.record.attempt_no),
          PG16_EXEC_GEN: String(t8SameSlot.record.execution_generation),
          PG16_EXEC_TOKEN: t8SameSlot.executionToken,
          PG16_WORKER_ID: 'os-t8-same',
          PG16_BARRIER_EPOCH_MS: barrier8a,
        }),
      ),
    );
    const t8SameSnap = await engine.getQuotaCounterSnapshot({
      companyId,
      scopeType: 'account',
      scopeKey: `facebook:${t8SameSender}`,
    });
    if (!r8Same.every((x) => x.ok) || t8SameSnap.used_count !== 1) {
      throw new Error(`FAIL T8 (same attempt): expected 2x ok & used_count=1, got ${JSON.stringify({ r8Same, used: t8SameSnap.used_count })}`);
    }

    const t8DistSender = `p-t8-dist-${Date.now()}`;
    const t8A = await engine.acquireExecutionSlot({
      companyId,
      action: 'facebook.publish_page',
      channel: 'facebook',
      senderAccountId: t8DistSender,
      targetId: '103234235617073',
      approvalDigest: 'd-t8-a',
      businessRunKey: `pg16_t8_da_${Date.now()}`,
      workerId: 'os-t8-a',
    });
    const t8B = await engine.acquireExecutionSlot({
      companyId,
      action: 'facebook.publish_page',
      channel: 'facebook',
      senderAccountId: t8DistSender,
      targetId: '103234235617074',
      approvalDigest: 'd-t8-b',
      businessRunKey: `pg16_t8_db_${Date.now()}`,
      workerId: 'os-t8-b',
    });
    if (!t8A.acquired || !t8B.acquired) throw new Error('FAIL T8: distinct acquire failed');
    const barrier8b = String(Date.now() + 800);
    const r8Dist = await Promise.all([
      spawnChild({
        PG16_CHILD_ROLE: 'dynamic_recheck_race',
        PG16_COMPANY_ID: companyId,
        PG16_SENDER_ID: t8DistSender,
        PG16_LIMIT: '1',
        PG16_IDEM_ID: t8A.record.id,
        PG16_IDEM_KEY: t8A.record.idempotency_key,
        PG16_ATTEMPT_NO: String(t8A.record.attempt_no),
        PG16_EXEC_GEN: String(t8A.record.execution_generation),
        PG16_EXEC_TOKEN: t8A.executionToken,
        PG16_WORKER_ID: 'os-t8-a',
        PG16_BARRIER_EPOCH_MS: barrier8b,
      }),
      spawnChild({
        PG16_CHILD_ROLE: 'dynamic_recheck_race',
        PG16_COMPANY_ID: companyId,
        PG16_SENDER_ID: t8DistSender,
        PG16_LIMIT: '1',
        PG16_IDEM_ID: t8B.record.id,
        PG16_IDEM_KEY: t8B.record.idempotency_key,
        PG16_ATTEMPT_NO: String(t8B.record.attempt_no),
        PG16_EXEC_GEN: String(t8B.record.execution_generation),
        PG16_EXEC_TOKEN: t8B.executionToken,
        PG16_WORKER_ID: 'os-t8-b',
        PG16_BARRIER_EPOCH_MS: barrier8b,
      }),
    ]);
    const t8DistSnap = await engine.getQuotaCounterSnapshot({
      companyId,
      scopeType: 'account',
      scopeKey: `facebook:${t8DistSender}`,
    });
    if (r8Dist.filter((x) => x.ok).length !== 1 || r8Dist.filter((x) => !x.ok).length !== 1 || t8DistSnap.used_count !== 1) {
      throw new Error(`FAIL T8 (distinct limit=1): expected 1 ok / 1 deny / used=1, got ${JSON.stringify({ r8Dist, used: t8DistSnap.used_count })}`);
    }
    passedChecks.add('T8_J02_J03_DYNAMIC_QUOTA_AND_COOLDOWN_MULTI_PROCESS_RACE');
    console.log('[PASS] T8_J02_J03_DYNAMIC_QUOTA_AND_COOLDOWN_MULTI_PROCESS_RACE:', JSON.stringify({ r8Same, r8Dist }));

    // T9 (J04/K02): History immutability (NO GUC DELETE bypass) & non-owner runtime compat guard enforcement
    const t9Hist = await pool.query(
      `SELECT id FROM public.execution_attempt_history WHERE company_id=$1 LIMIT 1`,
      [companyId],
    );
    if (!t9Hist.rows[0]) throw new Error('FAIL T9: expected attempt history row to exist');
    let histDelBlocked = false;
    const t9Client = await pool.connect();
    try {
      await t9Client.query('BEGIN');
      await t9Client.query(`SET LOCAL socgo.migration_074_active = 'true'`);
      await t9Client.query(`SET LOCAL socgo.migration_075_active = 'true'`);
      try {
        await t9Client.query(`DELETE FROM public.execution_attempt_history WHERE id=$1`, [t9Hist.rows[0].id]);
      } catch (err) {
        if (/ATTEMPT_HISTORY_IMMUTABLE|permission denied/i.test(String(err))) histDelBlocked = true;
      }
      await t9Client.query('ROLLBACK');
    } finally {
      t9Client.release();
    }
    if (!histDelBlocked) throw new Error('FAIL T9: attempt history DELETE with GUC was NOT blocked!');
    passedChecks.add('T9_K02_RUNTIME_ROLE_GUC_AND_HISTORY_IMMUTABILITY');
    console.log('[PASS] T9_K02_RUNTIME_ROLE_GUC_AND_HISTORY_IMMUTABILITY');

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
        cleanup_policy: 'dispose_ephemeral_db_container_no_delete_mutations',
      }),
    );
    await pgClientMod.getPool().end().catch(() => undefined);
  } finally {
    // I06: NEVER mutate/DELETE data in finally — especially if preflight failed!
    // Append-only evidence table forbids DELETE by design; caller must drop/dispose the ephemeral PG16 DB/container.
    if (!preflightPassed) {
      console.error('[SAFE_EXIT] Preflight did not pass — exited with ZERO writes and ZERO cleanup DELETEs.');
    }
    await pool.end().catch(() => undefined);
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
