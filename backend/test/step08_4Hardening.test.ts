/**
 * SOCGO AI CEO 2.0 — Step 08.4/48 SAFETY CLOSURE REGRESSION SUITE (H01–H07)
 *
 * TDD RED -> GREEN suite directly proving every finding from the B08.3 independent review:
 * - H01: Single versioned canonical codec (canon:v4:) with exact TS/SQL parity + no colon ambiguity,
 *        ambiguous legacy B08.0/B08.1 URL handling (no wrong-target cache/auto-retry), universal
 *        quarantine enforcement (normal, pinned ID, alias, retry, reconcile, browser), legacy
 *        INSERT+UPDATE rollback guard, and live DB rollback_kill_switch at every dispatch boundary.
 * - H02: Fail-closed mode migration 072 (no `sim_%` wildcard bug, no text-regex flip of real rows,
 *        ambiguous pre-upgrade rows quarantined as `legacy_unknown`, synced mode + canonical key
 *        across incidents/grants/reservations/aliases, revoked incomplete legacy grants, rerun safe).
 * - H03: Exact grant binding with zero wildcard skips (PG + memory parity), mandatory live linked
 *        incident in both PG & memory, consistent lock order (ledger -> incident -> grant -> quota).
 * - H04: Post-lock DB `clock_timestamp()` expiry under lock-wait on actual complete/acquire/grant,
 *        full live final fence (reverifyBeforeSend + rollback_kill_switch + emergency + lease) after
 *        async token/creator calls, and internal `outboundCrossed` tracking across multi-stage sends.
 * - H05: Atomic non-browser retry incident resolution inside completion TX + idempotent recovery
 *        sweep for stuck `retry_approved` incidents + Browser pool=1 kill switch & state checks.
 * - H06: Immutable legacy `account` quota carryover (unrelated `stranger` send NEVER erases legacy
 *        usage for `friend`), no LIKE wildcard ambiguity, and dynamic non-zero mid-flight limit drops
 *        (e.g. 10 -> 1 when used=2) enforced across adapters with 0 calls & exact single refund.
 * - H07: Honest evidence provenance (`PROVIDER_API_VERIFICATION_AVAILABLE === false` in prod,
 *        strict non-empty scope incl. canonical_occurrence_key, allowlisted provider_status map,
 *        zero client externalId/resultUrl mixing, append-only immutable evidence table).
 *
 * Layer note: PGlite WASM SQL + mock transports + simulated lock-wait PG client (0 real external calls).
 * Real PG16 TCP multi-process & Docker/Playwright gates are tracked separately in H08.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import type { PoolClient } from 'pg';
import { config } from '../src/config.js';
import * as pgClient from '../src/db/pgClient.js';
import * as emergencyService from '../src/emergency/emergencyService.js';
import {
  approvalSnapshotStore,
  buildExecutionSnapshot,
  computeExecutionSnapshotDigest,
  type StoredApprovalRecord,
} from '../src/policy/approvalBinding.js';
import {
  buildBrowserJobExecutionSnapshot,
  buildFacebookPostExecutionSnapshot,
} from '../src/policy/executionSnapshotBuilders.js';
import { buildDirectorSubject } from '../src/policy/policyEngine.js';
import {
  acquireExecutionSlot,
  buildCanonicalOccurrenceKey,
  buildLegacyB081IdempotencyKey,
  completeExecutionSlot,
  getExecutionIdempotencyRecord,
  getQuotaCounterSnapshot,
  memoryExecutionControlStore,
  recoverStaleExecutingSlots,
  runControlledExternalExecution,
  verifyActiveExecutionLease,
  vnDayWindowKey,
} from '../src/execution/idempotencyEngine.js';
import {
  authorizeIncidentRetry,
  createServerVerifiedProviderProof,
  getIncidentDetail,
  PROVIDER_API_VERIFICATION_AVAILABLE,
  reconcileIncident,
  reconcileIncidentWithProviderAdapter,
} from '../src/execution/incidentService.js';
import { sendAccountEmail } from '../src/email/emailService.js';
import { emailRepo } from '../src/email/emailRepo.js';
import { publishToPage, resumeFacebookWorker } from '../src/social/facebookPublisher.js';
import type { FacebookGraphClient } from '../src/social/facebookGraphClient.js';
import {
  authorizeBrowserJob,
  claimBrowserJob,
  clearInMemoryBrowserLeasesForTest,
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

async function createPgliteHarness(
  pgDir: string,
  opts?: { stopAfterMigration?: '069' | '070' | '071'; maxConnections?: number; failOnPoolExhaustion?: boolean },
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
    if (opts?.stopAfterMigration !== '070') {
      await pg.exec(fs.readFileSync(MIGRATION_071_PATH, 'utf8'));
      if (opts?.stopAfterMigration !== '071' && fs.existsSync(MIGRATION_072_PATH)) {
        await pg.exec(fs.readFileSync(MIGRATION_072_PATH, 'utf8'));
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
      } as unknown as PoolClient;
    },
  };

  return { pg, pool };
}

describe('Step 08.4/48 Safety Closure Regression Suite (H01–H07)', () => {
  let tmpDir: string;
  let activePg: { close: () => Promise<void> } | null = null;
  let savedDatabaseUrl: string;
  let savedSocgoEnv: string | undefined;
  let savedDryRun: string | undefined;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'socgo-b084-'));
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
  // H01: Canonical TS/SQL parity, ambiguous legacy URLs, universal quarantine, UPDATE guard & live kill switch
  // ===========================================================================
  it('H01-1: Single versioned canonical codec (canon:v4:) has exact TS/SQL parity on golden vectors and zero colon-delimiter collisions', async () => {
    expect(fs.existsSync(MIGRATION_072_PATH)).toBe(true);
    const { pg } = await createPgliteHarness(path.join(tmpDir, 'pg-h01-1'));
    activePg = pg;

    const companyId = config.defaultCompanyId;
    const vectors: Array<{
      channel: 'email' | 'zalo' | 'facebook' | 'youtube' | 'tiktok' | 'browser';
      action: string;
      businessRunKey: string;
      targetId: string;
      equivalentTarget?: string;
    }> = [
      {
        channel: 'browser',
        action: 'Facebook.Browser_Post',
        businessRunKey: 'Browser_Job:URL-Sort',
        targetId: 'https://m.facebook.com/groups/12345/?fbclid=AAA&z=2&a=1&utm_source=ig#section1',
        equivalentTarget: 'https://www.facebook.com/groups/12345?a=1&z=2&si=xyz',
      },
      {
        channel: 'youtube',
        action: 'youtube.upload_video',
        businessRunKey: 'post:yt:unicode:Vi%C3%AAt',
        targetId: 'https://youtube.com/watch?v=ABC123&list=PL9&utm_medium=social&t=30#player',
        equivalentTarget: 'https://youtube.com/watch?list=PL9&v=ABC123&ref=share',
      },
      {
        channel: 'email',
        action: 'email.campaign_send',
        businessRunKey: 'camp:email:1',
        targetId: 'mailto:KhachHang+VIP@SocGO.VN ',
        equivalentTarget: 'khachhang+vip@socgo.vn',
      },
      {
        channel: 'zalo',
        action: 'zalo.group_message',
        businessRunKey: 'zalo:run:g1',
        targetId: 'group_998877',
        equivalentTarget: '998877',
      },
      {
        channel: 'zalo',
        action: 'zalo.direct_message',
        businessRunKey: 'zalo:run:u1',
        targetId: 'friend_998877',
        equivalentTarget: 'user:998877',
      },
      {
        channel: 'facebook',
        action: 'facebook.publish_page',
        businessRunKey: 'run:with:colons:2026',
        targetId: 'https://web.facebook.com/permalink.php?story_fbid=555&id=103234235617073&mibextid=abc&q=hello+world%20vi%E1%BB%87t',
        equivalentTarget: 'https://facebook.com/permalink.php/?id=103234235617073&q=hello%20world%20vi%E1%BB%87t&story_fbid=555',
      },
    ];

    for (const v of vectors) {
      const tsKey = buildCanonicalOccurrenceKey({
        companyId,
        channel: v.channel,
        action: v.action,
        senderAccountId: 'acc-1',
        targetId: v.targetId,
        businessRunKey: v.businessRunKey,
      });
      expect(tsKey.startsWith('canon:v4:')).toBe(true);

      const sqlRes = await pg.query<{ k: string }>(
        `SELECT public.socgo_compute_canonical_occurrence_key_v4($1,$2,$3,$4) AS k`,
        [v.channel, v.action, v.businessRunKey, v.targetId],
      );
      expect(sqlRes.rows[0]?.k).toBe(tsKey);

      if (v.equivalentTarget) {
        const tsEq = buildCanonicalOccurrenceKey({
          companyId,
          channel: v.channel,
          action: v.action,
          senderAccountId: 'acc-2',
          targetId: v.equivalentTarget,
          businessRunKey: v.businessRunKey.toUpperCase(),
        });
        expect(tsEq).toBe(tsKey);
        const sqlEq = await pg.query<{ k: string }>(
          `SELECT public.socgo_compute_canonical_occurrence_key_v4($1,$2,$3,$4) AS k`,
          [v.channel, v.action.toLowerCase(), v.businessRunKey.toUpperCase(), v.equivalentTarget],
        );
        expect(sqlEq.rows[0]?.k).toBe(tsKey);
      }
    }

    // Prove ZERO colon-delimiter collision: (action='a:b', run='c') MUST NOT equal (action='a', run='b:c')!
    const colA = buildCanonicalOccurrenceKey({
      companyId,
      channel: 'facebook',
      action: 'a:b',
      senderAccountId: 'p1',
      targetId: 't1',
      businessRunKey: 'c',
    });
    const colB = buildCanonicalOccurrenceKey({
      companyId,
      channel: 'facebook',
      action: 'a',
      senderAccountId: 'p1',
      targetId: 't1',
      businessRunKey: 'b:c',
    });
    expect(colA).not.toBe(colB);

    // Distinct URL query identities MUST NOT collide
    const ytA = buildCanonicalOccurrenceKey({
      companyId,
      channel: 'youtube',
      action: 'youtube.upload_video',
      senderAccountId: 'yt-1',
      targetId: 'https://youtube.com/watch?v=VIDEO_A',
      businessRunKey: 'run:yt:1',
    });
    const ytB = buildCanonicalOccurrenceKey({
      companyId,
      channel: 'youtube',
      action: 'youtube.upload_video',
      senderAccountId: 'yt-1',
      targetId: 'https://youtube.com/watch?v=VIDEO_B',
      businessRunKey: 'run:yt:1',
    });
    expect(ytA).not.toBe(ytB);
  });

  it('H01-2: Ambiguous B08.1 query-stripped URL legacy row blocks/quarantines fail-closed (NEVER cached success for different ?v=B and NEVER double-sends ?v=A)', async () => {
    const { pg, pool } = await createPgliteHarness(path.join(tmpDir, 'pg-h01-2'), {
      stopAfterMigration: '070',
    });
    activePg = pg;
    (config as { databaseUrl: string }).databaseUrl = 'postgres://pglite:isolated@127.0.0.1:5432/socgo_test';
    vi.spyOn(pgClient, 'getPool').mockReturnValue(pool as unknown as ReturnType<typeof pgClient.getPool>);

    const companyId = config.defaultCompanyId;
    const runKey = 'social_post:yt:legacy-b081-url-loss';
    // B08.1 engine historically stripped ?v=VIDEO_A from the URL target when storing/hashing!
    const b081Key = buildLegacyB081IdempotencyKey({
      companyId,
      action: 'youtube.upload_video',
      channel: 'youtube',
      senderAccountId: 'yt-old',
      targetId: 'https://youtube.com/watch?v=VIDEO_A',
      approvalId: null,
      approvalDigest: 'snap_b081',
      businessRunKey: runKey,
    });
    await pg.query(
      `INSERT INTO public.execution_idempotency_records
        (company_id, idempotency_key, action, channel, sender_account_id, target_id,
         approval_digest, business_run_key, logical_occurrence_key, status, execution_mode,
         external_id, result_payload, worker_id, attempt_no)
       VALUES ($1,$2,'youtube.upload_video','youtube','yt-old','https://youtube.com/watch',
         'snap_b081',$3,$3,'succeeded','real','yt_real_999','{"id":"yt_real_999"}'::jsonb,'w-b081',1)`,
      [companyId, b081Key, runKey],
    );

    // Upgrade 071 -> 072
    await pg.exec(fs.readFileSync(MIGRATION_071_PATH, 'utf8'));
    expect(fs.existsSync(MIGRATION_072_PATH)).toBe(true);
    await pg.exec(fs.readFileSync(MIGRATION_072_PATH, 'utf8'));

    // Request for VIDEO_A with changed sender/digest/casing -> MUST NOT acquire=true (0 double send!)
    const resA = await acquireExecutionSlot({
      companyId,
      action: 'YOUTUBE.UPLOAD_VIDEO',
      channel: 'youtube',
      senderAccountId: 'yt-new',
      targetId: 'https://youtube.com/watch?v=VIDEO_A',
      approvalDigest: 'snap_new_v2',
      businessRunKey: runKey.toUpperCase(),
      workerId: 'w-v4',
    });
    expect(resA.acquired).toBe(false);
    if (!resA.acquired) {
      expect(resA.outcome).toBe('RECONCILIATION_REQUIRED');
    }

    // Request for a DIFFERENT target VIDEO_B with same B08.1 key -> MUST NEVER return cached VIDEO_A success!
    const resB = await acquireExecutionSlot({
      companyId,
      action: 'youtube.upload_video',
      channel: 'youtube',
      senderAccountId: 'yt-old',
      targetId: 'https://youtube.com/watch?v=VIDEO_B',
      approvalDigest: 'snap_b081',
      businessRunKey: runKey,
      workerId: 'w-v4-b',
    });
    expect(resB.acquired).toBe(false);
    if (!resB.acquired) {
      expect(resB.outcome).toBe('RECONCILIATION_REQUIRED');
      expect(resB.outcome).not.toBe('DUPLICATE_SUCCEEDED');
    }
  });

  it('H01-3: Quarantine is strictly enforced on pinned expectedIdempotencyId lookup (PG & memory), alias lookup, and retry/reconcile — 0 quota/grant/adapter', async () => {
    const { pg, pool } = await createPgliteHarness(path.join(tmpDir, 'pg-h01-3'), {
      stopAfterMigration: '070',
    });
    activePg = pg;
    (config as { databaseUrl: string }).databaseUrl = 'postgres://pglite:isolated@127.0.0.1:5432/socgo_test';
    vi.spyOn(pgClient, 'getPool').mockReturnValue(pool as unknown as ReturnType<typeof pgClient.getPool>);

    const companyId = config.defaultCompanyId;
    const loserId = crypto.randomUUID();
    const winnerId = crypto.randomUUID();

    // Colliding pair: loser is failed_no_side_effect (would normally allow fresh acquire!), winner is succeeded
    await pg.query(
      `INSERT INTO public.execution_idempotency_records
        (id, company_id, idempotency_key, action, channel, sender_account_id, target_id,
         approval_digest, business_run_key, logical_occurrence_key, status, execution_mode, worker_id, attempt_no)
       VALUES
        ($1,$3,'idem_h013_loser','Facebook.Publish_Page','facebook','p1','103234235617073','d1','Post_H013:1','Post_H013:1','failed_no_side_effect','real','w1',1),
        ($2,$3,'idem_h013_winner','facebook.publish_page','facebook','p2','103234235617073','d2','post_h013:1','post_h013:1','succeeded','real','w2',1)`,
      [loserId, winnerId, companyId],
    );

    await pg.exec(fs.readFileSync(MIGRATION_071_PATH, 'utf8'));
    if (fs.existsSync(MIGRATION_072_PATH)) {
      await pg.exec(fs.readFileSync(MIGRATION_072_PATH, 'utf8'));
    }

    // Pinned lookup directly targeting the quarantined loser ID MUST FAIL CLOSED (NOT acquired=true!)
    const pinnedPG = await acquireExecutionSlot({
      companyId,
      action: 'facebook.publish_page',
      channel: 'facebook',
      senderAccountId: 'p1',
      targetId: '103234235617073',
      approvalDigest: 'd1',
      businessRunKey: 'post_h013:1',
      workerId: 'w-pin',
      expectedIdempotencyId: loserId,
      quota: { accountDailyLimit: 5 },
    });
    expect(pinnedPG.acquired).toBe(false);
    if (!pinnedPG.acquired) {
      expect(pinnedPG.outcome).toBe('RECONCILIATION_REQUIRED');
      expect(pinnedPG.reason_code).toMatch(/QUARANTINED/i);
    }
    // 0 quota charged!
    const qSnap = await getQuotaCounterSnapshot({
      companyId,
      scopeType: 'account',
      scopeKey: 'facebook:p1',
    });
    expect(qSnap.used_count).toBe(0);

    // Same exact invariant in isolated memory mode!
    (config as { databaseUrl: string }).databaseUrl = '';
    process.env.SOCGO_ENV = 'sandbox';
    const memId = crypto.randomUUID();
    const memKey = 'idem_mem_quarantined_001';
    memoryExecutionControlStore.records.set(memoryExecutionControlStore.recordKey(companyId, memKey), {
      id: memId,
      company_id: companyId,
      idempotency_key: memKey,
      action: 'facebook.publish_page',
      channel: 'facebook',
      sender_account_id: 'p1',
      target_id: '103234235617073',
      task_id: null,
      approval_id: null,
      approval_digest: 'd1',
      entity_type: 'social_post',
      entity_id: 'post-1',
      business_run_key: 'post_mem_q:1',
      logical_occurrence_key: 'occ:v2:facebook:facebook.publish_page:post_mem_q:1:103234235617073',
      canonical_occurrence_key: buildCanonicalOccurrenceKey({
        companyId,
        action: 'facebook.publish_page',
        channel: 'facebook',
        senderAccountId: 'p1',
        targetId: '103234235617073',
        businessRunKey: 'post_mem_q:1',
      }),
      legacy_quarantine_reason: 'CANONICAL_COLLISION_QUARANTINED:winner-1',
      schema_compat_version: 4,
      status: 'failed_no_side_effect',
      execution_mode: 'real',
      execution_token: '',
      execution_token_hash: '',
      execution_generation: 1,
      is_cancelled: false,
      worker_id: 'w1',
      attempt_no: 1,
      quota_charged: false,
      quota_window_key: '',
      quota_cost_vnd: 0,
      external_id: '',
      result_url: '',
      result_payload: {},
      evidence_json: {},
      retry_context_json: {},
      error_code: '',
      error_message: '',
      started_at: new Date().toISOString(),
      finished_at: new Date().toISOString(),
      lease_expires_at: null,
      reconciled_status: '',
      reconciled_by_id: '',
      reconciled_by_name: '',
      reconciled_at: null,
      reconciled_note: '',
      retry_authorized_by_id: '',
      retry_authorized_by_name: '',
      retry_authorized_at: null,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });
    const pinnedMem = await acquireExecutionSlot({
      companyId,
      action: 'facebook.publish_page',
      channel: 'facebook',
      senderAccountId: 'p1',
      targetId: '103234235617073',
      approvalDigest: 'd1',
      businessRunKey: 'post_mem_q:1',
      workerId: 'w-mem-pin',
      expectedIdempotencyId: memId,
      executionModeOverride: 'real',
    });
    expect(pinnedMem.acquired).toBe(false);
    if (!pinnedMem.acquired) {
      expect(pinnedMem.outcome).toBe('RECONCILIATION_REQUIRED');
      expect(pinnedMem.reason_code).toMatch(/QUARANTINED/i);
    }
  });

  it('H01-4: DB rollback guard blocks BOTH legacy INSERT and legacy UPDATE; live DB rollback_kill_switch blocks ALREADY-LEASED worker with 0 adapter calls', async () => {
    expect(fs.existsSync(MIGRATION_072_PATH)).toBe(true);
    const { pg, pool } = await createPgliteHarness(path.join(tmpDir, 'pg-h01-4'));
    activePg = pg;
    (config as { databaseUrl: string }).databaseUrl = 'postgres://pglite:isolated@127.0.0.1:5432/socgo_test';
    vi.spyOn(pgClient, 'getPool').mockReturnValue(pool as unknown as ReturnType<typeof pgClient.getPool>);

    const companyId = config.defaultCompanyId;

    // 1) Normal B08.4 acquire succeeds
    const slot = await acquireExecutionSlot({
      companyId,
      action: 'facebook.publish_page',
      channel: 'facebook',
      senderAccountId: 'page-rb',
      targetId: '103234235617073',
      approvalDigest: 'snap_rb_1',
      businessRunKey: 'social_post:fb:h01-4-rb',
      workerId: 'w-v4',
    });
    expect(slot.acquired).toBe(true);
    if (!slot.acquired) return;

    // 2) Simulated OLD B08.1/B08.2/B08.3 binary attempting UPDATE (status transition without v4 session capability!) -> MUST FAIL!
    await expect(
      pg.query(
        `UPDATE public.execution_idempotency_records
            SET status='succeeded', worker_id='old-b082-binary', updated_at=NOW()
          WHERE id=$1`,
        [slot.record.id],
      ),
    ).rejects.toThrow(/EXECUTION_SCHEMA_INCOMPATIBLE_ROLLBACK/i);

    // 3) Simulated OLD B08.3 binary attempting INSERT with schema_compat_version=3 -> MUST FAIL!
    await expect(
      pg.query(
        `INSERT INTO public.execution_idempotency_records
          (company_id, idempotency_key, action, channel, sender_account_id, target_id,
           approval_digest, business_run_key, logical_occurrence_key, canonical_occurrence_key,
           schema_compat_version, status, execution_mode, worker_id, attempt_no)
         VALUES ($1,'idem_old_b083','facebook.publish_page','facebook','p','t','d','rk','rk','canon:v3:facebook:facebook.publish_page:rk:t',3,'executing','real','old-b083',1)`,
        [companyId],
      ),
    ).rejects.toThrow(/EXECUTION_SCHEMA_INCOMPATIBLE_ROLLBACK/i);

    // 4) Flip DB `rollback_kill_switch = TRUE` AFTER worker already holds a valid lease!
    await pg.query(
      `UPDATE public.execution_schema_guard SET rollback_kill_switch=TRUE, reason='Emergency rollback drain' WHERE singleton_id=1`,
    );

    // ALREADY-LEASED worker checking verifyActiveExecutionLease MUST be BLOCKED!
    const leaseChk = await verifyActiveExecutionLease({
      companyId,
      idempotencyKey: slot.record.idempotency_key,
      executionToken: slot.executionToken,
      executionGeneration: slot.record.execution_generation,
      workerId: 'w-v4',
      executionMode: 'real',
    });
    expect(leaseChk.ok).toBe(false);
    expect(leaseChk.reason_code).toBe('EXECUTION_ROLLBACK_KILL_SWITCH_ACTIVE');

    // AND inside runControlledExternalExecution, if kill switch flips mid-flight after acquire -> 0 adapter calls!
    await pg.query(`UPDATE public.execution_schema_guard SET rollback_kill_switch=FALSE WHERE singleton_id=1`);
    const adapterCalls = vi.fn().mockResolvedValue({ ok: true });
    await expect(
      runControlledExternalExecution({
        companyId,
        action: 'facebook.publish_page',
        channel: 'facebook',
        senderAccountId: 'page-rb-2',
        targetId: '103234235617073',
        approvalDigest: 'snap_rb_2',
        businessRunKey: 'social_post:fb:h01-4-midflight-kill',
        workerId: 'w-v4-mid',
        reverifyBeforeSend: async () => {
          await pg.query(`UPDATE public.execution_schema_guard SET rollback_kill_switch=TRUE WHERE singleton_id=1`);
          return { ok: true };
        },
        fromCachedResult: () => ({ ok: true }),
        toSuccessMeta: () => ({ externalId: 'fb_1', payload: { ok: true } }),
        execute: async () => adapterCalls(),
      }),
    ).rejects.toThrow(/EXECUTION_ROLLBACK_KILL_SWITCH_ACTIVE/i);
    expect(adapterCalls).toHaveBeenCalledTimes(0);
  });

  // ===========================================================================
  // H02: Fail-closed mode migration 072 (no sim_% wildcard, cross-table sync, idempotent rerun)
  // ===========================================================================
  it('H02-1: Migration 072 never flips real external_id="simX_real_99" or payload text "simulated" to simulated, quarantines ambiguous legacy rows, syncs incidents/grants, and is rerun-safe', async () => {
    expect(fs.existsSync(MIGRATION_072_PATH)).toBe(true);
    const { pg, pool } = await createPgliteHarness(path.join(tmpDir, 'pg-h02-1'), {
      stopAfterMigration: '070',
    });
    activePg = pg;
    (config as { databaseUrl: string }).databaseUrl = 'postgres://pglite:isolated@127.0.0.1:5432/socgo_test';
    vi.spyOn(pgClient, 'getPool').mockReturnValue(pool as unknown as ReturnType<typeof pgClient.getPool>);

    const companyId = config.defaultCompanyId;
    const realSimXId = crypto.randomUUID();
    const realTextSimId = crypto.randomUUID();
    const legSimId = crypto.randomUUID();
    const ambigId = crypto.randomUUID();
    const ambigIncId = crypto.randomUUID();
    const ambigGrantId = crypto.randomUUID();

    // Seed 4 historical rows at migration 070 (before 071/072):
    // 1) Actual REAL post whose external_id starts with "simX" (NOT sim_!) — 071 LIKE 'sim_%' falsely matched this!
    // 2) Actual REAL post whose result_payload note mentions "simulated" — 071 regex risk!
    // 3) Genuine legacy simulated post (`sim_fb_post_trace001`).
    // 4) Ambiguous pre-070 unknown_result row with NO provenance + linked incident + incomplete legacy grant.
    await pg.query(
      `INSERT INTO public.execution_idempotency_records
        (id, company_id, idempotency_key, action, channel, sender_account_id, target_id,
         approval_digest, business_run_key, logical_occurrence_key, status, execution_mode,
         external_id, result_url, result_payload, worker_id, attempt_no)
       VALUES
        ($1,$5,'idem_h02_simx','facebook.publish_page','facebook','p1','103234235617073','d1','post:h02:simx','occ:simx','succeeded','real','simX_real_99','https://www.facebook.com/socgo.official/posts/99','{"id":"simX_real_99"}'::jsonb,'w1',1),
        ($2,$5,'idem_h02_textsim','facebook.publish_page','facebook','p1','103234235617073','d2','post:h02:textsim','occ:textsim','succeeded','real','fb_real_88','https://www.facebook.com/socgo.official/posts/88','{"note":"contains simulated text in note"}'::jsonb,'w1',1),
        ($3,$5,'idem_h02_legsim','facebook.publish_page','facebook','p1','103234235617073','d3','post:h02:legsim','occ:legsim','succeeded','real','sim_fb_post_trace001','','{"simulated":true}'::jsonb,'w1',1),
        ($4,$5,'idem_h02_ambig','facebook.publish_page','facebook','p1','103234235617073','d4','post:h02:ambig','occ:ambig','unknown_result','real','','','{}'::jsonb,'w1',1)`,
      [realSimXId, realTextSimId, legSimId, ambigId, companyId],
    );
    await pg.query(
      `INSERT INTO public.execution_incidents
        (id, company_id, idempotency_id, idempotency_key, channel, action, sender_account_id, target_id,
         attempt_no, execution_state, execution_mode, incident_status, severity, reason_code, summary)
       VALUES ($1,$2,$3,'idem_h02_ambig','facebook','facebook.publish_page','p1','103234235617073',1,'unknown_result','real','retry_approved','high','NET_ERR','ambig inc')`,
      [ambigIncId, companyId, ambigId],
    );
    await pg.query(
      `INSERT INTO public.execution_retry_grants
        (id, company_id, incident_id, idempotency_id, idempotency_key, source_attempt_no,
         approval_digest, grant_token_hash, status, authorized_by_id, authorized_by_name, expires_at)
       VALUES ($1,$2,$3,$4,'idem_h02_ambig',1,'d4','hash_old','active','dir1','Dir',NOW() + INTERVAL '1 hour')`,
      [ambigGrantId, companyId, ambigIncId, ambigId],
    );

    // Apply 071 (which introduces the sim_% wildcard bug) then 072 TWICE (idempotency check!)
    await pg.exec(fs.readFileSync(MIGRATION_071_PATH, 'utf8'));
    await pg.exec(fs.readFileSync(MIGRATION_072_PATH, 'utf8'));
    await pg.exec(fs.readFileSync(MIGRATION_072_PATH, 'utf8'));

    const rows = await pg.query<{ id: string; execution_mode: string; legacy_quarantine_reason: string }>(
      `SELECT id, execution_mode, legacy_quarantine_reason FROM public.execution_idempotency_records WHERE company_id=$1`,
      [companyId],
    );
    const byId = new Map(rows.rows.map((r) => [r.id, r]));

    // 1) simX_real_99 MUST NOT be classified 'simulated'! (Must NEVER allow real duplicate send!)
    expect(byId.get(realSimXId)?.execution_mode).not.toBe('simulated');
    const acqSimX = await acquireExecutionSlot({
      companyId,
      action: 'facebook.publish_page',
      channel: 'facebook',
      senderAccountId: 'p1',
      targetId: '103234235617073',
      approvalDigest: 'd1',
      businessRunKey: 'post:h02:simx',
      workerId: 'w-real-check',
    });
    expect(acqSimX.acquired).toBe(false);

    // 2) Real row with "simulated" in note MUST remain 'real' (NOT 'simulated')!
    expect(byId.get(realTextSimId)?.execution_mode).toBe('real');

    // 3) Genuine legacy simulated row MUST be 'simulated'!
    expect(byId.get(legSimId)?.execution_mode).toBe('simulated');

    // 4) Ambiguous pre-070 row MUST be quarantined as 'legacy_unknown', incident synced + canonical backfilled, legacy grant REVOKED!
    expect(byId.get(ambigId)?.execution_mode).toBe('legacy_unknown');
    expect(byId.get(ambigId)?.legacy_quarantine_reason).not.toBe('');

    const incAfter = await pg.query<{ execution_mode: string; canonical_occurrence_key: string }>(
      `SELECT execution_mode, canonical_occurrence_key FROM public.execution_incidents WHERE id=$1`,
      [ambigIncId],
    );
    expect(incAfter.rows[0]?.execution_mode).toBe('legacy_unknown');
    expect(incAfter.rows[0]?.canonical_occurrence_key).toMatch(/^canon:v4:/);

    const grantAfter = await pg.query<{ status: string }>(
      `SELECT status FROM public.execution_retry_grants WHERE id=$1`,
      [ambigGrantId],
    );
    expect(grantAfter.rows[0]?.status).toBe('revoked');
  });

  // ===========================================================================
  // H03: Exact grant binding (NO wildcard empty fields, mandatory live incident in PG & Memory)
  // ===========================================================================
  it('H03-1: Retry grant with empty canonical/sender/target OR missing/mismatched incident is REJECTED fail-closed in BOTH PG and Memory (0 quota, 0 consume)', async () => {
    const { pg, pool } = await createPgliteHarness(path.join(tmpDir, 'pg-h03-1'));
    activePg = pg;
    (config as { databaseUrl: string }).databaseUrl = 'postgres://pglite:isolated@127.0.0.1:5432/socgo_test';
    vi.spyOn(pgClient, 'getPool').mockReturnValue(pool as unknown as ReturnType<typeof pgClient.getPool>);

    const companyId = config.defaultCompanyId;
    const directorActor = { id: 'dir-h03', name: 'Director H03', role: 'director', companyId };
    const h03ApprId = crypto.randomUUID();
    const h03Snap = buildExecutionSnapshot({
      action: 'facebook.publish_page',
      channel: 'facebook',
      senderAccountId: 'page-h03',
      targetIds: ['103234235617073'],
      contentText: 'ok',
    });
    const h03Digest = computeExecutionSnapshotDigest(h03Snap);
    const h03Appr: StoredApprovalRecord = {
      approval_id: h03ApprId,
      company_id: companyId,
      status: 'approved',
      entity_type: 'social_post',
      entity_id: 'post-h03',
      snapshot_version: 1,
      snapshot: h03Snap,
      digest: h03Digest,
      approved_by: 'dir-h03',
      approved_at: new Date().toISOString(),
    };
    const slot = await acquireExecutionSlot({
      companyId,
      action: 'facebook.publish_page',
      channel: 'facebook',
      senderAccountId: 'page-h03',
      targetId: '103234235617073',
      approvalId: h03ApprId,
      approvalDigest: h03Digest,
      entityType: 'social_post',
      entityId: 'post-h03',
      businessRunKey: 'social_post:fb:h03-strict-grant',
      workerId: 'w-h03',
    });
    expect(slot.acquired).toBe(true);
    if (!slot.acquired) return;
    const comp = await completeExecutionSlot({
      companyId,
      idempotencyKey: slot.record.idempotency_key,
      executionToken: slot.executionToken,
      executionGeneration: slot.record.execution_generation,
      workerId: 'w-h03',
      status: 'unknown_result',
      errorCode: 'NET_TIMEOUT',
    });
    await reconcileIncident({
      companyId,
      incidentId: comp.incidentId!,
      actor: directorActor,
      decision: 'confirmed_not_sent',
      note: 'Checked absent',
      evidence: {
        evidence_type: 'provider_dashboard_check',
        provider_check_ref: 'meta-suite-h03-01',
        checked_at: new Date(Date.now() + 2000).toISOString(),
        provider_status: 'not_found',
      },
    });
    const auth = await authorizeIncidentRetry({
      companyId,
      incidentId: comp.incidentId!,
      actor: directorActor,
      approvedRecordOverride: h03Appr,
      currentSnapshotOverride: h03Snap,
    });

    // Tamper grant in DB to have empty canonical_occurrence_key and sender_account_id (wildcard exploit from B08.3!)
    await pg.query(
      `UPDATE public.execution_retry_grants SET canonical_occurrence_key='', sender_account_id='' WHERE id=$1`,
      [auth.retry_grant_id],
    );

    const retryRes = await acquireExecutionSlot({
      companyId,
      action: 'facebook.publish_page',
      channel: 'facebook',
      senderAccountId: 'page-DRIFTED-sender',
      targetId: '103234235617073',
      approvalId: h03ApprId,
      approvalDigest: h03Digest,
      businessRunKey: 'social_post:fb:h03-strict-grant',
      workerId: 'w-h03-retry',
      retryGrantId: auth.retry_grant_id,
      quota: { accountDailyLimit: 5 },
    });
    expect(retryRes.acquired).toBe(false);
    const qPG = await getQuotaCounterSnapshot({ companyId, scopeType: 'account', scopeKey: 'facebook:page-DRIFTED-sender' });
    expect(qPG.used_count).toBe(0);
    const gState = await pg.query<{ status: string }>(`SELECT status FROM public.execution_retry_grants WHERE id=$1`, [auth.retry_grant_id]);
    expect(gState.rows[0]?.status).toBe('active');

    // Memory parity check: missing incident + empty binding fields MUST ALSO BE REJECTED!
    (config as { databaseUrl: string }).databaseUrl = '';
    process.env.SOCGO_ENV = 'sandbox';
    const mApprId = crypto.randomUUID();
    const mSnap = buildExecutionSnapshot({
      action: 'facebook.publish_page',
      channel: 'facebook',
      senderAccountId: 'page-mem-h03',
      targetIds: ['103234235617073'],
      contentText: 'ok',
    });
    const mDigest = computeExecutionSnapshotDigest(mSnap);
    const mAppr: StoredApprovalRecord = {
      approval_id: mApprId,
      company_id: companyId,
      status: 'approved',
      entity_type: 'social_post',
      entity_id: 'post-mem-h03',
      snapshot_version: 1,
      snapshot: mSnap,
      digest: mDigest,
      approved_by: 'dir-h03',
      approved_at: new Date().toISOString(),
    };
    const mSlot = await acquireExecutionSlot({
      companyId,
      action: 'facebook.publish_page',
      channel: 'facebook',
      senderAccountId: 'page-mem-h03',
      targetId: '103234235617073',
      approvalId: mApprId,
      approvalDigest: mDigest,
      entityType: 'social_post',
      entityId: 'post-mem-h03',
      businessRunKey: 'social_post:fb:h03-mem-strict',
      workerId: 'w-mem',
    });
    expect(mSlot.acquired).toBe(true);
    if (!mSlot.acquired) return;
    const mComp = await completeExecutionSlot({
      companyId,
      idempotencyKey: mSlot.record.idempotency_key,
      executionToken: mSlot.executionToken,
      executionGeneration: mSlot.record.execution_generation,
      workerId: 'w-mem',
      status: 'unknown_result',
      errorCode: 'NET_TIMEOUT',
    });
    await reconcileIncident({
      companyId,
      incidentId: mComp.incidentId!,
      actor: directorActor,
      decision: 'confirmed_not_sent',
      note: 'Checked absent mem',
      evidence: {
        evidence_type: 'provider_dashboard_check',
        provider_check_ref: 'meta-suite-h03-mem',
        checked_at: new Date(Date.now() + 2000).toISOString(),
        provider_status: 'not_found',
      },
    });
    const mAuth = await authorizeIncidentRetry({
      companyId,
      incidentId: mComp.incidentId!,
      actor: directorActor,
      approvedRecordOverride: mAppr,
      currentSnapshotOverride: mSnap,
    });
    // Wipe incident from memory (B08.3 memory path had `!inc || ...` bypass!)
    memoryExecutionControlStore.incidents.delete(mComp.incidentId!);
    const mRetry = await acquireExecutionSlot({
      companyId,
      action: 'facebook.publish_page',
      channel: 'facebook',
      senderAccountId: 'page-mem-h03',
      targetId: '103234235617073',
      approvalId: mApprId,
      approvalDigest: mDigest,
      businessRunKey: 'social_post:fb:h03-mem-strict',
      workerId: 'w-mem-retry',
      retryGrantId: mAuth.retry_grant_id,
    });
    expect(mRetry.acquired).toBe(false);
  });

  // ===========================================================================
  // H04: Post-lock DB clock_timestamp() expiry + full live final fence + multi-stage outboundCrossed
  // ===========================================================================
  it('H04-1: completeExecutionSlot samples DB clock_timestamp() AFTER FOR UPDATE lock — lease expiring during lock-wait is REJECTED (applied=false) and becomes unknown_result', async () => {
    const { pg, pool } = await createPgliteHarness(path.join(tmpDir, 'pg-h04-1'));
    activePg = pg;
    (config as { databaseUrl: string }).databaseUrl = 'postgres://pglite:isolated@127.0.0.1:5432/socgo_test';

    // Wrap pool to simulate lock wait: BEFORE FOR UPDATE clock is t0+1s (lease valid until t0+5s),
    // DURING FOR UPDATE time advances to t0+6s (lease EXPIRED!)
    const baseMs = Date.now();
    let virtualDbMs = baseMs;
    const lockWaitPool = {
      query: (sql: string, params?: unknown[]) => pool.query(sql, params),
      connect: async () => {
        const realClient = await pool.connect();
        return {
          query: async (sql: string, params?: unknown[]) => {
            if (/SELECT\s+clock_timestamp\(\)/i.test(sql)) {
              return { rows: [{ db_now: new Date(virtualDbMs).toISOString() }], rowCount: 1 };
            }
            if (/FROM\s+public\.execution_idempotency_records[\s\S]*FOR\s+UPDATE/i.test(sql)) {
              const out = await realClient.query(sql, params);
              // Simulate lock wait crossing lease_expires_at!
              if (virtualDbMs === baseMs + 1_000) {
                virtualDbMs = baseMs + 10_000;
              }
              return out;
            }
            return realClient.query(sql, params);
          },
          release: () => realClient.release(),
        } as unknown as PoolClient;
      },
    };
    vi.spyOn(pgClient, 'getPool').mockReturnValue(lockWaitPool as unknown as ReturnType<typeof pgClient.getPool>);

    const companyId = config.defaultCompanyId;
    const slot = await acquireExecutionSlot({
      companyId,
      action: 'facebook.publish_page',
      channel: 'facebook',
      senderAccountId: 'page-h04',
      targetId: '103234235617073',
      approvalDigest: 'snap_h04',
      businessRunKey: 'social_post:fb:h04-lock-wait-clock',
      workerId: 'w-h04',
      leaseTtlMs: 5_000, // expires at baseMs + 5s
    });
    expect(slot.acquired).toBe(true);
    if (!slot.acquired) return;

    // Complete starts at baseMs + 1s (BEFORE expiry), blocks on FOR UPDATE until baseMs + 10s (AFTER expiry!)
    virtualDbMs = baseMs + 1_000;
    const comp = await completeExecutionSlot({
      companyId,
      idempotencyKey: slot.record.idempotency_key,
      executionToken: slot.executionToken,
      executionGeneration: slot.record.execution_generation,
      workerId: 'w-h04',
      status: 'succeeded',
      externalId: 'fb_post_too_late',
    });

    expect(comp.applied).toBe(false);
    expect(comp.staleWorkerRejected).toBe(true);
    expect(comp.incidentId).toBeTruthy();
    const after = await getExecutionIdempotencyRecord(companyId, slot.record.idempotency_key);
    expect(after?.status).toBe('unknown_result');
  });

  it('H04-2: Multi-stage verifyDispatchFence re-runs live reverifyBeforeSend after async prep AND any error after outboundCrossed holds unknown_result + retains quota', async () => {
    const { pg, pool } = await createPgliteHarness(path.join(tmpDir, 'pg-h04-2'));
    activePg = pg;
    (config as { databaseUrl: string }).databaseUrl = 'postgres://pglite:isolated@127.0.0.1:5432/socgo_test';
    vi.spyOn(pgClient, 'getPool').mockReturnValue(pool as unknown as ReturnType<typeof pgClient.getPool>);
    vi.spyOn(emergencyService, 'readEmergencyStopState').mockResolvedValue({ state: 'inactive' });

    const companyId = config.defaultCompanyId;

    // Part A: Approval revoked AFTER acquire + during async token refresh -> verifyDispatchFence() BEFORE stage 1 blocks with 0 outbound calls + refunds quota!
    let approvalValid = true;
    const stage1Mock = vi.fn().mockResolvedValue('init_ok');
    await expect(
      runControlledExternalExecution({
        companyId,
        action: 'youtube.upload_video',
        channel: 'youtube',
        senderAccountId: 'yt-h04-a',
        targetId: 'yt_ch_1',
        approvalDigest: 'snap_yt_a',
        businessRunKey: 'social_post:yt:h04-pre-stage1-revoke',
        workerId: 'w-yt-a',
        quota: { accountDailyLimit: 5 },
        reverifyBeforeSend: async () =>
          approvalValid
            ? { ok: true }
            : { ok: false, code: 'APPROVAL_REVOKED', message: 'Phê duyệt bị thu hồi trong khi refresh token.' },
        fromCachedResult: () => ({ id: 'cached' }),
        toSuccessMeta: (r) => ({ externalId: r.id, payload: r }),
        execute: async ({ verifyDispatchFence }) => {
          // Simulate async token refresh during which Director revokes approval!
          approvalValid = false;
          await verifyDispatchFence();
          await stage1Mock();
          return { id: 'yt_should_not_exist' };
        },
      }),
    ).rejects.toMatchObject({ code: 'APPROVAL_REVOKED' });
    expect(stage1Mock).toHaveBeenCalledTimes(0);
    const qA = await getQuotaCounterSnapshot({ companyId, scopeType: 'account', scopeKey: 'youtube:yt-h04-a' });
    expect(qA.used_count).toBe(0);

    // Part B: Stage 1 outbound succeeds -> stage 2 throws an error (even one carrying preSendNoSideEffect!) -> MUST stay unknown_result + retain quota!
    const stage2Error = Object.assign(new Error('HTTP 500 on chunk 2'), { preSendNoSideEffect: true });
    let capturedKey = '';
    await expect(
      runControlledExternalExecution({
        companyId,
        action: 'tiktok.upload_video',
        channel: 'tiktok',
        senderAccountId: 'tt-h04-b',
        targetId: 'tt_ch_1',
        approvalDigest: 'snap_tt_b',
        businessRunKey: 'social_post:tt:h04-post-stage1-fail',
        workerId: 'w-tt-b',
        quota: { accountDailyLimit: 5 },
        fromCachedResult: () => ({ id: 'cached' }),
        toSuccessMeta: (r) => ({ externalId: r.id, payload: r }),
        execute: async ({ record, verifyDispatchFence }) => {
          capturedKey = record.idempotency_key;
          // Stage 1 init crossed outbound boundary!
          await verifyDispatchFence({ priorOutboundStepSent: true });
          // Stage 2 fails!
          throw stage2Error;
        },
      }),
    ).rejects.toThrow(/HTTP 500 on chunk 2/);

    const recB = await getExecutionIdempotencyRecord(companyId, capturedKey);
    expect(recB?.status).toBe('unknown_result');
    const qB = await getQuotaCounterSnapshot({ companyId, scopeType: 'account', scopeKey: 'tiktok:tt-h04-b' });
    expect(qB.used_count).toBe(1); // Quota MUST be retained on unknown_result!
  });

  // ===========================================================================
  // H05: Atomic non-browser retry incident resolution + crash-recovery sweep + Browser pool=1 kill switch
  // ===========================================================================
  it('H05-1: Non-browser retry resolves original incident ATOMICALLY inside ledger completion TX; recovery sweep heals legacy stuck retry_approved incidents; Browser pool=1 blocks kill switch', async () => {
    const { pg, pool } = await createPgliteHarness(path.join(tmpDir, 'pg-h05-1'), {
      maxConnections: 1,
      failOnPoolExhaustion: true,
    });
    activePg = pg;
    (config as { databaseUrl: string }).databaseUrl = 'postgres://pglite:isolated@127.0.0.1:5432/socgo_test';
    vi.spyOn(pgClient, 'getPool').mockReturnValue(pool as unknown as ReturnType<typeof pgClient.getPool>);
    vi.spyOn(emergencyService, 'readEmergencyStopState').mockResolvedValue({ state: 'inactive' });

    const companyId = config.defaultCompanyId;
    const directorActor = { id: 'dir-h05', name: 'Director H05', role: 'director', companyId };
    const h05ApprId = crypto.randomUUID();
    const h05Snap = buildExecutionSnapshot({
      action: 'facebook.publish_page',
      channel: 'facebook',
      senderAccountId: 'page-h05',
      targetIds: ['103234235617073'],
      contentText: 'ok',
    });
    const h05Digest = computeExecutionSnapshotDigest(h05Snap);
    const h05Appr: StoredApprovalRecord = {
      approval_id: h05ApprId,
      company_id: companyId,
      status: 'approved',
      entity_type: 'social_post',
      entity_id: 'post-h05',
      snapshot_version: 1,
      snapshot: h05Snap,
      digest: h05Digest,
      approved_by: 'dir-h05',
      approved_at: new Date().toISOString(),
    };

    // 1) Attempt 1 -> unknown_result -> reconcile -> authorize retry
    const acq1 = await acquireExecutionSlot({
      companyId,
      action: 'facebook.publish_page',
      channel: 'facebook',
      senderAccountId: 'page-h05',
      targetId: '103234235617073',
      approvalId: h05ApprId,
      approvalDigest: h05Digest,
      entityType: 'social_post',
      entityId: 'post-h05',
      businessRunKey: 'social_post:fb:h05-atomic-resolve',
      workerId: 'w-h05-1',
    });
    expect(acq1.acquired).toBe(true);
    if (!acq1.acquired) return;
    const comp1 = await completeExecutionSlot({
      companyId,
      idempotencyKey: acq1.record.idempotency_key,
      executionToken: acq1.executionToken,
      executionGeneration: acq1.record.execution_generation,
      workerId: 'w-h05-1',
      status: 'unknown_result',
      errorCode: 'NET_TIMEOUT',
    });
    await reconcileIncident({
      companyId,
      incidentId: comp1.incidentId!,
      actor: directorActor,
      decision: 'confirmed_not_sent',
      note: 'Verified absent',
      evidence: {
        evidence_type: 'provider_dashboard_check',
        provider_check_ref: 'meta-h05-01',
        checked_at: new Date(Date.now() + 2000).toISOString(),
        provider_status: 'not_found',
      },
    });
    const auth = await authorizeIncidentRetry({
      companyId,
      incidentId: comp1.incidentId!,
      actor: directorActor,
      approvedRecordOverride: h05Appr,
      currentSnapshotOverride: h05Snap,
    });

    // 2) Run Attempt 2 directly via runControlledExternalExecution (WITHOUT calling executeAuthorizedIncidentRetry's second TX!)
    //    Original incident MUST ALREADY be resolved ATOMICALLY inside completeExecutionSlot!
    await runControlledExternalExecution({
      companyId,
      action: 'facebook.publish_page',
      channel: 'facebook',
      senderAccountId: 'page-h05',
      targetId: '103234235617073',
      approvalId: h05ApprId,
      approvalDigest: h05Digest,
      businessRunKey: 'social_post:fb:h05-atomic-resolve',
      workerId: 'w-h05-2',
      retryGrantId: auth.retry_grant_id,
      expectedIdempotencyId: acq1.record.id,
      expectedIdempotencyKey: acq1.record.idempotency_key,
      expectedSourceAttemptNo: 1,
      fromCachedResult: () => ({ id: 'cached' }),
      toSuccessMeta: (r) => ({ externalId: r.id, payload: r }),
      execute: async () => ({ id: 'fb_retry_ok_h05' }),
    });

    const incAfterAtomic = await getIncidentDetail(companyId, comp1.incidentId!);
    expect(incAfterAtomic.incident.incident_status).toBe('resolved');

    // 3) Simulate legacy crash gap (incident stuck in 'retry_approved' while consumed grant's ledger already succeeded)
    //    -> recoverStaleExecutingSlots MUST idempotently heal it to 'resolved'!
    await pg.query(
      `UPDATE public.execution_incidents SET incident_status='retry_approved' WHERE id=$1`,
      [comp1.incidentId!],
    );
    await recoverStaleExecutingSlots(companyId);
    const incHealed = await getIncidentDetail(companyId, comp1.incidentId!);
    expect(incHealed.incident.incident_status).toBe('resolved');

    // 4) Browser authorizeBrowserJob on pool.max=1 MUST reject DB rollback_kill_switch WITHOUT pool deadlock!
    const postId = crypto.randomUUID();
    const accId = crypto.randomUUID();
    const approvalId = crypto.randomUUID();
    const targetUrl = 'https://www.facebook.com/groups/h05kill';
    const fakeAcc: SocialAccount = {
      id: accId,
      company_id: companyId,
      platform: 'facebook',
      connection_mode: 'browser',
      account_type: 'personal',
      name: 'Acc H05',
      handle: 'acch05',
      platform_account_id: 'fb-h05',
      profile_url: 'https://www.facebook.com/acch05',
      avatar_url: null,
      followers_count: 0,
      encrypted_credentials: '',
      daily_post_limit: 5,
      posted_today: 0,
      last_posted_date: null,
      enabled: true,
      status: 'active',
      last_error: '',
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
    const fakePost: SocialPost = {
      id: postId,
      company_id: companyId,
      code: 'MXH-H05',
      platform: 'facebook',
      account_id: accId,
      target_ids: [],
      content_type: 'post',
      title: 'H05 Browser Test',
      caption: 'H05 caption',
      hashtags: [],
      media_urls: [],
      privacy: 'public',
      scheduled_at: null,
      published_at: null,
      published_url: '',
      external_id: '',
      status: 'publishing',
      approval_id: approvalId,
      source_task_id: null,
      error_msg: '',
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
    const snap = buildBrowserJobExecutionSnapshot({ accountId: accId, targetUrl, post: fakePost });
    const digest = computeExecutionSnapshotDigest(snap);
    await pg.query(`INSERT INTO public.approvals (id, company_id, title, status) VALUES ($1,$2,'Browser H05','approved')`, [
      approvalId,
      companyId,
    ]);
    await pg.query(
      `INSERT INTO public.approval_execution_snapshots (approval_id, company_id, kind, entity_type, entity_id, version, status, snapshot_json, digest)
       VALUES ($1,$2,'execution','social_post',$3,1,'approved',$4::jsonb,$5)`,
      [approvalId, companyId, postId, JSON.stringify(snap), digest],
    );
    await pg.query(
      `INSERT INTO public.social_browser_jobs (company_id, post_id, account_id, target_url, target_name, status)
       VALUES ($1,$2,$3,$4,'H05 Group','queued')`,
      [companyId, postId, accId, targetUrl],
    );
    vi.spyOn(socialRepo, 'listAccounts').mockResolvedValue([fakeAcc]);
    vi.spyOn(socialRepo, 'getAccount').mockResolvedValue(fakeAcc);
    vi.spyOn(socialRepo, 'getPost').mockResolvedValue(fakePost);
    const workerScope = { serviceScope: 'pc-worker-h05', companyId, allowedTools: ['browser'] };
    const claimed = await claimBrowserJob('PC-H05', workerScope, { envPolicyOverride: TEST_REAL_ENV_POLICY });
    expect('claim_token' in claimed && claimed.claim_token).toBeTruthy();
    if (!('claim_token' in claimed)) return;

    await pg.query(`UPDATE public.execution_schema_guard SET rollback_kill_switch=TRUE WHERE singleton_id=1`);
    const authBr = await authorizeBrowserJob(claimed.job.id, workerScope, {
      claimToken: claimed.claim_token,
      payloadDigest: claimed.payload_digest,
      envPolicyOverride: TEST_REAL_ENV_POLICY,
    });
    expect(authBr.allowed).toBe(false);
    expect(authBr.reason_code).toBe('EXECUTION_ROLLBACK_KILL_SWITCH_ACTIVE');
  });

  // ===========================================================================
  // H06: Immutable legacy quota carryover + dynamic non-zero mid-flight limit drops
  // ===========================================================================
  it('H06-1: Unrelated stranger send NEVER erases legacy account carryover for friend (exact ChatGPT repro in PG & Memory); next day resets cleanly', async () => {
    const { pg, pool } = await createPgliteHarness(path.join(tmpDir, 'pg-h06-1'));
    activePg = pg;
    (config as { databaseUrl: string }).databaseUrl = 'postgres://pglite:isolated@127.0.0.1:5432/socgo_test';
    vi.spyOn(pgClient, 'getPool').mockReturnValue(pool as unknown as ReturnType<typeof pgClient.getPool>);

    const companyId = config.defaultCompanyId;
    const day1Ms = new Date('2026-12-25T04:00:00.000Z').getTime(); // 11:00 VN 2026-12-25
    const day2Ms = new Date('2026-12-25T18:00:00.000Z').getTime(); // 01:00 VN 2026-12-26
    const day1Win = vnDayWindowKey(day1Ms);

    // Seed pre-upgrade legacy `account` counter = 1 on day 1
    await pg.query(
      `INSERT INTO public.execution_quota_counters (company_id, scope_type, scope_key, window_key, used_count, used_budget_vnd)
       VALUES ($1,'account','zalo:acc-h06',$2,1,0)`,
      [companyId, day1Win],
    );

    // 1) friend (limit=1) -> BLOCKED because legacy account carryover = 1
    const f1 = await acquireExecutionSlot({
      companyId,
      action: 'zalo.direct_message',
      channel: 'zalo',
      senderAccountId: 'acc-h06',
      targetId: 'friend_1',
      approvalDigest: 'df1',
      businessRunKey: 'h06:friend:1',
      workerId: 'w-h06',
      quota: { accountActionKey: 'friend', accountActionDailyLimit: 1, nowMs: day1Ms },
    });
    expect(f1.acquired).toBe(false);
    if (!f1.acquired) expect(f1.outcome).toBe('QUOTA_EXCEEDED');

    // 2) stranger (limit=2) -> ALLOWED (used=0 + legacyCarryover=1 = 1 < 2)
    const s1 = await acquireExecutionSlot({
      companyId,
      action: 'zalo.friend_request',
      channel: 'zalo',
      senderAccountId: 'acc-h06',
      targetId: 'stranger_1',
      approvalDigest: 'ds1',
      businessRunKey: 'h06:stranger:1',
      workerId: 'w-h06',
      quota: { accountActionKey: 'stranger', accountActionDailyLimit: 2, nowMs: day1Ms },
    });
    expect(s1.acquired).toBe(true);

    // 3) friend (limit=1) AGAIN -> MUST STILL BE BLOCKED! (B08.3 bug let this pass because stranger incremented account_action!)
    const f2 = await acquireExecutionSlot({
      companyId,
      action: 'zalo.direct_message',
      channel: 'zalo',
      senderAccountId: 'acc-h06',
      targetId: 'friend_2',
      approvalDigest: 'df2',
      businessRunKey: 'h06:friend:2',
      workerId: 'w-h06',
      quota: { accountActionKey: 'friend', accountActionDailyLimit: 1, nowMs: day1Ms },
    });
    expect(f2.acquired).toBe(false);
    if (!f2.acquired) expect(f2.outcome).toBe('QUOTA_EXCEEDED');

    // 4) stranger (limit=2) 2nd time -> MUST BE BLOCKED (used=1 + legacyCarryover=1 = 2 >= 2)!
    const s2 = await acquireExecutionSlot({
      companyId,
      action: 'zalo.friend_request',
      channel: 'zalo',
      senderAccountId: 'acc-h06',
      targetId: 'stranger_2',
      approvalDigest: 'ds2',
      businessRunKey: 'h06:stranger:2',
      workerId: 'w-h06',
      quota: { accountActionKey: 'stranger', accountActionDailyLimit: 2, nowMs: day1Ms },
    });
    expect(s2.acquired).toBe(false);
    if (!s2.acquired) expect(s2.outcome).toBe('QUOTA_EXCEEDED');

    // 5) Next VN day -> cleanly resets!
    const fNextDay = await acquireExecutionSlot({
      companyId,
      action: 'zalo.direct_message',
      channel: 'zalo',
      senderAccountId: 'acc-h06',
      targetId: 'friend_3',
      approvalDigest: 'df3',
      businessRunKey: 'h06:friend:3',
      workerId: 'w-h06',
      quota: { accountActionKey: 'friend', accountActionDailyLimit: 1, nowMs: day2Ms },
    });
    expect(fNextDay.acquired).toBe(true);

    // Same exact check in isolated memory mode!
    (config as { databaseUrl: string }).databaseUrl = '';
    process.env.SOCGO_ENV = 'sandbox';
    memoryExecutionControlStore.quotas.set(
      memoryExecutionControlStore.quotaKey(companyId, 'account', 'zalo:acc-mem-h06', day1Win),
      { used_count: 1, used_budget_vnd: 0, last_executed_at: day1Ms },
    );
    const ms1 = await acquireExecutionSlot({
      companyId,
      action: 'zalo.friend_request',
      channel: 'zalo',
      senderAccountId: 'acc-mem-h06',
      targetId: 'stranger_m1',
      approvalDigest: 'dsm1',
      businessRunKey: 'h06:mem:stranger:1',
      workerId: 'w-mem',
      executionModeOverride: 'real',
      quota: { accountActionKey: 'stranger', accountActionDailyLimit: 2, nowMs: day1Ms },
    });
    expect(ms1.acquired).toBe(true);
    const mf2 = await acquireExecutionSlot({
      companyId,
      action: 'zalo.direct_message',
      channel: 'zalo',
      senderAccountId: 'acc-mem-h06',
      targetId: 'friend_m2',
      approvalDigest: 'dfm2',
      businessRunKey: 'h06:mem:friend:2',
      workerId: 'w-mem',
      executionModeOverride: 'real',
      quota: { accountActionKey: 'friend', accountActionDailyLimit: 1, nowMs: day1Ms },
    });
    expect(mf2.acquired).toBe(false);
  });

  it('H06-2: Positive mid-flight daily limit drop (10 -> 1 when used=2) blocks Email & Facebook pre-send with 0 outbound calls and exact single refund', async () => {
    const { pg, pool } = await createPgliteHarness(path.join(tmpDir, 'pg-h06-2'));
    activePg = pg;
    (config as { databaseUrl: string }).databaseUrl = 'postgres://pglite:isolated@127.0.0.1:5432/socgo_test';
    vi.spyOn(pgClient, 'getPool').mockReturnValue(pool as unknown as ReturnType<typeof pgClient.getPool>);
    vi.spyOn(emergencyService, 'readEmergencyStopState').mockResolvedValue({ state: 'inactive' });

    const companyId = config.defaultCompanyId;
    const emailAccId = crypto.randomUUID();
    const baseEmailAcc: EmailAccount = {
      id: emailAccId,
      company_id: companyId,
      name: 'Sales Email H06',
      email: 'sales@socgo.vn',
      provider: 'smtp',
      smtp_host: 'smtp.example.test',
      smtp_port: 587,
      smtp_secure: false,
      imap_host: '',
      imap_port: 993,
      imap_secure: true,
      encrypted_credentials: '',
      daily_limit: 10,
      sent_today: 0,
      sent_today_date: null,
      status: 'connected',
      last_error: '',
      last_synced_at: null,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
    const directorSubject = buildDirectorSubject({
      id: 'dir-h06',
      email: 'dir@socgo.vn',
      role: 'director',
      name: 'Director H06',
      companyId,
    });
    const emailTransport = vi.fn().mockResolvedValue({ messageId: '<ok-h06@test>' });
    vi.spyOn(emailRepo, 'getEmailSettings').mockResolvedValue({
      company_id: companyId,
      email_global_paused: false,
      email_tracking_base_url: '',
    });

    // Send #1 succeeds under limit=10 -> used_count = 1
    vi.spyOn(emailRepo, 'getAccount').mockResolvedValue({ ...baseEmailAcc, daily_limit: 10 });
    const appr1Id = crypto.randomUUID();
    const snap1 = buildExecutionSnapshot({
      action: 'email.manual_send',
      channel: 'email',
      senderAccountId: emailAccId,
      targetIds: ['c1@example.test'],
      subject: 'Sub1',
      contentText: '<p>Hello 1</p>',
    });
    const appr1: StoredApprovalRecord = {
      approval_id: appr1Id,
      company_id: companyId,
      status: 'approved',
      entity_type: 'email_send',
      entity_id: 'e1',
      snapshot_version: 1,
      snapshot: snap1,
      digest: computeExecutionSnapshotDigest(snap1),
      approved_by: 'dir-h06',
      approved_at: new Date().toISOString(),
    };
    await sendAccountEmail({
      account: baseEmailAcc,
      to: 'c1@example.test',
      subject: 'Sub1',
      html: '<p>Hello 1</p>',
      policyContext: {
        entryPoint: 'manual_api',
        action: 'email.manual_send',
        subject: directorSubject,
        approvalId: appr1Id,
        approvedRecordOverride: appr1,
        entityType: 'email_send',
        entityId: 'e1',
        executionControl: { businessRunKey: 'h06:email:1', transportOverride: emailTransport },
      },
    });
    expect(emailTransport).toHaveBeenCalledTimes(1);

    // Send #2 acquires with stale account.daily_limit=10 (used_count becomes 2),
    // BUT live DB account daily_limit dropped to 1 (non-zero!) -> MUST BLOCK with 0 calls & refund back to used_count=1!
    vi.spyOn(emailRepo, 'getAccount').mockResolvedValue({ ...baseEmailAcc, daily_limit: 1 });
    const appr2Id = crypto.randomUUID();
    const snap2 = buildExecutionSnapshot({
      action: 'email.manual_send',
      channel: 'email',
      senderAccountId: emailAccId,
      targetIds: ['c2@example.test'],
      subject: 'Sub2',
      contentText: '<p>Hello 2</p>',
    });
    const appr2: StoredApprovalRecord = {
      approval_id: appr2Id,
      company_id: companyId,
      status: 'approved',
      entity_type: 'email_send',
      entity_id: 'e2',
      snapshot_version: 1,
      snapshot: snap2,
      digest: computeExecutionSnapshotDigest(snap2),
      approved_by: 'dir-h06',
      approved_at: new Date().toISOString(),
    };
    await expect(
      sendAccountEmail({
        account: baseEmailAcc, // stale daily_limit=10
        to: 'c2@example.test',
        subject: 'Sub2',
        html: '<p>Hello 2</p>',
        policyContext: {
          entryPoint: 'manual_api',
          action: 'email.manual_send',
          subject: directorSubject,
          approvalId: appr2Id,
          approvedRecordOverride: appr2,
          entityType: 'email_send',
          entityId: 'e2',
          executionControl: { businessRunKey: 'h06:email:2', transportOverride: emailTransport },
        },
      }),
    ).rejects.toThrow(/ACCOUNT_DAILY_QUOTA_EXCEEDED|hạn mức/i);
    expect(emailTransport).toHaveBeenCalledTimes(1); // ZERO call for Send #2!
    const qAfter = await getQuotaCounterSnapshot({ companyId, scopeType: 'account', scopeKey: `email:${emailAccId}` });
    expect(qAfter.used_count).toBe(1); // Exact single refund of Send #2!

    // Facebook positive mid-flight drop (10 -> 1 when used=2)
    const fbAccId = crypto.randomUUID();
    const fbAcc: SocialAccount = {
      id: fbAccId,
      company_id: companyId,
      platform: 'facebook',
      connection_mode: 'api_token',
      account_type: 'page',
      name: 'SocGO Page',
      handle: 'socgo.official',
      platform_account_id: '103234235617073',
      profile_url: 'https://www.facebook.com/socgo.official',
      avatar_url: null,
      followers_count: 1000,
      encrypted_credentials: '',
      daily_post_limit: 10,
      posted_today: 0,
      last_posted_date: null,
      enabled: true,
      status: 'active',
      last_error: '',
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
    const fbPublishSpy = vi.fn().mockResolvedValue({ id: 'fb_post_h06_1', permalink_url: 'https://www.facebook.com/socgo.official/posts/1' });
    const mockFbClient = {
      publishText: fbPublishSpy,
      getPostPermalink: vi.fn().mockResolvedValue({ permalink_url: 'https://www.facebook.com/socgo.official/posts/1' }),
      verifyPost: vi.fn().mockResolvedValue({ exists: true, permalink_url: 'https://www.facebook.com/socgo.official/posts/1' }),
    } as unknown as FacebookGraphClient;

    const post1Id = crypto.randomUUID();
    const post1: SocialPost = {
      id: post1Id,
      company_id: companyId,
      code: 'FB-1',
      platform: 'facebook',
      account_id: fbAccId,
      target_ids: [],
      content_type: 'post',
      title: 'T1',
      caption: 'Caption 1',
      hashtags: [],
      media_urls: [],
      privacy: 'public',
      scheduled_at: null,
      published_at: null,
      published_url: '',
      external_id: '',
      status: 'scheduled',
      approval_id: crypto.randomUUID(),
      source_task_id: null,
      error_msg: '',
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
    const fbSnap1 = buildFacebookPostExecutionSnapshot({ accountId: fbAccId, pageId: '103234235617073', post: post1 });
    const fbAppr1: StoredApprovalRecord = {
      approval_id: post1.approval_id!,
      company_id: companyId,
      status: 'approved',
      entity_type: 'social_post',
      entity_id: post1Id,
      snapshot_version: 1,
      snapshot: fbSnap1,
      digest: computeExecutionSnapshotDigest(fbSnap1),
      approved_by: 'dir-h06',
      approved_at: new Date().toISOString(),
    };
    vi.spyOn(socialRepo, 'getAccount').mockResolvedValue({ ...fbAcc, daily_post_limit: 10 });
    vi.spyOn(socialRepo, 'getPost').mockResolvedValue(post1);
    await publishToPage(fbAcc, post1, mockFbClient, {
      subject: directorSubject,
      approvalId: post1.approval_id,
      approvedRecordOverride: fbAppr1,
      executionControl: { runMockAdapter: true, businessRunKey: 'h06:fb:1' },
    });
    expect(fbPublishSpy).toHaveBeenCalledTimes(1);

    const post2Id = crypto.randomUUID();
    const post2: SocialPost = { ...post1, id: post2Id, code: 'FB-2', caption: 'Caption 2', approval_id: crypto.randomUUID() };
    const fbSnap2 = buildFacebookPostExecutionSnapshot({ accountId: fbAccId, pageId: '103234235617073', post: post2 });
    const fbAppr2: StoredApprovalRecord = {
      approval_id: post2.approval_id!,
      company_id: companyId,
      status: 'approved',
      entity_type: 'social_post',
      entity_id: post2Id,
      snapshot_version: 1,
      snapshot: fbSnap2,
      digest: computeExecutionSnapshotDigest(fbSnap2),
      approved_by: 'dir-h06',
      approved_at: new Date().toISOString(),
    };
    // Live Facebook account drops daily_post_limit from 10 -> 1 mid-flight!
    vi.spyOn(socialRepo, 'getAccount').mockResolvedValue({ ...fbAcc, daily_post_limit: 1 });
    vi.spyOn(socialRepo, 'getPost').mockResolvedValue(post2);
    await expect(
      publishToPage(fbAcc, post2, mockFbClient, {
        subject: directorSubject,
        approvalId: post2.approval_id,
        approvedRecordOverride: fbAppr2,
        executionControl: { runMockAdapter: true, businessRunKey: 'h06:fb:2' },
      }),
    ).rejects.toThrow(/ACCOUNT_DAILY_QUOTA_EXCEEDED|hạn mức/i);
    expect(fbPublishSpy).toHaveBeenCalledTimes(1);
    const qFbAfter = await getQuotaCounterSnapshot({ companyId, scopeType: 'account', scopeKey: `facebook:${fbAccId}` });
    expect(qFbAfter.used_count).toBe(1);
  });

  // ===========================================================================
  // H07: Honest evidence provenance (strict scope, allowlist, no client mixing, append-only immutable table)
  // ===========================================================================
  it('H07-1: Production declares PROVIDER_API_VERIFICATION_AVAILABLE=false; server proof rejects missing canonical_occurrence_key, non-allowlisted provider_status, and client externalId/resultUrl mixing; evidence table is append-only immutable; MOCK provider adapter contract verified', async () => {
    expect(PROVIDER_API_VERIFICATION_AVAILABLE).toBe(false);
    expect(fs.existsSync(MIGRATION_072_PATH)).toBe(true);
    const { pg, pool } = await createPgliteHarness(path.join(tmpDir, 'pg-h07-1'));
    activePg = pg;
    (config as { databaseUrl: string }).databaseUrl = 'postgres://pglite:isolated@127.0.0.1:5432/socgo_test';
    vi.spyOn(pgClient, 'getPool').mockReturnValue(pool as unknown as ReturnType<typeof pgClient.getPool>);

    const companyId = config.defaultCompanyId;
    const directorActor = { id: 'dir-h07', name: 'Director H07', role: 'director', companyId };
    const slot = await acquireExecutionSlot({
      companyId,
      action: 'facebook.publish_page',
      channel: 'facebook',
      senderAccountId: 'page-h07',
      targetId: '103234235617073',
      approvalDigest: 'snap_h07',
      businessRunKey: 'social_post:fb:h07-evidence',
      workerId: 'w-h07',
    });
    expect(slot.acquired).toBe(true);
    if (!slot.acquired) return;
    const comp = await completeExecutionSlot({
      companyId,
      idempotencyKey: slot.record.idempotency_key,
      executionToken: slot.executionToken,
      executionGeneration: slot.record.execution_generation,
      workerId: 'w-h07',
      status: 'unknown_result',
      errorCode: 'NET_TIMEOUT',
    });

    // 1) Proof MISSING canonicalOccurrenceKey MUST BE REJECTED (B08.3 skipped canonical when empty!)
    const missingCanonProof = createServerVerifiedProviderProof({
      companyId,
      incidentId: comp.incidentId!,
      channel: 'facebook',
      senderAccountId: 'page-h07',
      targetId: '103234235617073',
      canonicalOccurrenceKey: '',
      sourceAttemptNo: 1,
      evidenceType: 'provider_api_404',
      providerCheckRef: 'meta-h07-missing-canon',
      checkedAt: new Date(Date.now() + 2000).toISOString(),
      providerStatus: 'not_found',
    });
    await expect(
      reconcileIncident({
        companyId,
        incidentId: comp.incidentId!,
        actor: directorActor,
        decision: 'confirmed_not_sent',
        note: 'Missing canon test',
        serverProviderProof: missingCanonProof,
      }),
    ).rejects.toThrow(/RECONCILIATION_PROOF|canonical|không khớp/i);

    // 2) Proof with non-allowlisted ambiguous providerStatus MUST BE REJECTED!
    const ambiguousStatusProof = createServerVerifiedProviderProof({
      companyId,
      incidentId: comp.incidentId!,
      channel: 'facebook',
      senderAccountId: 'page-h07',
      targetId: '103234235617073',
      canonicalOccurrenceKey: slot.record.canonical_occurrence_key,
      sourceAttemptNo: 1,
      evidenceType: 'provider_status_query',
      providerCheckRef: 'meta-h07-ambig-status',
      checkedAt: new Date(Date.now() + 2000).toISOString(),
      providerStatus: 'maybe_pending_or_queued_vague',
    });
    await expect(
      reconcileIncident({
        companyId,
        incidentId: comp.incidentId!,
        actor: directorActor,
        decision: 'confirmed_not_sent',
        note: 'Ambiguous status test',
        serverProviderProof: ambiguousStatusProof,
      }),
    ).rejects.toThrow(/RECONCILIATION_PROOF|trạng thái/i);

    // 3) Server proof path MUST NOT accept client externalId/resultUrl override outside the proof!
    const validProof = createServerVerifiedProviderProof({
      companyId,
      incidentId: comp.incidentId!,
      channel: 'facebook',
      senderAccountId: 'page-h07',
      targetId: '103234235617073',
      canonicalOccurrenceKey: slot.record.canonical_occurrence_key,
      sourceAttemptNo: 1,
      evidenceType: 'provider_api_404',
      providerCheckRef: 'meta-h07-valid-absent',
      checkedAt: new Date(Date.now() + 2000).toISOString(),
      providerStatus: 'not_found',
    });
    await expect(
      reconcileIncident({
        companyId,
        incidentId: comp.incidentId!,
        actor: directorActor,
        decision: 'confirmed_not_sent',
        note: 'Client tries injecting externalId',
        serverProviderProof: validProof,
        externalId: 'client_injected_ext_id',
      }),
    ).rejects.toThrow(/RECONCILIATION_PROOF|client|externalId/i);

    // 4) Clean manual director reconcile persists an APPEND-ONLY IMMUTABLE evidence row in DB!
    const okOut = await reconcileIncident({
      companyId,
      incidentId: comp.incidentId!,
      actor: directorActor,
      decision: 'confirmed_not_sent',
      note: 'Director checked Meta Business Suite manually',
      evidence: {
        evidence_type: 'provider_dashboard_check',
        provider_check_ref: 'meta-suite-manual-h07',
        checked_at: new Date(Date.now() + 2000).toISOString(),
        provider_status: 'not_found',
      },
    });
    expect(okOut.incident.verification_source).toBe('manual_director_attestation');

    const evRows = await pg.query<{ id: string; evidence_digest: string }>(
      `SELECT id, evidence_digest FROM public.execution_reconciliation_evidences WHERE incident_id=$1`,
      [comp.incidentId!],
    );
    expect(evRows.rows.length).toBe(1);
    expect(evRows.rows[0]?.evidence_digest).toBe(okOut.incident.reconciliation_evidence_digest);

    // Attempting to mutate OR delete the persisted evidence row MUST fail via DB immutability trigger!
    await expect(
      pg.query(`UPDATE public.execution_reconciliation_evidences SET evidence_digest='tampered' WHERE id=$1`, [
        evRows.rows[0].id,
      ]),
    ).rejects.toThrow(/RECONCILIATION_EVIDENCE_IMMUTABLE/i);
    await expect(
      pg.query(`DELETE FROM public.execution_reconciliation_evidences WHERE id=$1`, [evRows.rows[0].id]),
    ).rejects.toThrow(/RECONCILIATION_EVIDENCE_IMMUTABLE/i);

    // 5) MOCK ProviderVerificationAdapter contract test (explicitly MOCK — no real provider call!)
    const slotMock = await acquireExecutionSlot({
      companyId,
      action: 'facebook.publish_page',
      channel: 'facebook',
      senderAccountId: 'page-h07-mock',
      targetId: '103234235617073',
      approvalDigest: 'snap_h07_mock',
      businessRunKey: 'social_post:fb:h07-mock-adapter',
      workerId: 'w-h07-mock',
    });
    expect(slotMock.acquired).toBe(true);
    if (!slotMock.acquired) return;
    const compMock = await completeExecutionSlot({
      companyId,
      idempotencyKey: slotMock.record.idempotency_key,
      executionToken: slotMock.executionToken,
      executionGeneration: slotMock.record.execution_generation,
      workerId: 'w-h07-mock',
      status: 'unknown_result',
      errorCode: 'NET_TIMEOUT',
    });
    const mockLookup = vi.fn().mockResolvedValue({
      evidence_type: 'provider_api_404',
      provider_check_ref: 'mock-meta-feed-404-001',
      checked_at: new Date(Date.now() + 2000).toISOString(),
      provider_status: 'not_found',
      summary: 'MOCK adapter lookup confirmed absent',
    });
    const mockAdapterOut = await reconcileIncidentWithProviderAdapter({
      companyId,
      incidentId: compMock.incidentId!,
      actor: directorActor,
      decision: 'confirmed_not_sent',
      note: 'MOCK adapter reconciliation test',
      allowTestMockAdapter: true,
      adapter: {
        name: 'mock-facebook-verifier',
        channel: 'facebook',
        lookupExecution: mockLookup,
      },
    });
    expect(mockLookup).toHaveBeenCalledTimes(1);
    expect(mockAdapterOut.incident.verification_source).toBe('provider_api_verified');
  });
});
