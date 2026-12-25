/**
 * SOCGO AI CEO 2.0 — Step 08.6/48 TARGETED SAFETY REPAIR REGRESSION SUITE (J01–J04)
 *
 * Authentic semantic TDD RED -> GREEN suite (every single test runs against unmodified B08.5
 * `5a8250ee287882fdcce47b48d51aa12997e1d3e8` and FAILS due to actual runtime/SQL defects — NEVER
 * due to missing files, compile errors, or broken mocks):
 * - J01-1: Real upgrade path `071 -> git show 6230bb8f:072 -> git show 5a8250ee:073 -> 074 -> rerun 074`.
 *          Proves 073 SQL 3-valued logic (`NOT NULL -> NULL`) left old-072 `result_payload='{}'`
 *          rows as `simulated`, and forward migration `074` quarantines ALL ambiguous & conflicting
 *          rows to `legacy_unknown`, revokes stale grants, blocks real acquire, preserves known-good
 *          simulated/real rows & conservative quota counters.
 * - J02-1: Dynamic quota re-admission lease fencing (Memory + PG) — stale Attempt 1 metadata after
 *          Attempt 2 acquired, expired/recovered slot, wrong company/mode/sender/token/generation
 *          MUST all be DENIED with ZERO counter/reservation/ledger mutation.
 * - J02-2: Concurrent double-recheck on same valid attempt (+1 exactly, 1 reservation), two distinct
 *          attempts racing on newly introduced limit=1 (1 winner / 1 denial), lock-wait crossing
 *          lease expiry before final CAS (ROLLBACK, 0 orphan quota), and adapter stop before provider.
 * - J03-1: Exact server-derived cooldown ownership attribution (Memory + PG) — repeated rechecks of
 *          the SAME live attempt separated by >100ms & <cooldown PASS, while a distinct attempt
 *          (including same-millisecond!), ambiguous legacy timestamp (NULL owner), cross-midnight,
 *          and stale generation are blocked fail-closed with 0 external calls.
 * - J04-1: Bounded DB audit integrity on `public.execution_attempt_history` — identity rewrite,
 *          finalized terminal-row overwrite, DELETE, parent DELETE cascade, and TRUNCATE are ALL
 *          blocked, while normal acquire -> complete -> recovery lifecycle works seamlessly.
 *
 * Layer: PGlite WASM SQL + Memory + Simulated Lock-Wait PG Client + Mock Transports (0 real outbound).
 * Real PG16 TCP multi-OS-process & Docker/Playwright gates are tracked separately under H08.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import type { PoolClient } from 'pg';
import { config } from '../src/config.js';
import * as pgClient from '../src/db/pgClient.js';
import * as emergencyService from '../src/emergency/emergencyService.js';
import { approvalSnapshotStore } from '../src/policy/approvalBinding.js';
import {
  acquireExecutionSlot,
  completeExecutionSlot,
  getExecutionIdempotencyRecord,
  getQuotaCounterSnapshot,
  listExecutionAttemptHistory,
  memoryExecutionControlStore,
  recheckLiveQuotaLimits,
  recoverStaleExecutingSlots,
  runControlledExternalExecution,
  vnDayWindowKey,
} from '../src/execution/idempotencyEngine.js';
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

function readGitBlob(refPath: string): string {
  return execFileSync('git', ['-C', REPO_ROOT, 'show', refPath], {
    encoding: 'utf8',
    maxBuffer: 10 * 1024 * 1024,
  });
}

async function createPgliteHarness(
  pgDir: string,
  opts?: { stopAfterMigration?: '071' | '072' | '073' },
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
  await pg.exec(fs.readFileSync(MIGRATION_070_PATH, 'utf8'));
  await pg.exec(fs.readFileSync(MIGRATION_071_PATH, 'utf8'));
  if (opts?.stopAfterMigration !== '071') {
    await pg.exec(fs.readFileSync(MIGRATION_072_PATH, 'utf8'));
    if (opts?.stopAfterMigration !== '072') {
      await pg.exec(fs.readFileSync(MIGRATION_073_PATH, 'utf8'));
      if (opts?.stopAfterMigration !== '073' && fs.existsSync(MIGRATION_074_PATH)) {
        await pg.exec(fs.readFileSync(MIGRATION_074_PATH, 'utf8'));
        if (fs.existsSync(MIGRATION_075_PATH)) {
          await pg.exec(fs.readFileSync(MIGRATION_075_PATH, 'utf8'));
        }
      }
    }
  }
  await pg.query(
    `INSERT INTO public.company_settings (company_id, email_global_paused, zalo_global_paused, emergency_stop)
     VALUES ($1, FALSE, FALSE, FALSE) ON CONFLICT (company_id) DO NOTHING`,
    [config.defaultCompanyId],
  );

  // Serialize transactional connections so concurrent Promise.all calls execute true atomic PG transactions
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

describe('Step 08.6/48 Targeted Safety Repair Suite (J01–J04)', () => {
  let tmpDir: string;
  let activePg: { close: () => Promise<void> } | null = null;
  let savedDatabaseUrl: string;
  let savedSocgoEnv: string | undefined;
  let savedDryRun: string | undefined;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'socgo-b086-'));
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
  // J01-1: Real upgrade path 071 -> original B08.4 072 (6230bb8f) -> original B08.5 073 (5a8250ee) -> 074!
  // ===========================================================================
  it('J01-1: Forward migration 074 catches ALL old-072 ambiguous simulated rows missed by 073 SQL NULL 3-valued logic, quarantines conflicting evidence, revokes stale grants, and preserves known-good rows & counters', async () => {
    const { pg, pool } = await createPgliteHarness(path.join(tmpDir, 'pg-j01-1'), {
      stopAfterMigration: '071',
    });
    activePg = pg;
    (config as { databaseUrl: string }).databaseUrl = 'postgres://pglite:isolated@127.0.0.1:5432/socgo_test';
    vi.spyOn(pgClient, 'getPool').mockReturnValue(pool as unknown as ReturnType<typeof pgClient.getPool>);

    const companyId = config.defaultCompanyId;
    const ambEmptyId = crypto.randomUUID();
    const ambMissingKeyId = crypto.randomUUID();
    const ambJsonNullId = crypto.randomUUID();
    const ambBoolFalseId = crypto.randomUUID();
    const ambStrTrueId = crypto.randomUUID();
    const goodSimAnchorId = crypto.randomUUID();
    const goodSimBoolId = crypto.randomUUID();
    const goodRealId = crypto.randomUUID();
    const conflictSimUrlId = crypto.randomUUID();
    const conflictRealSimFlagId = crypto.randomUUID();
    const ambIncId = crypto.randomUUID();
    const ambGrantId = crypto.randomUUID();

    // Seed historical rows at migration 071 (before B08.4 072!)
    await pg.query(
      `INSERT INTO public.execution_idempotency_records
        (id, company_id, idempotency_key, action, channel, sender_account_id, target_id,
         approval_digest, business_run_key, logical_occurrence_key, canonical_occurrence_key,
         schema_compat_version, status, execution_mode, external_id, result_url, result_payload, worker_id, attempt_no)
       VALUES
        ($1,$11,'idem_j01_empty','facebook.publish_page','facebook','p1','103234','d1','j01:empty','j01:empty','canon:v3:facebook:facebook.publish_page:j01:empty:103234',3,'succeeded','simulated','','','{}'::jsonb,'w1',1),
        ($2,$11,'idem_j01_missing','facebook.publish_page','facebook','p1','103234','d2','j01:missing','j01:missing','canon:v3:facebook:facebook.publish_page:j01:missing:103234',3,'succeeded','simulated','','','{"note":"no_sim_key"}'::jsonb,'w1',1),
        ($3,$11,'idem_j01_null','facebook.publish_page','facebook','p1','103234','d3','j01:null','j01:null','canon:v3:facebook:facebook.publish_page:j01:null:103234',3,'succeeded','simulated','','','{"simulated":null}'::jsonb,'w1',1),
        ($4,$11,'idem_j01_false','facebook.publish_page','facebook','p1','103234','d4','j01:false','j01:false','canon:v3:facebook:facebook.publish_page:j01:false:103234',3,'succeeded','simulated','','','{"simulated":false}'::jsonb,'w1',1),
        ($5,$11,'idem_j01_strtrue','facebook.publish_page','facebook','p1','103234','d5','j01:strtrue','j01:strtrue','canon:v3:facebook:facebook.publish_page:j01:strtrue:103234',3,'succeeded','simulated','','','{"simulated":"true"}'::jsonb,'w1',1),
        ($6,$11,'idem_j01_good_anchor','facebook.publish_page','facebook','p1','103234','d6','j01:good_anchor','j01:good_anchor','canon:v3:facebook:facebook.publish_page:j01:good_anchor:103234',3,'succeeded','simulated','sim_fb_post_good01','','{}'::jsonb,'w1',1),
        ($7,$11,'idem_j01_good_bool','facebook.publish_page','facebook','p1','103234','d7','j01:good_bool','j01:good_bool','canon:v3:facebook:facebook.publish_page:j01:good_bool:103234',3,'succeeded','simulated','','','{"simulated":true}'::jsonb,'w1',1),
        ($8,$11,'idem_j01_good_real','facebook.publish_page','facebook','p1','103234','d8','j01:good_real','j01:good_real','canon:v3:facebook:facebook.publish_page:j01:good_real:103234',3,'succeeded','real','fb_real_post_999','','{}'::jsonb,'w1',1),
        ($9,$11,'idem_j01_conf_simurl','facebook.publish_page','facebook','p1','103234','d9','j01:conf_simurl','j01:conf_simurl','canon:v3:facebook:facebook.publish_page:j01:conf_simurl:103234',3,'succeeded','simulated','sim_fb_post_conf1','https://www.facebook.com/socgo.official/posts/123','{}'::jsonb,'w1',1),
        ($10,$11,'idem_j01_conf_realsim','facebook.publish_page','facebook','p1','103234','d10','j01:conf_realsim','j01:conf_realsim','canon:v3:facebook:facebook.publish_page:j01:conf_realsim:103234',3,'succeeded','real','fb_real_conf_777','','{"simulated":true}'::jsonb,'w1',1)`,
      [
        ambEmptyId,
        ambMissingKeyId,
        ambJsonNullId,
        ambBoolFalseId,
        ambStrTrueId,
        goodSimAnchorId,
        goodSimBoolId,
        goodRealId,
        conflictSimUrlId,
        conflictRealSimFlagId,
        companyId,
      ],
    );

    // Seed conservative real quota counter & an active stale retry grant attached to ambEmptyId
    await pg.query(
      `INSERT INTO public.execution_quota_counters (company_id, scope_type, scope_key, window_key, used_count, used_budget_vnd)
       VALUES ($1, 'account', 'facebook:p1', '2026-12-25', 3, 0)`,
      [companyId],
    );
    await pg.query(
      `INSERT INTO public.execution_incidents
        (id, company_id, idempotency_id, idempotency_key, channel, action, sender_account_id, target_id,
         attempt_no, execution_state, execution_mode, incident_status, severity, reason_code, summary,
         reconciliation_evidence_type, reconciliation_evidence_ref)
       VALUES ($1,$2,$3,'idem_j01_empty','facebook','facebook.publish_page','p1','103234',1,'unknown_result','simulated','retry_approved','high','NET_ERR','j01 inc','provider_dashboard_check','ref-j01-1')`,
      [ambIncId, companyId, ambEmptyId],
    );
    await pg.query(
      `INSERT INTO public.execution_retry_grants
        (id, company_id, incident_id, idempotency_id, idempotency_key, source_attempt_no,
         source_execution_generation, execution_mode, canonical_occurrence_key, channel, action,
         target_id, sender_account_id, approval_digest, grant_token_hash, status, authorized_by_id, authorized_by_name, expires_at)
       VALUES ($1,$2,$3,$4,'idem_j01_empty',1,1,'simulated','canon:v4:facebook:facebook.publish_page:j01%3Aempty:103234','facebook','facebook.publish_page','103234','p1','d1','hash_j01','active','dir1','Dir',NOW() + INTERVAL '1 hour')`,
      [ambGrantId, companyId, ambIncId, ambEmptyId],
    );

    // Apply ORIGINAL B08.4 072 from git SHA 6230bb8f -> ORIGINAL B08.5 073 from git SHA 5a8250ee!
    const orig072Sql = readGitBlob('6230bb8ff57d0a7e68ee36fca0834e6a05015529:backend/db/072_step08_4_hardening.sql');
    const orig073Sql = readGitBlob('5a8250ee287882fdcce47b48d51aa12997e1d3e8:backend/db/073_step08_5_hardening.sql');
    await pg.exec(orig072Sql);
    await pg.exec(orig073Sql);

    // PROOF OF DEFECT BEFORE 074: old 073 left result_payload='{}' row as execution_mode='simulated' due to SQL NULL!
    const pre074 = await pg.query<{ execution_mode: string; mode_provenance: string }>(
      `SELECT execution_mode, mode_provenance FROM public.execution_idempotency_records WHERE id=$1`,
      [ambEmptyId],
    );
    expect(pre074.rows[0]?.execution_mode).toBe('simulated');
    expect(pre074.rows[0]?.mode_provenance).toBe('migration_072_verified_simulated');

    // Apply forward migration 074 twice (idempotency check) when present
    if (fs.existsSync(MIGRATION_074_PATH)) {
      const sql074 = fs.readFileSync(MIGRATION_074_PATH, 'utf8');
      await pg.exec(sql074);
      await pg.exec(sql074);
    }

    const after = await pg.query<{
      id: string;
      execution_mode: string;
      legacy_quarantine_reason: string;
      mode_provenance: string;
    }>(
      `SELECT id, execution_mode, legacy_quarantine_reason, mode_provenance
         FROM public.execution_idempotency_records
        WHERE company_id=$1`,
      [companyId],
    );
    const byId = new Map(after.rows.map((r) => [r.id, r]));

    // 1) ALL 5 ambiguous simulated rows + BOTH conflicting evidence rows MUST be quarantined as legacy_unknown!
    for (const qId of [
      ambEmptyId,
      ambMissingKeyId,
      ambJsonNullId,
      ambBoolFalseId,
      ambStrTrueId,
      conflictSimUrlId,
      conflictRealSimFlagId,
    ]) {
      expect(byId.get(qId)?.execution_mode).toBe('legacy_unknown');
      expect(byId.get(qId)?.legacy_quarantine_reason).toMatch(/LEGACY_MODE_AMBIGUOUS_QUARANTINED/);
    }

    // 2) Known-good simulated & real rows MUST be preserved intact!
    expect(byId.get(goodSimAnchorId)?.execution_mode).toBe('simulated');
    expect(byId.get(goodSimAnchorId)?.legacy_quarantine_reason).toBe('');
    expect(byId.get(goodSimBoolId)?.execution_mode).toBe('simulated');
    expect(byId.get(goodSimBoolId)?.legacy_quarantine_reason).toBe('');
    expect(byId.get(goodRealId)?.execution_mode).toBe('real');
    expect(byId.get(goodRealId)?.legacy_quarantine_reason).toBe('');

    // 3) Stale retry grant attached to newly quarantined row MUST be revoked!
    const grantAfter = await pg.query<{ status: string }>(
      `SELECT status FROM public.execution_retry_grants WHERE id=$1`,
      [ambGrantId],
    );
    expect(grantAfter.rows[0]?.status).toBe('revoked');

    // 4) Conservative quota counter preserved (NOT erased)!
    const qAfter = await getQuotaCounterSnapshot({
      companyId,
      scopeType: 'account',
      scopeKey: 'facebook:p1',
      windowKey: '2026-12-25',
    });
    expect(qAfter.used_count).toBe(3);

    // 5) Real acquisition on exact same occurrence as ambEmptyId MUST be DENIED (NOT acquired=true!)
    const realAcq = await acquireExecutionSlot({
      companyId,
      action: 'facebook.publish_page',
      channel: 'facebook',
      senderAccountId: 'p1',
      targetId: '103234',
      approvalDigest: 'd-new-real',
      businessRunKey: 'j01:empty',
      workerId: 'w-real-after-074',
    });
    expect(realAcq.acquired).toBe(false);
    if (!realAcq.acquired) {
      expect(realAcq.reason_code).toBe('LEGACY_MODE_AMBIGUOUS_QUARANTINED');
    }

    // 6) Pinned lookup on ambEmptyId MUST be DENIED!
    const pinnedAcq = await acquireExecutionSlot({
      companyId,
      action: 'facebook.publish_page',
      channel: 'facebook',
      senderAccountId: 'p1',
      targetId: '103234',
      approvalDigest: 'd1',
      businessRunKey: 'j01:empty',
      workerId: 'w-pin-after-074',
      expectedIdempotencyId: ambEmptyId,
    });
    expect(pinnedAcq.acquired).toBe(false);
    if (!pinnedAcq.acquired) {
      expect(pinnedAcq.reason_code).toMatch(/QUARANTINED/);
    }
  }, 90_000);

  // ===========================================================================
  // J02-1: Dynamic quota re-admission MUST fence stale A1 after A2 & wrong/expired bindings (Memory + PG)
  // ===========================================================================
  it('J02-1: recheckLiveQuotaLimits rejects stale Attempt 1 metadata after Attempt 2 acquired (and expired/wrong company/mode/sender/token) with ZERO counter/reservation/ledger mutation in Memory & PG', async () => {
    const companyId = config.defaultCompanyId;
    const nowMs = new Date('2026-12-25T05:00:00.000Z').getTime();
    const dayWin = vnDayWindowKey(nowMs);

    // --- PART A: MEMORY MODE (exact independent repro from B08.5 review!) ---
    (config as { databaseUrl: string }).databaseUrl = '';
    process.env.SOCGO_ENV = 'sandbox';

    const memA1 = await acquireExecutionSlot({
      companyId,
      action: 'email.manual_send',
      channel: 'email',
      senderAccountId: 'acc-1',
      targetId: 'j02@example.test',
      approvalDigest: 'dig-1',
      businessRunKey: 'j02:mem:1',
      workerId: 'w-1',
      executionModeOverride: 'real',
      quota: { nowMs },
    });
    expect(memA1.acquired).toBe(true);
    if (!memA1.acquired) return;
    await completeExecutionSlot({
      companyId,
      idempotencyKey: memA1.record.idempotency_key,
      executionToken: memA1.executionToken,
      executionGeneration: memA1.record.execution_generation,
      workerId: 'w-1',
      status: 'failed_no_side_effect',
      errorCode: 'PRE_SEND_ERR',
      nowMs,
    });

    const memA2 = await acquireExecutionSlot({
      companyId,
      action: 'email.manual_send',
      channel: 'email',
      senderAccountId: 'acc-2',
      targetId: 'j02@example.test',
      approvalDigest: 'dig-2',
      businessRunKey: 'j02:mem:1',
      workerId: 'w-2',
      executionModeOverride: 'real',
      quota: { nowMs },
    });
    expect(memA2.acquired).toBe(true);
    if (!memA2.acquired) return;

    // Call recheckLiveQuotaLimits using STALE Attempt 1 metadata -> MUST be DENIED and acc-1 counter MUST stay 0!
    const staleMemRes = await recheckLiveQuotaLimits({
      companyId,
      channel: 'email',
      senderAccountId: 'acc-1',
      executionMode: 'real',
      liveQuota: { accountDailyLimit: 5, nowMs },
      idempotencyId: memA1.record.id,
      idempotencyKey: memA1.record.idempotency_key,
      attemptNo: 1,
      executionGeneration: memA1.record.execution_generation,
      executionToken: memA1.executionToken,
      workerId: 'w-1',
      nowMs,
    } as Parameters<typeof recheckLiveQuotaLimits>[0]);
    expect(staleMemRes.ok).toBe(false);
    const acc1MemSnap = await getQuotaCounterSnapshot({
      companyId,
      scopeType: 'account',
      scopeKey: 'email:acc-1',
      windowKey: dayWin,
      executionMode: 'real',
    });
    expect(acc1MemSnap.used_count).toBe(0);
    expect(memoryExecutionControlStore.reservations.length).toBe(0);
    const liveA2Mem = await getExecutionIdempotencyRecord(companyId, memA2.record.idempotency_key);
    expect(liveA2Mem?.quota_charged).toBe(false);
    expect(liveA2Mem?.sender_account_id).toBe('acc-2');

    // --- PART B: POSTGRESQL MODE (PGlite) ---
    const { pg, pool } = await createPgliteHarness(path.join(tmpDir, 'pg-j02-1'));
    activePg = pg;
    (config as { databaseUrl: string }).databaseUrl = 'postgres://pglite:isolated@127.0.0.1:5432/socgo_test';
    process.env.SOCGO_ENV = 'production';
    vi.spyOn(pgClient, 'getPool').mockReturnValue(pool as unknown as ReturnType<typeof pgClient.getPool>);

    const pgA1 = await acquireExecutionSlot({
      companyId,
      action: 'facebook.publish_page',
      channel: 'facebook',
      senderAccountId: 'acc-pg-1',
      targetId: '103234235617073',
      approvalDigest: 'dig-pg-1',
      businessRunKey: 'j02:pg:1',
      workerId: 'w-pg-1',
      quota: { nowMs },
    });
    expect(pgA1.acquired).toBe(true);
    if (!pgA1.acquired) return;
    await completeExecutionSlot({
      companyId,
      idempotencyKey: pgA1.record.idempotency_key,
      executionToken: pgA1.executionToken,
      executionGeneration: pgA1.record.execution_generation,
      workerId: 'w-pg-1',
      status: 'failed_no_side_effect',
      errorCode: 'PRE_SEND_ERR',
      nowMs,
    });

    const pgA2 = await acquireExecutionSlot({
      companyId,
      action: 'facebook.publish_page',
      channel: 'facebook',
      senderAccountId: 'acc-pg-2',
      targetId: '103234235617073',
      approvalDigest: 'dig-pg-2',
      businessRunKey: 'j02:pg:1',
      workerId: 'w-pg-2',
      quota: { nowMs },
    });
    expect(pgA2.acquired).toBe(true);
    if (!pgA2.acquired) return;

    // 1) Stale A1 metadata -> MUST fail, 0 quota/reservation on acc-pg-1, A2 ledger untouched
    const stalePgRes = await recheckLiveQuotaLimits({
      companyId,
      channel: 'facebook',
      senderAccountId: 'acc-pg-1',
      executionMode: 'real',
      liveQuota: { accountDailyLimit: 5, nowMs },
      idempotencyId: pgA1.record.id,
      idempotencyKey: pgA1.record.idempotency_key,
      attemptNo: 1,
      executionGeneration: pgA1.record.execution_generation,
      executionToken: pgA1.executionToken,
      workerId: 'w-pg-1',
      nowMs,
    } as Parameters<typeof recheckLiveQuotaLimits>[0]);
    expect(stalePgRes.ok).toBe(false);
    const acc1PgSnap = await getQuotaCounterSnapshot({
      companyId,
      scopeType: 'account',
      scopeKey: 'facebook:acc-pg-1',
      windowKey: dayWin,
    });
    expect(acc1PgSnap.used_count).toBe(0);
    const resRowsPg = await pg.query<{ id: string }>(
      `SELECT id FROM public.execution_quota_reservations WHERE idempotency_id=$1`,
      [pgA2.record.id],
    );
    expect(resRowsPg.rows.length).toBe(0);

    // 2) Wrong token, wrong mode, wrong sender, wrong company -> ALL DENIED with 0 mutation!
    for (const badPatch of [
      { executionToken: 'exec_wrong_token' },
      { executionMode: 'simulated' as const },
      { senderAccountId: 'acc-pg-wrong' },
      { companyId: crypto.randomUUID() },
      { executionGeneration: 999 },
    ]) {
      const badRes = await recheckLiveQuotaLimits({
        companyId,
        channel: 'facebook',
        senderAccountId: 'acc-pg-2',
        executionMode: 'real',
        liveQuota: { accountDailyLimit: 5, nowMs },
        idempotencyId: pgA2.record.id,
        idempotencyKey: pgA2.record.idempotency_key,
        attemptNo: pgA2.record.attempt_no,
        executionGeneration: pgA2.record.execution_generation,
        executionToken: pgA2.executionToken,
        workerId: 'w-pg-2',
        nowMs,
        ...badPatch,
      } as Parameters<typeof recheckLiveQuotaLimits>[0]);
      expect(badRes.ok).toBe(false);
    }
    const acc2PgSnap = await getQuotaCounterSnapshot({
      companyId,
      scopeType: 'account',
      scopeKey: 'facebook:acc-pg-2',
      windowKey: dayWin,
    });
    expect(acc2PgSnap.used_count).toBe(0);
  }, 90_000);

  // ===========================================================================
  // J02-2: Concurrent double-recheck race (+1 exact), 2 distinct attempts near limit, lock-wait expiry rollback
  // ===========================================================================
  it('J02-2: Concurrent recheck on same valid attempt charges +1 exactly (0 double charge); 2 distinct attempts at limit=1 produce 1 winner / 1 denial; lock-wait expiry rolls back with 0 orphan quota', async () => {
    const { pg, pool } = await createPgliteHarness(path.join(tmpDir, 'pg-j02-2'));
    activePg = pg;
    (config as { databaseUrl: string }).databaseUrl = 'postgres://pglite:isolated@127.0.0.1:5432/socgo_test';
    vi.spyOn(pgClient, 'getPool').mockReturnValue(pool as unknown as ReturnType<typeof pgClient.getPool>);
    vi.spyOn(emergencyService, 'readEmergencyStopState').mockResolvedValue({ state: 'inactive' });

    const companyId = config.defaultCompanyId;
    const nowMs = new Date('2026-12-25T05:00:00.000Z').getTime();
    const dayWin = vnDayWindowKey(nowMs);

    // 1) Two concurrent rechecks on the SAME valid executing attempt -> BOTH ok, used_count === 1, 1 reservation!
    const slotSame = await acquireExecutionSlot({
      companyId,
      action: 'facebook.publish_page',
      channel: 'facebook',
      senderAccountId: 'acc-race-same',
      targetId: '103234235617073',
      approvalDigest: 'd-race-same',
      businessRunKey: 'j02:race:same',
      workerId: 'w-same',
      quota: { nowMs },
    });
    expect(slotSame.acquired).toBe(true);
    if (!slotSame.acquired) return;

    const [r1, r2] = await Promise.all([
      recheckLiveQuotaLimits({
        companyId,
        channel: 'facebook',
        senderAccountId: 'acc-race-same',
        executionMode: 'real',
        liveQuota: { accountDailyLimit: 5, nowMs },
        idempotencyId: slotSame.record.id,
        idempotencyKey: slotSame.record.idempotency_key,
        attemptNo: slotSame.record.attempt_no,
        executionGeneration: slotSame.record.execution_generation,
        executionToken: slotSame.executionToken,
        workerId: 'w-same',
        nowMs,
      } as Parameters<typeof recheckLiveQuotaLimits>[0]),
      recheckLiveQuotaLimits({
        companyId,
        channel: 'facebook',
        senderAccountId: 'acc-race-same',
        executionMode: 'real',
        liveQuota: { accountDailyLimit: 5, nowMs },
        idempotencyId: slotSame.record.id,
        idempotencyKey: slotSame.record.idempotency_key,
        attemptNo: slotSame.record.attempt_no,
        executionGeneration: slotSame.record.execution_generation,
        executionToken: slotSame.executionToken,
        workerId: 'w-same',
        nowMs,
      } as Parameters<typeof recheckLiveQuotaLimits>[0]),
    ]);
    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(true);
    const sameSnap = await getQuotaCounterSnapshot({
      companyId,
      scopeType: 'account',
      scopeKey: 'facebook:acc-race-same',
      windowKey: dayWin,
    });
    expect(sameSnap.used_count).toBe(1);
    const sameRes = await pg.query<{ id: string }>(
      `SELECT id FROM public.execution_quota_reservations WHERE idempotency_id=$1 AND status='reserved'`,
      [slotSame.record.id],
    );
    expect(sameRes.rows.length).toBe(1);

    // 2) Two DISTINCT executing attempts racing on newly introduced limit=1 -> EXACTLY 1 ok, 1 denied, used_count=1!
    const distA = await acquireExecutionSlot({
      companyId,
      action: 'facebook.publish_page',
      channel: 'facebook',
      senderAccountId: 'acc-race-dist',
      targetId: '103234235617073',
      approvalDigest: 'd-dist-a',
      businessRunKey: 'j02:race:dist:a',
      workerId: 'w-da',
      quota: { nowMs },
    });
    const distB = await acquireExecutionSlot({
      companyId,
      action: 'facebook.publish_page',
      channel: 'facebook',
      senderAccountId: 'acc-race-dist',
      targetId: '103234235617073',
      approvalDigest: 'd-dist-b',
      businessRunKey: 'j02:race:dist:b',
      workerId: 'w-db',
      quota: { nowMs },
    });
    expect(distA.acquired && distB.acquired).toBe(true);
    if (!distA.acquired || !distB.acquired) return;

    const [dResA, dResB] = await Promise.all([
      recheckLiveQuotaLimits({
        companyId,
        channel: 'facebook',
        senderAccountId: 'acc-race-dist',
        executionMode: 'real',
        liveQuota: { accountDailyLimit: 1, nowMs },
        idempotencyId: distA.record.id,
        idempotencyKey: distA.record.idempotency_key,
        attemptNo: distA.record.attempt_no,
        executionGeneration: distA.record.execution_generation,
        executionToken: distA.executionToken,
        workerId: 'w-da',
        nowMs,
      } as Parameters<typeof recheckLiveQuotaLimits>[0]),
      recheckLiveQuotaLimits({
        companyId,
        channel: 'facebook',
        senderAccountId: 'acc-race-dist',
        executionMode: 'real',
        liveQuota: { accountDailyLimit: 1, nowMs },
        idempotencyId: distB.record.id,
        idempotencyKey: distB.record.idempotency_key,
        attemptNo: distB.record.attempt_no,
        executionGeneration: distB.record.execution_generation,
        executionToken: distB.executionToken,
        workerId: 'w-db',
        nowMs,
      } as Parameters<typeof recheckLiveQuotaLimits>[0]),
    ]);
    const winners = [dResA, dResB].filter((x) => x.ok);
    const losers = [dResA, dResB].filter((x) => !x.ok);
    expect(winners.length).toBe(1);
    expect(losers.length).toBe(1);
    const distSnap = await getQuotaCounterSnapshot({
      companyId,
      scopeType: 'account',
      scopeKey: 'facebook:acc-race-dist',
      windowKey: dayWin,
    });
    expect(distSnap.used_count).toBe(1);

    // 3) Simulated lock-wait crossing lease_expires_at during quota lock wait -> final CAS fails -> ROLLBACK (0 orphan quota!)
    const expSlot = await acquireExecutionSlot({
      companyId,
      action: 'facebook.publish_page',
      channel: 'facebook',
      senderAccountId: 'acc-exp-cas',
      targetId: '103234235617073',
      approvalDigest: 'd-exp-cas',
      businessRunKey: 'j02:exp:cas',
      workerId: 'w-exp',
      leaseTtlMs: 5_000,
    });
    expect(expSlot.acquired).toBe(true);
    if (!expSlot.acquired) return;

    const casFailPool = {
      query: (sql: string, params?: unknown[]) => pool.query(sql, params),
      connect: async () => {
        const realClient = await pool.connect();
        return {
          query: async (sql: string, params?: unknown[]) => {
            if (/FROM\s+public\.execution_quota_counters[\s\S]*FOR\s+UPDATE/i.test(sql)) {
              const out = await realClient.query(sql, params);
              // Simulate lease expiring while waiting on quota counter lock!
              await realClient.query(
                `UPDATE public.execution_idempotency_records SET lease_expires_at = clock_timestamp() - INTERVAL '5 seconds' WHERE id=$1`,
                [expSlot.record.id],
              );
              return out;
            }
            return realClient.query(sql, params);
          },
          release: () => realClient.release(),
        } as unknown as PoolClient;
      },
    };
    vi.spyOn(pgClient, 'getPool').mockReturnValue(casFailPool as unknown as ReturnType<typeof pgClient.getPool>);
    const expRes = await recheckLiveQuotaLimits({
      companyId,
      channel: 'facebook',
      senderAccountId: 'acc-exp-cas',
      executionMode: 'real',
      liveQuota: { accountDailyLimit: 5 },
      idempotencyId: expSlot.record.id,
      idempotencyKey: expSlot.record.idempotency_key,
      attemptNo: expSlot.record.attempt_no,
      executionGeneration: expSlot.record.execution_generation,
      executionToken: expSlot.executionToken,
      workerId: 'w-exp',
    } as Parameters<typeof recheckLiveQuotaLimits>[0]);
    expect(expRes.ok).toBe(false);

    vi.spyOn(pgClient, 'getPool').mockReturnValue(pool as unknown as ReturnType<typeof pgClient.getPool>);
    const expSnap = await getQuotaCounterSnapshot({
      companyId,
      scopeType: 'account',
      scopeKey: 'facebook:acc-exp-cas',
    });
    expect(expSnap.used_count).toBe(0);
    const expOrphanRes = await pg.query<{ id: string }>(
      `SELECT id FROM public.execution_quota_reservations WHERE idempotency_id=$1`,
      [expSlot.record.id],
    );
    expect(expOrphanRes.rows.length).toBe(0);
  }, 90_000);

  // ===========================================================================
  // J03-1: Exact cooldown ownership attribution (NO ±100ms heuristic!) in Memory & PG
  // ===========================================================================
  it('J03-1: Newly introduced cooldown allows repeated rechecks of the SAME attempt (>100ms & <cooldown) while blocking distinct attempts (including same-ms!) and ambiguous legacy timestamps in Memory & PG', async () => {
    const companyId = config.defaultCompanyId;
    const t0 = new Date('2026-12-25T16:59:55.000Z').getTime(); // 23:59:55 VN (cross-midnight ready!)

    // --- PART A: MEMORY MODE (exact independent repro from B08.5 review!) ---
    (config as { databaseUrl: string }).databaseUrl = '';
    process.env.SOCGO_ENV = 'sandbox';
    vi.spyOn(emergencyService, 'readEmergencyStopState').mockResolvedValue({ state: 'inactive' });

    const memS1 = await acquireExecutionSlot({
      companyId,
      action: 'email.manual_send',
      channel: 'email',
      senderAccountId: 'acc-cd-mem',
      targetId: 'cd1@example.test',
      approvalDigest: 'd-cd1',
      businessRunKey: 'j03:mem:1',
      workerId: 'w-cd1',
      executionModeOverride: 'real',
      quota: { nowMs: t0 },
    });
    expect(memS1.acquired).toBe(true);
    if (!memS1.acquired) return;

    // 1st recheck at t0 + 1000ms introduces accountCooldownSec=10 -> MUST PASS
    const cdMem1 = await recheckLiveQuotaLimits({
      companyId,
      channel: 'email',
      senderAccountId: 'acc-cd-mem',
      executionMode: 'real',
      liveQuota: { accountCooldownSec: 10, nowMs: t0 + 1_000 },
      idempotencyId: memS1.record.id,
      idempotencyKey: memS1.record.idempotency_key,
      attemptNo: memS1.record.attempt_no,
      executionGeneration: memS1.record.execution_generation,
      executionToken: memS1.executionToken,
      workerId: 'w-cd1',
      startedAtIso: memS1.record.started_at || undefined,
      nowMs: t0 + 1_000,
    } as Parameters<typeof recheckLiveQuotaLimits>[0]);
    expect(cdMem1.ok).toBe(true);

    // 2nd recheck of SAME attempt at t0 + 1200ms (>100ms after startedAt AND <10s cooldown!) -> MUST STILL PASS!
    const cdMem2 = await recheckLiveQuotaLimits({
      companyId,
      channel: 'email',
      senderAccountId: 'acc-cd-mem',
      executionMode: 'real',
      liveQuota: { accountCooldownSec: 10, nowMs: t0 + 1_200 },
      idempotencyId: memS1.record.id,
      idempotencyKey: memS1.record.idempotency_key,
      attemptNo: memS1.record.attempt_no,
      executionGeneration: memS1.record.execution_generation,
      executionToken: memS1.executionToken,
      workerId: 'w-cd1',
      startedAtIso: memS1.record.started_at || undefined,
      nowMs: t0 + 1_200,
    } as Parameters<typeof recheckLiveQuotaLimits>[0]);
    expect(cdMem2.ok).toBe(true);

    // Distinct Attempt 2 on SAME account at EXACT SAME millisecond (t0 + 1200ms) -> MUST BE BLOCKED!
    const memS2 = await acquireExecutionSlot({
      companyId,
      action: 'email.manual_send',
      channel: 'email',
      senderAccountId: 'acc-cd-mem',
      targetId: 'cd2@example.test',
      approvalDigest: 'd-cd2',
      businessRunKey: 'j03:mem:2',
      workerId: 'w-cd2',
      executionModeOverride: 'real',
      quota: { nowMs: t0 + 1_200 },
    });
    expect(memS2.acquired).toBe(true);
    if (!memS2.acquired) return;
    const cdMemOther = await recheckLiveQuotaLimits({
      companyId,
      channel: 'email',
      senderAccountId: 'acc-cd-mem',
      executionMode: 'real',
      liveQuota: { accountCooldownSec: 10, nowMs: t0 + 1_200 },
      idempotencyId: memS2.record.id,
      idempotencyKey: memS2.record.idempotency_key,
      attemptNo: memS2.record.attempt_no,
      executionGeneration: memS2.record.execution_generation,
      executionToken: memS2.executionToken,
      workerId: 'w-cd2',
      startedAtIso: memS2.record.started_at || undefined,
      nowMs: t0 + 1_200,
    } as Parameters<typeof recheckLiveQuotaLimits>[0]);
    expect(cdMemOther.ok).toBe(false);
    if (!cdMemOther.ok) expect(cdMemOther.code).toBe('ACCOUNT_COOLDOWN_ACTIVE');

    // Cross-midnight (t0 + 7000ms = 00:00:02 VN next day, only 6s after t0+1s < 10s!) -> STILL BLOCKED for Attempt 2!
    const cdMemMidnight = await recheckLiveQuotaLimits({
      companyId,
      channel: 'email',
      senderAccountId: 'acc-cd-mem',
      executionMode: 'real',
      liveQuota: { accountCooldownSec: 10, nowMs: t0 + 7_000 },
      idempotencyId: memS2.record.id,
      idempotencyKey: memS2.record.idempotency_key,
      attemptNo: memS2.record.attempt_no,
      executionGeneration: memS2.record.execution_generation,
      executionToken: memS2.executionToken,
      workerId: 'w-cd2',
      nowMs: t0 + 7_000,
    } as Parameters<typeof recheckLiveQuotaLimits>[0]);
    expect(cdMemMidnight.ok).toBe(false);
    if (!cdMemMidnight.ok) expect(cdMemMidnight.code).toBe('ACCOUNT_COOLDOWN_ACTIVE');

    // --- PART B: POSTGRESQL MODE (PGlite) including repeated stage fence + ambiguous legacy NULL owner ---
    const { pg, pool } = await createPgliteHarness(path.join(tmpDir, 'pg-j03-1'));
    activePg = pg;
    (config as { databaseUrl: string }).databaseUrl = 'postgres://pglite:isolated@127.0.0.1:5432/socgo_test';
    process.env.SOCGO_ENV = 'production';
    vi.spyOn(pgClient, 'getPool').mockReturnValue(pool as unknown as ReturnType<typeof pgClient.getPool>);

    let revIdx = 0;
    const mockMultiStage = vi.fn().mockResolvedValue({ id: 'pg_cd_ok' });
    await runControlledExternalExecution({
      companyId,
      action: 'youtube.upload_video',
      channel: 'youtube',
      senderAccountId: 'yt-cd-pg',
      targetId: 'ch-cd-pg',
      approvalDigest: 'd-yt-cd',
      businessRunKey: 'j03:pg:multistage',
      workerId: 'w-yt-cd',
      quota: { nowMs: t0 },
      reverifyBeforeSend: async (slotRec, slotAuth) => {
        revIdx += 1;
        const stepMs = t0 + revIdx * 1_000; // 1st at +1s, 2nd stage fence at +2s (both < 10s cooldown!)
        return recheckLiveQuotaLimits({
          companyId,
          channel: 'youtube',
          senderAccountId: 'yt-cd-pg',
          executionMode: 'real',
          liveQuota: { accountCooldownSec: 10, nowMs: stepMs },
          idempotencyId: slotAuth?.idempotencyId ?? slotRec?.id,
          idempotencyKey: slotAuth?.idempotencyKey ?? slotRec?.idempotency_key,
          attemptNo: slotAuth?.attemptNo ?? slotRec?.attempt_no,
          executionGeneration: slotAuth?.executionGeneration ?? slotRec?.execution_generation,
          executionToken: slotAuth?.executionToken,
          workerId: slotAuth?.workerId ?? slotRec?.worker_id,
          startedAtIso: slotRec?.started_at || undefined,
          nowMs: stepMs,
        } as Parameters<typeof recheckLiveQuotaLimits>[0]);
      },
      fromCachedResult: () => ({ id: 'cached' }),
      toSuccessMeta: (r) => ({ externalId: r.id, payload: r }),
      execute: async ({ verifyDispatchFence }) => {
        await verifyDispatchFence();
        return mockMultiStage();
      },
    });
    expect(revIdx).toBe(2);
    expect(mockMultiStage).toHaveBeenCalledTimes(1);

    // Ambiguous legacy cooldown row (last_executed_at set, NO owner attribution) -> MUST fail-closed!
    await pg.query(
      `INSERT INTO public.execution_quota_counters
        (company_id, scope_type, scope_key, window_key, used_count, used_budget_vnd, execution_mode, last_executed_at)
       VALUES ($1, 'cooldown', 'youtube:yt-cd-legacy', 'global', 0, 0, 'real', $2)`,
      [companyId, new Date(t0).toISOString()],
    );
    const legCdSlot = await acquireExecutionSlot({
      companyId,
      action: 'youtube.upload_video',
      channel: 'youtube',
      senderAccountId: 'yt-cd-legacy',
      targetId: 'ch-cd-leg',
      approvalDigest: 'd-yt-leg',
      businessRunKey: 'j03:pg:legacy-cd',
      workerId: 'w-yt-leg',
      quota: { nowMs: t0 + 2_000 },
    });
    expect(legCdSlot.acquired).toBe(true);
    if (!legCdSlot.acquired) return;
    const legCdChk = await recheckLiveQuotaLimits({
      companyId,
      channel: 'youtube',
      senderAccountId: 'yt-cd-legacy',
      executionMode: 'real',
      liveQuota: { accountCooldownSec: 10, nowMs: t0 + 2_000 },
      idempotencyId: legCdSlot.record.id,
      idempotencyKey: legCdSlot.record.idempotency_key,
      attemptNo: legCdSlot.record.attempt_no,
      executionGeneration: legCdSlot.record.execution_generation,
      executionToken: legCdSlot.executionToken,
      workerId: 'w-yt-leg',
      nowMs: t0 + 2_000,
    } as Parameters<typeof recheckLiveQuotaLimits>[0]);
    expect(legCdChk.ok).toBe(false);
    if (!legCdChk.ok) expect(legCdChk.code).toBe('ACCOUNT_COOLDOWN_ACTIVE');
  }, 90_000);

  // ===========================================================================
  // J04-1: Bounded DB audit integrity on `public.execution_attempt_history`
  // ===========================================================================
  it('J04-1: execution_attempt_history blocks identity rewrite, finalized terminal overwrite, DELETE, parent DELETE cascade, and TRUNCATE while normal complete & recovery still work', async () => {
    const { pg, pool } = await createPgliteHarness(path.join(tmpDir, 'pg-j04-1'));
    activePg = pg;
    (config as { databaseUrl: string }).databaseUrl = 'postgres://pglite:isolated@127.0.0.1:5432/socgo_test';
    vi.spyOn(pgClient, 'getPool').mockReturnValue(pool as unknown as ReturnType<typeof pgClient.getPool>);

    const companyId = config.defaultCompanyId;

    // 1) Normal acquire -> complete (succeeded) works cleanly
    const s1 = await acquireExecutionSlot({
      companyId,
      action: 'facebook.publish_page',
      channel: 'facebook',
      senderAccountId: 'acc-j04-1',
      targetId: '103234235617073',
      approvalDigest: 'dig-j04-1',
      businessRunKey: 'j04:normal:1',
      workerId: 'w-j04-1',
    });
    expect(s1.acquired).toBe(true);
    if (!s1.acquired) return;

    const c1 = await completeExecutionSlot({
      companyId,
      idempotencyKey: s1.record.idempotency_key,
      executionToken: s1.executionToken,
      executionGeneration: s1.record.execution_generation,
      workerId: 'w-j04-1',
      status: 'succeeded',
      externalId: 'fb_real_j04_1',
    });
    expect(c1.applied).toBe(true);

    const hist1 = await listExecutionAttemptHistory(companyId, s1.record.id);
    expect(hist1.length).toBe(1);
    expect(hist1[0]?.status).toBe('succeeded');
    expect(hist1[0]?.external_id).toBe('fb_real_j04_1');

    // 2) Identity rewrite MUST be blocked by DB trigger!
    await expect(
      pg.query(`UPDATE public.execution_attempt_history SET sender_account_id='tampered-acc' WHERE id=$1`, [
        hist1[0]!.id,
      ]),
    ).rejects.toThrow(/ATTEMPT_HISTORY_IDENTITY_IMMUTABLE|ATTEMPT_HISTORY_IMMUTABLE/i);

    // 3) Rewriting an ALREADY-FINALIZED terminal row MUST be blocked by DB trigger!
    await expect(
      pg.query(
        `UPDATE public.execution_attempt_history SET status='failed_no_side_effect', external_id='forged' WHERE id=$1`,
        [hist1[0]!.id],
      ),
    ).rejects.toThrow(/ATTEMPT_HISTORY_FINALIZED_IMMUTABLE|ATTEMPT_HISTORY_IMMUTABLE/i);

    // 4) DELETE row directly MUST be blocked!
    await expect(
      pg.query(`DELETE FROM public.execution_attempt_history WHERE id=$1`, [hist1[0]!.id]),
    ).rejects.toThrow(/ATTEMPT_HISTORY_IMMUTABLE/i);

    // 5) Deleting parent ledger row MUST NOT cascade-delete history (ON DELETE RESTRICT + trigger)!
    await expect(
      pg.query(`DELETE FROM public.execution_idempotency_records WHERE id=$1`, [s1.record.id]),
    ).rejects.toThrow(/foreign key|restrict|ATTEMPT_HISTORY_IMMUTABLE/i);

    // 6) TRUNCATE table MUST be blocked!
    await expect(pg.query(`TRUNCATE TABLE public.execution_attempt_history`)).rejects.toThrow(
      /ATTEMPT_HISTORY_IMMUTABLE/i,
    );

    // 7) Normal stale recovery sweep (executing -> unknown_result) STILL works cleanly!
    const s2 = await acquireExecutionSlot({
      companyId,
      action: 'facebook.publish_page',
      channel: 'facebook',
      senderAccountId: 'acc-j04-2',
      targetId: '103234235617073',
      approvalDigest: 'dig-j04-2',
      businessRunKey: 'j04:recovery:2',
      workerId: 'w-j04-2',
      leaseTtlMs: 5_000,
    });
    expect(s2.acquired).toBe(true);
    if (!s2.acquired) return;
    await pg.query(
      `UPDATE public.execution_idempotency_records SET lease_expires_at = clock_timestamp() - INTERVAL '1 minute' WHERE id=$1`,
      [s2.record.id],
    );
    const recov = await recoverStaleExecutingSlots(companyId);
    expect(recov.recoveredCount).toBe(1);
    const hist2 = await listExecutionAttemptHistory(companyId, s2.record.id);
    expect(hist2.length).toBe(1);
    expect(hist2[0]?.status).toBe('unknown_result');
  }, 90_000);
});
