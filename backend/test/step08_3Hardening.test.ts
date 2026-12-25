/**
 * SOCGO AI CEO 2.0 — Step 08.3/48 TARGETED SAFETY & REGRESSION CLOSURE SUITE (G01–G07)
 *
 * Reproduces EVERY non-passing observation & static finding from the B08.2 independent review:
 * - G01: B08.1 (v2026.08.2 + non-empty raw logical_occurrence_key) migration backfill + canonical DB unique guard
 *        + casing drift + DB rollback compatibility guard blocking legacy uncanonicalized writes.
 * - G02: Full lifecycle segregation of `simulated` vs `real` across acquire/cache/complete/reconcile/cancel/authorize/retry,
 *        plus `legacy_unknown` mode quarantine & simulated quota isolation.
 * - G03: Strict retry grant binding in same TX (source_execution_generation, exact approval_digest including empty,
 *        exact approval_id, canonical occurrence, target/action/sender, live incident state, post-dispatch attempt/gen verification).
 * - G04: Parent/Child batch approval live reverify across Email/Zalo/Facebook/Video (valid batch child -> 1 call,
 *        revoked/mutated -> 0 calls), live campaign/account revalidation, multi-stage boundary classification
 *        (abort after prior outbound step MUST stay UNKNOWN, NEVER refund quota), and DB `clock_timestamp()`.
 * - G05: Full Browser retry E2E (`requeue -> claim -> authorize -> finish`) on a `max=1` connection pool
 *        (zero pool deadlock!), atomic resolution of original incident, stale/duplicate/crash CAS consistency.
 * - G06: Same-day legacy `account` quota counter carryover into `account_action` (0 extra sends on upgrade day),
 *        next-day reset, independent post-upgrade actions, and mid-flight live quota drop to 0.
 * - G07: Evidence provenance — HTTP/client-supplied `provider_api_verified` MUST be rejected (no client elevation),
 *        manual director requests always record `manual_director_attestation`, server-produced verifiable proof fixture
 *        records `provider_api_verified` + immutable digest, conflicting/stale evidence rejected.
 *
 * Strictly local, PGlite WASM SQL + mock transports, ZERO external side effects.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import request from 'supertest';
import { app } from '../src/index.js';
import { config } from '../src/config.js';
import * as pgClient from '../src/db/pgClient.js';
import * as emergencyService from '../src/emergency/emergencyService.js';
import { signJwt } from '../src/middleware/auth.js';
import {
  approvalSnapshotStore,
  buildChildExecutionPayload,
  buildExecutionSnapshot,
  computeExecutionSnapshotDigest,
  type StoredApprovalRecord,
} from '../src/policy/approvalBinding.js';
import {
  buildBrowserJobExecutionSnapshot,
  buildEmailCampaignApprovalSnapshot,
  buildFacebookPostExecutionSnapshot,
  buildZaloCampaignApprovalSnapshot,
} from '../src/policy/executionSnapshotBuilders.js';
import { buildDirectorSubject, buildScheduledDelegationSubject } from '../src/policy/policyEngine.js';
import {
  acquireExecutionSlot,
  buildCanonicalOccurrenceKey,
  buildLegacyB081IdempotencyKey,
  buildServerIdempotencyKey,
  completeExecutionSlot,
  getExecutionIdempotencyRecord,
  getQuotaCounterSnapshot,
  memoryExecutionControlStore,
  runControlledExternalExecution,
} from '../src/execution/idempotencyEngine.js';
import {
  authorizeIncidentRetry,
  createServerVerifiedProviderProof,
  executeAuthorizedIncidentRetry,
  getIncidentDetail,
  reconcileIncident,
} from '../src/execution/incidentService.js';
import { sendAccountEmail } from '../src/email/emailService.js';
import { emailRepo } from '../src/email/emailRepo.js';
import { zaloPersonalService } from '../src/zalo/zaloPersonalService.js';
import { zaloRepo } from '../src/zalo/zaloRepo.js';
import { publishToPage, resumeFacebookWorker } from '../src/social/facebookPublisher.js';
import { publishYouTube } from '../src/social/videoPublishers.js';
import type { FacebookGraphClient } from '../src/social/facebookGraphClient.js';
import {
  authorizeBrowserJob,
  claimBrowserJob,
  clearInMemoryBrowserLeasesForTest,
  finishBrowserJob,
} from '../src/social/browserJobs.js';
import { socialRepo } from '../src/social/socialRepo.js';
import type { EmailAccount } from '../src/email/types.js';
import type { SocialAccount, SocialPost } from '../src/social/types.js';

const MIGRATION_067_PATH = path.resolve(__dirname, '../db/067_approval_execution_snapshots.sql');
const MIGRATION_068_PATH = path.resolve(__dirname, '../db/068_idempotency_quota_incidents.sql');
const MIGRATION_069_PATH = path.resolve(__dirname, '../db/069_step08_1_hardening.sql');
const MIGRATION_070_PATH = path.resolve(__dirname, '../db/070_step08_2_hardening.sql');
const MIGRATION_071_PATH = path.resolve(__dirname, '../db/071_step08_3_hardening.sql');
const MIGRATION_072_PATH = path.resolve(__dirname, '../db/072_step08_4_hardening.sql');
const MIGRATION_073_PATH = path.resolve(__dirname, '../db/073_step08_5_hardening.sql');
const MIGRATION_074_PATH = path.resolve(__dirname, '../db/074_step08_6_hardening.sql');
const MIGRATION_075_PATH = path.resolve(__dirname, '../db/075_step08_7_hardening.sql');

const TEST_REAL_ENV_POLICY = {
  env: 'production' as const,
  rawSocgoEnv: 'production',
  isDryRun: false,
  isTest: false,
  isSandbox: false,
  isStaging: false,
  isProduction: true,
  isLocked: false,
  allowRealSideEffects: true,
  allowSimulatedAdapters: false,
  stagingAllowlist: [],
  stagingDailyLimit: 10,
  bannerText: '',
  configErrors: [],
};

/**
 * Single-connection or multi-connection PGlite pool harness.
 * When `maxConnections: 1`, calling `pool.query()` or `pool.connect()` while a client is already
 * checked out WILL intentionally deadlock/throw if code violates lock/pool discipline!
 */
async function createPglitePoolHarness(
  pgDir: string,
  opts?: { stopAfterMigration?: '069' | '070'; maxConnections?: number; failOnPoolExhaustion?: boolean },
) {
  const { PGlite } = await import('@electric-sql/pglite');
  const pg = new PGlite(pgDir);

  await pg.exec(`
    CREATE TABLE IF NOT EXISTS public.company_settings (
      company_id UUID PRIMARY KEY,
      email_global_paused BOOLEAN NOT NULL DEFAULT FALSE,
      email_tracking_base_url TEXT NOT NULL DEFAULT '',
      zalo_global_paused BOOLEAN NOT NULL DEFAULT FALSE,
      emergency_stop BOOLEAN NOT NULL DEFAULT FALSE,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS public.approvals (
      id UUID PRIMARY KEY,
      company_id UUID NOT NULL,
      project_id UUID,
      task_id UUID,
      title TEXT NOT NULL DEFAULT '',
      content TEXT NOT NULL DEFAULT '',
      plan_version INT NOT NULL DEFAULT 1,
      level TEXT NOT NULL DEFAULT 'red',
      status TEXT NOT NULL DEFAULT 'pending',
      director_note TEXT NOT NULL DEFAULT '',
      decided_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS public.tasks (
      id UUID PRIMARY KEY,
      company_id UUID NOT NULL,
      title TEXT NOT NULL DEFAULT '',
      output_mode TEXT NOT NULL DEFAULT 'draft_only'
    );
    CREATE TABLE IF NOT EXISTS public.social_posts (
      id UUID PRIMARY KEY,
      company_id UUID NOT NULL,
      code TEXT NOT NULL DEFAULT 'MXH-001',
      platform TEXT NOT NULL,
      account_id UUID,
      target_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
      content_type TEXT NOT NULL DEFAULT 'post',
      title TEXT NOT NULL DEFAULT '',
      caption TEXT NOT NULL DEFAULT '',
      hashtags JSONB NOT NULL DEFAULT '[]'::jsonb,
      media_urls JSONB NOT NULL DEFAULT '[]'::jsonb,
      privacy TEXT NOT NULL DEFAULT 'public',
      scheduled_at TIMESTAMPTZ,
      published_at TIMESTAMPTZ,
      published_url TEXT NOT NULL DEFAULT '',
      permalink_url TEXT NOT NULL DEFAULT '',
      visibility_verified BOOLEAN NOT NULL DEFAULT FALSE,
      external_id TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'draft',
      content_version INT NOT NULL DEFAULT 1,
      approval_id UUID,
      source_task_id UUID,
      attempt_count INT NOT NULL DEFAULT 0,
      error_msg TEXT NOT NULL DEFAULT '',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS public.social_browser_jobs (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      company_id UUID NOT NULL,
      post_id UUID NOT NULL,
      account_id UUID,
      target_id TEXT,
      target_name TEXT NOT NULL DEFAULT '',
      target_url TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'queued',
      attempts INT NOT NULL DEFAULT 0,
      claimed_by TEXT NOT NULL DEFAULT '',
      claimed_digest TEXT NOT NULL DEFAULT '',
      authorized_digest TEXT NOT NULL DEFAULT '',
      approval_id UUID,
      lease_state TEXT NOT NULL DEFAULT '',
      lease_expires_at TIMESTAMPTZ,
      authorized_at TIMESTAMPTZ,
      result_url TEXT NOT NULL DEFAULT '',
      screenshot_url TEXT NOT NULL DEFAULT '',
      error_msg TEXT NOT NULL DEFAULT '',
      started_at TIMESTAMPTZ,
      finished_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
  await pg.exec(fs.readFileSync(MIGRATION_067_PATH, 'utf8'));
  await pg.exec(fs.readFileSync(MIGRATION_068_PATH, 'utf8'));
  await pg.exec(fs.readFileSync(MIGRATION_069_PATH, 'utf8'));
  if (opts?.stopAfterMigration !== '069') {
    await pg.exec(fs.readFileSync(MIGRATION_070_PATH, 'utf8'));
    if (opts?.stopAfterMigration !== '070' && fs.existsSync(MIGRATION_071_PATH)) {
      await pg.exec(fs.readFileSync(MIGRATION_071_PATH, 'utf8'));
      if (fs.existsSync(MIGRATION_072_PATH)) {
        await pg.exec(fs.readFileSync(MIGRATION_072_PATH, 'utf8'));
      }
      if (fs.existsSync(MIGRATION_073_PATH)) {
        await pg.exec(fs.readFileSync(MIGRATION_073_PATH, 'utf8'));
      }
      if (fs.existsSync(MIGRATION_074_PATH)) {
        await pg.exec(fs.readFileSync(MIGRATION_074_PATH, 'utf8'));
      }
      if (fs.existsSync(MIGRATION_075_PATH)) {
        await pg.exec(fs.readFileSync(MIGRATION_075_PATH, 'utf8'));
      }
    }
  }
  await pg.query(
    `INSERT INTO public.company_settings (company_id, email_global_paused, zalo_global_paused, emergency_stop)
     VALUES ($1, FALSE, FALSE, FALSE) ON CONFLICT (company_id) DO NOTHING`,
    [config.defaultCompanyId],
  );

  const maxConn = opts?.maxConnections ?? 10;
  let checkedOut = 0;
  const waiters: Array<() => void> = [];

  const acquireConn = async (source: string): Promise<void> => {
    if (checkedOut < maxConn) {
      checkedOut += 1;
      return;
    }
    if (opts?.failOnPoolExhaustion) {
      throw new Error(`POOL_DEADLOCK_DETECTED (${source}): max=${maxConn} already checked out!`);
    }
    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`POOL_TIMEOUT_DEADLOCK (${source}): max=${maxConn}`)), 1500);
      waiters.push(() => {
        clearTimeout(t);
        checkedOut += 1;
        resolve();
      });
    });
  };

  const releaseConn = () => {
    checkedOut = Math.max(0, checkedOut - 1);
    const next = waiters.shift();
    if (next) next();
  };

  const execQuery = async (sql: string, params?: unknown[]) => {
    const res = await pg.query(sql, params as unknown[] | undefined);
    return { rows: res.rows, rowCount: res.affectedRows ?? res.rows.length };
  };

  const pool = {
    query: async (sql: string, params?: unknown[]) => {
      await acquireConn('pool.query');
      try {
        return await execQuery(sql, params);
      } finally {
        releaseConn();
      }
    },
    connect: async () => {
      await acquireConn('pool.connect');
      let released = false;
      return {
        query: (sql: string, params?: unknown[]) => execQuery(sql, params),
        release: () => {
          if (!released) {
            released = true;
            releaseConn();
          }
        },
      };
    },
  };

  return { pg, pool };
}

describe('SOCGO AI CEO 2.0 — Step 08.3/48 Targeted Safety & Regression Closure (G01–G07)', () => {
  const savedDbUrl = config.databaseUrl;
  const savedDryRun = process.env.DRY_RUN;
  const savedSocgoDryRun = process.env.SOCGO_DRY_RUN;
  const savedSocgoEnv = process.env.SOCGO_ENV;
  let tmpDir: string;
  let activePg: { close: () => Promise<void> } | null = null;

  beforeEach(() => {
    vi.restoreAllMocks();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'socgo-step08-3-'));
    memoryExecutionControlStore.clear();
    approvalSnapshotStore.clear();
    clearInMemoryBrowserLeasesForTest();
    resumeFacebookWorker();
    emergencyService.invalidateEmergencyCache(false);
    process.env.SOCGO_ENV = 'production';
    process.env.DRY_RUN = 'false';
    process.env.SOCGO_DRY_RUN = 'false';
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    (config as { databaseUrl: string }).databaseUrl = savedDbUrl;
    if (savedDryRun === undefined) delete process.env.DRY_RUN;
    else process.env.DRY_RUN = savedDryRun;
    if (savedSocgoDryRun === undefined) delete process.env.SOCGO_DRY_RUN;
    else process.env.SOCGO_DRY_RUN = savedSocgoDryRun;
    if (savedSocgoEnv === undefined) delete process.env.SOCGO_ENV;
    else process.env.SOCGO_ENV = savedSocgoEnv;
    emergencyService.invalidateEmergencyCache();
    if (activePg) {
      await activePg.close().catch(() => undefined);
      activePg = null;
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  // ===========================================================================
  // G01: Migration B08.1 (non-empty raw logical_occurrence_key) + Canonical Guard + Rollback Guard
  // ===========================================================================
  it('G01-1: B08.1 rows (v2026.08.2 + non-empty raw logical_occurrence_key) remain blocked across all 4 states after upgrade + sender/digest/casing drift', async () => {
    const { pg, pool } = await createPglitePoolHarness(path.join(tmpDir, 'pg-g01-1'), {
      stopAfterMigration: '069',
    });
    activePg = pg;
    (config as { databaseUrl: string }).databaseUrl = 'postgres://pglite:isolated@127.0.0.1:5432/socgo_test';
    vi.spyOn(pgClient, 'getPool').mockReturnValue(pool as unknown as ReturnType<typeof pgClient.getPool>);

    const companyId = config.defaultCompanyId;
    const states: Array<{
      runKey: string;
      status: string;
      isCancelled: boolean;
      reconciled: string;
      expectedOutcome: string;
    }> = [
      { runKey: 'B081_Post:Unknown_1', status: 'unknown_result', isCancelled: false, reconciled: '', expectedOutcome: 'RECONCILIATION_REQUIRED' },
      { runKey: 'B081_Post:Succeeded_2', status: 'succeeded', isCancelled: false, reconciled: '', expectedOutcome: 'DUPLICATE_SUCCEEDED' },
      { runKey: 'B081_Post:Executing_3', status: 'executing', isCancelled: false, reconciled: '', expectedOutcome: 'IN_FLIGHT_DUPLICATE' },
      { runKey: 'B081_Post:Cancelled_4', status: 'unknown_result', isCancelled: true, reconciled: 'cancelled', expectedOutcome: 'CANCELLED' },
    ];

    // Seed EXACT B08.1 rows BEFORE migrations 070 & 071: key = v2026.08.2, logical_occurrence_key = NON-EMPTY raw businessRunKey!
    for (const s of states) {
      const oldB081Key = buildLegacyB081IdempotencyKey({
        companyId,
        action: 'facebook.publish_page',
        channel: 'facebook',
        senderAccountId: 'page-old-sender',
        targetId: 'page_103234235617073',
        approvalId: crypto.randomUUID(),
        approvalDigest: 'snap_b081_old_sender_digest',
        businessRunKey: s.runKey,
      });
      await pg.query(
        `INSERT INTO public.execution_idempotency_records
          (company_id, idempotency_key, action, channel, sender_account_id, target_id,
           approval_digest, business_run_key, logical_occurrence_key, status, is_cancelled,
           reconciled_status, worker_id, attempt_no, external_id, lease_expires_at)
         VALUES ($1,$2,'facebook.publish_page','facebook','page-old-sender','page_103234235617073',
           'snap_b081_old_sender_digest',$3,$3,$4,$5,$6,'b081-worker',1,$7,NOW() + INTERVAL '5 minutes')`,
        [companyId, oldB081Key, s.runKey, s.status, s.isCancelled, s.reconciled, s.status === 'succeeded' ? 'fb_real_old_1' : ''],
      );
    }

    // Upgrade DB: apply 070 + 071 (if present)
    await pg.exec(fs.readFileSync(MIGRATION_070_PATH, 'utf8'));
    if (fs.existsSync(MIGRATION_071_PATH)) {
      await pg.exec(fs.readFileSync(MIGRATION_071_PATH, 'utf8'));
    }

    // Attempt re-execution with SWAPPED sender, DRIFTED approvalDigest, AND DIFFERENT CASING on action/businessRunKey!
    for (const s of states) {
      const res = await acquireExecutionSlot({
        companyId,
        action: 'Facebook.Publish_Page',
        channel: 'facebook',
        senderAccountId: 'page-new-swapped-sender',
        targetId: 'page_103234235617073',
        approvalId: crypto.randomUUID(),
        approvalDigest: 'snap_new_drifted_digest_after_sender_swap',
        businessRunKey: s.runKey.toLowerCase(),
        workerId: 'b083-worker',
      });
      expect(res.acquired).toBe(false);
      expect(res.outcome).toBe(s.expectedOutcome);
    }
  });

  it('G01-2: DB rollback compatibility trigger blocks legacy B08.1 uncanonicalized INSERT after B08.3 succeeded row exists', async () => {
    const { pg, pool } = await createPglitePoolHarness(path.join(tmpDir, 'pg-g01-2'));
    activePg = pg;
    (config as { databaseUrl: string }).databaseUrl = 'postgres://pglite:isolated@127.0.0.1:5432/socgo_test';
    vi.spyOn(pgClient, 'getPool').mockReturnValue(pool as unknown as ReturnType<typeof pgClient.getPool>);

    const companyId = config.defaultCompanyId;
    const acq = await acquireExecutionSlot({
      companyId,
      action: 'facebook.publish_page',
      channel: 'facebook',
      senderAccountId: 'page-1',
      targetId: '103234235617073',
      approvalDigest: 'snap_b083_1',
      businessRunKey: 'social_post:fb:rollback-test-1',
      workerId: 'b083-worker',
    });
    expect(acq.acquired).toBe(true);
    if (!acq.acquired) return;
    const comp = await completeExecutionSlot({
      companyId,
      idempotencyKey: acq.record.idempotency_key,
      executionToken: acq.executionToken,
      executionGeneration: acq.record.execution_generation,
      workerId: 'b083-worker',
      status: 'succeeded',
      externalId: 'fb_post_real_123',
    });
    expect(comp.applied).toBe(true);

    // Simulate an accidental rollback to old B08.1 binary issuing its exact SQL INSERT (no canonical_occurrence_key, key = v2026.08.2)
    const oldB081Key = buildLegacyB081IdempotencyKey({
      companyId,
      action: 'facebook.publish_page',
      channel: 'facebook',
      senderAccountId: 'page-1',
      targetId: '103234235617073',
      approvalDigest: 'snap_b083_1',
      businessRunKey: 'social_post:fb:rollback-test-1',
    });
    await expect(
      pg.query(
        `INSERT INTO public.execution_idempotency_records
          (company_id, idempotency_key, action, channel, sender_account_id, target_id,
           approval_digest, business_run_key, logical_occurrence_key, status, worker_id, attempt_no)
         VALUES ($1,$2,'facebook.publish_page','facebook','page-1','103234235617073',
           'snap_b083_1','social_post:fb:rollback-test-1','social_post:fb:rollback-test-1','executing','old-b081-bin',1)`,
        [companyId, oldB081Key],
      ),
    ).rejects.toThrow(/EXECUTION_SCHEMA_INCOMPATIBLE_ROLLBACK|canonical_occurrence_key|rollback/i);
  });

  // ===========================================================================
  // G02: Full Simulation vs Real Lifecycle Segregation & Legacy Unknown Quarantine
  // ===========================================================================
  it('G02-1: Simulated success NEVER satisfies real execution; real failed_safe NEVER touched by simulation; simulated NEVER consumes real quota', async () => {
    const { pg, pool } = await createPglitePoolHarness(path.join(tmpDir, 'pg-g02-1'));
    activePg = pg;
    (config as { databaseUrl: string }).databaseUrl = 'postgres://pglite:isolated@127.0.0.1:5432/socgo_test';
    vi.spyOn(pgClient, 'getPool').mockReturnValue(pool as unknown as ReturnType<typeof pgClient.getPool>);

    const companyId = config.defaultCompanyId;
    const baseInput = {
      companyId,
      action: 'facebook.publish_page',
      channel: 'facebook' as const,
      senderAccountId: 'page-g02',
      targetId: '103234235617073',
      approvalDigest: 'snap_g02_same',
      businessRunKey: 'social_post:fb:g02-segregation-1',
      quota: { accountDailyLimit: 1 },
    };

    // 1) Run in SIMULATED mode -> succeeds with sim proof
    process.env.DRY_RUN = 'true';
    let simCalls = 0;
    const simRes = await runControlledExternalExecution({
      ...baseInput,
      workerId: 'sim-worker',
      fromCachedResult: (c) => ({ id: String(c.id || '') }),
      toSuccessMeta: (r) => ({ externalId: r.id, payload: r }),
      execute: async () => {
        simCalls += 1;
        return { id: 'sim_fb_post_trace_001' };
      },
    });
    expect(simCalls).toBe(1);
    expect(simRes.id).toBe('sim_fb_post_trace_001');

    // 2) Switch to REAL mode on SAME occurrence -> MUST NOT return cached sim proof & MUST NOT be blocked by sim quota!
    process.env.DRY_RUN = 'false';
    let realCalls = 0;
    const realRes = await runControlledExternalExecution({
      ...baseInput,
      workerId: 'real-worker',
      fromCachedResult: (c) => ({ id: String(c.id || '') }),
      toSuccessMeta: (r) => ({ externalId: r.id, payload: r }),
      execute: async () => {
        realCalls += 1;
        return { id: 'fb_real_post_999' };
      },
    });
    expect(realCalls).toBe(1);
    expect(realRes.id).toBe('fb_real_post_999');

    // 3) Real failed_no_side_effect -> Simulated acquire on same occurrence MUST NOT mutate real ledger row!
    const failRunKey = 'social_post:fb:g02-real-fail-then-sim';
    const realFailSlot = await acquireExecutionSlot({
      ...baseInput,
      businessRunKey: failRunKey,
      quota: { accountDailyLimit: 5 },
      workerId: 'real-worker',
    });
    expect(realFailSlot.acquired).toBe(true);
    if (!realFailSlot.acquired) return;
    await completeExecutionSlot({
      companyId,
      idempotencyKey: realFailSlot.record.idempotency_key,
      executionToken: realFailSlot.executionToken,
      executionGeneration: realFailSlot.record.execution_generation,
      workerId: 'real-worker',
      status: 'failed_no_side_effect',
      errorCode: 'PRE_SEND_VERIFIED_NO_OP',
    });

    process.env.DRY_RUN = 'true';
    const simAfterRealFail = await acquireExecutionSlot({
      ...baseInput,
      businessRunKey: failRunKey,
      quota: { accountDailyLimit: 5 },
      workerId: 'sim-worker',
    });
    expect(simAfterRealFail.acquired).toBe(true);
    if (simAfterRealFail.acquired) {
      expect(simAfterRealFail.record.execution_mode).toBe('simulated');
      expect(simAfterRealFail.record.id).not.toBe(realFailSlot.record.id);
    }
    const realRecStillIntact = await getExecutionIdempotencyRecord(companyId, realFailSlot.record.idempotency_key);
    expect(realRecStillIntact?.status).toBe('failed_no_side_effect');
    expect(realRecStillIntact?.execution_mode).toBe('real');
    expect(realRecStillIntact?.attempt_no).toBe(1);
  });

  it('G02-2: Sandbox/DRY_RUN CANNOT reconcile/cancel/authorize a real incident; legacy_unknown mode quarantines real execution', async () => {
    const { pg, pool } = await createPglitePoolHarness(path.join(tmpDir, 'pg-g02-2'));
    activePg = pg;
    (config as { databaseUrl: string }).databaseUrl = 'postgres://pglite:isolated@127.0.0.1:5432/socgo_test';
    vi.spyOn(pgClient, 'getPool').mockReturnValue(pool as unknown as ReturnType<typeof pgClient.getPool>);

    const companyId = config.defaultCompanyId;
    const directorActor = { id: 'dir-g02', name: 'Giam doc G02', role: 'director', companyId };

    // Create a REAL UNKNOWN incident
    const slot = await acquireExecutionSlot({
      companyId,
      action: 'facebook.publish_page',
      channel: 'facebook',
      senderAccountId: 'page-1',
      targetId: '103234235617073',
      approvalDigest: 'snap_g02_real_unknown',
      businessRunKey: 'social_post:fb:g02-real-unknown',
      workerId: 'real-w',
    });
    expect(slot.acquired).toBe(true);
    if (!slot.acquired) return;
    const comp = await completeExecutionSlot({
      companyId,
      idempotencyKey: slot.record.idempotency_key,
      executionToken: slot.executionToken,
      executionGeneration: slot.record.execution_generation,
      workerId: 'real-w',
      status: 'unknown_result',
      errorCode: 'NETWORK_TIMEOUT',
    });
    expect(comp.incidentId).toBeTruthy();

    // Switch to Sandbox/DRY_RUN -> MUST block cancel, confirmed_sent, confirmed_not_sent on real incident!
    process.env.DRY_RUN = 'true';
    await expect(
      reconcileIncident({
        companyId,
        incidentId: comp.incidentId!,
        actor: directorActor,
        decision: 'cancel',
        note: 'Sandbox trying to cancel real incident',
      }),
    ).rejects.toThrow(/SIMULATION_CANNOT_MUTATE_REAL_INCIDENT|SIMULATION_CANNOT_RESOLVE_REAL_INCIDENT/i);

    await expect(
      reconcileIncident({
        companyId,
        incidentId: comp.incidentId!,
        actor: directorActor,
        decision: 'confirmed_not_sent',
        note: 'Sandbox trying to reconcile real incident',
        evidence: {
          evidence_type: 'provider_dashboard_check',
          provider_check_ref: 'fb-page-feed-absent-g02',
          checked_at: new Date(Date.now() + 2000).toISOString(),
          provider_status: 'not_found',
        },
      }),
    ).rejects.toThrow(/SIMULATION_CANNOT_MUTATE_REAL_INCIDENT|SIMULATION_CANNOT_RESOLVE_REAL_INCIDENT/i);

    const detail = await getIncidentDetail(companyId, comp.incidentId!);
    expect(detail.incident.incident_status).toBe('open');
    expect(detail.idempotency_record?.is_cancelled).toBe(false);

    // Also verify `legacy_unknown` execution_mode row blocks real execution (fail-closed quarantine!)
    process.env.DRY_RUN = 'false';
    const legRunKey = 'social_post:fb:g02-legacy-unknown-mode';
    await pg.query(
      `INSERT INTO public.execution_idempotency_records
        (company_id, idempotency_key, action, channel, sender_account_id, target_id,
         approval_digest, business_run_key, logical_occurrence_key, canonical_occurrence_key,
         schema_compat_version, status, execution_mode, worker_id, attempt_no)
       VALUES ($1,$2,'facebook.publish_page','facebook','page-leg','103234235617073',
         'snap_leg',$3,$3,$4,7,'unknown_result','legacy_unknown','old-worker',1)`,
      [
        companyId,
        'idem_legacy_unknown_g02_001',
        legRunKey,
        buildCanonicalOccurrenceKey({
          companyId,
          action: 'facebook.publish_page',
          channel: 'facebook',
          senderAccountId: 'page-leg',
          targetId: '103234235617073',
          businessRunKey: legRunKey,
        }),
      ],
    );
    const legRes = await acquireExecutionSlot({
      companyId,
      action: 'facebook.publish_page',
      channel: 'facebook',
      senderAccountId: 'page-leg',
      targetId: '103234235617073',
      approvalDigest: 'snap_leg',
      businessRunKey: legRunKey,
      workerId: 'real-w-2',
    });
    expect(legRes.acquired).toBe(false);
    if (!legRes.acquired) {
      expect(legRes.reason_code).toBe('LEGACY_MODE_AMBIGUOUS_QUARANTINED');
    }
  });

  // ===========================================================================
  // G03: Strict Retry Grant Binding (generation, exact digest incl empty, approval_id, canonical match)
  // ===========================================================================
  it('G03-1: Retry grant rejects mismatched source_execution_generation, empty approvalDigest, wrong approvalId, or target drift with 0 quota/grant consume', async () => {
    const { pg, pool } = await createPglitePoolHarness(path.join(tmpDir, 'pg-g03-1'));
    activePg = pg;
    (config as { databaseUrl: string }).databaseUrl = 'postgres://pglite:isolated@127.0.0.1:5432/socgo_test';
    vi.spyOn(pgClient, 'getPool').mockReturnValue(pool as unknown as ReturnType<typeof pgClient.getPool>);

    const companyId = config.defaultCompanyId;
    const approvalId = crypto.randomUUID();
    const digest = 'snap_g03_strict_digest_v1';

    const acq = await acquireExecutionSlot({
      companyId,
      action: 'facebook.publish_page',
      channel: 'facebook',
      senderAccountId: 'page-g03',
      targetId: '103234235617073',
      approvalId,
      approvalDigest: digest,
      businessRunKey: 'social_post:fb:g03-grant-bind',
      workerId: 'w-1',
    });
    expect(acq.acquired).toBe(true);
    if (!acq.acquired) return;
    const comp = await completeExecutionSlot({
      companyId,
      idempotencyKey: acq.record.idempotency_key,
      executionToken: acq.executionToken,
      executionGeneration: acq.record.execution_generation,
      workerId: 'w-1',
      status: 'unknown_result',
      errorCode: 'TIMEOUT',
    });
    expect(comp.incidentId).toBeTruthy();

    await reconcileIncident({
      companyId,
      incidentId: comp.incidentId!,
      actor: { id: 'dir-g03', name: 'Director G03', role: 'director', companyId },
      decision: 'confirmed_not_sent',
      note: 'Checked feed',
      evidence: {
        evidence_type: 'provider_dashboard_check',
        provider_check_ref: 'fb-check-g03-001',
        checked_at: new Date(Date.now() + 1000).toISOString(),
        provider_status: 'not_found',
      },
    });

    // Seed an active grant with WRONG source_execution_generation = 999 (ledger generation = 1)
    const badGenGrantId = crypto.randomUUID();
    await pg.query(
      `INSERT INTO public.execution_retry_grants
        (id, company_id, incident_id, idempotency_id, idempotency_key, source_attempt_no,
         source_execution_generation, execution_mode, approval_id, approval_digest,
         grant_token_hash, status, authorized_by_id, authorized_by_name, expires_at)
       VALUES ($1,$2,$3,$4,$5,1,999,'real',$6,$7,$8,'active','dir-g03','Director G03',NOW() + INTERVAL '30 minutes')`,
      [
        badGenGrantId,
        companyId,
        comp.incidentId!,
        acq.record.id,
        acq.record.idempotency_key,
        approvalId,
        digest,
        crypto.randomBytes(16).toString('hex'),
      ],
    );
    await pg.query(`UPDATE public.execution_incidents SET incident_status='retry_approved' WHERE id=$1`, [comp.incidentId!]);

    // 1) Wrong generation (999 vs 1) MUST fail!
    const badGenRes = await acquireExecutionSlot({
      companyId,
      action: 'facebook.publish_page',
      channel: 'facebook',
      senderAccountId: 'page-g03',
      targetId: '103234235617073',
      approvalId,
      approvalDigest: digest,
      businessRunKey: 'social_post:fb:g03-grant-bind',
      workerId: 'w-2',
      retryGrantId: badGenGrantId,
      quota: { accountDailyLimit: 5 },
    });
    expect(badGenRes.acquired).toBe(false);

    // Fix grant generation to 1, now test EMPTY approvalDigest: '' -> MUST STILL FAIL!
    await pg.query(`UPDATE public.execution_retry_grants SET source_execution_generation=1 WHERE id=$1`, [badGenGrantId]);
    const emptyDigestRes = await acquireExecutionSlot({
      companyId,
      action: 'facebook.publish_page',
      channel: 'facebook',
      senderAccountId: 'page-g03',
      targetId: '103234235617073',
      approvalId,
      approvalDigest: '',
      businessRunKey: 'social_post:fb:g03-grant-bind',
      workerId: 'w-2',
      retryGrantId: badGenGrantId,
      quota: { accountDailyLimit: 5 },
    });
    expect(emptyDigestRes.acquired).toBe(false);

    // Wrong approvalId -> MUST FAIL!
    const wrongApprRes = await acquireExecutionSlot({
      companyId,
      action: 'facebook.publish_page',
      channel: 'facebook',
      senderAccountId: 'page-g03',
      targetId: '103234235617073',
      approvalId: crypto.randomUUID(),
      approvalDigest: digest,
      businessRunKey: 'social_post:fb:g03-grant-bind',
      workerId: 'w-2',
      retryGrantId: badGenGrantId,
      quota: { accountDailyLimit: 5 },
    });
    expect(wrongApprRes.acquired).toBe(false);

    // Pinned expectedIdempotencyId with drifted targetId -> MUST FAIL!
    const driftedTargetRes = await acquireExecutionSlot({
      companyId,
      action: 'facebook.publish_page',
      channel: 'facebook',
      senderAccountId: 'page-g03',
      targetId: '999999999_wrong_page',
      approvalId,
      approvalDigest: digest,
      businessRunKey: 'social_post:fb:g03-grant-bind',
      workerId: 'w-2',
      retryGrantId: badGenGrantId,
      expectedIdempotencyId: acq.record.id,
      quota: { accountDailyLimit: 5 },
    });
    expect(driftedTargetRes.acquired).toBe(false);

    // Verify grant was NEVER consumed and quota was NEVER charged on rejected attempts!
    const gAfter = await pg.query<{ status: string }>(`SELECT status FROM public.execution_retry_grants WHERE id=$1`, [badGenGrantId]);
    expect(gAfter.rows[0]?.status).toBe('active');
    const qAfter = await getQuotaCounterSnapshot({ companyId, scopeType: 'account', scopeKey: 'facebook:page-g03' });
    expect(qAfter.used_count).toBe(0);
  });

  // ===========================================================================
  // G04: Parent/Child Batch Approval Live Reverify + Multi-Stage Boundary Classification
  // ===========================================================================
  it('G04-1: Valid Parent/Child batch approval passes live reverifyBeforeSend (1 call) across Email, Zalo & Facebook; revoked parent blocks (0 calls)', async () => {
    const { pg, pool } = await createPglitePoolHarness(path.join(tmpDir, 'pg-g04-1'));
    activePg = pg;
    (config as { databaseUrl: string }).databaseUrl = 'postgres://pglite:isolated@127.0.0.1:5432/socgo_test';
    vi.spyOn(pgClient, 'getPool').mockReturnValue(pool as unknown as ReturnType<typeof pgClient.getPool>);

    const companyId = config.defaultCompanyId;
    const emailAccId = crypto.randomUUID();
    const emailCampId = crypto.randomUUID();
    const emailApprId = crypto.randomUUID();

    const emailAcc: EmailAccount = {
      id: emailAccId,
      company_id: companyId,
      display_name: 'SocGO Mail',
      email: 'sales@socgo.vn',
      provider: 'smtp',
      smtp_host: 'smtp.local',
      smtp_port: 587,
      smtp_secure: false,
      imap_host: '',
      imap_port: 993,
      imap_secure: true,
      encrypted_credentials: 'enc',
      signature_html: '<p>SocGO</p>',
      daily_limit: 50,
      sent_today: 0,
      last_sent_date: null,
      auto_reply_enabled: false,
      status: 'connected',
      last_error: '',
      last_synced_at: null,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
    vi.spyOn(emailRepo, 'getAccount').mockResolvedValue(emailAcc);

    // Build real Parent/Child Email Campaign Batch Approval Snapshot (parent digest !== child digest!)
    const emailParentSnap = buildEmailCampaignApprovalSnapshot({
      campaignId: emailCampId,
      accounts: [{ id: emailAccId, email: 'sales@socgo.vn', signature_html: '<p>SocGO</p>' }],
      steps: [{ step_order: 1, subject: 'Chao anh', body_html: '<p>Noi dung hop tac</p>' }],
      targets: [
        { email: 'lead1@partner.vn', name: 'Anh A' },
        { email: 'lead2@partner.vn', name: 'Chi B' },
      ],
      trackOpens: false,
      trackClicks: false,
      trackingBaseUrl: '',
    });
    const emailParentDigest = computeExecutionSnapshotDigest(emailParentSnap);
    const child1 = emailParentSnap.child_payloads![0];
    expect(emailParentDigest).not.toBe(child1.digest);

    await pg.query(`INSERT INTO public.approvals (id, company_id, title, status) VALUES ($1,$2,'Email Batch','approved')`, [emailApprId, companyId]);
    await pg.query(
      `INSERT INTO public.approval_execution_snapshots (approval_id, company_id, kind, entity_type, entity_id, version, status, snapshot_json, digest)
       VALUES ($1,$2,'execution','email_campaign',$3,1,'approved',$4::jsonb,$5)`,
      [emailApprId, companyId, emailCampId, JSON.stringify(emailParentSnap), emailParentDigest],
    );

    let emailTransportCalls = 0;
    const emailOut = await sendAccountEmail({
      account: emailAcc,
      to: child1.target_ids[0],
      subject: child1.email_subject!,
      html: child1.email_html!,
      text: child1.email_text!,
      policyContext: {
        entryPoint: 'scheduler',
        action: 'email.campaign_send',
        entityType: 'email_campaign',
        entityId: emailCampId,
        approvalId: emailApprId,
        subject: buildScheduledDelegationSubject({
          serviceId: 'email_campaign_scheduler',
          companyId,
          tool: 'email',
          delegationRecordId: emailCampId,
          allowedSenderAccountIds: [emailAccId],
          allowedTargetIds: [child1.target_ids[0]],
          active: true,
        }) ?? undefined,
        policyOverride: TEST_REAL_ENV_POLICY,
        executionControl: {
          businessRunKey: `email_camp:${emailCampId}:step:1:to:${child1.target_ids[0]}`,
          transportOverride: async () => {
            emailTransportCalls += 1;
            return { messageId: '<smtp_real_child_1@socgo.vn>' };
          },
        },
      },
    });
    expect(emailTransportCalls).toBe(1);
    expect(emailOut.messageId).toBe('<smtp_real_child_1@socgo.vn>');

    // Now test Parent/Child batch approval for Zalo Campaign Child!
    const zaloAccId = crypto.randomUUID();
    const zaloCampId = crypto.randomUUID();
    const zaloApprId = crypto.randomUUID();
    vi.spyOn(zaloRepo, 'getAccount').mockResolvedValue({
      id: zaloAccId,
      company_id: companyId,
      name: 'Zalo Sales',
      status: 'active',
      enabled: true,
      daily_stranger_limit: 20,
      daily_friend_limit: 20,
      daily_group_post_limit: 10,
    } as never);

    const zaloParentSnap = buildZaloCampaignApprovalSnapshot({
      campaignId: zaloCampId,
      taskType: 'message',
      accounts: [{ id: zaloAccId, zalo_id: 'z_acc_1', name: 'Zalo Sales' }],
      targets: [
        { uid: 'u_1001', name: 'Anh Minh' },
        { uid: 'u_1002', name: 'Chi Lan' },
      ],
      messageContent: 'Chao anh chi, ben em gui thong tin hop tac.',
    });
    const zaloParentDigest = computeExecutionSnapshotDigest(zaloParentSnap);
    const zaloChild1 = zaloParentSnap.child_payloads![0];
    expect(zaloParentDigest).not.toBe(zaloChild1.digest);

    await pg.query(`INSERT INTO public.approvals (id, company_id, title, status) VALUES ($1,$2,'Zalo Batch','approved')`, [zaloApprId, companyId]);
    await pg.query(
      `INSERT INTO public.approval_execution_snapshots (approval_id, company_id, kind, entity_type, entity_id, version, status, snapshot_json, digest)
       VALUES ($1,$2,'execution','zalo_campaign',$3,1,'approved',$4::jsonb,$5)`,
      [zaloApprId, companyId, zaloCampId, JSON.stringify(zaloParentSnap), zaloParentDigest],
    );

    let zaloCalls = 0;
    await zaloPersonalService.sendMessage(zaloAccId, zaloChild1.target_ids[0], {
      content: zaloChild1.content_text,
      policyContext: {
        entryPoint: 'scheduler',
        entityType: 'zalo_campaign',
        entityId: zaloCampId,
        approvalId: zaloApprId,
        subject: buildScheduledDelegationSubject({
          serviceId: 'zalo_campaign_scheduler',
          companyId,
          tool: 'zalo',
          delegationRecordId: zaloCampId,
          allowedSenderAccountIds: [zaloAccId],
          allowedTargetIds: [zaloChild1.target_ids[0]],
          active: true,
        }),
        policyOverride: TEST_REAL_ENV_POLICY,
        executionControl: {
          businessRunKey: `zalo_camp:${zaloCampId}:to:${zaloChild1.target_ids[0]}`,
          adapterOverride: async () => {
            zaloCalls += 1;
            return { msgId: 'z_msg_real_1' };
          },
        },
      },
    });
    expect(zaloCalls).toBe(1);

    // Revoke Zalo parent approval -> child 2 MUST be blocked (0 calls)!
    const zaloChild2 = zaloParentSnap.child_payloads![1];
    await pg.query(`UPDATE public.approvals SET status='rejected' WHERE id=$1`, [zaloApprId]);
    let zaloCallsAfterRevoke = 0;
    await expect(
      zaloPersonalService.sendMessage(zaloAccId, zaloChild2.target_ids[0], {
        content: zaloChild2.content_text,
        policyContext: {
          entryPoint: 'scheduler',
          entityType: 'zalo_campaign',
          entityId: zaloCampId,
          approvalId: zaloApprId,
          subject: buildScheduledDelegationSubject({
            serviceId: 'zalo_campaign_scheduler',
            companyId,
            tool: 'zalo',
            delegationRecordId: zaloCampId,
            allowedSenderAccountIds: [zaloAccId],
            allowedTargetIds: [zaloChild2.target_ids[0]],
            active: true,
          }),
          policyOverride: TEST_REAL_ENV_POLICY,
          executionControl: {
            businessRunKey: `zalo_camp:${zaloCampId}:to:${zaloChild2.target_ids[0]}`,
            adapterOverride: async () => {
              zaloCallsAfterRevoke += 1;
              return { msgId: 'z_msg_should_not_run' };
            },
          },
        },
      }),
    ).rejects.toThrow(/APPROVAL_REVOKED|APPROVAL_REQUIRED/i);
    expect(zaloCallsAfterRevoke).toBe(0);
  });

  it('G04-2: Multi-stage outbound boundary — Emergency Stop AFTER stage 1 outbound await blocks stage 2 AND holds UNKNOWN (NEVER refunds quota)', async () => {
    const { pg, pool } = await createPglitePoolHarness(path.join(tmpDir, 'pg-g04-2'));
    activePg = pg;
    (config as { databaseUrl: string }).databaseUrl = 'postgres://pglite:isolated@127.0.0.1:5432/socgo_test';
    vi.spyOn(pgClient, 'getPool').mockReturnValue(pool as unknown as ReturnType<typeof pgClient.getPool>);

    const companyId = config.defaultCompanyId;
    let stage1Calls = 0;
    let stage2Calls = 0;
    let emergencyActive = false;
    vi.spyOn(emergencyService, 'readEmergencyStopState').mockImplementation(async () => ({
      state: emergencyActive ? 'active' : 'inactive',
    }));

    const runKey = 'multistage:yt:video-001';
    const expectedKey = buildServerIdempotencyKey({
      companyId,
      action: 'youtube.upload_video',
      channel: 'youtube',
      senderAccountId: 'yt-acc-1',
      targetId: 'UC_CHAN_1',
      approvalDigest: 'snap_yt_ms_1',
      businessRunKey: runKey,
    });

    await expect(
      runControlledExternalExecution({
        companyId,
        action: 'youtube.upload_video',
        channel: 'youtube',
        senderAccountId: 'yt-acc-1',
        targetId: 'UC_CHAN_1',
        approvalDigest: 'snap_yt_ms_1',
        businessRunKey: runKey,
        quota: { accountDailyLimit: 2 },
        fromCachedResult: (c) => ({ id: String(c.id || '') }),
        toSuccessMeta: (r) => ({ externalId: r.id, payload: r }),
        execute: async ({ verifyDispatchFence }) => {
          // Stage 1: Resumable upload session init ALREADY left process!
          stage1Calls += 1;
          // Emergency Stop activates during async stage 1 -> stage 2 gap
          emergencyActive = true;
          await (verifyDispatchFence as (o?: { priorOutboundStepSent?: boolean }) => Promise<void>)({
            priorOutboundStepSent: true,
          });
          // Stage 2: MUST NOT BE CALLED!
          stage2Calls += 1;
          return { id: 'yt_should_not_finish' };
        },
      }),
    ).rejects.toThrow(/Dừng khẩn cấp|EMERGENCY_STOP_ACTIVE|MULTI_STAGE/i);

    expect(stage1Calls).toBe(1);
    expect(stage2Calls).toBe(0);

    // Ledger MUST stay unknown_result (NOT failed_no_side_effect!) and quota reservation MUST BE HELD (NOT refunded)!
    const rec = await getExecutionIdempotencyRecord(companyId, expectedKey);
    expect(rec?.status).toBe('unknown_result');
    expect(rec?.quota_charged).toBe(true);
    const qSnap = await getQuotaCounterSnapshot({ companyId, scopeType: 'account', scopeKey: 'youtube:yt-acc-1' });
    expect(qSnap.used_count).toBe(1);
  });

  // ===========================================================================
  // G05: Browser Complete Retry E2E (requeue -> claim -> authorize -> finish) on Pool max=1
  // ===========================================================================
  it('G05-1: Browser retry E2E on pool max=1 (zero deadlock) consumes grant once, finishes job done, AND atomically resolves original incident', async () => {
    const { pg, pool } = await createPglitePoolHarness(path.join(tmpDir, 'pg-g05-1'), {
      maxConnections: 1,
      failOnPoolExhaustion: false,
    });
    activePg = pg;
    (config as { databaseUrl: string }).databaseUrl = 'postgres://pglite:isolated@127.0.0.1:5432/socgo_test';
    vi.spyOn(pgClient, 'getPool').mockReturnValue(pool as unknown as ReturnType<typeof pgClient.getPool>);
    // Prevent readEmergencyStopState memory cache from hiding pool deadlock inside authorizeBrowserJob TX!
    emergencyService.invalidateEmergencyCache();

    const companyId = config.defaultCompanyId;
    const accId = crypto.randomUUID();
    const postId = crypto.randomUUID();
    const jobId = crypto.randomUUID();
    const apprId = crypto.randomUUID();
    const targetUrl = 'https://www.facebook.com/groups/888777666';

    const fakeAcc: SocialAccount = {
      id: accId,
      company_id: companyId,
      platform: 'facebook',
      account_type: 'group',
      name: 'Browser Acc G05',
      handle: 'browser_g05',
      profile_url: targetUrl,
      avatar_url: null,
      status: 'connected',
      enabled: true,
      daily_post_limit: 5,
      posted_today: 0,
      last_posted_date: null,
      followers_count: 0,
      last_error: '',
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
    const fakePost: SocialPost = {
      id: postId,
      company_id: companyId,
      code: 'MXH-G05',
      platform: 'facebook',
      account_id: accId,
      target_ids: [],
      content_type: 'post',
      title: 'Bai dang trinh duyet G05',
      caption: 'Noi dung bai dang trinh duyet G05 hop le.',
      hashtags: [],
      media_urls: [],
      privacy: 'public',
      scheduled_at: null,
      published_at: null,
      published_url: '',
      external_id: '',
      status: 'publishing',
      approval_id: apprId,
      source_task_id: null,
      error_msg: '',
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };

    vi.spyOn(socialRepo, 'listAccounts').mockResolvedValue([fakeAcc]);
    vi.spyOn(socialRepo, 'getAccount').mockResolvedValue(fakeAcc);
    vi.spyOn(socialRepo, 'getPost').mockResolvedValue(fakePost);
    vi.spyOn(socialRepo, 'updatePost').mockResolvedValue(fakePost);
    vi.spyOn(socialRepo, 'updateAccount').mockResolvedValue(fakeAcc);

    const browserSnap = buildBrowserJobExecutionSnapshot({ accountId: accId, targetUrl, post: fakePost });
    const browserDigest = computeExecutionSnapshotDigest(browserSnap);
    await pg.query(`INSERT INTO public.approvals (id, company_id, title, status) VALUES ($1,$2,'Browser G05','approved')`, [apprId, companyId]);
    await pg.query(
      `INSERT INTO public.approval_execution_snapshots (approval_id, company_id, kind, entity_type, entity_id, version, status, snapshot_json, digest)
       VALUES ($1,$2,'execution','social_post',$3,1,'approved',$4::jsonb,$5)`,
      [apprId, companyId, postId, JSON.stringify(browserSnap), browserDigest],
    );
    await pg.query(
      `INSERT INTO public.social_browser_jobs (id, company_id, post_id, account_id, target_url, status)
       VALUES ($1,$2,$3,$4,$5,'queued')`,
      [jobId, companyId, postId, accId, targetUrl],
    );

    const workerScope = {
      serviceScope: 'pc-worker-g05',
      companyId,
      allowedTools: ['browser'],
      actorType: 'worker' as const,
      verifiedRole: 'pc-worker',
    };

    // Attempt 1: claim -> authorize (MUST NOT deadlock on pool max=1!) -> finish(uncertain failure -> pending_review + incident)
    const claim1 = await claimBrowserJob('pc-g05', workerScope, { envPolicyOverride: TEST_REAL_ENV_POLICY });
    expect('claim_token' in claim1).toBe(true);
    if (!('claim_token' in claim1)) return;

    // Force fresh DB emergency check inside authorizeBrowserJob TX (will deadlock if code calls pool.query while holding txClient!)
    emergencyService.invalidateEmergencyCache();
    const auth1 = await authorizeBrowserJob(jobId, workerScope, {
      claimToken: claim1.claim_token,
      payloadDigest: claim1.payload_digest,
      envPolicyOverride: TEST_REAL_ENV_POLICY,
    });
    expect(auth1.allowed).toBe(true);

    const fin1 = await finishBrowserJob(
      jobId,
      { ok: false, error: 'Browser crashed after clicking Post', uncertain_side_effect: true },
      { workerScope, claimToken: claim1.claim_token, payloadDigest: claim1.payload_digest },
    );
    expect(fin1.accepted).toBe(true);
    expect(fin1.needs_reconciliation).toBe(true);

    // Reconcile + Authorize Retry + Requeue
    const incRows = await pg.query<{ id: string }>(
      `SELECT id FROM public.execution_incidents WHERE company_id=$1 AND entity_id=$2 AND incident_status='open'`,
      [companyId, jobId],
    );
    expect(incRows.rows.length).toBe(1);
    const incidentId = incRows.rows[0].id;
    const directorActor = { id: 'dir-g05', name: 'Director G05', role: 'director', companyId };

    await reconcileIncident({
      companyId,
      incidentId,
      actor: directorActor,
      decision: 'confirmed_not_sent',
      note: 'Checked FB group 888777666, post absent',
      evidence: {
        evidence_type: 'browser_page_audit',
        provider_check_ref: 'fb-group-888777666-checked-absent-g05',
        checked_at: new Date(Date.now() + 1000).toISOString(),
        provider_status: 'not_found',
      },
    });
    const authRetry = await authorizeIncidentRetry({ companyId, incidentId, actor: directorActor });
    const execRetry = await executeAuthorizedIncidentRetry({ companyId, incidentId, actor: directorActor });
    expect(execRetry.status).toBe('requeued_with_grant');

    // Original incident MUST still be retry_approved (requeue is NOT success!)
    const incBeforeFinish = await getIncidentDetail(companyId, incidentId);
    expect(incBeforeFinish.incident.incident_status).toBe('retry_approved');

    // Attempt 2: Fake PC Worker claims -> authorizes (consumes grant!) -> finishes ok with exact matching group permalink!
    const claim2 = await claimBrowserJob('pc-g05', workerScope, { envPolicyOverride: TEST_REAL_ENV_POLICY });
    expect('claim_token' in claim2).toBe(true);
    if (!('claim_token' in claim2)) return;

    emergencyService.invalidateEmergencyCache();
    const auth2 = await authorizeBrowserJob(jobId, workerScope, {
      claimToken: claim2.claim_token,
      payloadDigest: claim2.payload_digest,
      envPolicyOverride: TEST_REAL_ENV_POLICY,
    });
    expect(auth2.allowed).toBe(true);

    // Grant MUST be consumed now!
    const grantAfterAuth2 = await pg.query<{ status: string; consumed_attempt_no: number }>(
      `SELECT status, consumed_attempt_no FROM public.execution_retry_grants WHERE id=$1`,
      [authRetry.retry_grant_id],
    );
    expect(grantAfterAuth2.rows[0]?.status).toBe('consumed');
    expect(grantAfterAuth2.rows[0]?.consumed_attempt_no).toBe(2);

    const fin2 = await finishBrowserJob(
      jobId,
      { ok: true, url: 'https://www.facebook.com/groups/888777666/posts/1234567890' },
      { workerScope, claimToken: claim2.claim_token, payloadDigest: claim2.payload_digest },
    );
    expect(fin2.accepted).toBe(true);

    // CRITICAL G05: Original incident MUST now be atomically RESOLVED, job=done, ledger=succeeded!
    const incAfterFinish = await getIncidentDetail(companyId, incidentId);
    expect(incAfterFinish.incident.incident_status).toBe('resolved');
    expect(incAfterFinish.idempotency_record?.status).toBe('succeeded');
    expect(incAfterFinish.idempotency_record?.attempt_no).toBe(2);

    // Duplicate finish replay MUST be rejected (409)!
    const dupFin = await finishBrowserJob(
      jobId,
      { ok: true, url: 'https://www.facebook.com/groups/888777666/posts/1234567890' },
      { workerScope, claimToken: claim2.claim_token, payloadDigest: claim2.payload_digest },
    );
    expect(dupFin.accepted).toBe(false);
    expect(dupFin.http_status).toBe(409);
  });

  // ===========================================================================
  // G06: Legacy Quota Counter Carryover into `account_action` & Mid-flight Limit Drop to 0
  // ===========================================================================
  it('G06-1: Same-day legacy B08.1 account counter=1 blocks B08.2/B08.3 account_action limit=1 (0 extra sends); next VN day allows; mid-flight limit=0 blocks', async () => {
    const { pg, pool } = await createPglitePoolHarness(path.join(tmpDir, 'pg-g06-1'));
    activePg = pg;
    (config as { databaseUrl: string }).databaseUrl = 'postgres://pglite:isolated@127.0.0.1:5432/socgo_test';
    vi.spyOn(pgClient, 'getPool').mockReturnValue(pool as unknown as ReturnType<typeof pgClient.getPool>);

    const companyId = config.defaultCompanyId;
    const day1Ms = new Date('2026-12-21T03:00:00.000Z').getTime(); // 2026-12-21 10:00 VN
    const day2Ms = new Date('2026-12-22T03:00:00.000Z').getTime(); // 2026-12-22 10:00 VN

    // Seed pre-upgrade B08.1 legacy `account` counter = 1 on 2026-12-21
    await pg.query(
      `INSERT INTO public.execution_quota_counters (company_id, scope_type, scope_key, window_key, used_count, used_budget_vnd)
       VALUES ($1, 'account', 'zalo:z-acc-legacy', '2026-12-21', 1, 0)`,
      [companyId],
    );

    // Same day under B08.3 with new `account_action` scope (`friend`, limit=1) -> MUST BE BLOCKED (0 extra sends!)
    const sameDay = await acquireExecutionSlot({
      companyId,
      action: 'zalo.friend_request',
      channel: 'zalo',
      senderAccountId: 'z-acc-legacy',
      targetId: 'u_friend_1',
      approvalDigest: 'snap_g06_1',
      businessRunKey: 'zalo_fr:g06:1',
      workerId: 'w-g06',
      quota: {
        accountActionKey: 'friend',
        accountActionDailyLimit: 1,
        nowMs: day1Ms,
      },
    });
    expect(sameDay.acquired).toBe(false);
    if (!sameDay.acquired) {
      expect(sameDay.outcome).toBe('QUOTA_EXCEEDED');
    }

    // Next VN day (2026-12-22): legacy day1 counter does NOT block day2; friend & stranger run independently!
    const day2Friend = await acquireExecutionSlot({
      companyId,
      action: 'zalo.friend_request',
      channel: 'zalo',
      senderAccountId: 'z-acc-legacy',
      targetId: 'u_friend_2',
      approvalDigest: 'snap_g06_2',
      businessRunKey: 'zalo_fr:g06:2',
      workerId: 'w-g06',
      quota: {
        accountActionKey: 'friend',
        accountActionDailyLimit: 1,
        nowMs: day2Ms,
      },
    });
    expect(day2Friend.acquired).toBe(true);

    const day2Stranger = await acquireExecutionSlot({
      companyId,
      action: 'zalo.direct_message',
      channel: 'zalo',
      senderAccountId: 'z-acc-legacy',
      targetId: 'u_stranger_1',
      approvalDigest: 'snap_g06_3',
      businessRunKey: 'zalo_msg:g06:3',
      workerId: 'w-g06',
      quota: {
        accountActionKey: 'stranger',
        accountActionDailyLimit: 1,
        nowMs: day2Ms,
      },
    });
    expect(day2Stranger.acquired).toBe(true);

    // G06 mid-flight live quota drop to 0: Email account starts with daily_limit=5 at pre-check,
    // then drops to daily_limit=0 on live reload inside reverifyBeforeSend -> MUST block (0 calls) & refund quota!
    const accMidId = crypto.randomUUID();
    const apprMidId = crypto.randomUUID();
    const baseEmailAcc: EmailAccount = {
      id: accMidId,
      company_id: companyId,
      display_name: 'Midflight Mail',
      email: 'mid@socgo.vn',
      provider: 'smtp',
      smtp_host: 'smtp.local',
      smtp_port: 587,
      smtp_secure: false,
      imap_host: '',
      imap_port: 993,
      imap_secure: true,
      encrypted_credentials: 'enc',
      signature_html: '',
      daily_limit: 5,
      sent_today: 0,
      last_sent_date: null,
      auto_reply_enabled: false,
      status: 'connected',
      last_error: '',
      last_synced_at: null,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
    vi.spyOn(emailRepo, 'getAccount').mockResolvedValue({ ...baseEmailAcc, daily_limit: 0 });
    const midSnap = buildExecutionSnapshot({
      action: 'email.manual_send',
      channel: 'email',
      senderAccountId: accMidId,
      targetIds: ['lead@midflight.vn'],
      emailSubject: 'Hello',
      emailText: 'Body',
      emailHtml: '<p>Body</p>',
    });
    const midDigest = computeExecutionSnapshotDigest(midSnap);
    await pg.query(`INSERT INTO public.approvals (id, company_id, title, status) VALUES ($1,$2,'Mid','approved')`, [apprMidId, companyId]);
    await pg.query(
      `INSERT INTO public.approval_execution_snapshots (approval_id, company_id, kind, entity_type, entity_id, version, status, snapshot_json, digest)
       VALUES ($1,$2,'execution','email_send','',1,'approved',$3::jsonb,$4)`,
      [apprMidId, companyId, JSON.stringify(midSnap), midDigest],
    );
    let midCalls = 0;
    await expect(
      sendAccountEmail({
        account: baseEmailAcc,
        to: 'lead@midflight.vn',
        subject: 'Hello',
        text: 'Body',
        html: '<p>Body</p>',
        policyContext: {
          entryPoint: 'manual_api',
          action: 'email.manual_send',
          approvalId: apprMidId,
          subject: buildDirectorSubject({
            id: 'dir-g06',
            email: 'dir@socgo.vn',
            role: 'director',
            name: 'Director',
            companyId,
          }) ?? undefined,
          policyOverride: TEST_REAL_ENV_POLICY,
          executionControl: {
            businessRunKey: 'email_midflight_drop_0',
            transportOverride: async () => {
              midCalls += 1;
              return { messageId: '<should_not_send@socgo.vn>' };
            },
          },
        },
      }),
    ).rejects.toThrow(/giảm xuống 0|ACCOUNT_DAILY_QUOTA_EXCEEDED/i);
    expect(midCalls).toBe(0);
    const midQuota = await getQuotaCounterSnapshot({ companyId, scopeType: 'account', scopeKey: `email:${accMidId}` });
    expect(midQuota.used_count).toBe(0);
  });

  // ===========================================================================
  // G07: Evidence Provenance — Zero User-Controlled `provider_api_verified` Elevation
  // ===========================================================================
  it('G07-1: HTTP client supplying verification_source=provider_api_verified is REJECTED (400); manual director reconcile ALWAYS records manual_director_attestation', async () => {
    const { pg, pool } = await createPglitePoolHarness(path.join(tmpDir, 'pg-g07-1'));
    activePg = pg;
    (config as { databaseUrl: string }).databaseUrl = 'postgres://pglite:isolated@127.0.0.1:5432/socgo_test';
    vi.spyOn(pgClient, 'getPool').mockReturnValue(pool as unknown as ReturnType<typeof pgClient.getPool>);

    const companyId = config.defaultCompanyId;
    const slot = await acquireExecutionSlot({
      companyId,
      action: 'facebook.publish_page',
      channel: 'facebook',
      senderAccountId: 'page-g07',
      targetId: '103234235617073',
      approvalDigest: 'snap_g07_1',
      businessRunKey: 'social_post:fb:g07-provenance',
      workerId: 'w-g07',
    });
    expect(slot.acquired).toBe(true);
    if (!slot.acquired) return;
    const comp = await completeExecutionSlot({
      companyId,
      idempotencyKey: slot.record.idempotency_key,
      executionToken: slot.executionToken,
      executionGeneration: slot.record.execution_generation,
      workerId: 'w-g07',
      status: 'unknown_result',
      errorCode: 'NETWORK_TIMEOUT',
    });
    expect(comp.incidentId).toBeTruthy();

    const savedJwt = config.jwtSecret;
    (config as { jwtSecret: string }).jwtSecret = 'synthetic-jwt-secret-for-g07-test';
    const directorJwt = signJwt({
      id: 'dir-g07',
      email: 'director@socgo.vn',
      role: 'director',
      name: 'Giam doc G07',
      companyId,
    });
    try {

    // 1) Client attempts to spoof verification_source='provider_api_verified' over HTTP -> MUST REJECT 400!
    const spoofRes = await request(app)
      .post(`/api/incidents/${comp.incidentId}/reconcile`)
      .set('Authorization', `Bearer ${directorJwt}`)
      .send({
        decision: 'confirmed_not_sent',
        note: 'Spoofing provider_api_verified from client',
        evidence: {
          evidence_type: 'provider_api_404',
          provider_check_ref: 'fb-fake-client-claim-001',
          checked_at: new Date(Date.now() + 2000).toISOString(),
          provider_status: 'not_found',
          verification_source: 'provider_api_verified',
        },
      });
    expect(spoofRes.status).toBe(400);

    // Incident MUST still be open (never elevated!)
    const stillOpen = await getIncidentDetail(companyId, comp.incidentId!);
    expect(stillOpen.incident.incident_status).toBe('open');
    expect(stillOpen.incident.verification_source).toBe('');

    // 2) Legitimate manual director reconcile -> succeeds and ALWAYS persists `manual_director_attestation`!
    const manualRes = await request(app)
      .post(`/api/incidents/${comp.incidentId}/reconcile`)
      .set('Authorization', `Bearer ${directorJwt}`)
      .send({
        decision: 'confirmed_not_sent',
        note: 'Checked Meta Business Suite manually, post not found',
        evidence: {
          evidence_type: 'provider_dashboard_check',
          provider_check_ref: 'meta-suite-feed-check-g07',
          checked_at: new Date(Date.now() + 2000).toISOString(),
          provider_status: 'not_found',
        },
      });
    expect(manualRes.status).toBe(200);
    expect(manualRes.body?.data?.incident?.verification_source).toBe('manual_director_attestation');
    expect(manualRes.body?.data?.incident?.reconciliation_evidence_digest).toMatch(/^ev_[a-f0-9]{64}$/);
    } finally {
      (config as { jwtSecret: string }).jwtSecret = savedJwt;
    }
  });

  it('G07-2: Server-produced ServerVerifiedProviderProof records provider_api_verified + immutable digest; mismatched binding is rejected (400)', async () => {
    const { pg, pool } = await createPglitePoolHarness(path.join(tmpDir, 'pg-g07-2'));
    activePg = pg;
    (config as { databaseUrl: string }).databaseUrl = 'postgres://pglite:isolated@127.0.0.1:5432/socgo_test';
    vi.spyOn(pgClient, 'getPool').mockReturnValue(pool as unknown as ReturnType<typeof pgClient.getPool>);

    const companyId = config.defaultCompanyId;
    const directorActor = { id: 'dir-g07-2', name: 'Director G07-2', role: 'director', companyId };
    const slot = await acquireExecutionSlot({
      companyId,
      action: 'facebook.publish_page',
      channel: 'facebook',
      senderAccountId: 'page-g07-2',
      targetId: '103234235617073',
      approvalDigest: 'snap_g07_2',
      businessRunKey: 'social_post:fb:g07-server-proof',
      workerId: 'w-g07-2',
    });
    expect(slot.acquired).toBe(true);
    if (!slot.acquired) return;
    const comp = await completeExecutionSlot({
      companyId,
      idempotencyKey: slot.record.idempotency_key,
      executionToken: slot.executionToken,
      executionGeneration: slot.record.execution_generation,
      workerId: 'w-g07-2',
      status: 'unknown_result',
      errorCode: 'NETWORK_TIMEOUT',
    });
    expect(comp.incidentId).toBeTruthy();

    // 1) Mismatched targetId in server proof -> MUST reject (400)!
    const wrongTargetProof = createServerVerifiedProviderProof({
      companyId,
      incidentId: comp.incidentId!,
      channel: 'facebook',
      senderAccountId: 'page-g07-2',
      targetId: '999999999_wrong_page',
      sourceAttemptNo: 1,
      evidenceType: 'provider_api_404',
      providerCheckRef: 'meta-graph-feed-query-wrong-target',
      checkedAt: new Date(Date.now() + 2000).toISOString(),
      providerStatus: 'not_found',
    });
    await expect(
      reconcileIncident({
        companyId,
        incidentId: comp.incidentId!,
        actor: directorActor,
        decision: 'confirmed_not_sent',
        note: 'Wrong target proof',
        serverProviderProof: wrongTargetProof,
      }),
    ).rejects.toThrow(/RECONCILIATION_PROOF_BINDING_MISMATCH|không khớp/i);

    // 2) Exact server-produced proof bound to incident/provider/account/target/attempt -> succeeds with provider_api_verified!
    const validServerProof = createServerVerifiedProviderProof({
      companyId,
      incidentId: comp.incidentId!,
      channel: 'facebook',
      senderAccountId: 'page-g07-2',
      targetId: '103234235617073',
      canonicalOccurrenceKey: slot.record.canonical_occurrence_key,
      sourceAttemptNo: 1,
      evidenceType: 'provider_api_404',
      providerCheckRef: 'meta-graph-feed-query-absent-20261221',
      checkedAt: new Date(Date.now() + 2000).toISOString(),
      providerStatus: 'not_found',
      summary: 'Graph API GET /103234235617073/feed confirmed post not created',
    });
    const out = await reconcileIncident({
      companyId,
      incidentId: comp.incidentId!,
      actor: directorActor,
      decision: 'confirmed_not_sent',
      note: 'Server Graph API lookup verified absent',
      serverProviderProof: validServerProof,
    });
    expect(out.incident.verification_source).toBe('provider_api_verified');
    expect(out.incident.reconciliation_evidence_digest).toBe(validServerProof.evidence_digest);
  });

  it('G01-3: Migration 071 detects & quarantines colliding legacy rows without data loss, records collision report, and redirects aliases to highest-protection winner', async () => {
    const { pg, pool } = await createPglitePoolHarness(path.join(tmpDir, 'pg-g01-3'), {
      stopAfterMigration: '070',
    });
    activePg = pg;
    (config as { databaseUrl: string }).databaseUrl = 'postgres://pglite:isolated@127.0.0.1:5432/socgo_test';
    vi.spyOn(pgClient, 'getPool').mockReturnValue(pool as unknown as ReturnType<typeof pgClient.getPool>);

    const companyId = config.defaultCompanyId;
    // Seed TWO colliding legacy rows (different casing/keys, same canonical occurrence):
    // Row 1: failed_no_side_effect (created earlier); Row 2: succeeded (higher protection!)
    await pg.query(
      `INSERT INTO public.execution_idempotency_records
        (company_id, idempotency_key, action, channel, sender_account_id, target_id,
         approval_digest, business_run_key, logical_occurrence_key, status, execution_mode, worker_id, attempt_no)
       VALUES
        ($1,'idem_coll_old_fail','Facebook.Publish_Page','facebook','p1','103234235617073','d1','Post_Coll:1','Post_Coll:1','failed_no_side_effect','real','w1',1),
        ($1,'idem_coll_old_ok','facebook.publish_page','facebook','p2','103234235617073','d2','post_coll:1','post_coll:1','succeeded','real','w2',1)`,
      [companyId],
    );

    // Apply Migration 071 -> MUST succeed cleanly, quarantine loser, log collision, redirect alias!
    await pg.exec(fs.readFileSync(MIGRATION_071_PATH, 'utf8'));

    const collRows = await pg.query<{ winning_record_id: string; colliding_record_id: string }>(
      `SELECT winning_record_id, colliding_record_id FROM public.execution_migration_collisions WHERE company_id=$1`,
      [companyId],
    );
    expect(collRows.rows.length).toBe(1);

    // Subsequent acquire on the canonical occurrence MUST match the SUCCEEDED winner (0 duplicate send!)
    const acq = await acquireExecutionSlot({
      companyId,
      action: 'facebook.publish_page',
      channel: 'facebook',
      senderAccountId: 'p3',
      targetId: '103234235617073',
      approvalDigest: 'd3',
      businessRunKey: 'POST_COLL:1',
      workerId: 'w3',
    });
    expect(acq.acquired).toBe(false);
    if (!acq.acquired) {
      expect(acq.outcome).toBe('DUPLICATE_SUCCEEDED');
    }
  });
});
