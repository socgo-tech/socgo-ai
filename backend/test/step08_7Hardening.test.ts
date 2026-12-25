import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { PoolClient } from 'pg';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { config } from '../src/config.js';
import * as pgClient from '../src/db/pgClient.js';
import * as emergencyService from '../src/emergency/emergencyService.js';
import {
  acquireExecutionSlot,
  completeExecutionSlot,
  getQuotaCounterSnapshot,
  memoryExecutionControlStore,
  recheckLiveQuotaLimits,
  recoverStaleExecutingSlots,
  runControlledExternalExecution,
  verifyActiveExecutionLease,
  verifyExecutionSchemaReadiness,
  vnDayWindowKey,
  vnMonthWindowKey,
} from '../src/execution/idempotencyEngine.js';
import { reconcileIncident } from '../src/execution/incidentService.js';
import { approvalSnapshotStore } from '../src/policy/approvalBinding.js';
import { clearInMemoryBrowserLeasesForTest } from '../src/social/browserJobs.js';
import { resumeFacebookWorker } from '../src/social/facebookPublisher.js';

const REPO_ROOT = path.resolve(__dirname, '../..');
const MIGRATION_067_PATH = path.resolve(__dirname, '../db/067_approval_execution_snapshots.sql');
const MIGRATION_068_PATH = path.resolve(__dirname, '../db/068_idempotency_quota_incidents.sql');
const MIGRATION_069_PATH = path.resolve(__dirname, '../db/069_step08_1_hardening.sql');
const MIGRATION_070_PATH = path.resolve(__dirname, '../db/070_step08_2_hardening.sql');
const MIGRATION_071_PATH = path.resolve(__dirname, '../db/071_step08_3_hardening.sql');
const MIGRATION_072_PATH = path.resolve(__dirname, '../db/072_step08_4_hardening.sql');
const MIGRATION_073_PATH = path.resolve(__dirname, '../db/073_step08_5_hardening.sql');
const MIGRATION_074_PATH = path.resolve(__dirname, '../db/074_step08_6_hardening.sql');
const MIGRATION_075_PATH = path.resolve(__dirname, '../db/075_step08_7_hardening.sql');
const MIGRATION_076_PATH = path.resolve(__dirname, '../db/076_step08_7b_commit_and_grants.sql');

function readGitBlob(spec: string): string {
  return execFileSync('git', ['-C', REPO_ROOT, 'show', spec], { encoding: 'utf8' });
}

async function createPgliteHarness(
  dataDir: string,
  opts?: { stopAfterMigration?: '071' | '074' | '075' },
) {
  const pg = new PGlite(dataDir);
  await pg.exec(`
    CREATE TABLE IF NOT EXISTS public.companies (
      id UUID PRIMARY KEY,
      name TEXT NOT NULL DEFAULT 'SocGO Test'
    );
    INSERT INTO public.companies (id, name) VALUES ('${config.defaultCompanyId}', 'SocGO Test') ON CONFLICT DO NOTHING;
    CREATE TABLE IF NOT EXISTS public.company_settings (
      company_id UUID PRIMARY KEY,
      email_global_paused BOOLEAN NOT NULL DEFAULT FALSE,
      zalo_global_paused BOOLEAN NOT NULL DEFAULT FALSE,
      emergency_stop BOOLEAN NOT NULL DEFAULT FALSE,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS public.tasks (
      id UUID PRIMARY KEY,
      company_id UUID NOT NULL,
      title TEXT NOT NULL DEFAULT 'Test Task',
      status TEXT NOT NULL DEFAULT 'queued',
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS public.approvals (
      id UUID PRIMARY KEY,
      company_id UUID NOT NULL,
      title TEXT NOT NULL DEFAULT 'Test',
      content TEXT NOT NULL DEFAULT '',
      plan_version INT NOT NULL DEFAULT 1,
      level TEXT NOT NULL DEFAULT 'red',
      status TEXT NOT NULL DEFAULT 'approved',
      decided_at TIMESTAMPTZ DEFAULT NOW(),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS public.social_accounts (
      id UUID PRIMARY KEY,
      company_id UUID NOT NULL,
      platform TEXT NOT NULL DEFAULT 'facebook',
      name TEXT NOT NULL DEFAULT 'Page',
      external_id TEXT NOT NULL DEFAULT '',
      account_url TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'active',
      auto_publish BOOLEAN NOT NULL DEFAULT TRUE,
      require_approval BOOLEAN NOT NULL DEFAULT TRUE,
      daily_limit INT NOT NULL DEFAULT 5,
      config_json JSONB NOT NULL DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS public.social_posts (
      id UUID PRIMARY KEY,
      company_id UUID NOT NULL,
      task_id UUID,
      approval_id UUID,
      platform TEXT NOT NULL DEFAULT 'facebook',
      social_account_id UUID,
      caption TEXT NOT NULL DEFAULT '',
      media_urls JSONB NOT NULL DEFAULT '[]'::jsonb,
      status TEXT NOT NULL DEFAULT 'scheduled',
      scheduled_at TIMESTAMPTZ,
      published_at TIMESTAMPTZ,
      published_url TEXT NOT NULL DEFAULT '',
      external_post_id TEXT NOT NULL DEFAULT '',
      last_error TEXT NOT NULL DEFAULT '',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS public.social_browser_jobs (
      id UUID PRIMARY KEY,
      company_id UUID NOT NULL,
      post_id UUID,
      task_id UUID,
      platform TEXT NOT NULL DEFAULT 'facebook',
      target_url TEXT NOT NULL DEFAULT '',
      caption TEXT NOT NULL DEFAULT '',
      media_paths JSONB NOT NULL DEFAULT '[]'::jsonb,
      status TEXT NOT NULL DEFAULT 'queued',
      worker_name TEXT NOT NULL DEFAULT '',
      claimed_at TIMESTAMPTZ,
      finished_at TIMESTAMPTZ,
      result_url TEXT NOT NULL DEFAULT '',
      screenshot_url TEXT NOT NULL DEFAULT '',
      error_message TEXT NOT NULL DEFAULT '',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS public.audit_logs (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      company_id UUID NOT NULL,
      actor_type TEXT NOT NULL DEFAULT 'system',
      actor_id TEXT NOT NULL DEFAULT '',
      actor_name TEXT NOT NULL DEFAULT '',
      action TEXT NOT NULL,
      entity_type TEXT NOT NULL DEFAULT '',
      entity_id TEXT NOT NULL DEFAULT '',
      detail JSONB NOT NULL DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  await pg.exec(fs.readFileSync(MIGRATION_067_PATH, 'utf8'));
  await pg.exec(fs.readFileSync(MIGRATION_068_PATH, 'utf8'));
  await pg.exec(fs.readFileSync(MIGRATION_069_PATH, 'utf8'));
  await pg.exec(fs.readFileSync(MIGRATION_070_PATH, 'utf8'));
  await pg.exec(fs.readFileSync(MIGRATION_071_PATH, 'utf8'));
  if (opts?.stopAfterMigration !== '071') {
    await pg.exec(fs.readFileSync(MIGRATION_072_PATH, 'utf8'));
    await pg.exec(fs.readFileSync(MIGRATION_073_PATH, 'utf8'));
    await pg.exec(fs.readFileSync(MIGRATION_074_PATH, 'utf8'));
    if (opts?.stopAfterMigration !== '074' && fs.existsSync(MIGRATION_075_PATH)) {
      await pg.exec(fs.readFileSync(MIGRATION_075_PATH, 'utf8'));
      if (opts?.stopAfterMigration !== '075' && fs.existsSync(MIGRATION_076_PATH)) {
        await pg.exec(fs.readFileSync(MIGRATION_076_PATH, 'utf8'));
      }
    }
  }
  await pg.query(
    `INSERT INTO public.company_settings (company_id, email_global_paused, zalo_global_paused, emergency_stop)
     VALUES ($1, FALSE, FALSE, FALSE) ON CONFLICT (company_id) DO NOTHING`,
    [config.defaultCompanyId],
  );

  let queue = Promise.resolve();
  const acquireLock = (): Promise<() => void> => {
    let release!: () => void;
    const next = new Promise<void>((r) => {
      release = r;
    });
    const prev = queue;
    queue = prev.then(() => next);
    return prev.then(() => release);
  };

  const execQuery = async (sql: string, params?: unknown[]) => {
    const res = await pg.query(sql, params as unknown[] | undefined);
    return { rows: res.rows, rowCount: res.affectedRows ?? res.rows.length };
  };

  const pool = {
    query: async (sql: string, params?: unknown[]) => {
      const release = await acquireLock();
      try {
        return await execQuery(sql, params);
      } finally {
        release();
      }
    },
    connect: async () => {
      const release = await acquireLock();
      let released = false;
      return {
        query: (sql: string, params?: unknown[]) => execQuery(sql, params),
        release: () => {
          if (!released) {
            released = true;
            release();
          }
        },
      } as unknown as PoolClient;
    },
  };
  return { pg, pool };
}

describe('Step 08.7/48 Bounded Final Gate Repair Suite (K01–K02)', () => {
  let tmpDir: string;
  let activePg: { close: () => Promise<void> } | null = null;
  let savedDatabaseUrl: string;
  let savedSocgoEnv: string | undefined;
  let savedDryRun: string | undefined;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'socgo-b087-'));
    savedDatabaseUrl = config.databaseUrl;
    savedSocgoEnv = process.env.SOCGO_ENV;
    savedDryRun = process.env.DRY_RUN;
    process.env.SOCGO_ENV = 'production';
    process.env.DRY_RUN = 'false';
    memoryExecutionControlStore.clear();
    approvalSnapshotStore.clear();
    clearInMemoryBrowserLeasesForTest();
    resumeFacebookWorker();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    (config as { databaseUrl: string }).databaseUrl = savedDatabaseUrl;
    if (savedSocgoEnv === undefined) delete process.env.SOCGO_ENV;
    else process.env.SOCGO_ENV = savedSocgoEnv;
    if (savedDryRun === undefined) delete process.env.DRY_RUN;
    else process.env.DRY_RUN = savedDryRun;
    if (activePg) {
      await activePg.close().catch(() => undefined);
      activePg = null;
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  // ===========================================================================
  // K01-1: Synthetic PG client lock-wait crossing VN midnight (23:59:59 -> 00:00:01)
  //        & month boundary (Dec 31 23:59:59 -> Jan 1 00:00:01) while lease is STILL valid!
  // ===========================================================================
  it('K01-1: Lock-wait crossing VN daily midnight or monthly boundary during recheckLiveQuotaLimits rolls back with QUOTA_WINDOW_ROLLED_OVER (0 orphan reservation/counter, 0 dispatch), while same-window & cooldown-only positive controls work', async () => {
    const { pg, pool } = await createPgliteHarness(path.join(tmpDir, 'pg-k01-1'));
    activePg = pg;
    (config as { databaseUrl: string }).databaseUrl = 'postgres://pglite:isolated@127.0.0.1:5432/socgo_test';
    vi.spyOn(emergencyService, 'readEmergencyStopState').mockResolvedValue({ state: 'inactive' });

    const companyId = config.defaultCompanyId;
    const preMidnightIso = '2026-12-25T16:59:59.000Z'; // 2026-12-25 23:59:59 VN
    const preMidnightMs = new Date(preMidnightIso).getTime();
    const postMidnightIso = '2026-12-25T17:00:01.000Z'; // 2026-12-26 00:00:01 VN (+2s, lease still has +58s!)
    const postMidnightMs = new Date(postMidnightIso).getTime();
    const oldDayWin = vnDayWindowKey(preMidnightMs); // 2026-12-25
    const newDayWin = vnDayWindowKey(postMidnightMs); // 2026-12-26
    expect(oldDayWin).toBe('2026-12-25');
    expect(newDayWin).toBe('2026-12-26');

    vi.spyOn(pgClient, 'getPool').mockReturnValue(pool as unknown as ReturnType<typeof pgClient.getPool>);

    // 1) Acquire active valid A1 at 23:59:59 VN with NO daily quota yet (lease valid for +60s -> 00:00:59 VN)
    const slotDaily = await acquireExecutionSlot({
      companyId,
      action: 'facebook.publish_page',
      channel: 'facebook',
      senderAccountId: 'acc-k01-day',
      targetId: '103234235617073',
      approvalDigest: 'd-k01-day',
      businessRunKey: 'k01:day:1',
      workerId: 'w-k01-day',
      leaseTtlMs: 60_000,
      quota: { nowMs: preMidnightMs },
    });
    expect(slotDaily.acquired).toBe(true);
    if (!slotDaily.acquired) return;

    // Helper: synthetic PG client that returns preLockTime BEFORE quota counter FOR UPDATE lock,
    // and advances simulated DB clock_timestamp() to postLockTime AFTER quota counter FOR UPDATE lock!
    const makeClockShiftPool = (preIso: string, postIso: string, opts?: { expireLeaseAtCas?: boolean; slotId?: string }) => {
      const preMs = new Date(preIso).getTime();
      const postMs = new Date(postIso).getTime();
      let committedCount = 0;
      let rolledBackCount = 0;
      let dbNowHits = 0;
      const wrappedPool = {
        getStats: () => ({ committedCount, rolledBackCount, dbNowHits }),
        query: (sql: string, params?: unknown[]) => pool.query(sql, params),
        connect: async () => {
          const realClient = await pool.connect();
          let quotaLocked = false;
          return {
            query: async (sql: string, params?: unknown[]) => {
              if (/^\s*COMMIT\s*$/i.test(sql)) {
                committedCount += 1;
                return realClient.query(sql, params);
              }
              if (/^\s*ROLLBACK\s*$/i.test(sql)) {
                rolledBackCount += 1;
                return realClient.query(sql, params);
              }
              if (/FROM\s+public\.execution_quota_counters[\s\S]*FOR\s+UPDATE/i.test(sql)) {
                const res = await realClient.query(sql, params);
                quotaLocked = true; // Simulate lock-wait crossing VN midnight/month boundary!
                if (opts?.expireLeaseAtCas && opts.slotId) {
                  await realClient.query(
                    `UPDATE public.execution_idempotency_records SET lease_expires_at = $2::timestamptz WHERE id=$1`,
                    [opts.slotId, new Date(postMs - 10_000).toISOString()],
                  );
                }
                return res;
              }
              // Intercept DB clock_timestamp() queries in resolvePgNowMs (`SELECT clock_timestamp() AS db_now`) and final CAS!
              if (/SELECT\s+clock_timestamp\(\)\s+AS\s+db_now/i.test(sql)) {
                dbNowHits += 1;
                const activeIso = quotaLocked ? postIso : preIso;
                return { rows: [{ db_now: activeIso }], rowCount: 1 };
              }
              if (/clock_timestamp\(\)/i.test(sql) && /UPDATE\s+public\.execution_idempotency_records/i.test(sql)) {
                const activeIso = quotaLocked ? postIso : preIso;
                const rewritten = sql.replace(/clock_timestamp\(\)/gi, `'${activeIso}'::timestamptz`);
                return realClient.query(rewritten, params);
              }
              return realClient.query(sql, params);
            },
            release: () => realClient.release(),
          } as unknown as PoolClient;
        },
      };
      return wrappedPool;
    };

    // --- K01 DAILY ROLLOVER DURING QUOTA LOCK WAIT (exact independent repro!) ---
    const dailyShiftPool = makeClockShiftPool(preMidnightIso, postMidnightIso);
    vi.spyOn(pgClient, 'getPool').mockReturnValue(dailyShiftPool as unknown as ReturnType<typeof pgClient.getPool>);

    const dayRes = await recheckLiveQuotaLimits({
      companyId,
      channel: 'facebook',
      senderAccountId: 'acc-k01-day',
      executionMode: 'real',
      liveQuota: { accountDailyLimit: 1 }, // NO test nowMs -> uses DB clock_timestamp()!
      idempotencyId: slotDaily.record.id,
      idempotencyKey: slotDaily.record.idempotency_key,
      attemptNo: slotDaily.record.attempt_no,
      executionGeneration: slotDaily.record.execution_generation,
      executionToken: slotDaily.executionToken,
      workerId: 'w-k01-day',
    });

    // RED on B08.6: returns ok=true & commits old 2026-12-25 reservation even though post-lock clock is 2026-12-26!
    // GREEN on B08.7: MUST deny with QUOTA_WINDOW_ROLLED_OVER, 0 COMMIT, 0 reservations, 0 counter!
    expect(dayRes.ok).toBe(false);
    if (!dayRes.ok) {
      expect(dayRes.code).toBe('QUOTA_WINDOW_ROLLED_OVER');
    }
    expect(dailyShiftPool.getStats().committedCount).toBe(0);
    expect(dailyShiftPool.getStats().rolledBackCount).toBeGreaterThanOrEqual(1);
    expect(dailyShiftPool.getStats().dbNowHits).toBeGreaterThanOrEqual(2);

    vi.spyOn(pgClient, 'getPool').mockReturnValue(pool as unknown as ReturnType<typeof pgClient.getPool>);
    const oldDayCounter = await getQuotaCounterSnapshot({
      companyId,
      scopeType: 'account',
      scopeKey: 'facebook:acc-k01-day',
      windowKey: oldDayWin,
    });
    const newDayCounter = await getQuotaCounterSnapshot({
      companyId,
      scopeType: 'account',
      scopeKey: 'facebook:acc-k01-day',
      windowKey: newDayWin,
    });
    expect(oldDayCounter.used_count).toBe(0);
    expect(newDayCounter.used_count).toBe(0);
    const dayResRows = await pg.query<{ id: string }>(
      `SELECT id FROM public.execution_quota_reservations WHERE idempotency_id=$1`,
      [slotDaily.record.id],
    );
    expect(dayResRows.rows.length).toBe(0);

    // --- K01 MONTHLY BUDGET BOUNDARY ROLLOVER DURING QUOTA LOCK WAIT (Dec 31 23:59:59 -> Jan 1 00:00:01 VN) ---
    const preMonthIso = '2026-12-31T16:59:59.000Z'; // 2026-12-31 23:59:59 VN -> 2026-12
    const postMonthIso = '2026-12-31T17:00:01.000Z'; // 2027-01-01 00:00:01 VN -> 2027-01
    const preMonthMs = new Date(preMonthIso).getTime();
    const oldMonthWin = vnMonthWindowKey(preMonthMs); // 2026-12

    const slotMonth = await acquireExecutionSlot({
      companyId,
      action: 'facebook.publish_page',
      channel: 'facebook',
      senderAccountId: 'acc-k01-month',
      targetId: '103234235617073',
      approvalDigest: 'd-k01-month',
      businessRunKey: 'k01:month:1',
      workerId: 'w-k01-month',
      leaseTtlMs: 60_000,
      quota: { nowMs: preMonthMs },
    });
    expect(slotMonth.acquired).toBe(true);
    if (!slotMonth.acquired) return;

    const monthShiftPool = makeClockShiftPool(preMonthIso, postMonthIso);
    vi.spyOn(pgClient, 'getPool').mockReturnValue(monthShiftPool as unknown as ReturnType<typeof pgClient.getPool>);
    const monthRes = await recheckLiveQuotaLimits({
      companyId,
      channel: 'facebook',
      senderAccountId: 'acc-k01-month',
      executionMode: 'real',
      liveQuota: { monthlyBudgetVnd: 100_000, estimatedCostVnd: 25_000 },
      idempotencyId: slotMonth.record.id,
      idempotencyKey: slotMonth.record.idempotency_key,
      attemptNo: slotMonth.record.attempt_no,
      executionGeneration: slotMonth.record.execution_generation,
      executionToken: slotMonth.executionToken,
      workerId: 'w-k01-month',
    });
    expect(monthRes.ok).toBe(false);
    if (!monthRes.ok) {
      expect(monthRes.code).toBe('QUOTA_WINDOW_ROLLED_OVER');
    }
    expect(monthShiftPool.getStats().committedCount).toBe(0);
    vi.spyOn(pgClient, 'getPool').mockReturnValue(pool as unknown as ReturnType<typeof pgClient.getPool>);
    const oldBudgetSnap = await getQuotaCounterSnapshot({
      companyId,
      scopeType: 'budget',
      scopeKey: 'company',
      windowKey: oldMonthWin,
    });
    expect(oldBudgetSnap.used_budget_vnd).toBe(0);

    // --- K01 ACTIVE RESERVATION CROSSING MIDNIGHT DURING LOCK WAIT -> ROLLBACK (no new charge, prior untouched) ---
    const slotExisting = await acquireExecutionSlot({
      companyId,
      action: 'facebook.publish_page',
      channel: 'facebook',
      senderAccountId: 'acc-k01-existing',
      targetId: '103234235617073',
      approvalDigest: 'd-k01-ex',
      businessRunKey: 'k01:existing:1',
      workerId: 'w-k01-ex',
      leaseTtlMs: 60_000,
      quota: { accountDailyLimit: 5, nowMs: preMidnightMs },
    });
    expect(slotExisting.acquired).toBe(true);
    if (!slotExisting.acquired) return;

    const exShiftPool = makeClockShiftPool(preMidnightIso, postMidnightIso);
    vi.spyOn(pgClient, 'getPool').mockReturnValue(exShiftPool as unknown as ReturnType<typeof pgClient.getPool>);
    const exRes = await recheckLiveQuotaLimits({
      companyId,
      channel: 'facebook',
      senderAccountId: 'acc-k01-existing',
      executionMode: 'real',
      liveQuota: { accountDailyLimit: 5 },
      idempotencyId: slotExisting.record.id,
      idempotencyKey: slotExisting.record.idempotency_key,
      attemptNo: slotExisting.record.attempt_no,
      executionGeneration: slotExisting.record.execution_generation,
      executionToken: slotExisting.executionToken,
      workerId: 'w-k01-ex',
    });
    expect(exRes.ok).toBe(false);
    if (!exRes.ok) {
      expect(exRes.code).toBe('QUOTA_WINDOW_ROLLED_OVER');
    }
    expect(exShiftPool.getStats().committedCount).toBe(0);

    // --- K01 POSITIVE CONTROL: SAME WINDOW (23:59:55 -> 23:59:58 VN) + REPEATED RECHECK -> +1 EXACT ---
    const samePreIso = '2026-12-25T16:59:55.000Z';
    const samePostIso = '2026-12-25T16:59:58.000Z';
    vi.spyOn(pgClient, 'getPool').mockReturnValue(pool as unknown as ReturnType<typeof pgClient.getPool>);
    const slotPos = await acquireExecutionSlot({
      companyId,
      action: 'facebook.publish_page',
      channel: 'facebook',
      senderAccountId: 'acc-k01-pos',
      targetId: '103234235617073',
      approvalDigest: 'd-k01-pos',
      businessRunKey: 'k01:pos:1',
      workerId: 'w-k01-pos',
      leaseTtlMs: 60_000,
      quota: { nowMs: new Date(samePreIso).getTime() },
    });
    expect(slotPos.acquired).toBe(true);
    if (!slotPos.acquired) return;

    const sameWinPool = makeClockShiftPool(samePreIso, samePostIso);
    vi.spyOn(pgClient, 'getPool').mockReturnValue(sameWinPool as unknown as ReturnType<typeof pgClient.getPool>);
    const pos1 = await recheckLiveQuotaLimits({
      companyId,
      channel: 'facebook',
      senderAccountId: 'acc-k01-pos',
      executionMode: 'real',
      liveQuota: { accountDailyLimit: 2 },
      idempotencyId: slotPos.record.id,
      idempotencyKey: slotPos.record.idempotency_key,
      attemptNo: slotPos.record.attempt_no,
      executionGeneration: slotPos.record.execution_generation,
      executionToken: slotPos.executionToken,
      workerId: 'w-k01-pos',
    });
    const pos2 = await recheckLiveQuotaLimits({
      companyId,
      channel: 'facebook',
      senderAccountId: 'acc-k01-pos',
      executionMode: 'real',
      liveQuota: { accountDailyLimit: 2 },
      idempotencyId: slotPos.record.id,
      idempotencyKey: slotPos.record.idempotency_key,
      attemptNo: slotPos.record.attempt_no,
      executionGeneration: slotPos.record.execution_generation,
      executionToken: slotPos.executionToken,
      workerId: 'w-k01-pos',
    });
    expect(pos1.ok).toBe(true);
    expect(pos2.ok).toBe(true);
    vi.spyOn(pgClient, 'getPool').mockReturnValue(pool as unknown as ReturnType<typeof pgClient.getPool>);
    const posSnap = await getQuotaCounterSnapshot({
      companyId,
      scopeType: 'account',
      scopeKey: 'facebook:acc-k01-pos',
      windowKey: oldDayWin,
    });
    expect(posSnap.used_count).toBe(1);

    // --- K01 COOLDOWN-ONLY SCOPE CROSSING MIDNIGHT (NO daily/monthly limit or reservation) -> ALLOWED (global cooldown semantics preserved!) ---
    const slotCdOnly = await acquireExecutionSlot({
      companyId,
      action: 'facebook.publish_page',
      channel: 'facebook',
      senderAccountId: 'acc-k01-cdonly',
      targetId: '103234235617073',
      approvalDigest: 'd-k01-cdonly',
      businessRunKey: 'k01:cdonly:1',
      workerId: 'w-k01-cdonly',
      leaseTtlMs: 60_000,
      quota: { nowMs: preMidnightMs },
    });
    expect(slotCdOnly.acquired).toBe(true);
    if (!slotCdOnly.acquired) return;
    const cdOnlyPool = makeClockShiftPool(preMidnightIso, postMidnightIso);
    vi.spyOn(pgClient, 'getPool').mockReturnValue(cdOnlyPool as unknown as ReturnType<typeof pgClient.getPool>);
    const cdOnlyRes = await recheckLiveQuotaLimits({
      companyId,
      channel: 'facebook',
      senderAccountId: 'acc-k01-cdonly',
      executionMode: 'real',
      liveQuota: { accountCooldownSec: 30 },
      idempotencyId: slotCdOnly.record.id,
      idempotencyKey: slotCdOnly.record.idempotency_key,
      attemptNo: slotCdOnly.record.attempt_no,
      executionGeneration: slotCdOnly.record.execution_generation,
      executionToken: slotCdOnly.executionToken,
      workerId: 'w-k01-cdonly',
    });
    expect(cdOnlyRes.ok).toBe(true);

    // --- K01 EXPIRED LEASE NEGATIVE CONTROL (same window, lease expires during quota lock wait -> ROLLBACK, 0 orphan!) ---
    vi.spyOn(pgClient, 'getPool').mockReturnValue(pool as unknown as ReturnType<typeof pgClient.getPool>);
    const slotExp = await acquireExecutionSlot({
      companyId,
      action: 'facebook.publish_page',
      channel: 'facebook',
      senderAccountId: 'acc-k01-exp',
      targetId: '103234235617073',
      approvalDigest: 'd-k01-exp',
      businessRunKey: 'k01:exp:1',
      workerId: 'w-k01-exp',
      leaseTtlMs: 60_000,
      quota: { nowMs: new Date(samePreIso).getTime() },
    });
    expect(slotExp.acquired).toBe(true);
    if (!slotExp.acquired) return;
    const expPool = makeClockShiftPool(samePreIso, samePostIso, { expireLeaseAtCas: true, slotId: slotExp.record.id });
    vi.spyOn(pgClient, 'getPool').mockReturnValue(expPool as unknown as ReturnType<typeof pgClient.getPool>);
    const expRes = await recheckLiveQuotaLimits({
      companyId,
      channel: 'facebook',
      senderAccountId: 'acc-k01-exp',
      executionMode: 'real',
      liveQuota: { accountDailyLimit: 5 },
      idempotencyId: slotExp.record.id,
      idempotencyKey: slotExp.record.idempotency_key,
      attemptNo: slotExp.record.attempt_no,
      executionGeneration: slotExp.record.execution_generation,
      executionToken: slotExp.executionToken,
      workerId: 'w-k01-exp',
    });
    expect(expRes.ok).toBe(false);
    if (!expRes.ok) {
      expect(expRes.code).toBe('EXECUTION_LEASE_INVALID_OR_EXPIRED');
    }
    vi.spyOn(pgClient, 'getPool').mockReturnValue(pool as unknown as ReturnType<typeof pgClient.getPool>);
    const expSnap = await getQuotaCounterSnapshot({
      companyId,
      scopeType: 'account',
      scopeKey: 'facebook:acc-k01-exp',
      windowKey: oldDayWin,
    });
    expect(expSnap.used_count).toBe(0);

    // --- K01 STAGE FENCE AFTER OUTBOUND CROSSED: midnight rollover at stage 2 holds unknown_result + retains prior quota (0 new charge, 0 stage-2 call!) ---
    const stage1Mock = vi.fn().mockResolvedValue('stage1-ok');
    const stage2Mock = vi.fn().mockResolvedValue('stage2-should-not-run');
    let stageCall = 0;
    await expect(
      runControlledExternalExecution({
        companyId,
        action: 'zalo.send_message',
        channel: 'zalo',
        senderAccountId: 'acc-k01-multi',
        targetId: 'u-k01-multi',
        approvalDigest: 'd-k01-multi',
        businessRunKey: 'k01:multi:1',
        workerId: 'w-k01-multi',
        leaseTtlMs: 60_000,
        quota: { accountDailyLimit: 5, nowMs: preMidnightMs },
        reverifyBeforeSend: async (slotRec, slotAuth) => {
          stageCall += 1;
          const clockForStage = stageCall === 1 ? preMidnightMs : postMidnightMs;
          return recheckLiveQuotaLimits({
            companyId,
            channel: 'zalo',
            senderAccountId: 'acc-k01-multi',
            executionMode: 'real',
            liveQuota: { accountDailyLimit: 5, nowMs: clockForStage },
            idempotencyId: slotAuth?.idempotencyId ?? slotRec?.id,
            idempotencyKey: slotAuth?.idempotencyKey ?? slotRec?.idempotency_key,
            attemptNo: slotAuth?.attemptNo ?? slotRec?.attempt_no,
            executionGeneration: slotAuth?.executionGeneration ?? slotRec?.execution_generation,
            executionToken: slotAuth?.executionToken,
            workerId: slotAuth?.workerId ?? slotRec?.worker_id,
            nowMs: clockForStage,
          });
        },
        fromCachedResult: () => 'cached',
        toSuccessMeta: () => ({ externalId: 'z-multi', payload: { ok: true } }),
        execute: async ({ markOutboundCrossed, verifyDispatchFence }) => {
          await stage1Mock();
          markOutboundCrossed();
          await verifyDispatchFence({ priorOutboundStepSent: true });
          return stage2Mock();
        },
      }),
    ).rejects.toMatchObject({ code: 'QUOTA_WINDOW_ROLLED_OVER' });
    expect(stage1Mock).toHaveBeenCalledTimes(1);
    expect(stage2Mock).toHaveBeenCalledTimes(0);
    // Prior committed Day-1 quota is RETAINED (1, not refunded & not double charged!) + incident opened!
    const multiSnapOld = await getQuotaCounterSnapshot({
      companyId,
      scopeType: 'account',
      scopeKey: 'zalo:acc-k01-multi',
      windowKey: oldDayWin,
    });
    const multiSnapNew = await getQuotaCounterSnapshot({
      companyId,
      scopeType: 'account',
      scopeKey: 'zalo:acc-k01-multi',
      windowKey: newDayWin,
    });
    expect(multiSnapOld.used_count).toBe(1);
    expect(multiSnapNew.used_count).toBe(0);
    const multiInc = await pg.query<{ incident_status: string; execution_state: string }>(
      `SELECT incident_status, execution_state FROM public.execution_incidents WHERE company_id=$1 AND sender_account_id='acc-k01-multi'`,
      [companyId],
    );
    expect(multiInc.rows[0]?.execution_state).toBe('unknown_result');

    // --- K01 FINAL SINGLE-QUERY LEASE FENCE CHECK: verifyActiveExecutionLease also blocks if VN day rolled over right before transport! ---
    const leaseRollCheck = await verifyActiveExecutionLease({
      companyId,
      idempotencyKey: slotPos.record.idempotency_key,
      executionToken: slotPos.executionToken,
      executionGeneration: slotPos.record.execution_generation,
      workerId: 'w-k01-pos',
      executionMode: 'real',
      nowMs: postMidnightMs,
    });
    expect(leaseRollCheck.ok).toBe(false);
    expect(leaseRollCheck.reason_code).toBe('QUOTA_WINDOW_ROLLED_OVER');
  }, 90_000);

  // ===========================================================================
  // K02-1: Non-superuser non-owner runtime role CANNOT bypass history immutability OR
  //        compat/kill-switch guards using custom GUCs; least-privilege grants & positive controls verified;
  //        historical upgrade 071 -> old 072 -> old 073 -> 074 -> 075 -> rerun 075 preserves data!
  // ===========================================================================
  it('K02-1: Custom migration GUCs CANNOT authorize history DELETE or compat/kill-switch bypass for non-superuser non-owner runtime role; least-privilege grants + normal lifecycle + 071->075 upgrade verified', async () => {
    const { pg, pool } = await createPgliteHarness(path.join(tmpDir, 'pg-k02-1'), {
      stopAfterMigration: '071',
    });
    activePg = pg;
    (config as { databaseUrl: string }).databaseUrl = 'postgres://pglite:isolated@127.0.0.1:5432/socgo_test';
    vi.spyOn(pgClient, 'getPool').mockReturnValue(pool as unknown as ReturnType<typeof pgClient.getPool>);
    vi.spyOn(emergencyService, 'readEmergencyStopState').mockResolvedValue({ state: 'inactive' });

    const companyId = config.defaultCompanyId;

    // 1) Seed historical ambiguous & valid rows at 071, then run real chain:
    //    071 -> git show 6230bb8f:072 -> git show 5a8250ee:073 -> 074 -> 075 -> rerun 075!
    const ambId = crypto.randomUUID();
    const goodRealId = crypto.randomUUID();
    await pg.query(
      `INSERT INTO public.execution_idempotency_records
        (id, company_id, idempotency_key, action, channel, sender_account_id, target_id,
         approval_digest, business_run_key, logical_occurrence_key, canonical_occurrence_key,
         schema_compat_version, status, execution_mode, external_id, result_url, result_payload, worker_id, attempt_no)
       VALUES
        ($1,$3,'idem_k02_amb','facebook.publish_page','facebook','p1','103234','d1','k02:amb','k02:amb','canon:v3:facebook:facebook.publish_page:k02:amb:103234',3,'succeeded','simulated','','','{}'::jsonb,'w1',1),
        ($2,$3,'idem_k02_real','facebook.publish_page','facebook','p1','103234','d2','k02:real','k02:real','canon:v3:facebook:facebook.publish_page:k02:real:103234',3,'succeeded','real','fb_k02_ok','','{}'::jsonb,'w1',1)`,
      [ambId, goodRealId, companyId],
    );
    await pg.query(
      `INSERT INTO public.execution_quota_counters (company_id, scope_type, scope_key, window_key, used_count, used_budget_vnd)
       VALUES ($1, 'account', 'facebook:p1', '2026-12-25', 4, 0)`,
      [companyId],
    );

    const orig072Sql = readGitBlob('6230bb8ff57d0a7e68ee36fca0834e6a05015529:backend/db/072_step08_4_hardening.sql');
    const orig073Sql = readGitBlob('5a8250ee287882fdcce47b48d51aa12997e1d3e8:backend/db/073_step08_5_hardening.sql');
    await pg.exec(orig072Sql);
    await pg.exec(orig073Sql);
    await pg.exec(fs.readFileSync(MIGRATION_074_PATH, 'utf8'));
    if (fs.existsSync(MIGRATION_075_PATH)) {
      const sql075 = fs.readFileSync(MIGRATION_075_PATH, 'utf8');
      await pg.exec(sql075);
      await pg.exec(sql075); // idempotent rerun!
    }

    // Verify mode provenance & conservative counter preserved across full upgrade 071->075!
    const provCheck = await pg.query<{ id: string; execution_mode: string; legacy_quarantine_reason: string }>(
      `SELECT id, execution_mode, legacy_quarantine_reason FROM public.execution_idempotency_records WHERE id IN ($1,$2)`,
      [ambId, goodRealId],
    );
    const provMap = new Map(provCheck.rows.map((r) => [r.id, r]));
    expect(provMap.get(ambId)?.execution_mode).toBe('legacy_unknown');
    expect(provMap.get(goodRealId)?.execution_mode).toBe('real');
    const qPreserved = await getQuotaCounterSnapshot({
      companyId,
      scopeType: 'account',
      scopeKey: 'facebook:p1',
      windowKey: '2026-12-25',
    });
    expect(qPreserved.used_count).toBe(4);

    // Seed a finalized execution + attempt history row before testing runtime role restrictions
    const seedSlot = await acquireExecutionSlot({
      companyId,
      action: 'facebook.publish_page',
      channel: 'facebook',
      senderAccountId: 'acc-k02-seed',
      targetId: '103234235617073',
      approvalDigest: 'd-k02-seed',
      businessRunKey: 'k02:seed:1',
      workerId: 'w-k02-seed',
    });
    expect(seedSlot.acquired).toBe(true);
    if (!seedSlot.acquired) return;
    await completeExecutionSlot({
      companyId,
      idempotencyKey: seedSlot.record.idempotency_key,
      executionToken: seedSlot.executionToken,
      executionGeneration: seedSlot.record.execution_generation,
      workerId: 'w-k02-seed',
      status: 'succeeded',
      externalId: 'fb_seed_ok',
    });
    const histBefore = await pg.query<{ id: string; sender_account_id: string; status: string }>(
      `SELECT id, sender_account_id, status FROM public.execution_attempt_history WHERE idempotency_id=$1`,
      [seedSlot.record.id],
    );
    expect(histBefore.rows.length).toBe(1);
    const histRowId = histBefore.rows[0].id;

    // 2) Create TWO distinct non-superuser roles (admin setup, strictly separate from runtime test!):
    //    - `socgo_app_runtime`: least-privilege application runtime role (NO DELETE/TRUNCATE on history/evidence, NO owner membership)
    //    - `socgo_excess_dml_probe`: non-superuser non-owner role WITH DELETE granted on attempt_history
    //      ONLY to prove the trigger itself no longer has ANY GUC DELETE bypass even if grants were misconfigured!
    await pg.exec(`
      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'socgo_app_runtime') THEN
          CREATE ROLE socgo_app_runtime NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
        END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'socgo_excess_dml_probe') THEN
          CREATE ROLE socgo_excess_dml_probe NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
        END IF;
      END $$;
      GRANT USAGE ON SCHEMA public TO socgo_app_runtime, socgo_excess_dml_probe;
      GRANT SELECT, INSERT, UPDATE ON public.execution_idempotency_records TO socgo_app_runtime, socgo_excess_dml_probe;
      GRANT SELECT, INSERT, UPDATE ON public.execution_idempotency_aliases TO socgo_app_runtime;
      GRANT SELECT, INSERT, UPDATE ON public.execution_quota_counters TO socgo_app_runtime;
      GRANT SELECT, INSERT, UPDATE ON public.execution_quota_reservations TO socgo_app_runtime;
      GRANT SELECT, INSERT, UPDATE ON public.execution_incidents TO socgo_app_runtime;
      GRANT SELECT, INSERT, UPDATE ON public.execution_retry_grants TO socgo_app_runtime;
      GRANT SELECT, INSERT, UPDATE (status, external_id, result_url, error_code, error_message, finished_at, updated_at)
        ON public.execution_attempt_history TO socgo_app_runtime;
      GRANT SELECT, INSERT ON public.execution_reconciliation_evidences TO socgo_app_runtime;
      GRANT SELECT, INSERT ON public.execution_incident_audit_logs TO socgo_app_runtime;
      GRANT SELECT, INSERT, UPDATE ON public.execution_incident_outbox TO socgo_app_runtime;
      GRANT SELECT ON public.execution_schema_guard TO socgo_app_runtime, socgo_excess_dml_probe;
      GRANT SELECT, INSERT, UPDATE ON public.audit_logs TO socgo_app_runtime;
      GRANT SELECT ON public.company_settings TO socgo_app_runtime;
      -- Probe role intentionally given DELETE on history to verify trigger removes GUC DELETE hole!
      GRANT SELECT, DELETE ON public.execution_attempt_history TO socgo_excess_dml_probe;
      GRANT SELECT, DELETE ON public.execution_idempotency_records TO socgo_excess_dml_probe;
    `);

    // 3) PROVE TRIGGER-LEVEL GUC DELETE HOLE IS CLOSED (RED on B08.6 074 -> GREEN on B08.7 075!):
    //    Non-superuser non-owner probe role sets `socgo.migration_074_active = 'true'` and attempts DELETE on history!
    await pg.exec('BEGIN; SET LOCAL ROLE socgo_excess_dml_probe;');
    const probeWho = await pg.query<{ cu: string; sup: boolean; is_owner: boolean }>(
      `SELECT current_user AS cu,
              (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) AS sup,
              pg_has_role(current_user, (SELECT relowner FROM pg_class WHERE oid = 'public.execution_attempt_history'::regclass), 'MEMBER') AS is_owner`,
    );
    expect(probeWho.rows[0]?.cu).toBe('socgo_excess_dml_probe');
    expect(probeWho.rows[0]?.sup).toBe(false);
    expect(probeWho.rows[0]?.is_owner).toBe(false);

    await pg.exec(`SET LOCAL socgo.migration_074_active = 'true';`);
    await expect(
      pg.query(`DELETE FROM public.execution_attempt_history WHERE id=$1`, [histRowId]),
    ).rejects.toThrow(/ATTEMPT_HISTORY_IMMUTABLE/);
    await pg.exec('ROLLBACK;');

    // Also test parent DELETE with GUC enabled -> MUST STILL BE DENIED by ON DELETE RESTRICT!
    await pg.exec('BEGIN; SET LOCAL ROLE socgo_excess_dml_probe; SET LOCAL socgo.migration_074_active = \'true\';');
    await expect(
      pg.query(`DELETE FROM public.execution_idempotency_records WHERE id=$1`, [seedSlot.record.id]),
    ).rejects.toThrow();
    await pg.exec('ROLLBACK;');

    // 4) PROVE COMPATIBILITY GUARD & KILL SWITCH CANNOT BE BYPASSED VIA CUSTOM GUC BY RUNTIME ROLE!
    //    (RED on B08.6 074 -> GREEN on B08.7 075!)
    await pg.exec('BEGIN; SET LOCAL ROLE socgo_app_runtime;');
    await pg.exec(`SET LOCAL socgo.migration_074_active = 'true';`);
    await pg.exec(`SET LOCAL socgo.migration_073_active = 'true';`);
    await pg.exec(`SET LOCAL socgo.migration_072_active = 'true';`);
    await pg.exec(`SET LOCAL socgo.migration_075_active = 'true';`);
    await expect(
      pg.query(
        `INSERT INTO public.execution_idempotency_records
          (company_id, idempotency_key, action, channel, sender_account_id, target_id,
           approval_digest, business_run_key, logical_occurrence_key, canonical_occurrence_key,
           schema_compat_version, status, execution_mode, worker_id, attempt_no)
         VALUES ($1,'idem_guc_bypass_v3','facebook.publish_page','facebook','p','t','d','rk','rk','canon:v3:fake',3,'executing','real','old-bin',1)`,
        [companyId],
      ),
    ).rejects.toThrow(/EXECUTION_SCHEMA_INCOMPATIBLE_ROLLBACK/);
    await pg.exec('ROLLBACK;');

    // Also prove active rollback_kill_switch CANNOT be bypassed by runtime role setting migration GUCs!
    await pg.query(`UPDATE public.execution_schema_guard SET rollback_kill_switch = TRUE WHERE singleton_id = 1`);
    await pg.exec('BEGIN; SET LOCAL ROLE socgo_app_runtime;');
    await pg.exec(`SET LOCAL socgo.migration_074_active = 'true'; SET LOCAL socgo.migration_075_active = 'true';`);
    await expect(
      pg.query(
        `INSERT INTO public.execution_idempotency_records
          (company_id, idempotency_key, action, channel, sender_account_id, target_id,
           approval_digest, business_run_key, logical_occurrence_key, canonical_occurrence_key,
           schema_compat_version, status, execution_mode, worker_id, attempt_no)
         VALUES ($1,'idem_guc_bypass_kill','facebook.publish_page','facebook','p','t','d','rk2','rk2','canon:v4:facebook:facebook.publish_page:rk2:t',7,'executing','real','new-bin',1)`,
        [companyId],
      ),
    ).rejects.toThrow(/EXECUTION_ROLLBACK_KILL_SWITCH_ACTIVE/);
    await pg.exec('ROLLBACK;');
    await pg.query(`UPDATE public.execution_schema_guard SET rollback_kill_switch = FALSE WHERE singleton_id = 1`);

    // 5) SWITCH ENTIRE SESSION PERMANENTLY TO LEAST-PRIVILEGE `socgo_app_runtime` (session_user = current_user = socgo_app_runtime, rolsuper=false!)
    await pg.exec(`SET SESSION AUTHORIZATION socgo_app_runtime;`);
    const rtCheck = await pg.query<{
      cu: string;
      su: string;
      sup: boolean;
      is_owner: boolean;
      can_del_hist: boolean;
      can_trunc_hist: boolean;
      can_del_evid: boolean;
      can_trunc_evid: boolean;
    }>(`
      SELECT
        current_user AS cu,
        session_user AS su,
        (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) AS sup,
        pg_has_role(current_user, (SELECT relowner FROM pg_class WHERE oid = 'public.execution_idempotency_records'::regclass), 'MEMBER') AS is_owner,
        has_table_privilege(current_user, 'public.execution_attempt_history', 'DELETE') AS can_del_hist,
        has_table_privilege(current_user, 'public.execution_attempt_history', 'TRUNCATE') AS can_trunc_hist,
        has_table_privilege(current_user, 'public.execution_reconciliation_evidences', 'DELETE') AS can_del_evid,
        has_table_privilege(current_user, 'public.execution_reconciliation_evidences', 'TRUNCATE') AS can_trunc_evid
    `);
    expect(rtCheck.rows[0]).toMatchObject({
      cu: 'socgo_app_runtime',
      su: 'socgo_app_runtime',
      sup: false,
      is_owner: false,
      can_del_hist: false,
      can_trunc_hist: false,
      can_del_evid: false,
      can_trunc_evid: false,
    });

    // Negative controls as true runtime session: DELETE / TRUNCATE / identity UPDATE / finalized UPDATE all denied!
    await expect(pg.query(`DELETE FROM public.execution_attempt_history WHERE id=$1`, [histRowId])).rejects.toThrow();
    await expect(pg.query(`TRUNCATE TABLE public.execution_attempt_history`)).rejects.toThrow();
    await expect(
      pg.query(`UPDATE public.execution_attempt_history SET sender_account_id='tamper' WHERE id=$1`, [histRowId]),
    ).rejects.toThrow();
    await expect(
      pg.query(`UPDATE public.execution_attempt_history SET status='failed_no_side_effect' WHERE id=$1`, [histRowId]),
    ).rejects.toThrow(/ATTEMPT_HISTORY_FINALIZED_IMMUTABLE/);

    // Verify existing history row preserved intact!
    const histAfterDeny = await pg.query<{ id: string; sender_account_id: string; status: string }>(
      `SELECT id, sender_account_id, status FROM public.execution_attempt_history WHERE id=$1`,
      [histRowId],
    );
    expect(histAfterDeny.rows[0]).toEqual(histBefore.rows[0]);

    // 6) POSITIVE CONTROLS AS TRUE NON-SUPERUSER NON-OWNER `socgo_app_runtime`:
    //    Schema readiness, acquire, dynamic quota recheck, complete, stale recovery, AND incident reconciliation ALL WORK!
    const ready = await verifyExecutionSchemaReadiness();
    expect(ready.ok).toBe(true);

    const rtSlot = await acquireExecutionSlot({
      companyId,
      action: 'facebook.publish_page',
      channel: 'facebook',
      senderAccountId: 'acc-rt-ok',
      targetId: '103234235617073',
      approvalDigest: 'd-rt-ok',
      businessRunKey: 'k02:rt:ok:1',
      workerId: 'w-rt-ok',
    });
    expect(rtSlot.acquired).toBe(true);
    if (!rtSlot.acquired) return;

    const rtRecheck = await recheckLiveQuotaLimits({
      companyId,
      channel: 'facebook',
      senderAccountId: 'acc-rt-ok',
      executionMode: 'real',
      liveQuota: { accountDailyLimit: 5 },
      idempotencyId: rtSlot.record.id,
      idempotencyKey: rtSlot.record.idempotency_key,
      attemptNo: rtSlot.record.attempt_no,
      executionGeneration: rtSlot.record.execution_generation,
      executionToken: rtSlot.executionToken,
      workerId: 'w-rt-ok',
    });
    expect(rtRecheck.ok).toBe(true);

    const rtComp = await completeExecutionSlot({
      companyId,
      idempotencyKey: rtSlot.record.idempotency_key,
      executionToken: rtSlot.executionToken,
      executionGeneration: rtSlot.record.execution_generation,
      workerId: 'w-rt-ok',
      status: 'unknown_result',
      errorCode: 'NET_TIMEOUT',
    });
    expect(rtComp.applied).toBe(true);
    expect(rtComp.incidentId).toBeTruthy();

    const rtRec = await reconcileIncident({
      companyId,
      incidentId: rtComp.incidentId!,
      actor: { id: 'dir-rt', name: 'Runtime Dir', role: 'director', companyId },
      decision: 'confirmed_not_sent',
      note: 'Verified absent via manual dashboard check',
      evidence: {
        evidence_type: 'provider_dashboard_check',
        provider_check_ref: 'rt-ref-01',
        checked_at: new Date(Date.now() + 2000).toISOString(),
        provider_status: 'not_found',
      },
    });
    expect(rtRec.incident.incident_status).toBe('reconciled_not_sent');

    // Stale executing slot recovery as runtime role also works!
    const staleSlot = await acquireExecutionSlot({
      companyId,
      action: 'facebook.publish_page',
      channel: 'facebook',
      senderAccountId: 'acc-rt-stale',
      targetId: '103234235617073',
      approvalDigest: 'd-rt-stale',
      businessRunKey: 'k02:rt:stale:1',
      workerId: 'w-rt-stale',
      leaseTtlMs: 5_000,
    });
    expect(staleSlot.acquired).toBe(true);
    if (!staleSlot.acquired) return;
    await pg.query(
      `UPDATE public.execution_idempotency_records SET lease_expires_at = clock_timestamp() - INTERVAL '10 seconds' WHERE id=$1`,
      [staleSlot.record.id],
    );
    const recov = await recoverStaleExecutingSlots(companyId);
    expect(recov.recoveredCount).toBeGreaterThanOrEqual(1);
    const staleHist = await pg.query<{ status: string }>(
      `SELECT status FROM public.execution_attempt_history WHERE idempotency_id=$1 AND attempt_no=1`,
      [staleSlot.record.id],
    );
    expect(staleHist.rows[0]?.status).toBe('unknown_result');
  }, 90_000);

  // ===========================================================================
  // K01-2: Production SQL final-CAS window predicate proof + AFTER-CAS/BEFORE-COMMIT
  //        daily & monthly VN rollover + POST-COMMIT Step 4c verifyActiveExecutionLease refund!
  // ===========================================================================
  it('K01-2: Production SQL final CAS rejects rollover occurring AFTER postLocks; rollover AFTER successful CAS but BEFORE COMMIT rolls back (0 committed reservation/counter); post-COMMIT rollover is caught by Step 4c verifyActiveExecutionLease with exact refund & 0 dispatch', async () => {
    const { pg, pool } = await createPgliteHarness(path.join(tmpDir, 'pg-k01-2'));
    activePg = pg;
    (config as { databaseUrl: string }).databaseUrl = 'postgres://pglite:isolated@127.0.0.1:5432/socgo_test';
    vi.spyOn(emergencyService, 'readEmergencyStopState').mockResolvedValue({ state: 'inactive' });
    vi.spyOn(pgClient, 'getPool').mockReturnValue(pool as unknown as ReturnType<typeof pgClient.getPool>);

    const companyId = config.defaultCompanyId;
    const preMidnightIso = '2026-12-25T16:59:59.000Z'; // 2026-12-25 23:59:59 VN
    const preMidnightMs = new Date(preMidnightIso).getTime();
    const postMidnightIso = '2026-12-25T17:00:01.000Z'; // 2026-12-26 00:00:01 VN
    const oldDayWin = vnDayWindowKey(preMidnightMs); // 2026-12-25
    const newDayWin = vnDayWindowKey(new Date(postMidnightIso).getTime()); // 2026-12-26

    // Helper: synthetic PG client targeting PRODUCTION SQL branch (!useTestNow) with controllable phase flip:
    // - phase='at_cas': preLock & postLocks stay at preIso, then SQL clock_timestamp() flips to postIso AT the final CAS UPDATE!
    // - phase='after_cas_before_commit': preLock, postLocks, AND final CAS UPDATE all see preIso (so CAS returns rowCount=1!),
    //   and clock_timestamp() flips to postIso IMMEDIATELY AFTER final CAS returns 1 row (before/at COMMIT)!
    const makePrecisionWindowPool = (preIso: string, postIso: string, flipPhase: 'at_cas' | 'after_cas_before_commit') => {
      let committedCount = 0;
      let rolledBackCount = 0;
      let casExecuted = false;
      let casReturnedRow = false;
      let prodCasSqlSawWindowPredicate = false;
      const wrappedPool = {
        getStats: () => ({
          committedCount,
          rolledBackCount,
          casExecuted,
          casReturnedRow,
          prodCasSqlSawWindowPredicate,
        }),
        query: (sql: string, params?: unknown[]) => pool.query(sql, params),
        connect: async () => {
          const realClient = await pool.connect();
          let flipped = false;
          return {
            query: async (sql: string, params?: unknown[]) => {
              if (/^\s*COMMIT\s*$/i.test(sql)) {
                committedCount += 1;
                return realClient.query(sql, params);
              }
              if (/^\s*ROLLBACK\s*$/i.test(sql)) {
                rolledBackCount += 1;
                return realClient.query(sql, params);
              }
              // Detect production final conditional ledger CAS UPDATE!
              const isFinalCas =
                /UPDATE\s+public\.execution_idempotency_records/i.test(sql) &&
                /quota_charged\s*=\s*CASE/i.test(sql);
              if (isFinalCas) {
                casExecuted = true;
                if (/to_char\s*\(\s*clock_timestamp\(\)\s+AT\s+TIME\s+ZONE\s+'Asia\/Ho_Chi_Minh'/i.test(sql)) {
                  prodCasSqlSawWindowPredicate = true;
                }
                if (flipPhase === 'at_cas') {
                  flipped = true;
                }
                const activeIso = flipped ? postIso : preIso;
                const rewritten = sql.replace(/clock_timestamp\(\)/gi, `'${activeIso}'::timestamptz`);
                const res = await realClient.query(rewritten, params);
                if (res.rowCount && res.rowCount > 0) {
                  casReturnedRow = true;
                }
                if (flipPhase === 'after_cas_before_commit') {
                  flipped = true; // Flip RIGHT AFTER CAS returned 1 row, BEFORE COMMIT!
                }
                return res;
              }
              if (/SELECT\s+clock_timestamp\(\)\s+AS\s+db_now/i.test(sql)) {
                const activeIso = flipped ? postIso : preIso;
                return { rows: [{ db_now: activeIso }], rowCount: 1 };
              }
              return realClient.query(sql, params);
            },
            release: () => realClient.release(),
          } as unknown as PoolClient;
        },
      };
      return wrappedPool;
    };

    // --- PART A: Production SQL final CAS catches rollover occurring AFTER postLocks passed, right AT CAS ---
    const slotAtCas = await acquireExecutionSlot({
      companyId,
      action: 'facebook.publish_page',
      channel: 'facebook',
      senderAccountId: 'acc-k01-atcas',
      targetId: '103234235617073',
      approvalDigest: 'd-k01-atcas',
      businessRunKey: 'k01:atcas:1',
      workerId: 'w-k01-atcas',
      leaseTtlMs: 60_000,
      quota: { nowMs: preMidnightMs },
    });
    expect(slotAtCas.acquired).toBe(true);
    if (!slotAtCas.acquired) return;

    const atCasPool = makePrecisionWindowPool(preMidnightIso, postMidnightIso, 'at_cas');
    vi.spyOn(pgClient, 'getPool').mockReturnValue(atCasPool as unknown as ReturnType<typeof pgClient.getPool>);
    const atCasRes = await recheckLiveQuotaLimits({
      companyId,
      channel: 'facebook',
      senderAccountId: 'acc-k01-atcas',
      executionMode: 'real',
      liveQuota: { accountDailyLimit: 1 }, // Production SQL branch (!useTestNow)!
      idempotencyId: slotAtCas.record.id,
      idempotencyKey: slotAtCas.record.idempotency_key,
      attemptNo: slotAtCas.record.attempt_no,
      executionGeneration: slotAtCas.record.execution_generation,
      executionToken: slotAtCas.executionToken,
      workerId: 'w-k01-atcas',
    });
    expect(atCasPool.getStats().casExecuted).toBe(true);
    expect(atCasPool.getStats().prodCasSqlSawWindowPredicate).toBe(true);
    expect(atCasPool.getStats().casReturnedRow).toBe(false);
    expect(atCasPool.getStats().committedCount).toBe(0);
    expect(atCasRes.ok).toBe(false);
    if (!atCasRes.ok) {
      expect(atCasRes.code).toBe('QUOTA_WINDOW_ROLLED_OVER');
    }
    vi.spyOn(pgClient, 'getPool').mockReturnValue(pool as unknown as ReturnType<typeof pgClient.getPool>);
    const atCasSnap = await getQuotaCounterSnapshot({
      companyId,
      scopeType: 'account',
      scopeKey: 'facebook:acc-k01-atcas',
      windowKey: oldDayWin,
    });
    expect(atCasSnap.used_count).toBe(0);
    const atCasResRows = await pg.query<{ id: string }>(
      `SELECT id FROM public.execution_quota_reservations WHERE idempotency_id=$1`,
      [slotAtCas.record.id],
    );
    expect(atCasResRows.rows.length).toBe(0);

    // --- PART B: Rollover AFTER successful final CAS (casRes.rowCount === 1) but BEFORE COMMIT! (DAILY) ---
    // RED on 85194648: recheckLiveQuotaLimits calls COMMIT unconditionally -> ok=true, committedCount=1,
    //                  persisted 2026-12-25 reservation & used_count=1 even though clock is 2026-12-26!
    // GREEN after fix: pre-COMMIT clock check rolls back -> ok=false, QUOTA_WINDOW_ROLLED_OVER, 0 commit, 0 reservation, 0 counter!
    const slotPostCasDay = await acquireExecutionSlot({
      companyId,
      action: 'facebook.publish_page',
      channel: 'facebook',
      senderAccountId: 'acc-k01-postcas-day',
      targetId: '103234235617073',
      approvalDigest: 'd-k01-postcas-day',
      businessRunKey: 'k01:postcas:day:1',
      workerId: 'w-k01-postcas-day',
      leaseTtlMs: 60_000,
      quota: { nowMs: preMidnightMs },
    });
    expect(slotPostCasDay.acquired).toBe(true);
    if (!slotPostCasDay.acquired) return;

    const postCasDayPool = makePrecisionWindowPool(preMidnightIso, postMidnightIso, 'after_cas_before_commit');
    vi.spyOn(pgClient, 'getPool').mockReturnValue(postCasDayPool as unknown as ReturnType<typeof pgClient.getPool>);
    const postCasDayRes = await recheckLiveQuotaLimits({
      companyId,
      channel: 'facebook',
      senderAccountId: 'acc-k01-postcas-day',
      executionMode: 'real',
      liveQuota: { accountDailyLimit: 1 }, // Production SQL branch (!useTestNow)!
      idempotencyId: slotPostCasDay.record.id,
      idempotencyKey: slotPostCasDay.record.idempotency_key,
      attemptNo: slotPostCasDay.record.attempt_no,
      executionGeneration: slotPostCasDay.record.execution_generation,
      executionToken: slotPostCasDay.executionToken,
      workerId: 'w-k01-postcas-day',
    });
    expect(postCasDayPool.getStats().casExecuted).toBe(true);
    expect(postCasDayPool.getStats().casReturnedRow).toBe(true);
    expect(postCasDayRes.ok).toBe(false);
    if (!postCasDayRes.ok) {
      expect(postCasDayRes.code).toBe('QUOTA_WINDOW_ROLLED_OVER');
    }
    expect(postCasDayPool.getStats().committedCount).toBe(0);
    expect(postCasDayPool.getStats().rolledBackCount).toBeGreaterThanOrEqual(1);

    vi.spyOn(pgClient, 'getPool').mockReturnValue(pool as unknown as ReturnType<typeof pgClient.getPool>);
    const postCasOldSnap = await getQuotaCounterSnapshot({
      companyId,
      scopeType: 'account',
      scopeKey: 'facebook:acc-k01-postcas-day',
      windowKey: oldDayWin,
    });
    const postCasNewSnap = await getQuotaCounterSnapshot({
      companyId,
      scopeType: 'account',
      scopeKey: 'facebook:acc-k01-postcas-day',
      windowKey: newDayWin,
    });
    expect(postCasOldSnap.used_count).toBe(0);
    expect(postCasNewSnap.used_count).toBe(0);
    const postCasDayRows = await pg.query<{ id: string }>(
      `SELECT id FROM public.execution_quota_reservations WHERE idempotency_id=$1`,
      [slotPostCasDay.record.id],
    );
    expect(postCasDayRows.rows.length).toBe(0);

    // --- PART C: Rollover AFTER successful final CAS but BEFORE COMMIT (MONTHLY budget boundary: Dec 31 -> Jan 1 VN) ---
    const preMonthIso = '2026-12-31T16:59:59.000Z';
    const postMonthIso = '2026-12-31T17:00:01.000Z';
    const preMonthMs = new Date(preMonthIso).getTime();
    const oldMonthWin = vnMonthWindowKey(preMonthMs);

    const slotPostCasMon = await acquireExecutionSlot({
      companyId,
      action: 'facebook.publish_page',
      channel: 'facebook',
      senderAccountId: 'acc-k01-postcas-mon',
      targetId: '103234235617073',
      approvalDigest: 'd-k01-postcas-mon',
      businessRunKey: 'k01:postcas:mon:1',
      workerId: 'w-k01-postcas-mon',
      leaseTtlMs: 60_000,
      quota: { nowMs: preMonthMs },
    });
    expect(slotPostCasMon.acquired).toBe(true);
    if (!slotPostCasMon.acquired) return;

    const postCasMonPool = makePrecisionWindowPool(preMonthIso, postMonthIso, 'after_cas_before_commit');
    vi.spyOn(pgClient, 'getPool').mockReturnValue(postCasMonPool as unknown as ReturnType<typeof pgClient.getPool>);
    const postCasMonRes = await recheckLiveQuotaLimits({
      companyId,
      channel: 'facebook',
      senderAccountId: 'acc-k01-postcas-mon',
      executionMode: 'real',
      liveQuota: { monthlyBudgetVnd: 100_000, estimatedCostVnd: 20_000 },
      idempotencyId: slotPostCasMon.record.id,
      idempotencyKey: slotPostCasMon.record.idempotency_key,
      attemptNo: slotPostCasMon.record.attempt_no,
      executionGeneration: slotPostCasMon.record.execution_generation,
      executionToken: slotPostCasMon.executionToken,
      workerId: 'w-k01-postcas-mon',
    });
    expect(postCasMonPool.getStats().casReturnedRow).toBe(true);
    expect(postCasMonRes.ok).toBe(false);
    if (!postCasMonRes.ok) {
      expect(postCasMonRes.code).toBe('QUOTA_WINDOW_ROLLED_OVER');
    }
    expect(postCasMonPool.getStats().committedCount).toBe(0);
    vi.spyOn(pgClient, 'getPool').mockReturnValue(pool as unknown as ReturnType<typeof pgClient.getPool>);
    const postCasMonSnap = await getQuotaCounterSnapshot({
      companyId,
      scopeType: 'budget',
      scopeKey: 'company',
      windowKey: oldMonthWin,
    });
    expect(postCasMonSnap.used_budget_vnd).toBe(0);

    // --- PART D: Rollover AFTER COMMIT (right before transport) -> Step 4c verifyActiveExecutionLease catches,
    //             abortPreSend refunds committed Day-1 reservation to used_count=0, 0 mock transport calls! ---
    const postCommitTransport = vi.fn().mockResolvedValue({ ok: true });
    let recheckCommitted = false;
    const postCommitPool = {
      query: async (sql: string, params?: unknown[]) => {
        if (recheckCommitted && /window_valid/i.test(sql) && Array.isArray(params) && params.length >= 8) {
          // Simulate clock crossing midnight right AFTER recheckLiveQuotaLimits COMMITTED, right AT Step 4c!
          return pool.query(sql, [...params.slice(0, 7), postMidnightIso]);
        }
        return pool.query(sql, params);
      },
      connect: () => pool.connect(),
    };
    vi.spyOn(pgClient, 'getPool').mockReturnValue(postCommitPool as unknown as ReturnType<typeof pgClient.getPool>);
    await expect(
      runControlledExternalExecution({
        companyId,
        action: 'facebook.publish_page',
        channel: 'facebook',
        senderAccountId: 'acc-k01-postcommit',
        targetId: '103234235617073',
        approvalDigest: 'd-k01-postcommit',
        businessRunKey: 'k01:postcommit:1',
        workerId: 'w-k01-postcommit',
        leaseTtlMs: 60_000,
        quota: { nowMs: preMidnightMs },
        reverifyBeforeSend: async (slotRec, slotAuth) => {
          const r = await recheckLiveQuotaLimits({
            companyId,
            channel: 'facebook',
            senderAccountId: 'acc-k01-postcommit',
            executionMode: 'real',
            liveQuota: { accountDailyLimit: 2, nowMs: preMidnightMs },
            idempotencyId: slotAuth?.idempotencyId ?? slotRec?.id,
            idempotencyKey: slotAuth?.idempotencyKey ?? slotRec?.idempotency_key,
            attemptNo: slotAuth?.attemptNo ?? slotRec?.attempt_no,
            executionGeneration: slotAuth?.executionGeneration ?? slotRec?.execution_generation,
            executionToken: slotAuth?.executionToken,
            workerId: slotAuth?.workerId ?? slotRec?.worker_id,
            nowMs: preMidnightMs,
          });
          if (r.ok) recheckCommitted = true;
          return r;
        },
        fromCachedResult: () => ({ ok: true }),
        toSuccessMeta: () => ({ externalId: 'fb-pc', payload: { ok: true } }),
        execute: async () => postCommitTransport(),
      }),
    ).rejects.toMatchObject({ code: 'QUOTA_WINDOW_ROLLED_OVER' });
    expect(recheckCommitted).toBe(true);
    expect(postCommitTransport).toHaveBeenCalledTimes(0);

    vi.spyOn(pgClient, 'getPool').mockReturnValue(pool as unknown as ReturnType<typeof pgClient.getPool>);
    const postCommitSnap = await getQuotaCounterSnapshot({
      companyId,
      scopeType: 'account',
      scopeKey: 'facebook:acc-k01-postcommit',
      windowKey: oldDayWin,
    });
    expect(postCommitSnap.used_count).toBe(0);
  }, 90_000);

  // ===========================================================================
  // K02-2: Direct DELETE/TRUNCATE grants revocation across non-superuser non-owner roles,
  //        `execution_incident_audit_logs` immutability triggers, and `SET ROLE` escalation denial (PGlite SQL supplement)
  // ===========================================================================
  it('K02-2: Direct DELETE/TRUNCATE grants on append-only tables are revoked from non-superuser non-owner roles by 076; execution_incident_audit_logs blocks UPDATE/DELETE/TRUNCATE at trigger level; SET ROLE to owner denied', async () => {
    const { pg, pool } = await createPgliteHarness(path.join(tmpDir, 'pg-k02-2'), {
      stopAfterMigration: '075',
    });
    activePg = pg;
    (config as { databaseUrl: string }).databaseUrl = 'postgres://pglite:isolated@127.0.0.1:5432/socgo_test';
    vi.spyOn(pgClient, 'getPool').mockReturnValue(pool as unknown as ReturnType<typeof pgClient.getPool>);
    vi.spyOn(emergencyService, 'readEmergencyStopState').mockResolvedValue({ state: 'inactive' });

    const companyId = config.defaultCompanyId;

    // Seed an incident + incident audit log row
    const slot = await acquireExecutionSlot({
      companyId,
      action: 'facebook.publish_page',
      channel: 'facebook',
      senderAccountId: 'acc-k02-2',
      targetId: '103234235617073',
      approvalDigest: 'd-k02-2',
      businessRunKey: 'k02:2:1',
      workerId: 'w-k02-2',
    });
    expect(slot.acquired).toBe(true);
    if (!slot.acquired) return;
    const comp = await completeExecutionSlot({
      companyId,
      idempotencyKey: slot.record.idempotency_key,
      executionToken: slot.executionToken,
      executionGeneration: slot.record.execution_generation,
      workerId: 'w-k02-2',
      status: 'unknown_result',
      errorCode: 'NET_TIMEOUT',
    });
    expect(comp.incidentId).toBeTruthy();
    const auditBefore = await pg.query<{ id: string }>(
      `SELECT id FROM public.execution_incident_audit_logs WHERE incident_id=$1`,
      [comp.incidentId],
    );
    expect(auditBefore.rows.length).toBeGreaterThanOrEqual(1);
    const auditLogId = auditBefore.rows[0].id;

    // Create a non-superuser non-owner role WITH DIRECT DELETE & TRUNCATE granted (simulating legacy over-permissive GRANT ALL!)
    await pg.exec(`
      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'socgo_direct_grant_runtime') THEN
          CREATE ROLE socgo_direct_grant_runtime NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
        END IF;
      END $$;
      GRANT USAGE ON SCHEMA public TO socgo_direct_grant_runtime;
      GRANT SELECT, INSERT, UPDATE, DELETE, TRUNCATE ON public.execution_attempt_history TO socgo_direct_grant_runtime;
      GRANT SELECT, INSERT, UPDATE, DELETE, TRUNCATE ON public.execution_reconciliation_evidences TO socgo_direct_grant_runtime;
      GRANT SELECT, INSERT, UPDATE, DELETE, TRUNCATE ON public.execution_incident_audit_logs TO socgo_direct_grant_runtime;
    `);

    // Apply forward migration 076 (idempotent rerun) when present
    if (fs.existsSync(MIGRATION_076_PATH)) {
      const sql076 = fs.readFileSync(MIGRATION_076_PATH, 'utf8');
      await pg.exec(sql076);
      await pg.exec(sql076);
    }

    // 1) Verify direct DELETE & TRUNCATE privileges were REVOKED from socgo_direct_grant_runtime on ALL 3 append-only tables!
    const privs = await pg.query<{
      del_hist: boolean;
      trunc_hist: boolean;
      del_evid: boolean;
      trunc_evid: boolean;
      del_aud: boolean;
      trunc_aud: boolean;
      is_member_owner: boolean;
    }>(`
      SELECT
        has_table_privilege('socgo_direct_grant_runtime', 'public.execution_attempt_history', 'DELETE') AS del_hist,
        has_table_privilege('socgo_direct_grant_runtime', 'public.execution_attempt_history', 'TRUNCATE') AS trunc_hist,
        has_table_privilege('socgo_direct_grant_runtime', 'public.execution_reconciliation_evidences', 'DELETE') AS del_evid,
        has_table_privilege('socgo_direct_grant_runtime', 'public.execution_reconciliation_evidences', 'TRUNCATE') AS trunc_evid,
        has_table_privilege('socgo_direct_grant_runtime', 'public.execution_incident_audit_logs', 'DELETE') AS del_aud,
        has_table_privilege('socgo_direct_grant_runtime', 'public.execution_incident_audit_logs', 'TRUNCATE') AS trunc_aud,
        pg_has_role('socgo_direct_grant_runtime', (SELECT relowner FROM pg_class WHERE oid = 'public.execution_idempotency_records'::regclass), 'MEMBER') AS is_member_owner
    `);
    expect(privs.rows[0]).toEqual({
      del_hist: false,
      trunc_hist: false,
      del_evid: false,
      trunc_evid: false,
      del_aud: false,
      trunc_aud: false,
      is_member_owner: false,
    });

    // 2) Even if someone manually re-grants DELETE/TRUNCATE/UPDATE on execution_incident_audit_logs,
    //    the trigger MUST still block UPDATE, DELETE, and TRUNCATE!
    await pg.exec(`
      GRANT UPDATE, DELETE, TRUNCATE ON public.execution_incident_audit_logs TO socgo_direct_grant_runtime;
      SET SESSION AUTHORIZATION socgo_direct_grant_runtime;
    `);
    await expect(
      pg.query(`UPDATE public.execution_incident_audit_logs SET note='tampered' WHERE id=$1`, [auditLogId]),
    ).rejects.toThrow(/INCIDENT_AUDIT_IMMUTABLE/);
    await expect(
      pg.query(`DELETE FROM public.execution_incident_audit_logs WHERE id=$1`, [auditLogId]),
    ).rejects.toThrow(/INCIDENT_AUDIT_IMMUTABLE/);
    await expect(pg.query(`TRUNCATE TABLE public.execution_incident_audit_logs`)).rejects.toThrow(/INCIDENT_AUDIT_IMMUTABLE/);

    // 3) Role switching escalation attempt (`SET ROLE postgres`) MUST be denied!
    await expect(pg.query(`SET ROLE postgres`)).rejects.toThrow(/permission denied/i);

    // Audit log row preserved intact!
    const auditAfter = await pg.query<{ id: string }>(
      `SELECT id FROM public.execution_incident_audit_logs WHERE id=$1`,
      [auditLogId],
    );
    expect(auditAfter.rows.length).toBe(1);
  }, 90_000);
});
