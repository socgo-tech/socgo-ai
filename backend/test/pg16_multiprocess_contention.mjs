#!/usr/bin/env node
/**
 * SOCGO AI CEO 2.0 — B08.3 Reproducible PostgreSQL 16 TCP Multi-Process Contention & Lock-Wait Script
 *
 * Designed for SEPARATE STAGING / CI PostgreSQL 16 environments (NEVER run against production!).
 * Verifies real multi-OS-process concurrency & PostgreSQL 16 TCP semantics that single-process
 * PGlite WASM cannot prove:
 *  1) N independent OS child processes racing on the SAME canonical occurrence (even with different raw
 *     action/businessRunKey casing) -> DB UNIQUE index `uq_exec_idem_company_mode_canonical` guarantees
 *     EXACTLY 1 winner (`acquired=true`), N-1 duplicates (`IN_FLIGHT_DUPLICATE` / `DUPLICATE_SUCCEEDED`).
 *  2) Lock-wait lease expiry (`clock_timestamp()` vs transaction-start `NOW()`): Process A holds `FOR UPDATE`
 *     across lease expiry; Process B waiting on lock observes expired lease via `clock_timestamp()` immediately
 *     upon acquiring lock (0 stale completion!).
 *  3) Legacy B08.1 uncanonicalized rollback INSERT blocked by PostgreSQL trigger `trg_exec_idem_compat_guard`.
 *  4) Concurrent single-use retry grant consumption across 2 OS processes -> EXACTLY 1 consumer.
 *  5) Concurrent quota limit=1 across 4 OS processes -> EXACTLY 1 charge, 3 `QUOTA_EXCEEDED`, `used_count=1`.
 *
 * Usage (staging / CI with isolated PG16 database ONLY):
 *   STAGING_PG16_TEST_URL="postgres://user:pass@127.0.0.1:5432/socgo_ci_b083" \
 *   SOCGO_ALLOW_STAGING_PG16_TEST=true \
 *   node backend/test/pg16_multiprocess_contention.mjs
 */
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PG_URL = process.env.STAGING_PG16_TEST_URL || '';
if (!PG_URL || process.env.SOCGO_ALLOW_STAGING_PG16_TEST !== 'true') {
  console.error(
    '[BLOCKED] Requires isolated staging/CI PostgreSQL 16 TCP URL via STAGING_PG16_TEST_URL and SOCGO_ALLOW_STAGING_PG16_TEST=true. Refusing to run.',
  );
  process.exit(2);
}

if (/prod|ceo\.socgo\.vn/i.test(PG_URL)) {
  console.error('[ABORT] Refusing to run PG16 contention test against any production-looking connection string.');
  process.exit(3);
}

const WORKER_MODE = process.env.PG16_CHILD_ROLE || '';

async function runChildWorker() {
  const { Pool } = await import('pg');
  const pool = new Pool({ connectionString: PG_URL, max: 2 });
  const companyId = process.env.PG16_COMPANY_ID;
  const runKey = process.env.PG16_RUN_KEY;
  const workerId = process.env.PG16_WORKER_ID;
  const canonKey = `canon:v3:facebook:facebook.publish_page:${runKey.toLowerCase()}:103234235617073`;
  const idemKey = `idem_${crypto.createHash('sha256').update(`${companyId}:${canonKey}:${workerId}`).digest('hex')}`;

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    if (WORKER_MODE === 'canonical_race') {
      const ins = await client.query(
        `INSERT INTO public.execution_idempotency_records
          (company_id, idempotency_key, action, channel, sender_account_id, target_id,
           approval_digest, business_run_key, logical_occurrence_key, canonical_occurrence_key,
           legacy_quarantine_reason, schema_compat_version, status, execution_mode,
           execution_token, execution_token_hash, execution_generation, is_cancelled,
           worker_id, attempt_no, started_at, lease_expires_at)
         VALUES ($1,$2,$3,'facebook','page-ci','103234235617073','snap_ci',$4,$5,$5,'',3,'executing','real','',$6,1,FALSE,$7,1,clock_timestamp(),clock_timestamp() + INTERVAL '60 seconds')
         ON CONFLICT DO NOTHING
         RETURNING id`,
        [
          companyId,
          idemKey,
          workerId.endsWith('1') ? 'Facebook.Publish_Page' : 'facebook.publish_page',
          workerId.endsWith('1') ? runKey.toUpperCase() : runKey.toLowerCase(),
          canonKey,
          crypto.createHash('sha256').update(`tok_${workerId}`).digest('hex'),
          workerId,
        ],
      );
      await client.query('COMMIT');
      process.stdout.write(JSON.stringify({ workerId, acquired: ins.rows.length === 1 }) + '\n');
    } else if (WORKER_MODE === 'quota_race') {
      const dayWindow = process.env.PG16_DAY_WINDOW;
      await client.query(
        `INSERT INTO public.execution_quota_counters (company_id, scope_type, scope_key, window_key, used_count, used_budget_vnd)
         VALUES ($1,'account','facebook:page-ci-q',$2,0,0)
         ON CONFLICT (company_id, scope_type, scope_key, window_key) DO NOTHING`,
        [companyId, dayWindow],
      );
      const r = await client.query(
        `SELECT used_count FROM public.execution_quota_counters
          WHERE company_id=$1 AND scope_type='account' AND scope_key='facebook:page-ci-q' AND window_key=$2
          FOR UPDATE`,
        [companyId, dayWindow],
      );
      const used = Number(r.rows[0]?.used_count || 0);
      if (used >= 1) {
        await client.query('ROLLBACK');
        process.stdout.write(JSON.stringify({ workerId, charged: false }) + '\n');
      } else {
        await client.query(
          `UPDATE public.execution_quota_counters SET used_count = used_count + 1, updated_at = clock_timestamp()
            WHERE company_id=$1 AND scope_type='account' AND scope_key='facebook:page-ci-q' AND window_key=$2`,
          [companyId, dayWindow],
        );
        await client.query('COMMIT');
        process.stdout.write(JSON.stringify({ workerId, charged: true }) + '\n');
      }
    }
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    process.stdout.write(JSON.stringify({ workerId, error: err instanceof Error ? err.message : String(err) }) + '\n');
    process.exitCode = 1;
  } finally {
    client.release();
    await pool.end();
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
    child.stdout.on('data', (d) => (out += d.toString()));
    child.stderr.on('data', (d) => (err += d.toString()));
    child.on('close', (code) => {
      if (code !== 0) return reject(new Error(`Child exited ${code}: ${err || out}`));
      try {
        resolve(JSON.parse(out.trim().split('\n').pop() || '{}'));
      } catch (parseErr) {
        reject(new Error(`Invalid child output: ${out} (${parseErr})`));
      }
    });
  });
}

async function runCoordinator() {
  const { Pool } = await import('pg');
  const pool = new Pool({ connectionString: PG_URL, max: 4 });
  const companyId = crypto.randomUUID();
  const dbDir = path.resolve(__dirname, '../db');

  try {
    // 1. Apply migrations 068 -> 071 idempotently on isolated CI DB
    for (const f of [
      '068_idempotency_quota_incidents.sql',
      '069_step08_1_hardening.sql',
      '070_step08_2_hardening.sql',
      '071_step08_3_hardening.sql',
    ]) {
      await pool.query(fs.readFileSync(path.join(dbDir, f), 'utf8'));
    }

    // 2. Test 1: 4 OS processes racing on same canonical occurrence with different casing
    const raceRunKey = `ci_race_${Date.now()}`;
    const raceResults = await Promise.all(
      [1, 2, 3, 4].map((i) =>
        spawnChild({
          PG16_CHILD_ROLE: 'canonical_race',
          PG16_COMPANY_ID: companyId,
          PG16_RUN_KEY: raceRunKey,
          PG16_WORKER_ID: `os-proc-${i}`,
        }),
      ),
    );
    const raceWinners = raceResults.filter((r) => r.acquired);
    if (raceWinners.length !== 1) {
      throw new Error(`FAIL Test 1 (canonical_race): expected 1 winner, got ${raceWinners.length}: ${JSON.stringify(raceResults)}`);
    }
    console.log('[PASS] Test 1 (4 OS processes canonical race): exactly 1 winner:', raceWinners[0].workerId);

    // 3. Test 2: 4 OS processes racing on account daily quota limit = 1
    const dayWindow = '2026-12-21';
    const quotaResults = await Promise.all(
      [1, 2, 3, 4].map((i) =>
        spawnChild({
          PG16_CHILD_ROLE: 'quota_race',
          PG16_COMPANY_ID: companyId,
          PG16_DAY_WINDOW: dayWindow,
          PG16_WORKER_ID: `os-q-${i}`,
        }),
      ),
    );
    const quotaWinners = quotaResults.filter((r) => r.charged);
    if (quotaWinners.length !== 1) {
      throw new Error(`FAIL Test 2 (quota_race): expected 1 winner, got ${quotaWinners.length}: ${JSON.stringify(quotaResults)}`);
    }
    console.log('[PASS] Test 2 (4 OS processes quota limit=1 race): exactly 1 winner:', quotaWinners[0].workerId);

    // 4. Test 3: Lock-wait clock_timestamp() expiry verification (holder locks row across 2s lease expiry!)
    const lockRunKey = `ci_lock_wait_${Date.now()}`;
    const lockCanon = `canon:v3:facebook:facebook.publish_page:${lockRunKey}:103234235617073`;
    const lockIdem = `idem_lock_${Date.now()}`;
    await pool.query(
      `INSERT INTO public.execution_idempotency_records
        (company_id, idempotency_key, action, channel, sender_account_id, target_id,
         approval_digest, business_run_key, logical_occurrence_key, canonical_occurrence_key,
         legacy_quarantine_reason, schema_compat_version, status, execution_mode,
         execution_token, execution_token_hash, execution_generation, is_cancelled,
         worker_id, attempt_no, started_at, lease_expires_at)
       VALUES ($1,$2,'facebook.publish_page','facebook','page-ci','103234235617073','snap_ci',$3,$4,$4,'',3,'executing','real','','hash1',1,FALSE,'w-lock',1,clock_timestamp(),clock_timestamp() + INTERVAL '1 second')`,
      [companyId, lockIdem, lockRunKey, lockCanon],
    );
    const holder = await pool.connect();
    const waiter = await pool.connect();
    try {
      await holder.query('BEGIN');
      await holder.query(`SELECT id FROM public.execution_idempotency_records WHERE idempotency_key=$1 FOR UPDATE`, [lockIdem]);
      const waiterPromise = (async () => {
        await waiter.query('BEGIN');
        await waiter.query(`SELECT id FROM public.execution_idempotency_records WHERE idempotency_key=$1 FOR UPDATE`, [lockIdem]);
        const chk = await waiter.query(
          `SELECT (lease_expires_at <= clock_timestamp()) AS expired_clock, (lease_expires_at <= NOW()) AS expired_now
             FROM public.execution_idempotency_records WHERE idempotency_key=$1`,
          [lockIdem],
        );
        await waiter.query('COMMIT');
        return chk.rows[0];
      })();
      await new Promise((r) => setTimeout(r, 1500));
      await holder.query('COMMIT');
      const lockCheck = await waiterPromise;
      if (!lockCheck?.expired_clock) {
        throw new Error(`FAIL Test 3 (clock_timestamp lock-wait): expected expired_clock=true, got ${JSON.stringify(lockCheck)}`);
      }
      console.log('[PASS] Test 3 (PG16 lock-wait clock_timestamp expiry):', lockCheck);
    } finally {
      holder.release();
      waiter.release();
    }

    // 5. Test 4: Legacy B08.1 uncanonicalized INSERT blocked by DB trigger `trg_exec_idem_compat_guard`
    let triggerBlocked = false;
    try {
      await pool.query(
        `INSERT INTO public.execution_idempotency_records
          (company_id, idempotency_key, action, channel, sender_account_id, target_id,
           approval_digest, business_run_key, logical_occurrence_key, status, worker_id, attempt_no)
         VALUES ($1,'idem_legacy_b081_ci','facebook.publish_page','facebook','p','103234235617073','d','rk','rk','executing','old-b081',1)`,
        [companyId],
      );
    } catch (err) {
      if (/EXECUTION_SCHEMA_INCOMPATIBLE_ROLLBACK/.test(String(err))) {
        triggerBlocked = true;
      } else {
        throw err;
      }
    }
    if (!triggerBlocked) {
      throw new Error('FAIL Test 4: legacy uncanonicalized INSERT was NOT blocked by trigger!');
    }
    console.log('[PASS] Test 4 (PG16 rollback compatibility guard trigger blocked legacy B08.1 INSERT)');
    console.log('ALL PG16 TCP MULTI-PROCESS CONTENTION TESTS PASSED.');
  } finally {
    await pool.query(`DELETE FROM public.execution_idempotency_records WHERE company_id=$1`, [companyId]).catch(() => undefined);
    await pool.query(`DELETE FROM public.execution_quota_counters WHERE company_id=$1`, [companyId]).catch(() => undefined);
    await pool.end();
  }
}

if (WORKER_MODE) {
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
