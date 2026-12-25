/**
 * SOCGO AI CEO 2.0 — Step 08.2/48 FINAL HARDENING REGRESSION SUITE (F01–F09)
 *
 * Reproduces EVERY P0/P1 finding from the B08.1 independent code review:
 * - F01: Completion after lease expiry BEFORE sweep must reject & atomically mark UNKNOWN + incident.
 * - F02: Post-reverify final dispatch guard (sweep/Emergency Stop during async reverifyBeforeSend -> 0 calls;
 *        FacebookPublisher must NEVER forward captured emergency override!).
 * - F03: Retry grant on nonexistent/drifted key MUST NOT fall into initial INSERT branch (0 calls).
 * - F04: B08.0 (v2026.08.1) migration backfill + dual-lookup across upgrade; sender-swap + real snapshot digest
 *        drift MUST NOT unlock duplicate/UNKNOWN; distinct occurrences run; URL query params & Zalo namespaces preserved.
 * - F05: Fail-closed DB read errors on pause settings & REAL post-acquire approval/post/account mutation across 6 channels.
 * - F06: Browser single-TX atomic authorize+finish CAS, stale ledger blocks job/post done, NO raw execution_token in DB.
 * - F07: Simulation CANNOT consume real retry grant or resolve real incident; real-shaped server-side retry across channels.
 * - F08: Server-authoritative quota cannot be raised by caller; daily_limit=0 blocks; invalid config fail-closed; Zalo per-action scopes.
 * - F09: Reconciliation provenance (fresh checked_at, status consistency, manual vs provider API tier) + DSN/JSON redaction + DTO allowlist.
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
  buildExecutionSnapshot,
  computeExecutionSnapshotDigest,
  type StoredApprovalRecord,
} from '../src/policy/approvalBinding.js';
import {
  buildBrowserJobExecutionSnapshot,
  buildFacebookPostExecutionSnapshot,
  buildVideoPostExecutionSnapshot,
} from '../src/policy/executionSnapshotBuilders.js';
import { buildDirectorSubject, buildScheduledDelegationSubject } from '../src/policy/policyEngine.js';
import {
  acquireExecutionSlot,
  buildServerIdempotencyKey,
  completeExecutionSlot,
  getExecutionIdempotencyRecord,
  getQuotaCounterSnapshot,
  memoryExecutionControlStore,
  normalizeTargetIdForKey,
  recoverStaleExecutingSlots,
  runControlledExternalExecution,
} from '../src/execution/idempotencyEngine.js';
import {
  authorizeIncidentRetry,
  executeAuthorizedIncidentRetry,
  getIncidentDetail,
  reconcileIncident,
} from '../src/execution/incidentService.js';
import { redactSensitiveString } from '../src/execution/redaction.js';
import { sendAccountEmail } from '../src/email/emailService.js';
import { emailRepo } from '../src/email/emailRepo.js';
import { zaloPersonalService } from '../src/zalo/zaloPersonalService.js';
import { zaloRepo } from '../src/zalo/zaloRepo.js';
import { publishToPage, resumeFacebookWorker } from '../src/social/facebookPublisher.js';
import { publishTikTok, publishYouTube } from '../src/social/videoPublishers.js';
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

async function createPglitePoolHarness(pgDir: string, opts?: { stopBefore070?: boolean }) {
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
      id UUID PRIMARY KEY,
      company_id UUID NOT NULL,
      post_id UUID NOT NULL,
      account_id UUID,
      target_id UUID,
      target_name TEXT NOT NULL DEFAULT '',
      target_url TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'queued',
      result_url TEXT NOT NULL DEFAULT '',
      screenshot_url TEXT NOT NULL DEFAULT '',
      error_msg TEXT NOT NULL DEFAULT '',
      attempts INT NOT NULL DEFAULT 0,
      claimed_by TEXT NOT NULL DEFAULT '',
      claimed_digest TEXT NOT NULL DEFAULT '',
      authorized_digest TEXT NOT NULL DEFAULT '',
      approval_id UUID,
      lease_state TEXT NOT NULL DEFAULT '',
      lease_expires_at TIMESTAMPTZ,
      started_at TIMESTAMPTZ,
      finished_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  await pg.exec(fs.readFileSync(MIGRATION_067_PATH, 'utf8'));
  await pg.exec(fs.readFileSync(MIGRATION_068_PATH, 'utf8'));
  await pg.exec(fs.readFileSync(MIGRATION_069_PATH, 'utf8'));
  if (!opts?.stopBefore070 && fs.existsSync(MIGRATION_070_PATH)) {
    await pg.exec(fs.readFileSync(MIGRATION_070_PATH, 'utf8'));
    if (fs.existsSync(MIGRATION_071_PATH)) {
      await pg.exec(fs.readFileSync(MIGRATION_071_PATH, 'utf8'));
    }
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

  const pool = {
    query: async (sql: string, params?: unknown[]) => {
      const release = await acquireLock();
      try {
        return await pg.query(sql, params);
      } finally {
        release();
      }
    },
    connect: async () => {
      const release = await acquireLock();
      let released = false;
      return {
        query: (sql: string, params?: unknown[]) => pg.query(sql, params),
        release: () => {
          if (!released) {
            released = true;
            release();
          }
        },
      };
    },
  };

  return { pg, pool };
}

function makeDirectorToken(companyId = config.defaultCompanyId) {
  return signJwt({
    id: 'dir-b082-verified',
    email: 'giamdoc@socgo.vn',
    role: 'director',
    name: 'Giám đốc SocGO',
    companyId,
  });
}

function buildLegacyB080Key(input: {
  companyId: string;
  action: string;
  channel: string;
  senderAccountId: string;
  targetId: string;
  approvalId?: string | null;
  approvalDigest?: string | null;
  businessRunKey: string;
}): string {
  const canonical = JSON.stringify({
    v: '2026.08.1',
    company_id: String(input.companyId || '').trim(),
    action: String(input.action || '').trim(),
    channel: String(input.channel || '').trim(),
    sender_account_id: String(input.senderAccountId || '').trim(),
    target_id: String(input.targetId || '').trim(),
    approval_id: String(input.approvalId || '').trim(),
    approval_digest: String(input.approvalDigest || '').trim(),
    business_run_key: String(input.businessRunKey || '').trim(),
  });
  return `idem_${crypto.createHash('sha256').update(canonical, 'utf8').digest('hex')}`;
}

describe('SOCGO AI CEO 2.0 — Step 08.2/48 Final Hardening (F01–F09)', () => {
  let prevSocgoEnv: string | undefined;
  let prevDryRun: string | undefined;
  let prevEnvDryRun: string | undefined;

  beforeEach(() => {
    prevSocgoEnv = process.env.SOCGO_ENV;
    prevDryRun = process.env.SOCGO_DRY_RUN;
    prevEnvDryRun = process.env.DRY_RUN;
    process.env.SOCGO_ENV = 'sandbox';
    process.env.SOCGO_DRY_RUN = 'true';
    process.env.DRY_RUN = 'true';
    memoryExecutionControlStore.clear();
    approvalSnapshotStore.clear();
    clearInMemoryBrowserLeasesForTest();
    resumeFacebookWorker();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    if (prevSocgoEnv === undefined) delete process.env.SOCGO_ENV;
    else process.env.SOCGO_ENV = prevSocgoEnv;
    if (prevDryRun === undefined) delete process.env.SOCGO_DRY_RUN;
    else process.env.SOCGO_DRY_RUN = prevDryRun;
    if (prevEnvDryRun === undefined) delete process.env.DRY_RUN;
    else process.env.DRY_RUN = prevEnvDryRun;
    resumeFacebookWorker();
  });

  // ===========================================================================
  // F01 — COMPLETION AFTER LEASE EXPIRY (BEFORE SWEEP) MUST REJECT & MARK UNKNOWN
  // ===========================================================================

  it('F01 — completeExecutionSlot sau khi lease quá hạn (chưa chạy sweep) PHẢI từ chối (applied=false) và chuyển nguyên tử sang unknown_result + mở incident', async () => {
    const prevDbUrl = config.databaseUrl;
    (config as { databaseUrl: string }).databaseUrl = 'postgres://synthetic-f01';
    const pgDir = fs.mkdtempSync(path.join(os.tmpdir(), 'socgo-f01-'));
    const harness = await createPglitePoolHarness(pgDir);
    const poolSpy = vi.spyOn(pgClient, 'getPool').mockReturnValue(harness.pool as never);

    try {
      const t0 = Date.parse('2026-12-21T03:00:00.000Z');
      const slot = await acquireExecutionSlot({
        companyId: config.defaultCompanyId,
        action: 'email.campaign_send',
        channel: 'email',
        senderAccountId: 'acc-f01',
        targetId: 'f01@example.test',
        approvalDigest: 'dig_f01',
        businessRunKey: 'f01:expiry-before-sweep',
        workerId: 'worker-f01',
        leaseTtlMs: 5_000,
        quota: { nowMs: t0 },
      });
      expect(slot.acquired).toBe(true);
      if (!slot.acquired) return;

      // Worker tries to complete at t0 + 6000ms BEFORE any sweep ran!
      const comp = await completeExecutionSlot({
        companyId: config.defaultCompanyId,
        idempotencyKey: slot.record.idempotency_key,
        executionToken: slot.executionToken,
        executionGeneration: slot.record.execution_generation,
        status: 'succeeded',
        externalId: 'late-provider-msg-id',
        nowMs: t0 + 6_000,
      });
      expect(comp.applied).toBe(false);
      expect(comp.staleWorkerRejected).toBe(true);

      // Ledger MUST NOT be `succeeded` — must atomically transition to `unknown_result` + open incident!
      const rec = await getExecutionIdempotencyRecord(config.defaultCompanyId, slot.record.idempotency_key);
      expect(rec?.status).toBe('unknown_result');
      const incRes = await harness.pg.query<{ id: string; incident_status: string }>(
        `SELECT id, incident_status FROM public.execution_incidents WHERE idempotency_key=$1`,
        [slot.record.idempotency_key],
      );
      expect(incRes.rows.length).toBe(1);
      expect(incRes.rows[0].incident_status).toBe('open');
    } finally {
      poolSpy.mockRestore();
      await harness.pg.close();
      fs.rmSync(pgDir, { recursive: true, force: true });
      (config as { databaseUrl: string }).databaseUrl = prevDbUrl;
    }
  });

  // ===========================================================================
  // F02 — FINAL DISPATCH GUARD AFTER ASYNC REVERIFY & NO CAPTURED EMERGENCY OVERRIDE
  // ===========================================================================

  it('F02-1 & F02-2 — Sweep hoặc bật Emergency Stop diễn ra TRONG lúc reverifyBeforeSend bất đồng bộ PHẢI chặn ở final dispatch guard (0 adapter calls)', async () => {
    const prevDbUrl = config.databaseUrl;
    (config as { databaseUrl: string }).databaseUrl = 'postgres://synthetic-f02';
    const pgDir = fs.mkdtempSync(path.join(os.tmpdir(), 'socgo-f02-'));
    const harness = await createPglitePoolHarness(pgDir);
    const poolSpy = vi.spyOn(pgClient, 'getPool').mockReturnValue(harness.pool as never);

    try {
      let emergState: 'inactive' | 'active' = 'inactive';
      vi.spyOn(emergencyService, 'readEmergencyStopState').mockImplementation(async () => ({
        state: emergState,
      }));

      // Case A: Lease recovered/swept DURING async reverifyBeforeSend -> 0 adapter calls!
      let callsSweep = 0;
      const t0 = Date.parse('2026-12-21T04:00:00.000Z');
      await expect(
        runControlledExternalExecution({
          companyId: config.defaultCompanyId,
          action: 'email.campaign_send',
          channel: 'email',
          senderAccountId: 'acc-f02-sweep',
          targetId: 'sweep@example.test',
          approvalDigest: 'dig_f02_sweep',
          businessRunKey: 'f02:sweep-in-reverify',
          workerId: 'w-f02-a',
          leaseTtlMs: 2_000,
          quota: { nowMs: t0 },
          reverifyBeforeSend: async () => {
            // Recovery sweep runs while async reverify is awaiting DB!
            await recoverStaleExecutingSlots(config.defaultCompanyId, t0 + 10_000);
            return { ok: true };
          },
          fromCachedResult: () => ({ ok: true }),
          toSuccessMeta: () => ({ payload: { ok: true } }),
          execute: async () => {
            callsSweep += 1;
            return { ok: true };
          },
        }),
      ).rejects.toMatchObject({ code: 'EXECUTION_LEASE_INVALID_OR_EXPIRED' });
      expect(callsSweep).toBe(0);

      // Case B: Emergency Stop toggled ON during async reverifyBeforeSend -> 0 adapter calls!
      let callsEmerg = 0;
      await expect(
        runControlledExternalExecution({
          companyId: config.defaultCompanyId,
          action: 'email.campaign_send',
          channel: 'email',
          senderAccountId: 'acc-f02-emerg',
          targetId: 'emerg@example.test',
          approvalDigest: 'dig_f02_emerg',
          businessRunKey: 'f02:emerg-in-reverify',
          workerId: 'w-f02-b',
          reverifyBeforeSend: async () => {
            emergState = 'active';
            return { ok: true };
          },
          fromCachedResult: () => ({ ok: true }),
          toSuccessMeta: () => ({ payload: { ok: true } }),
          execute: async () => {
            callsEmerg += 1;
            return { ok: true };
          },
        }),
      ).rejects.toMatchObject({ code: 'EMERGENCY_STOP_ACTIVE' });
      expect(callsEmerg).toBe(0);
    } finally {
      poolSpy.mockRestore();
      await harness.pg.close();
      fs.rmSync(pgDir, { recursive: true, force: true });
      (config as { databaseUrl: string }).databaseUrl = prevDbUrl;
    }
  });

  it('F02-3 — FacebookPublisher KHÔNG được truyền snapshot emergencyRes.state cũ làm override vào runner (phải đọc live trước khi gọi Graph API -> 0 calls)', async () => {
    const prevDbUrl = config.databaseUrl;
    (config as { databaseUrl: string }).databaseUrl = 'postgres://synthetic-f02-fb';
    const pgDir = fs.mkdtempSync(path.join(os.tmpdir(), 'socgo-f02-fb-'));
    const harness = await createPglitePoolHarness(pgDir);
    const poolSpy = vi.spyOn(pgClient, 'getPool').mockReturnValue(harness.pool as never);

    try {
      const fbAcc = {
        id: '11112222-1111-4111-8111-00000000f023',
        company_id: config.defaultCompanyId,
        platform: 'facebook',
        account_type: 'page',
        name: 'SocGO Official',
        platform_account_id: '103234235617073',
        enabled: true,
        status: 'active',
        connection_status: 'CONNECTED',
        daily_post_limit: 5,
        graph_api_version: 'v27.0',
      } as unknown as SocialAccount;
      const fbPost = {
        id: '22223333-1111-4111-8111-00000000f023',
        platform: 'facebook',
        account_id: fbAcc.id,
        title: 'Test F02 FB',
        caption: 'Bài đăng SocGO kiểm thử live emergency stop.',
        hashtags: ['#SocGO'],
        media_urls: [],
        approval_id: '33334444-1111-4111-8111-00000000f023',
      } as unknown as SocialPost;
      const snap = buildFacebookPostExecutionSnapshot({ accountId: fbAcc.id, pageId: fbAcc.platform_account_id, post: fbPost });
      const appr: StoredApprovalRecord = {
        approval_id: fbPost.approval_id!,
        company_id: config.defaultCompanyId,
        kind: 'execution',
        version: 1,
        status: 'approved',
        snapshot: snap,
        digest: computeExecutionSnapshotDigest(snap),
        entity_type: 'social_post',
        entity_id: fbPost.id,
      };
      await harness.pg.query(
        `INSERT INTO public.approvals (id, company_id, title, status) VALUES ($1,$2,'Duyệt F02','approved')`,
        [appr.approval_id, config.defaultCompanyId],
      );
      await harness.pg.query(
        `INSERT INTO public.approval_execution_snapshots
           (approval_id, company_id, kind, entity_type, entity_id, version, status, snapshot_json, digest, approved_by_id, approved_by_name, approved_at)
         VALUES ($1,$2,'execution','social_post',$3,1,'approved',$4::jsonb,$5,'dir-1','Giám đốc',NOW())`,
        [appr.approval_id, config.defaultCompanyId, fbPost.id, JSON.stringify(snap), appr.digest],
      );

      vi.spyOn(socialRepo, 'getPost').mockResolvedValue(fbPost);
      vi.spyOn(socialRepo, 'getAccount').mockResolvedValue(fbAcc);

      // 1st call (initial policy check) -> inactive; subsequent live reads inside runner -> ACTIVE!
      let readCount = 0;
      vi.spyOn(emergencyService, 'readEmergencyStopState').mockImplementation(async () => {
        readCount += 1;
        return { state: readCount >= 2 ? 'active' : 'inactive' };
      });

      let graphCalls = 0;
      const mockFbClient = {
        publishText: vi.fn(async () => {
          graphCalls += 1;
          return { external_id: 'should_never', permalink_url: '', visibility_verified: true };
        }),
      } as unknown as FacebookGraphClient;

      await expect(
        publishToPage(fbAcc, fbPost, mockFbClient, {
          entryPoint: 'scheduler',
          subject: buildScheduledDelegationSubject({
            serviceId: 'facebook_scheduler',
            companyId: config.defaultCompanyId,
            tool: 'facebook',
            delegationRecordId: fbPost.id,
            allowedSenderAccountIds: [fbAcc.id],
            allowedTargetIds: [fbAcc.platform_account_id],
            active: true,
          }),
          approvalId: appr.approval_id,
          executionControl: { runMockAdapter: true, workerId: 'fb-f02-w' },
        }),
      ).rejects.toThrow(/Dừng khẩn cấp|EMERGENCY_STOP_ACTIVE/i);

      expect(readCount).toBeGreaterThanOrEqual(2);
      expect(graphCalls).toBe(0);
    } finally {
      poolSpy.mockRestore();
      await harness.pg.close();
      fs.rmSync(pgDir, { recursive: true, force: true });
      (config as { databaseUrl: string }).databaseUrl = prevDbUrl;
    }
  });

  // ===========================================================================
  // F03 — RETRY GRANT ON NONEXISTENT / DRIFTED KEY MUST NEVER OPEN INITIAL SLOT
  // ===========================================================================

  it('F03 — acquireExecutionSlot với retryGrantId nhưng key chưa có ledger (hoặc grant sai/lệch key) PHẢI bị từ chối, KHÔNG rơi vào nhánh INSERT mới', async () => {
    const prevDbUrl = config.databaseUrl;
    (config as { databaseUrl: string }).databaseUrl = 'postgres://synthetic-f03';
    const pgDir = fs.mkdtempSync(path.join(os.tmpdir(), 'socgo-f03-'));
    const harness = await createPglitePoolHarness(pgDir);
    const poolSpy = vi.spyOn(pgClient, 'getPool').mockReturnValue(harness.pool as never);

    try {
      const attempt = await acquireExecutionSlot({
        companyId: config.defaultCompanyId,
        action: 'facebook.publish_page',
        channel: 'facebook',
        senderAccountId: 'acc-f03',
        targetId: '103234235617073',
        approvalDigest: 'dig_new_drifted',
        businessRunKey: 'f03:never-existed-before',
        workerId: 'w-f03',
        retryGrantId: 'invalid_nonexistent_grant',
      });
      expect(attempt.acquired).toBe(false);
      if (!attempt.acquired) {
        expect(attempt.reason_code).toMatch(/RETRY_LEDGER_NOT_FOUND|RETRY_GRANT_INVALID/i);
      }

      // Confirm 0 rows were inserted into ledger!
      const rows = await harness.pg.query(`SELECT id FROM public.execution_idempotency_records`);
      expect(rows.rows.length).toBe(0);
    } finally {
      poolSpy.mockRestore();
      await harness.pg.close();
      fs.rmSync(pgDir, { recursive: true, force: true });
      (config as { databaseUrl: string }).databaseUrl = prevDbUrl;
    }
  });

  // ===========================================================================
  // F04 — B08.0 LEGACY KEY MIGRATION, SENDER+DIGEST DRIFT BLOCK & SAFE TARGET NORMALIZATION
  // ===========================================================================

  it('F04-1 — Migration 070 backfill + dual-lookup: bản ghi B08.0 (v2026.08.1) ở các trạng thái SUCCEEDED/UNKNOWN/EXECUTING/CANCELLED vẫn bị khớp & chặn trùng sau nâng cấp', async () => {
    const prevDbUrl = config.databaseUrl;
    (config as { databaseUrl: string }).databaseUrl = 'postgres://synthetic-f04-mig';
    const pgDir = fs.mkdtempSync(path.join(os.tmpdir(), 'socgo-f04-mig-'));
    const harness = await createPglitePoolHarness(pgDir, { stopBefore070: true });
    const poolSpy = vi.spyOn(pgClient, 'getPool').mockReturnValue(harness.pool as never);

    try {
      const states = [
        { keySuffix: 'suc', status: 'succeeded', cancelled: false, extId: 'legacy_msg_ok' },
        { keySuffix: 'unk', status: 'unknown_result', cancelled: false, extId: '' },
        { keySuffix: 'exe', status: 'executing', cancelled: false, extId: '' },
        { keySuffix: 'can', status: 'unknown_result', cancelled: true, extId: '' },
      ] as const;

      // Seed authentic B08.0 records (v2026.08.1 keys with empty logical_occurrence_key='') BEFORE running migration 070!
      for (const s of states) {
        const legacyKey = buildLegacyB080Key({
          companyId: config.defaultCompanyId,
          action: 'email.campaign_send',
          channel: 'email',
          senderAccountId: 'acc-legacy-1',
          targetId: `Khach_${s.keySuffix}@Example.TEST`,
          approvalId: null,
          approvalDigest: `dig_legacy_${s.keySuffix}`,
          businessRunKey: `email_camp:c_legacy:step:1:to:${s.keySuffix}`,
        });
        await harness.pg.query(
          `INSERT INTO public.execution_idempotency_records
             (company_id, idempotency_key, action, channel, sender_account_id, target_id,
              approval_digest, business_run_key, logical_occurrence_key, status, execution_token,
              worker_id, attempt_no, external_id, is_cancelled, reconciled_status, lease_expires_at)
           VALUES ($1,$2,'email.campaign_send','email','acc-legacy-1',$3,$4,$5,'',$6,'exec_legacy_tok','w-old',1,$7,$8,$9,NOW() + INTERVAL '10 minutes')`,
          [
            config.defaultCompanyId,
            legacyKey,
            `Khach_${s.keySuffix}@Example.TEST`,
            `dig_legacy_${s.keySuffix}`,
            `email_camp:c_legacy:step:1:to:${s.keySuffix}`,
            s.status,
            s.extId,
            s.cancelled,
            s.cancelled ? 'cancelled' : '',
          ],
        );
      }

      // Now run Migrations 070 & 071 (must exist and backfill cleanly!)
      expect(fs.existsSync(MIGRATION_070_PATH)).toBe(true);
      await harness.pg.exec(fs.readFileSync(MIGRATION_070_PATH, 'utf8'));
      await harness.pg.exec(fs.readFileSync(MIGRATION_071_PATH, 'utf8'));

      // Verify REAL-mode upgrade deduplication (G02 segregates simulated from real!)
      process.env.SOCGO_ENV = 'production';
      process.env.SOCGO_DRY_RUN = 'false';
      process.env.DRY_RUN = 'false';

      // Now attempt to acquire each of the 4 occurrences via B08.2/B08.3 API — EVERY SINGLE ONE must match legacy record & NEVER re-execute!
      for (const s of states) {
        const res = await acquireExecutionSlot({
          companyId: config.defaultCompanyId,
          action: 'email.campaign_send',
          channel: 'email',
          senderAccountId: 'acc-legacy-1',
          targetId: `Khach_${s.keySuffix}@Example.TEST`,
          approvalDigest: `dig_legacy_${s.keySuffix}`,
          businessRunKey: `email_camp:c_legacy:step:1:to:${s.keySuffix}`,
          workerId: 'w-new-b082',
        });
        expect(res.acquired).toBe(false);
        if (!res.acquired) {
          if (s.cancelled) expect(res.outcome).toBe('CANCELLED');
          else if (s.status === 'succeeded') expect(res.outcome).toBe('DUPLICATE_SUCCEEDED');
          else if (s.status === 'unknown_result') expect(res.outcome).toBe('RECONCILIATION_REQUIRED');
          else if (s.status === 'executing') expect(res.outcome).toBe('IN_FLIGHT_DUPLICATE');
        }
      }
    } finally {
      poolSpy.mockRestore();
      await harness.pg.close();
      fs.rmSync(pgDir, { recursive: true, force: true });
      (config as { databaseUrl: string }).databaseUrl = prevDbUrl;
    }
  });

  it('F04-2 — Đổi senderAccountId kèm đổi approvalDigest thực từ buildExecutionSnapshot KHÔNG thể mở khóa UNKNOWN/SUCCEEDED; URL query & Zalo namespace không bị gộp nhầm', async () => {
    const prevDbUrl = config.databaseUrl;
    (config as { databaseUrl: string }).databaseUrl = 'postgres://synthetic-f04-swap';
    const pgDir = fs.mkdtempSync(path.join(os.tmpdir(), 'socgo-f04-swap-'));
    const harness = await createPglitePoolHarness(pgDir);
    const poolSpy = vi.spyOn(pgClient, 'getPool').mockReturnValue(harness.pool as never);
    vi.spyOn(emergencyService, 'readEmergencyStopState').mockResolvedValue({ state: 'inactive' });

    try {
      // 1) Target normalization must preserve identity-bearing URL params & Zalo namespaces!
      expect(normalizeTargetIdForKey('youtube', 'https://www.youtube.com/watch?v=AAA111&utm_source=fb')).not.toBe(
        normalizeTargetIdForKey('youtube', 'https://www.youtube.com/watch?v=BBB222&utm_source=fb'),
      );
      expect(normalizeTargetIdForKey('facebook', 'https://www.facebook.com/profile.php?id=10001')).not.toBe(
        normalizeTargetIdForKey('facebook', 'https://www.facebook.com/profile.php?id=10002'),
      );
      expect(normalizeTargetIdForKey('zalo', 'group_987654')).not.toBe(
        normalizeTargetIdForKey('zalo', 'friend_987654'),
      );

      // 2) Real snapshot digest changes when senderAccountId changes (via buildExecutionSnapshot)
      const snapA = buildExecutionSnapshot({
        action: 'email.campaign_send',
        channel: 'email',
        entityType: 'email_campaign',
        entityId: 'camp-swap-1',
        senderAccountId: 'email-acc-A',
        targetIds: ['khach@example.test'],
        emailSubject: 'Ưu đãi tháng 12',
        emailText: 'Nội dung gửi khách hàng.',
        emailHtml: '<p>Nội dung gửi khách hàng.</p>',
      });
      const snapB = buildExecutionSnapshot({
        action: 'email.campaign_send',
        channel: 'email',
        entityType: 'email_campaign',
        entityId: 'camp-swap-1',
        senderAccountId: 'email-acc-B', // Swapped sender!
        targetIds: ['khach@example.test'],
        emailSubject: 'Ưu đãi tháng 12',
        emailText: 'Nội dung gửi khách hàng.',
        emailHtml: '<p>Nội dung gửi khách hàng.</p>',
      });
      const digestA = computeExecutionSnapshotDigest(snapA);
      const digestB = computeExecutionSnapshotDigest(snapB);
      expect(digestA).not.toBe(digestB); // Proves real digest drifted!

      // Attempt 1 with Account A + approval A -> UNKNOWN
      let calls = 0;
      await expect(
        runControlledExternalExecution({
          companyId: config.defaultCompanyId,
          action: 'email.campaign_send',
          channel: 'email',
          senderAccountId: 'email-acc-A',
          targetId: 'khach@example.test',
          approvalId: 'aaaa0001-1111-4111-8111-00000000f042',
          approvalDigest: digestA,
          businessRunKey: 'email_camp:camp-swap-1:step:1:to:khach@example.test',
          workerId: 'w-a',
          fromCachedResult: () => ({ ok: true }),
          toSuccessMeta: () => ({ payload: { ok: true } }),
          execute: async () => {
            calls += 1;
            throw new Error('ETIMEDOUT after DATA');
          },
        }),
      ).rejects.toThrow(/ETIMEDOUT/);
      expect(calls).toBe(1);

      // Attempt 2: Swap sender to Account B + NEW approval B + NEW digestB on SAME logical occurrence -> MUST BE BLOCKED!
      await expect(
        runControlledExternalExecution({
          companyId: config.defaultCompanyId,
          action: 'email.campaign_send',
          channel: 'email',
          senderAccountId: 'email-acc-B',
          targetId: 'khach@example.test',
          approvalId: 'bbbb0002-1111-4111-8111-00000000f042',
          approvalDigest: digestB,
          businessRunKey: 'email_camp:camp-swap-1:step:1:to:khach@example.test',
          workerId: 'w-b',
          fromCachedResult: () => ({ ok: true }),
          toSuccessMeta: () => ({ payload: { ok: true } }),
          execute: async () => {
            calls += 1;
            return { ok: true };
          },
        }),
      ).rejects.toMatchObject({ code: 'RECONCILIATION_REQUIRED' });
      expect(calls).toBe(1);

      // Legitimate new occurrence (step 2) runs cleanly!
      const step2Out = await runControlledExternalExecution({
        companyId: config.defaultCompanyId,
        action: 'email.campaign_send',
        channel: 'email',
        senderAccountId: 'email-acc-B',
        targetId: 'khach@example.test',
        approvalId: 'bbbb0002-1111-4111-8111-00000000f042',
        approvalDigest: digestB,
        businessRunKey: 'email_camp:camp-swap-1:step:2:to:khach@example.test',
        workerId: 'w-b',
        fromCachedResult: () => ({ ok: true }),
        toSuccessMeta: () => ({ payload: { ok: true } }),
        execute: async () => {
          calls += 1;
          return { ok: true };
        },
      });
      expect(step2Out.ok).toBe(true);
      expect(calls).toBe(2);
    } finally {
      poolSpy.mockRestore();
      await harness.pg.close();
      fs.rmSync(pgDir, { recursive: true, force: true });
      (config as { databaseUrl: string }).databaseUrl = prevDbUrl;
    }
  });

  // ===========================================================================
  // F05 — FAIL-CLOSED PAUSE DB READ & REAL POST-ACQUIRE MUTATION RECHECK ACROSS CHANNELS
  // ===========================================================================

  it('F05 — Lỗi DB đọc trạng thái pause PHẢI fail-closed (0 calls); sửa nội dung bài viết / thu hồi approval thật SAU khi acquire ở Facebook & YouTube PHẢI chặn (0 calls)', async () => {
    const prevDbUrl = config.databaseUrl;
    const prevUploads = config.uploadsDir;
    (config as { databaseUrl: string }).databaseUrl = 'postgres://synthetic-f05';
    const pgDir = fs.mkdtempSync(path.join(os.tmpdir(), 'socgo-f05-'));
    (config as { uploadsDir: string }).uploadsDir = pgDir;
    const tmpVid = path.join(pgDir, 'f05.mp4');
    fs.writeFileSync(tmpVid, Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32]));

    const harness = await createPglitePoolHarness(pgDir);
    const poolSpy = vi.spyOn(pgClient, 'getPool').mockReturnValue(harness.pool as never);
    vi.spyOn(emergencyService, 'readEmergencyStopState').mockResolvedValue({ state: 'inactive' });

    try {
      // 1) Email: DB error reading email_global_paused -> FAIL CLOSED (0 SMTP calls!)
      vi.spyOn(emailRepo, 'getEmailSettings').mockRejectedValueOnce(new Error('PG_CONN_LOST'));
      let smtpCalls = 0;
      await expect(
        sendAccountEmail({
          account: {
            id: 'acc-e-f05',
            company_id: config.defaultCompanyId,
            email: 'sales@socgo.test',
            status: 'active',
            daily_limit: 10,
          } as unknown as EmailAccount,
          to: 'khach@example.test',
          subject: 'Chào',
          html: '<p>Chào</p>',
          policyContext: {
            entryPoint: 'manual_api',
            action: 'email.manual_send',
            subject: buildDirectorSubject({
              id: 'dir-1',
              email: 'd@socgo.vn',
              role: 'director',
              name: 'GĐ',
              companyId: config.defaultCompanyId,
            }),
            executionControl: {
              transportOverride: async () => {
                smtpCalls += 1;
                return { messageId: 'never' };
              },
            },
          },
        }),
      ).rejects.toThrow(/PAUSE_STATE_UNVERIFIED|PG_CONN_LOST|không xác minh/i);
      expect(smtpCalls).toBe(0);

      // 2) Zalo: DB error reading zalo_global_paused -> FAIL CLOSED (0 SDK calls!)
      vi.spyOn(zaloRepo, 'getGlobalPaused').mockRejectedValueOnce(new Error('PG_ZALO_DOWN'));
      let zaloCalls = 0;
      await expect(
        zaloPersonalService.sendMessage('z-f05', 'u-f05', {
          content: 'Xin chào anh chị',
          policyContext: {
            entryPoint: 'manual_api',
            subject: buildDirectorSubject({
              id: 'dir-1',
              email: 'd@socgo.vn',
              role: 'director',
              name: 'GĐ',
              companyId: config.defaultCompanyId,
            }),
            verifiedAccountOverride: { id: 'z-f05', company_id: config.defaultCompanyId, status: 'active' },
            executionControl: {
              adapterOverride: async () => {
                zaloCalls += 1;
                return { msgId: 'never' };
              },
            },
          },
        }),
      ).rejects.toThrow(/PAUSE_STATE_UNVERIFIED|PG_ZALO_DOWN|không xác minh/i);
      expect(zaloCalls).toBe(0);

      // 3) Facebook: Real post mutated in DB AFTER acquire -> live reverifyBeforeSend catches caption drift (0 Graph calls!)
      const fbAcc = {
        id: '11112222-1111-4111-8111-00000000f051',
        company_id: config.defaultCompanyId,
        platform: 'facebook',
        account_type: 'page',
        name: 'SocGO Official',
        platform_account_id: '103234235617073',
        enabled: true,
        status: 'active',
        connection_status: 'CONNECTED',
        daily_post_limit: 5,
      } as unknown as SocialAccount;
      const fbPostOriginal = {
        id: '22223333-1111-4111-8111-00000000f051',
        platform: 'facebook',
        account_id: fbAcc.id,
        title: 'Bản đã duyệt',
        caption: 'Nội dung bản gốc đã được Giám đốc phê duyệt.',
        hashtags: ['#SocGO'],
        media_urls: [],
        approval_id: '33334444-1111-4111-8111-00000000f051',
      } as unknown as SocialPost;
      const fbPostMutated = { ...fbPostOriginal, caption: 'Nội dung BỊ SỬA TRỘM sau khi acquire slot!' };
      const fbSnap = buildFacebookPostExecutionSnapshot({ accountId: fbAcc.id, pageId: fbAcc.platform_account_id, post: fbPostOriginal });
      const fbDigest = computeExecutionSnapshotDigest(fbSnap);
      await harness.pg.query(
        `INSERT INTO public.approvals (id, company_id, title, status) VALUES ($1,$2,'Duyệt F05 FB','approved')`,
        [fbPostOriginal.approval_id, config.defaultCompanyId],
      );
      await harness.pg.query(
        `INSERT INTO public.approval_execution_snapshots
           (approval_id, company_id, kind, entity_type, entity_id, version, status, snapshot_json, digest, approved_by_id, approved_by_name, approved_at)
         VALUES ($1,$2,'execution','social_post',$3,1,'approved',$4::jsonb,$5,'dir-1','GĐ',NOW())`,
        [fbPostOriginal.approval_id, config.defaultCompanyId, fbPostOriginal.id, JSON.stringify(fbSnap), fbDigest],
      );
      vi.spyOn(socialRepo, 'getAccount').mockResolvedValue(fbAcc);
      vi.spyOn(socialRepo, 'getPost').mockResolvedValue(fbPostMutated);

      let fbCalls = 0;
      await expect(
        publishToPage(
          fbAcc,
          fbPostOriginal,
          {
            publishText: vi.fn(async () => {
              fbCalls += 1;
              return { external_id: 'never', permalink_url: '', visibility_verified: true };
            }),
          } as unknown as FacebookGraphClient,
          {
            entryPoint: 'scheduler',
            subject: buildScheduledDelegationSubject({
              serviceId: 'facebook_scheduler',
              companyId: config.defaultCompanyId,
              tool: 'facebook',
              delegationRecordId: fbPostOriginal.id,
              allowedSenderAccountIds: [fbAcc.id],
              allowedTargetIds: [fbAcc.platform_account_id],
              active: true,
            }),
            approvalId: fbPostOriginal.approval_id,
            executionControl: { runMockAdapter: true, workerId: 'fb-f05' },
          },
        ),
      ).rejects.toThrow(/APPROVAL_VERSION_MISMATCH|đã bị thay đổi/i);
      expect(fbCalls).toBe(0);

      // 4) YouTube: Account disabled in DB AFTER acquire -> live reverifyBeforeSend catches it (0 upload calls!)
      const ytAcc = {
        id: '11112222-1111-4111-8111-00000000f052',
        company_id: config.defaultCompanyId,
        platform: 'youtube',
        account_type: 'channel',
        name: 'SocGO YT',
        platform_account_id: 'UC_f05',
        enabled: true,
        status: 'active',
        daily_post_limit: 5,
      } as unknown as SocialAccount;
      const ytPost = {
        id: '22223333-1111-4111-8111-00000000f052',
        platform: 'youtube',
        account_id: ytAcc.id,
        title: 'Video F05',
        caption: 'Mô tả video đã duyệt',
        hashtags: ['#SocGO'],
        media_urls: [tmpVid],
        approval_id: '33334444-1111-4111-8111-00000000f052',
      } as unknown as SocialPost;
      const ytSnap = buildVideoPostExecutionSnapshot({ platform: 'youtube', accountId: ytAcc.id, channelId: ytAcc.platform_account_id, post: ytPost });
      await harness.pg.query(
        `INSERT INTO public.approvals (id, company_id, title, status) VALUES ($1,$2,'Duyệt F05 YT','approved')`,
        [ytPost.approval_id, config.defaultCompanyId],
      );
      await harness.pg.query(
        `INSERT INTO public.approval_execution_snapshots
           (approval_id, company_id, kind, entity_type, entity_id, version, status, snapshot_json, digest, approved_by_id, approved_by_name, approved_at)
         VALUES ($1,$2,'execution','social_post',$3,1,'approved',$4::jsonb,$5,'dir-1','GĐ',NOW())`,
        [ytPost.approval_id, config.defaultCompanyId, ytPost.id, JSON.stringify(ytSnap), computeExecutionSnapshotDigest(ytSnap)],
      );
      // Account gets disabled live right before upload!
      vi.spyOn(socialRepo, 'getAccount').mockResolvedValue({ ...ytAcc, enabled: false });
      vi.spyOn(socialRepo, 'getPost').mockResolvedValue(ytPost);

      let ytCalls = 0;
      await expect(
        publishYouTube(ytAcc, ytPost, {
          subject: buildScheduledDelegationSubject({
            serviceId: 'youtube_scheduler',
            companyId: config.defaultCompanyId,
            tool: 'youtube',
            delegationRecordId: ytPost.id,
            allowedSenderAccountIds: [ytAcc.id],
            allowedTargetIds: [ytAcc.platform_account_id],
            active: true,
          }),
          approvalId: ytPost.approval_id,
          executionControl: {
            workerId: 'yt-f05',
            uploadOverride: async () => {
              ytCalls += 1;
              return { done: true, external_id: 'never', url: '', note: '' };
            },
          },
        }),
      ).rejects.toThrow(/ACCOUNT_PAUSED|CHANNEL_PAUSED|tạm dừng|bị tắt/i);
      expect(ytCalls).toBe(0);
    } finally {
      poolSpy.mockRestore();
      (config as { uploadsDir: string }).uploadsDir = prevUploads;
      await harness.pg.close();
      fs.rmSync(pgDir, { recursive: true, force: true });
      (config as { databaseUrl: string }).databaseUrl = prevDbUrl;
    }
  });

  // ===========================================================================
  // F06 — BROWSER SINGLE-TX ATOMIC AUTHORIZE/FINISH, STALE LEDGER BLOCKS DONE, NO RAW TOKEN
  // ===========================================================================

  it('F06 — Browser: không lưu raw execution_token trong social_browser_jobs; ledger đã bị sweep/stale PHẢI chặn finishBrowserJob (không mark job=done, không refresh post)', async () => {
    const prevDbUrl = config.databaseUrl;
    const prevUploads = config.uploadsDir;
    (config as { databaseUrl: string }).databaseUrl = 'postgres://synthetic-f06';
    const pgDir = fs.mkdtempSync(path.join(os.tmpdir(), 'socgo-f06-'));
    (config as { uploadsDir: string }).uploadsDir = pgDir;
    fs.writeFileSync(
      path.join(pgDir, 'proof_f06.png'),
      Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'),
    );

    const harness = await createPglitePoolHarness(pgDir);
    const poolSpy = vi.spyOn(pgClient, 'getPool').mockReturnValue(harness.pool as never);
    vi.spyOn(emergencyService, 'readEmergencyStopState').mockResolvedValue({ state: 'inactive' });

    const postId = 'ab111111-1111-4111-8111-00000000f061';
    const accId = 'ab222222-2222-4222-8222-00000000f061';
    const jobId = 'ab333333-3333-4333-8333-00000000f061';
    const apprId = 'ab444444-4444-4444-8444-00000000f061';
    const targetUrl = 'https://www.facebook.com/groups/socgof06';

    const post = {
      id: postId,
      company_id: config.defaultCompanyId,
      code: 'MXH-F06',
      platform: 'facebook',
      account_id: accId,
      title: 'Bài F06',
      caption: 'SocGO kiểm thử nguyên tử Browser & Ledger.',
      hashtags: ['#SocGO'],
      media_urls: [],
      status: 'scheduled',
      approval_id: apprId,
    } as unknown as SocialPost;
    const acc = {
      id: accId,
      company_id: config.defaultCompanyId,
      platform: 'facebook',
      account_type: 'profile',
      name: 'Nick FB F06',
      enabled: true,
      status: 'active',
      daily_post_limit: 5,
      posted_today: 0,
      last_posted_date: '',
    } as unknown as SocialAccount;

    const snap = buildBrowserJobExecutionSnapshot({ accountId: accId, targetUrl, post });
    const digest = computeExecutionSnapshotDigest(snap);

    vi.spyOn(socialRepo, 'getPost').mockResolvedValue(post);
    vi.spyOn(socialRepo, 'getAccount').mockResolvedValue(acc);
    vi.spyOn(socialRepo, 'listAccounts').mockResolvedValue([acc]);
    vi.spyOn(socialRepo, 'listPosts').mockResolvedValue([post]);
    vi.spyOn(socialRepo, 'listTargets').mockResolvedValue([]);
    const updPostSpy = vi.spyOn(socialRepo, 'updatePost').mockResolvedValue(post);

    try {
      await harness.pg.query(`INSERT INTO public.approvals (id, company_id, title, status) VALUES ($1,$2,'Duyệt F06','approved')`, [apprId, config.defaultCompanyId]);
      await harness.pg.query(
        `INSERT INTO public.approval_execution_snapshots
           (approval_id, company_id, kind, entity_type, entity_id, version, status, snapshot_json, digest, approved_by_id, approved_by_name, approved_at)
         VALUES ($1,$2,'execution','social_post',$3,1,'approved',$4::jsonb,$5,'dir-1','GĐ',NOW())`,
        [apprId, config.defaultCompanyId, postId, JSON.stringify(snap), digest],
      );
      await harness.pg.query(
        `INSERT INTO public.social_browser_jobs (id, company_id, post_id, account_id, target_name, target_url, status, approval_id)
         VALUES ($1,$2,$3,$4,'Nhóm F06',$5,'queued',$6)`,
        [jobId, config.defaultCompanyId, postId, accId, targetUrl, apprId],
      );

      vi.useFakeTimers({ shouldAdvanceTime: true });
      vi.setSystemTime(new Date('2026-12-21T05:00:00Z'));

      const workerScope = {
        serviceScope: 'pc_worker' as const,
        companyId: config.defaultCompanyId,
        env: 'production' as const,
        allowedTools: ['browser'],
      };

      const claimed = await claimBrowserJob('pc-f06', workerScope, { envPolicyOverride: TEST_REAL_ENV_POLICY });
      expect(claimed.job?.id).toBe(jobId);
      const claimToken = claimed.claim_token!;

      const authRes = await authorizeBrowserJob(jobId, workerScope, {
        claimToken,
        payloadDigest: digest,
        envPolicyOverride: TEST_REAL_ENV_POLICY,
      });
      expect(authRes.allowed).toBe(true);

      // 1) Verify social_browser_jobs does NOT store raw `exec_...` execution_token!
      const jobRow = await harness.pg.query<{ execution_token: string; execution_token_hash?: string; idempotency_key: string }>(
        `SELECT * FROM public.social_browser_jobs WHERE id=$1`,
        [jobId],
      );
      expect(jobRow.rows[0].execution_token || '').not.toMatch(/^exec_/);

      // 2) Simulate ledger swept to `unknown_result` while Worker was still running (via real sweeper)!
      await harness.pg.query(
        `UPDATE public.execution_idempotency_records
            SET lease_expires_at = clock_timestamp() - INTERVAL '2 minutes'
          WHERE idempotency_key=$1`,
        [jobRow.rows[0].idempotency_key],
      );
      await recoverStaleExecutingSlots(config.defaultCompanyId);

      updPostSpy.mockClear();

      // 3) Stale Worker posts ok=true -> MUST be REJECTED (accepted=false, 409), job MUST NOT become 'done', post MUST NOT be updated!
      const fin = await finishBrowserJob(
        jobId,
        { ok: true, url: `${targetUrl}/posts/999999`, screenshot_url: '/uploads/proof_f06.png' },
        { workerScope, claimToken, payloadDigest: digest },
      );
      expect(fin.accepted).toBe(false);
      expect(fin.http_status).toBe(409);

      const jobAfter = await harness.pg.query<{ status: string }>(`SELECT status FROM public.social_browser_jobs WHERE id=$1`, [jobId]);
      expect(jobAfter.rows[0].status).not.toBe('done');
      expect(updPostSpy).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
      poolSpy.mockRestore();
      (config as { uploadsDir: string }).uploadsDir = prevUploads;
      await harness.pg.close();
      fs.rmSync(pgDir, { recursive: true, force: true });
      (config as { databaseUrl: string }).databaseUrl = prevDbUrl;
    }
  });

  it('F06-2 — Browser: lỗi pre-authorize KHÔNG được đè trạng thái AUTHORIZED; lỗi DB khi persist AUTHORIZED rollback cả ledger và hạn mức (0 orphan)', async () => {
    const prevDbUrl = config.databaseUrl;
    (config as { databaseUrl: string }).databaseUrl = 'postgres://synthetic-f06-2';
    const pgDir = fs.mkdtempSync(path.join(os.tmpdir(), 'socgo-f06-2-'));
    const harness = await createPglitePoolHarness(pgDir);
    const poolSpy = vi.spyOn(pgClient, 'getPool').mockReturnValue(harness.pool as never);
    vi.spyOn(emergencyService, 'readEmergencyStopState').mockResolvedValue({ state: 'inactive' });

    const postId = 'ab111111-1111-4111-8111-00000000f062';
    const accId = 'ab222222-2222-4222-8222-00000000f062';
    const jobId = 'ab333333-3333-4333-8333-00000000f062';
    const apprId = 'ab444444-4444-4444-8444-00000000f062';
    const targetUrl = 'https://www.facebook.com/groups/socgof062';

    const post = {
      id: postId,
      company_id: config.defaultCompanyId,
      code: 'MXH-F062',
      platform: 'facebook',
      account_id: accId,
      title: 'Bài F06-2',
      caption: 'Kiểm thử rollback nguyên tử & pre-authorize race.',
      hashtags: ['#SocGO'],
      media_urls: [],
      status: 'scheduled',
      approval_id: apprId,
    } as unknown as SocialPost;
    const acc = {
      id: accId,
      company_id: config.defaultCompanyId,
      platform: 'facebook',
      account_type: 'profile',
      name: 'Nick FB F06-2',
      enabled: true,
      status: 'active',
      daily_post_limit: 2,
      posted_today: 0,
      last_posted_date: '',
    } as unknown as SocialAccount;

    const snap = buildBrowserJobExecutionSnapshot({ accountId: accId, targetUrl, post });
    const digest = computeExecutionSnapshotDigest(snap);

    vi.spyOn(socialRepo, 'getPost').mockResolvedValue(post);
    vi.spyOn(socialRepo, 'getAccount').mockResolvedValue(acc);
    vi.spyOn(socialRepo, 'listAccounts').mockResolvedValue([acc]);
    vi.spyOn(socialRepo, 'listPosts').mockResolvedValue([post]);
    vi.spyOn(socialRepo, 'listTargets').mockResolvedValue([]);
    vi.spyOn(socialRepo, 'updatePost').mockResolvedValue(post);

    try {
      await harness.pg.query(`INSERT INTO public.approvals (id, company_id, title, status) VALUES ($1,$2,'Duyệt F06-2','approved')`, [apprId, config.defaultCompanyId]);
      await harness.pg.query(
        `INSERT INTO public.approval_execution_snapshots
           (approval_id, company_id, kind, entity_type, entity_id, version, status, snapshot_json, digest, approved_by_id, approved_by_name, approved_at)
         VALUES ($1,$2,'execution','social_post',$3,1,'approved',$4::jsonb,$5,'dir-1','GĐ',NOW())`,
        [apprId, config.defaultCompanyId, postId, JSON.stringify(snap), digest],
      );
      await harness.pg.query(
        `INSERT INTO public.social_browser_jobs (id, company_id, post_id, account_id, target_name, target_url, status, approval_id)
         VALUES ($1,$2,$3,$4,'Nhóm F06-2',$5,'queued',$6)`,
        [jobId, config.defaultCompanyId, postId, accId, targetUrl, apprId],
      );

      vi.useFakeTimers({ shouldAdvanceTime: true });
      vi.setSystemTime(new Date('2026-12-21T05:00:00Z'));

      const workerScope = {
        serviceScope: 'pc_worker' as const,
        companyId: config.defaultCompanyId,
        env: 'production' as const,
        allowedTools: ['browser'],
      };

      const claimed = await claimBrowserJob('pc-f06-2', workerScope, { envPolicyOverride: TEST_REAL_ENV_POLICY });
      expect(claimed.job?.id).toBe(jobId);
      const claimToken = claimed.claim_token!;

      // Inject simulated DB failure right on the `UPDATE social_browser_jobs ... lease_state='AUTHORIZED'` step!
      const origConnect = harness.pool.connect;
      const wrappedPool = {
        ...harness.pool,
        connect: async () => {
          const client = await origConnect();
          const origQuery = client.query.bind(client);
          return {
            ...client,
            query: async (sql: string, params?: unknown[]) => {
              if (/UPDATE social_browser_jobs[\s\S]*lease_state='AUTHORIZED'/i.test(sql)) {
                throw new Error('SIMULATED_PG_WRITE_CRASH_BETWEEN_LEDGER_AND_JOB');
              }
              return origQuery(sql, params);
            },
          };
        },
      };
      poolSpy.mockReturnValueOnce(wrappedPool as never).mockReturnValueOnce(wrappedPool as never).mockReturnValueOnce(wrappedPool as never);
      // Note: authorizeBrowserJob calls getPool() multiple times; wrap pool across the authorize call then restore!
      poolSpy.mockReturnValue(wrappedPool as never);
      const failedAuth = await authorizeBrowserJob(jobId, workerScope, {
        claimToken,
        payloadDigest: digest,
        envPolicyOverride: TEST_REAL_ENV_POLICY,
      });
      poolSpy.mockReturnValue(harness.pool as never);

      expect(failedAuth.allowed).toBe(false);
      expect(failedAuth.reason_code).toBe('POLICY_LOOKUP_ERROR');

      // CRITICAL F06: Because ledger+quota+job ran in ONE PG TX, rollback leaves 0 orphan ledger & 0 leaked quota!
      const orphanLedgers = await harness.pg.query(`SELECT id FROM public.execution_idempotency_records`);
      expect(orphanLedgers.rows.length).toBe(0);
      const qSnap = await getQuotaCounterSnapshot({
        companyId: config.defaultCompanyId,
        scopeType: 'account',
        scopeKey: `browser:${accId}`,
      });
      expect(qSnap.used_count).toBe(0);

      // Now verify pre-authorize need_login/fail CANNOT overwrite an AUTHORIZED job!
      await harness.pg.query(
        `UPDATE public.social_browser_jobs SET status='queued', lease_state='', lease_denied_reason='' WHERE id=$1`,
        [jobId],
      );
      const claimed2 = await claimBrowserJob('pc-f06-2', workerScope, { envPolicyOverride: TEST_REAL_ENV_POLICY });
      const claimToken2 = claimed2.claim_token!;
      const okAuth = await authorizeBrowserJob(jobId, workerScope, {
        claimToken: claimToken2,
        payloadDigest: digest,
        envPolicyOverride: TEST_REAL_ENV_POLICY,
      });
      expect(okAuth.allowed).toBe(true);

      // Reporting ok=false after AUTHORIZED MUST route to pending_review (unknown_result), NEVER status='failed' or 'queued'!
      const afterAuthFail = await finishBrowserJob(
        jobId,
        { ok: false, need_login: true, error: 'Chrome bị ngắt sau khi đã bấm Đăng' },
        { workerScope, claimToken: claimToken2, payloadDigest: digest },
      );
      expect(afterAuthFail.accepted).toBe(true);
      expect(afterAuthFail.needs_reconciliation).toBe(true);
      const jAfter = await harness.pg.query<{ status: string }>(`SELECT status FROM public.social_browser_jobs WHERE id=$1`, [jobId]);
      expect(jAfter.rows[0].status).toBe('pending_review');
    } finally {
      vi.useRealTimers();
      poolSpy.mockRestore();
      await harness.pg.close();
      fs.rmSync(pgDir, { recursive: true, force: true });
      (config as { databaseUrl: string }).databaseUrl = prevDbUrl;
    }
  });

  // ===========================================================================
  // F07 — SIMULATION SEGREGATION & REAL-SHAPED SERVER-SIDE RETRY ACROSS CHANNELS
  // ===========================================================================

  it('F07 — Sandbox simulation KHÔNG được tiêu thụ grant thật hoặc đóng incident thật; retry thực tế với mock transport kiểm tra đúng 1 call & consume grant', async () => {
    const prevDbUrl = config.databaseUrl;
    const prevJwt = config.jwtSecret;
    (config as { databaseUrl: string }).databaseUrl = 'postgres://synthetic-f07';
    (config as { jwtSecret: string }).jwtSecret = prevJwt || 'synthetic-f07-jwt';
    const pgDir = fs.mkdtempSync(path.join(os.tmpdir(), 'socgo-f07-'));
    const harness = await createPglitePoolHarness(pgDir);
    const poolSpy = vi.spyOn(pgClient, 'getPool').mockReturnValue(harness.pool as never);
    vi.spyOn(emergencyService, 'readEmergencyStopState').mockResolvedValue({ state: 'inactive' });

    const fbAcc = {
      id: '11112222-1111-4111-8111-00000000f071',
      company_id: config.defaultCompanyId,
      platform: 'facebook',
      account_type: 'page',
      name: 'SocGO Official',
      platform_account_id: '103234235617073',
      enabled: true,
      status: 'active',
      connection_status: 'CONNECTED',
      daily_post_limit: 5,
      graph_api_version: 'v27.0',
    } as unknown as SocialAccount;
    const fbPost = {
      id: '22223333-1111-4111-8111-00000000f071',
      platform: 'facebook',
      account_id: fbAcc.id,
      title: 'Bài F07',
      caption: 'Kiểm thử tách biệt simulation và retry thật.',
      hashtags: ['#SocGO'],
      media_urls: [],
      approval_id: '33334444-1111-4111-8111-00000000f071',
    } as unknown as SocialPost;

    try {
      const snap = buildFacebookPostExecutionSnapshot({ accountId: fbAcc.id, pageId: fbAcc.platform_account_id, post: fbPost });
      const digest = computeExecutionSnapshotDigest(snap);
      await harness.pg.query(`INSERT INTO public.approvals (id, company_id, title, status) VALUES ($1,$2,'Duyệt F07','approved')`, [fbPost.approval_id, config.defaultCompanyId]);
      await harness.pg.query(
        `INSERT INTO public.approval_execution_snapshots
           (approval_id, company_id, kind, entity_type, entity_id, version, status, snapshot_json, digest, approved_by_id, approved_by_name, approved_at)
         VALUES ($1,$2,'execution','social_post',$3,1,'approved',$4::jsonb,$5,'dir-1','GĐ',NOW())`,
        [fbPost.approval_id, config.defaultCompanyId, fbPost.id, JSON.stringify(snap), digest],
      );
      vi.spyOn(socialRepo, 'getPost').mockResolvedValue(fbPost);
      vi.spyOn(socialRepo, 'getAccount').mockResolvedValue(fbAcc);

      // Step 1: Create a REAL-mode UNKNOWN execution & incident
      process.env.SOCGO_ENV = 'production';
      process.env.SOCGO_DRY_RUN = 'false';
      process.env.DRY_RUN = 'false';

      const slot = await acquireExecutionSlot({
        companyId: config.defaultCompanyId,
        action: 'facebook.publish_page',
        channel: 'facebook',
        senderAccountId: fbAcc.id,
        targetId: fbAcc.platform_account_id,
        approvalId: fbPost.approval_id,
        approvalDigest: digest,
        entityType: 'social_post',
        entityId: fbPost.id,
        businessRunKey: `social_post:facebook:${fbPost.id}`,
        workerId: 'fb-w1',
      });
      expect(slot.acquired).toBe(true);
      if (!slot.acquired) return;
      const comp = await completeExecutionSlot({
        companyId: config.defaultCompanyId,
        idempotencyKey: slot.record.idempotency_key,
        executionToken: slot.executionToken,
        status: 'unknown_result',
        errorCode: 'NETWORK_TIMEOUT',
        errorMessage: 'Mất kết nối Meta Graph',
      });
      const incId = comp.incidentId!;

      const actor = { id: 'dir-f07', name: 'Giám đốc SocGO', role: 'director', companyId: config.defaultCompanyId };
      await reconcileIncident({
        companyId: config.defaultCompanyId,
        incidentId: incId,
        actor,
        decision: 'confirmed_not_sent',
        note: 'Kiểm tra Fanpage chưa có bài.',
        evidence: {
          evidence_type: 'provider_dashboard_check',
          provider_check_ref: `fb-page-${fbAcc.platform_account_id}-post-${fbPost.id}-absent`,
          checked_at: new Date(Date.now() + 2000).toISOString(),
          provider_status: 'not_found',
        },
      });
      const authOut = await authorizeIncidentRetry({
        companyId: config.defaultCompanyId,
        incidentId: incId,
        actor,
        note: 'Cấp phép chạy lại 1 lần.',
      });

      // Step 2: Switch to SANDBOX / DRY_RUN -> attempting executeAuthorizedIncidentRetry MUST BE BLOCKED!
      // Simulation MUST NOT consume the real retry grant or mark real incident resolved!
      process.env.SOCGO_ENV = 'sandbox';
      process.env.SOCGO_DRY_RUN = 'true';
      process.env.DRY_RUN = 'true';

      await expect(
        executeAuthorizedIncidentRetry({
          companyId: config.defaultCompanyId,
          incidentId: incId,
          actor,
          note: 'Thử chạy trong sandbox',
        }),
      ).rejects.toMatchObject({ code: 'SIMULATION_CANNOT_RESOLVE_REAL_INCIDENT' });

      // Verify grant is STILL 'active' and ledger is STILL 'unknown_result'!
      const grantCheck = await harness.pg.query<{ status: string }>(
        `SELECT status FROM public.execution_retry_grants WHERE id=$1`,
        [authOut.retry_grant_id],
      );
      expect(grantCheck.rows[0].status).toBe('active');
      const ledgerStillUnknown = await getExecutionIdempotencyRecord(config.defaultCompanyId, slot.record.idempotency_key);
      expect(ledgerStillUnknown?.status).toBe('unknown_result');

      // Step 3: Switch back to real execution mode with injected mock transport (0 real network calls!) -> succeeds ONCE, consumes grant!
      process.env.SOCGO_ENV = 'production';
      process.env.SOCGO_DRY_RUN = 'false';
      process.env.DRY_RUN = 'false';

      let fbRealMockCalls = 0;
      const mockClient = {
        publishText: vi.fn(async () => {
          fbRealMockCalls += 1;
          return {
            external_id: '103234235617073_f07_ok',
            permalink_url: 'https://www.facebook.com/103234235617073/posts/f07_ok',
            visibility_verified: true,
          };
        }),
      } as unknown as FacebookGraphClient;

      const execRes = await executeAuthorizedIncidentRetry({
        companyId: config.defaultCompanyId,
        incidentId: incId,
        actor,
        note: 'Thực thi lại với transport kiểm thử.',
        facebookClientOverride: mockClient,
      } as Parameters<typeof executeAuthorizedIncidentRetry>[0]);

      expect(execRes.ok).toBe(true);
      expect(execRes.simulated).toBe(false);
      expect(execRes.attempt_no).toBe(2);
      expect(fbRealMockCalls).toBe(1);

      // Grant MUST be 'consumed', ledger MUST be 'succeeded', incident MUST be 'resolved'!
      const grantAfter = await harness.pg.query<{ status: string }>(
        `SELECT status FROM public.execution_retry_grants WHERE id=$1`,
        [authOut.retry_grant_id],
      );
      expect(grantAfter.rows[0].status).toBe('consumed');
      const ledgerAfter = await getExecutionIdempotencyRecord(config.defaultCompanyId, slot.record.idempotency_key);
      expect(ledgerAfter?.status).toBe('succeeded');
      expect(ledgerAfter?.attempt_no).toBe(2);
      const detAfter = await getIncidentDetail(config.defaultCompanyId, incId);
      expect(detAfter.incident.incident_status).toBe('resolved');

      // Step 4: Second retry with same incident MUST be blocked (0 extra adapter calls!)
      await expect(
        executeAuthorizedIncidentRetry({
          companyId: config.defaultCompanyId,
          incidentId: incId,
          actor,
          note: 'Thử gọi lại lần 2',
          facebookClientOverride: mockClient,
        }),
      ).rejects.toMatchObject({ code: 'RETRY_NOT_AUTHORIZED' });
      expect(fbRealMockCalls).toBe(1);
    } finally {
      poolSpy.mockRestore();
      await harness.pg.close();
      fs.rmSync(pgDir, { recursive: true, force: true });
      (config as { databaseUrl: string }).databaseUrl = prevDbUrl;
      (config as { jwtSecret: string }).jwtSecret = prevJwt;
    }
  });

  it('F07-2 — Đường server-side retry đa kênh thực tế (Email, Zalo, Browser): rebuild live snapshot, pin key gốc, 1 call thực & consume grant', async () => {
    const prevDbUrl = config.databaseUrl;
    (config as { databaseUrl: string }).databaseUrl = 'postgres://synthetic-f07-multi';
    const pgDir = fs.mkdtempSync(path.join(os.tmpdir(), 'socgo-f07-multi-'));
    const harness = await createPglitePoolHarness(pgDir);
    const poolSpy = vi.spyOn(pgClient, 'getPool').mockReturnValue(harness.pool as never);
    vi.spyOn(emergencyService, 'readEmergencyStopState').mockResolvedValue({ state: 'inactive' });
    vi.spyOn(emailRepo, 'getEmailSettings').mockResolvedValue({ email_global_paused: false, email_tracking_base_url: '' });
    vi.spyOn(zaloRepo, 'getGlobalPaused').mockResolvedValue(false);

    process.env.SOCGO_ENV = 'production';
    process.env.SOCGO_DRY_RUN = 'false';
    process.env.DRY_RUN = 'false';

    const actor = { id: 'dir-f07-m', name: 'Giám đốc SocGO', role: 'director', companyId: config.defaultCompanyId };

    try {
      // 1) EMAIL server-side retry via persisted retry_context_json + real approved snapshot in PG
      const emailAcc = {
        id: '11112222-1111-4111-8111-00000000f07e',
        company_id: config.defaultCompanyId,
        email: 'sales@socgo.test',
        display_name: 'SocGO Sales',
        status: 'active',
        daily_limit: 20,
      } as unknown as EmailAccount;
      vi.spyOn(emailRepo, 'getAccount').mockResolvedValue(emailAcc);

      const eApprId = 'aaaa1111-1111-4111-8111-00000000f07e';
      const eSnap = buildExecutionSnapshot({
        action: 'email.campaign_send',
        channel: 'email',
        entityType: 'email_campaign',
        entityId: 'camp-f07e',
        senderAccountId: emailAcc.id,
        targetIds: ['khach-f07@example.test'],
        emailSubject: 'Báo giá SocGO',
        emailText: 'Nội dung báo giá chuẩn.',
        emailHtml: '<p>Nội dung báo giá chuẩn.</p>',
      });
      await harness.pg.query(`INSERT INTO public.approvals (id, company_id, title, status) VALUES ($1,$2,'Duyệt Email F07','approved')`, [eApprId, config.defaultCompanyId]);
      await harness.pg.query(
        `INSERT INTO public.approval_execution_snapshots
           (approval_id, company_id, kind, entity_type, entity_id, version, status, snapshot_json, digest, approved_by_id, approved_by_name, approved_at)
         VALUES ($1,$2,'execution','email_campaign','camp-f07e',1,'approved',$3::jsonb,$4,'dir-1','GĐ',NOW())`,
        [eApprId, config.defaultCompanyId, JSON.stringify(eSnap), computeExecutionSnapshotDigest(eSnap)],
      );

      let emailCalls = 0;
      await expect(
        sendAccountEmail({
          account: emailAcc,
          to: 'khach-f07@example.test',
          subject: 'Báo giá SocGO',
          html: '<p>Nội dung báo giá chuẩn.</p>',
          text: 'Nội dung báo giá chuẩn.',
          policyContext: {
            entryPoint: 'scheduler',
            action: 'email.campaign_send',
            entityType: 'email_campaign',
            entityId: 'camp-f07e',
            approvalId: eApprId,
            subject: buildDirectorSubject({ id: actor.id, email: 'd@socgo.vn', role: 'director', name: actor.name, companyId: actor.companyId }),
            executionControl: {
              businessRunKey: 'f07:email:retry-1',
              workerId: 'email-w1',
              transportOverride: async () => {
                emailCalls += 1;
                throw new Error('ETIMEDOUT sending SMTP DATA');
              },
            },
          },
        }),
      ).rejects.toThrow(/ETIMEDOUT/);
      expect(emailCalls).toBe(1);

      const eIncRow = await harness.pg.query<{ id: string; idempotency_key: string }>(
        `SELECT id, idempotency_key FROM public.execution_incidents WHERE channel='email' ORDER BY created_at DESC LIMIT 1`,
      );
      const eIncId = eIncRow.rows[0].id;
      const eKey = eIncRow.rows[0].idempotency_key;

      await reconcileIncident({
        companyId: config.defaultCompanyId,
        incidentId: eIncId,
        actor,
        decision: 'confirmed_not_sent',
        note: 'Kiểm tra SMTP sent folder không thấy email.',
        evidence: {
          evidence_type: 'provider_delivery_log',
          provider_check_ref: 'smtp-sent-absent-f07e',
          checked_at: new Date(Date.now() + 2000).toISOString(),
          provider_status: 'not_found',
        },
      });
      await authorizeIncidentRetry({ companyId: config.defaultCompanyId, incidentId: eIncId, actor });
      const eRetry = await executeAuthorizedIncidentRetry({
        companyId: config.defaultCompanyId,
        incidentId: eIncId,
        actor,
        emailTransportOverride: async () => {
          emailCalls += 1;
          return { messageId: '<smtp-f07-retry-ok@socgo.test>' };
        },
      });
      expect(eRetry.ok).toBe(true);
      expect(eRetry.idempotency_key).toBe(eKey);
      expect(eRetry.attempt_no).toBe(2);
      expect(emailCalls).toBe(2);

      // 2) ZALO server-side retry via persisted retry_context_json + real approved snapshot in PG
      const zaloAcc = {
        id: '11112222-1111-4111-8111-00000000f07a',
        company_id: config.defaultCompanyId,
        status: 'active',
        enabled: true,
        daily_stranger_limit: 20,
      };
      vi.spyOn(zaloRepo, 'getAccount').mockResolvedValue(zaloAcc as never);

      const zApprId = 'aaaa1111-1111-4111-8111-00000000f07a';
      const zSnap = buildExecutionSnapshot({
        action: 'zalo.direct_message',
        channel: 'zalo',
        entityType: 'zalo_campaign',
        entityId: 'camp-f07a',
        senderAccountId: zaloAcc.id,
        targetIds: ['uid_f07_zalo'],
        contentText: 'Chào anh/chị từ SocGO.',
      });
      await harness.pg.query(`INSERT INTO public.approvals (id, company_id, title, status) VALUES ($1,$2,'Duyệt Zalo F07','approved')`, [zApprId, config.defaultCompanyId]);
      await harness.pg.query(
        `INSERT INTO public.approval_execution_snapshots
           (approval_id, company_id, kind, entity_type, entity_id, version, status, snapshot_json, digest, approved_by_id, approved_by_name, approved_at)
         VALUES ($1,$2,'execution','zalo_campaign','camp-f07a',1,'approved',$3::jsonb,$4,'dir-1','GĐ',NOW())`,
        [zApprId, config.defaultCompanyId, JSON.stringify(zSnap), computeExecutionSnapshotDigest(zSnap)],
      );

      let zaloCalls = 0;
      await expect(
        zaloPersonalService.sendMessage(zaloAcc.id, 'uid_f07_zalo', {
          content: 'Chào anh/chị từ SocGO.',
          policyContext: {
            entryPoint: 'scheduler',
            entityType: 'zalo_campaign',
            entityId: 'camp-f07a',
            approvalId: zApprId,
            subject: buildDirectorSubject({ id: actor.id, email: 'd@socgo.vn', role: 'director', name: actor.name, companyId: actor.companyId }),
            executionControl: {
              businessRunKey: 'f07:zalo:retry-1',
              workerId: 'zalo-w1',
              adapterOverride: async () => {
                zaloCalls += 1;
                throw new Error('Quá thời gian gửi tin Zalo (35s)');
              },
            },
          },
        }),
      ).rejects.toThrow(/Quá thời gian/);
      expect(zaloCalls).toBe(1);

      const zIncRow = await harness.pg.query<{ id: string; idempotency_key: string }>(
        `SELECT id, idempotency_key FROM public.execution_incidents WHERE channel='zalo' ORDER BY created_at DESC LIMIT 1`,
      );
      const zIncId = zIncRow.rows[0].id;
      const zKey = zIncRow.rows[0].idempotency_key;

      await reconcileIncident({
        companyId: config.defaultCompanyId,
        incidentId: zIncId,
        actor,
        decision: 'confirmed_not_sent',
        note: 'Kiểm tra lịch sử chat Zalo chưa có tin nhắn.',
        evidence: {
          evidence_type: 'provider_dashboard_check',
          provider_check_ref: 'zalo-chat-uid_f07_zalo-absent',
          checked_at: new Date(Date.now() + 2000).toISOString(),
          provider_status: 'not_found',
        },
      });
      await authorizeIncidentRetry({ companyId: config.defaultCompanyId, incidentId: zIncId, actor });
      const zRetry = await executeAuthorizedIncidentRetry({
        companyId: config.defaultCompanyId,
        incidentId: zIncId,
        actor,
        zaloAdapterOverride: async () => {
          zaloCalls += 1;
          return { msgId: 'zalo_f07_retry_ok' };
        },
      });
      expect(zRetry.ok).toBe(true);
      expect(zRetry.idempotency_key).toBe(zKey);
      expect(zRetry.attempt_no).toBe(2);
      expect(zaloCalls).toBe(2);

      // 3) BROWSER server-side retry binds pending_retry_grant_id and re-queues job cleanly (with real approved snapshot!)
      const brJobId = '11112222-1111-4111-8111-00000000f07b';
      const brPostId = '22223333-1111-4111-8111-00000000f07b';
      const brAccId = '33334444-1111-4111-8111-00000000f07b';
      const brApprId = 'aaaa1111-1111-4111-8111-00000000f07b';
      const brUrl = 'https://www.facebook.com/groups/socgof07b';
      const brPost = {
        id: brPostId,
        platform: 'facebook',
        account_id: brAccId,
        title: 'Bài F07B',
        caption: 'Bài đăng nhóm F07B đã duyệt.',
        hashtags: ['#SocGO'],
        media_urls: [],
        approval_id: brApprId,
      } as unknown as SocialPost;
      const brAcc = {
        id: brAccId,
        company_id: config.defaultCompanyId,
        platform: 'facebook',
        account_type: 'profile',
        name: 'Nick F07B',
        enabled: true,
        status: 'active',
        daily_post_limit: 5,
      } as unknown as SocialAccount;
      vi.spyOn(socialRepo, 'getPost').mockResolvedValue(brPost);
      vi.spyOn(socialRepo, 'getAccount').mockResolvedValue(brAcc);
      const brSnap = buildBrowserJobExecutionSnapshot({ accountId: brAccId, targetUrl: brUrl, post: brPost });
      const brDigest = computeExecutionSnapshotDigest(brSnap);
      await harness.pg.query(`INSERT INTO public.approvals (id, company_id, title, status) VALUES ($1,$2,'Duyệt Browser F07','approved')`, [brApprId, config.defaultCompanyId]);
      await harness.pg.query(
        `INSERT INTO public.approval_execution_snapshots
           (approval_id, company_id, kind, entity_type, entity_id, version, status, snapshot_json, digest, approved_by_id, approved_by_name, approved_at)
         VALUES ($1,$2,'execution','social_post',$3,1,'approved',$4::jsonb,$5,'dir-1','GĐ',NOW())`,
        [brApprId, config.defaultCompanyId, brPostId, JSON.stringify(brSnap), brDigest],
      );
      await harness.pg.query(
        `INSERT INTO public.social_browser_jobs (id, company_id, post_id, account_id, target_name, target_url, status, approval_id)
         VALUES ($1,$2,$3,$4,'Nhóm F07B',$5,'pending_review',$6)`,
        [brJobId, config.defaultCompanyId, brPostId, brAccId, brUrl, brApprId],
      );
      const brSlot = await acquireExecutionSlot({
        companyId: config.defaultCompanyId,
        action: 'facebook.browser_post',
        channel: 'browser',
        senderAccountId: brAccId,
        targetId: brUrl,
        approvalId: brApprId,
        approvalDigest: brDigest,
        entityType: 'social_browser_job',
        entityId: brJobId,
        businessRunKey: `browser_job:${brJobId}`,
        workerId: 'pc_worker',
      });
      expect(brSlot.acquired).toBe(true);
      if (!brSlot.acquired) return;
      const brComp = await completeExecutionSlot({
        companyId: config.defaultCompanyId,
        idempotencyKey: brSlot.record.idempotency_key,
        executionToken: brSlot.executionToken,
        status: 'unknown_result',
        errorCode: 'BROWSER_UNCERTAIN_SIDE_EFFECT',
        errorMessage: 'Trình duyệt mất kết nối sau khi bấm Đăng.',
      });
      const brIncId = brComp.incidentId!;
      await reconcileIncident({
        companyId: config.defaultCompanyId,
        incidentId: brIncId,
        actor,
        decision: 'confirmed_not_sent',
        note: 'Mở nhóm Facebook kiểm tra chưa có bài đăng.',
        evidence: {
          evidence_type: 'browser_page_audit',
          provider_check_ref: 'fb-group-socgof07b-absent',
          checked_at: new Date(Date.now() + 2000).toISOString(),
          provider_status: 'not_found',
        },
      });
      const brAuth = await authorizeIncidentRetry({ companyId: config.defaultCompanyId, incidentId: brIncId, actor });
      const brDispatch = await executeAuthorizedIncidentRetry({
        companyId: config.defaultCompanyId,
        incidentId: brIncId,
        actor,
      });
      expect(brDispatch.ok).toBe(true);
      expect(brDispatch.status).toBe('requeued_with_grant');
      const brJobRow = await harness.pg.query<{ status: string; pending_retry_grant_id: string }>(
        `SELECT status, pending_retry_grant_id FROM public.social_browser_jobs WHERE id=$1`,
        [brJobId],
      );
      expect(brJobRow.rows[0].status).toBe('queued');
      expect(brJobRow.rows[0].pending_retry_grant_id).toBe(brAuth.retry_grant_id);
    } finally {
      poolSpy.mockRestore();
      await harness.pg.close();
      fs.rmSync(pgDir, { recursive: true, force: true });
      (config as { databaseUrl: string }).databaseUrl = prevDbUrl;
    }
  });

  // ===========================================================================
  // F08 — SERVER-AUTHORITATIVE QUOTA (NO CALLER OVERRIDE), LIMIT=0 & ZALO PER-ACTION SCOPES
  // ===========================================================================

  it('F08 — Caller KHÔNG được ghi đè nâng hạn mức server (account.daily_limit=0 vẫn chặn kể cả caller truyền 50); config âm/NaN fail-closed; Zalo tách scope theo loại hành động', async () => {
    const prevDbUrl = config.databaseUrl;
    (config as { databaseUrl: string }).databaseUrl = 'postgres://synthetic-f08';
    const pgDir = fs.mkdtempSync(path.join(os.tmpdir(), 'socgo-f08-'));
    const harness = await createPglitePoolHarness(pgDir);
    const poolSpy = vi.spyOn(pgClient, 'getPool').mockReturnValue(harness.pool as never);
    vi.spyOn(emergencyService, 'readEmergencyStopState').mockResolvedValue({ state: 'inactive' });
    vi.spyOn(emailRepo, 'getEmailSettings').mockResolvedValue({ email_global_paused: false, email_tracking_base_url: '' });
    vi.spyOn(zaloRepo, 'getGlobalPaused').mockResolvedValue(false);

    try {
      // 1) Email account with daily_limit=0 MUST BLOCK even if caller passes quota: { accountDailyLimit: 50 }!
      let smtpCalls = 0;
      const zeroAcc = {
        id: 'acc-e-zero-f08',
        company_id: config.defaultCompanyId,
        email: 'zero@socgo.test',
        status: 'active',
        daily_limit: 0,
      } as unknown as EmailAccount;
      vi.spyOn(emailRepo, 'getAccount').mockResolvedValue(zeroAcc);

      await expect(
        sendAccountEmail({
          account: zeroAcc,
          to: 'target@example.test',
          subject: 'Chào',
          html: '<p>Chào</p>',
          policyContext: {
            entryPoint: 'manual_api',
            action: 'email.manual_send',
            subject: buildDirectorSubject({
              id: 'dir-1',
              email: 'd@socgo.vn',
              role: 'director',
              name: 'GĐ',
              companyId: config.defaultCompanyId,
            }),
            executionControl: {
              quota: { accountDailyLimit: 50 }, // Attempted caller override!
              transportOverride: async () => {
                smtpCalls += 1;
                return { messageId: 'never' };
              },
            },
          },
        }),
      ).rejects.toMatchObject({ code: 'ACCOUNT_DAILY_QUOTA_EXCEEDED' });
      expect(smtpCalls).toBe(0);

      // 2) Negative quota config MUST fail-closed (INVALID_QUOTA_CONFIG)!
      await expect(
        acquireExecutionSlot({
          companyId: config.defaultCompanyId,
          action: 'email.campaign_send',
          channel: 'email',
          senderAccountId: 'acc-neg',
          targetId: 'neg@example.test',
          approvalDigest: 'dig_neg',
          businessRunKey: 'f08:neg-limit',
          workerId: 'w-f08',
          quota: { accountDailyLimit: -5 },
        }),
      ).rejects.toMatchObject({ code: 'INVALID_QUOTA_CONFIG' });

      // 3) Zalo per-action limits: daily_stranger_limit=1 & daily_friend_limit=1 track separate scopes!
      const zaloAcc = {
        id: 'z-acc-f08',
        company_id: config.defaultCompanyId,
        status: 'active',
        daily_stranger_limit: 1,
        daily_friend_limit: 1,
        daily_group_post_limit: 1,
      };
      vi.spyOn(zaloRepo, 'getAccount').mockResolvedValue(zaloAcc as never);
      const dirSubj = buildDirectorSubject({
        id: 'dir-1',
        email: 'd@socgo.vn',
        role: 'director',
        name: 'GĐ',
        companyId: config.defaultCompanyId,
      });

      // 1 direct message succeeds
      await zaloPersonalService.sendMessage(zaloAcc.id, 'uid_01', {
        content: 'Tin nhắn 1',
        policyContext: {
          entryPoint: 'manual_api',
          subject: dirSubj,
          verifiedAccountOverride: zaloAcc,
          executionControl: { businessRunKey: 'f08:zalo:dm1', adapterOverride: async () => ({ msgId: 'dm1' }) },
        },
      });
      // 2nd direct message blocked by daily_stranger_limit=1
      await expect(
        zaloPersonalService.sendMessage(zaloAcc.id, 'uid_02', {
          content: 'Tin nhắn 2',
          policyContext: {
            entryPoint: 'manual_api',
            subject: dirSubj,
            verifiedAccountOverride: zaloAcc,
            executionControl: { businessRunKey: 'f08:zalo:dm2', adapterOverride: async () => ({ msgId: 'dm2' }) },
          },
        }),
      ).rejects.toMatchObject({ code: 'ACCOUNT_DAILY_QUOTA_EXCEEDED' });

      // Friend request uses daily_friend_limit=1 (SEPARATE action scope!) so 1st friend request MUST succeed!
      const fr1 = await zaloPersonalService.sendFriendRequest(zaloAcc.id, {
        userId: 'uid_03',
        message: 'Chào anh kết nối nhé',
        policyContext: {
          entryPoint: 'manual_api',
          subject: dirSubj,
          verifiedAccountOverride: zaloAcc,
          executionControl: { businessRunKey: 'f08:zalo:fr1', adapterOverride: async () => ({ ok: true }) },
        },
      });
      expect(fr1.ok).toBe(true);
    } finally {
      poolSpy.mockRestore();
      await harness.pg.close();
      fs.rmSync(pgDir, { recursive: true, force: true });
      (config as { databaseUrl: string }).databaseUrl = prevDbUrl;
    }
  });

  // ===========================================================================
  // F09 — REDACTION OF DSN/URL USERINFO & JSON ERRORS + STRICT RECONCILIATION PROVENANCE & DTO MASKING
  // ===========================================================================

  it('F09 — Redaction che DSN password & JSON error secrets; đối soát từ chối bằng chứng cũ hơn thời điểm lỗi hoặc mâu thuẫn trạng thái; DTO che target nhạy cảm', async () => {
    // 1) DSN / URL userinfo password redaction (exact finding from independent review!)
    const dsn = 'Error connecting to postgres://synthetic_user:synthetic_password@localhost:5432/test';
    const redDsn = redactSensitiveString(dsn);
    expect(redDsn).not.toContain('synthetic_password');
    expect(redDsn).toContain('[REDACTED');

    // 2) JSON-serialized secret redaction
    const jsonErr = '{"error":"auth_failed","password":"my_secret_pw_999","access_token":"tok_abc123456789xyz"}';
    const redJson = redactSensitiveString(jsonErr);
    expect(redJson).not.toContain('my_secret_pw_999');
    expect(redJson).not.toContain('tok_abc123456789xyz');

    // 3) Evidence provenance checks + DTO target masking
    const prevDbUrl = config.databaseUrl;
    const prevJwt = config.jwtSecret;
    (config as { databaseUrl: string }).databaseUrl = 'postgres://synthetic-f09';
    (config as { jwtSecret: string }).jwtSecret = prevJwt || 'synthetic-f09-jwt';
    const pgDir = fs.mkdtempSync(path.join(os.tmpdir(), 'socgo-f09-'));
    const harness = await createPglitePoolHarness(pgDir);
    const poolSpy = vi.spyOn(pgClient, 'getPool').mockReturnValue(harness.pool as never);

    try {
      const slot = await acquireExecutionSlot({
        companyId: config.defaultCompanyId,
        action: 'email.campaign_send',
        channel: 'email',
        senderAccountId: 'acc-f09',
        targetId: 'khachhang.vip@example.test',
        approvalDigest: 'dig_f09',
        businessRunKey: 'f09:evidence-check',
        workerId: 'w-f09',
      });
      expect(slot.acquired).toBe(true);
      if (!slot.acquired) return;
      const comp = await completeExecutionSlot({
        companyId: config.defaultCompanyId,
        idempotencyKey: slot.record.idempotency_key,
        executionToken: slot.executionToken,
        status: 'unknown_result',
        errorCode: 'SMTP_TIMEOUT',
        errorMessage: 'Failed postgres://synthetic_user:synthetic_password@db.internal:5432/prod',
      });
      const incId = comp.incidentId!;
      const dirToken = makeDirectorToken();

      // A) Public API DTO MUST mask target_id PII and redact DSN password in error_message!
      const detRes = await request(app)
        .get(`/api/incidents/${incId}`)
        .set('Authorization', `Bearer ${dirToken}`);
      expect(detRes.status).toBe(200);
      const rawJson = JSON.stringify(detRes.body);
      expect(rawJson).not.toContain('synthetic_password');
      expect(rawJson).not.toContain('khachhang.vip@example.test'); // Masked PII!

      // B) Stale checked_at BEFORE incident creation MUST be rejected (400)!
      const staleProofRes = await request(app)
        .post(`/api/incidents/${incId}/reconcile`)
        .set('Authorization', `Bearer ${dirToken}`)
        .send({
          decision: 'confirmed_not_sent',
          note: 'Kiểm tra hộp thư đi.',
          evidence: {
            evidence_type: 'provider_dashboard_check',
            provider_check_ref: 'smtp-outbox-check-stale',
            checked_at: '2025-01-01T00:00:00Z',
            provider_status: 'not_found',
          },
        });
      expect(staleProofRes.status).toBe(400);
      expect(staleProofRes.body.error?.code).toBe('RECONCILIATION_PROOF_INVALID');

      // C) Contradictory provider_status ('delivered') for decision 'confirmed_not_sent' MUST be rejected (400)!
      const contraRes = await request(app)
        .post(`/api/incidents/${incId}/reconcile`)
        .set('Authorization', `Bearer ${dirToken}`)
        .send({
          decision: 'confirmed_not_sent',
          note: 'Ghi nhầm trạng thái.',
          evidence: {
            evidence_type: 'provider_delivery_log',
            provider_check_ref: 'smtp-log-contra-1',
            checked_at: new Date(Date.now() + 2000).toISOString(),
            provider_status: 'delivered',
          },
        });
      expect(contraRes.status).toBe(400);
      expect(contraRes.body.error?.code).toBe('RECONCILIATION_PROOF_INVALID');

      // D) Valid fresh proof with consistent status succeeds & explicitly labels verification_source!
      const okRes = await request(app)
        .post(`/api/incidents/${incId}/reconcile`)
        .set('Authorization', `Bearer ${dirToken}`)
        .send({
          decision: 'confirmed_not_sent',
          note: 'Đã kiểm tra hộp thư gửi và SMTP bounce log.',
          evidence: {
            evidence_type: 'smtp_dsn_bounce',
            provider_check_ref: 'smtp-bounce-ref-f09-001',
            checked_at: new Date(Date.now() + 2000).toISOString(),
            provider_status: 'not_found',
          },
        });
      expect(okRes.status).toBe(200);
      expect(okRes.body.data.incident.reconciliation_evidence_json.verification_source).toBe(
        'manual_director_attestation',
      );
    } finally {
      poolSpy.mockRestore();
      await harness.pg.close();
      fs.rmSync(pgDir, { recursive: true, force: true });
      (config as { databaseUrl: string }).databaseUrl = prevDbUrl;
      (config as { jwtSecret: string }).jwtSecret = prevJwt;
    }
  });
});
