/**
 * SOCGO AI CEO 2.0 — Step 08.1/48 Hardening Regression Suite (R01–R19)
 *
 * Written TDD-first (RED before fixes -> GREEN after fixes) covering every finding from
 * the independent ChatGPT review of Step 08 (`ba9b52cc14c39f4ecfa86a3aadd09322a0d9b712`).
 *
 * Strictly local, zero real network/SMTP/Zalo/Meta/YouTube/TikTok/Browser/AI calls.
 * Uses real embedded PostgreSQL SQL engine (PGlite WASM) with migrations 067 + 068 + 069.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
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
} from '../src/policy/executionSnapshotBuilders.js';
import { buildDirectorSubject, buildScheduledDelegationSubject } from '../src/policy/policyEngine.js';
import {
  acquireExecutionSlot,
  buildServerIdempotencyKey,
  classifyTransportFailure,
  completeExecutionSlot,
  getExecutionIdempotencyRecord,
  getQuotaCounterSnapshot,
  memoryExecutionControlStore,
  recoverStaleExecutingSlots,
  runControlledExternalExecution,
} from '../src/execution/idempotencyEngine.js';
import {
  authorizeIncidentRetry,
  getIncidentDetail,
  listIncidents,
  reconcileIncident,
} from '../src/execution/incidentService.js';
import { sendAccountEmail } from '../src/email/emailService.js';
import { emailRepo } from '../src/email/emailRepo.js';
import { zaloPersonalService } from '../src/zalo/zaloPersonalService.js';
import { zaloRepo } from '../src/zalo/zaloRepo.js';
import {
  pauseFacebookWorker,
  publishToPage,
  resumeFacebookWorker,
} from '../src/social/facebookPublisher.js';
import { socialRepo } from '../src/social/socialRepo.js';
import {
  authorizeBrowserJob,
  claimBrowserJob,
  clearInMemoryBrowserLeasesForTest,
  finishBrowserJob,
} from '../src/social/browserJobs.js';
import type { EmailAccount } from '../src/email/types.js';
import type { SocialAccount, SocialPost } from '../src/social/types.js';
import type { FacebookGraphClient } from '../src/social/facebookGraphClient.js';

const MIGRATION_067 = path.resolve(__dirname, '../db/067_approval_execution_snapshots.sql');
const MIGRATION_068 = path.resolve(__dirname, '../db/068_idempotency_quota_incidents.sql');
const MIGRATION_069 = path.resolve(__dirname, '../db/069_step08_1_hardening.sql');
const MIGRATION_070 = path.resolve(__dirname, '../db/070_step08_2_hardening.sql');
const MIGRATION_071 = path.resolve(__dirname, '../db/071_step08_3_hardening.sql');
const MIGRATION_072 = path.resolve(__dirname, '../db/072_step08_4_hardening.sql');
const MIGRATION_073 = path.resolve(__dirname, '../db/073_step08_5_hardening.sql');
const MIGRATION_074 = path.resolve(__dirname, '../db/074_step08_6_hardening.sql');
const MIGRATION_075 = path.resolve(__dirname, '../db/075_step08_7_hardening.sql');

async function createPgliteHarness(pgDir: string) {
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
  await pg.exec(fs.readFileSync(MIGRATION_067, 'utf8'));
  await pg.exec(fs.readFileSync(MIGRATION_068, 'utf8'));
  if (fs.existsSync(MIGRATION_069)) {
    await pg.exec(fs.readFileSync(MIGRATION_069, 'utf8'));
  }
  if (fs.existsSync(MIGRATION_070)) {
    await pg.exec(fs.readFileSync(MIGRATION_070, 'utf8'));
  }
  if (fs.existsSync(MIGRATION_071)) {
    await pg.exec(fs.readFileSync(MIGRATION_071, 'utf8'));
  }
  if (fs.existsSync(MIGRATION_072)) {
    await pg.exec(fs.readFileSync(MIGRATION_072, 'utf8'));
  }
  if (fs.existsSync(MIGRATION_073)) {
    await pg.exec(fs.readFileSync(MIGRATION_073, 'utf8'));
  }
  if (fs.existsSync(MIGRATION_074)) {
    await pg.exec(fs.readFileSync(MIGRATION_074, 'utf8'));
  }
  if (fs.existsSync(MIGRATION_075)) {
    await pg.exec(fs.readFileSync(MIGRATION_075, 'utf8'));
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

const VALID_NOT_SENT_PROOF = {
  evidence_type: 'provider_delivery_log' as const,
  provider_check_ref: 'smtp-log-2026-12-21-001',
  get checked_at() {
    return new Date(Date.now() + 2000).toISOString();
  },
  summary: 'Kiểm tra SMTP/Provider sent logs xác nhận không có message-id xuất đi.',
};

const VALID_SENT_PROOF = {
  evidence_type: 'provider_message_id' as const,
  provider_check_ref: 'fb-graph-post-103234235617073_999',
  get checked_at() {
    return new Date(Date.now() + 2000).toISOString();
  },
  summary: 'Xác minh bài viết đã hiển thị trên Fanpage.',
};

function makeDirectorToken() {
  return signJwt({
    id: 'dir-b081',
    email: 'giamdoc@socgo.vn',
    role: 'director',
    name: 'Giám đốc SocGO',
    companyId: config.defaultCompanyId,
  });
}

describe('SOCGO AI CEO 2.0 — Step 08.1/48 Hardening (R01–R19)', () => {
  let prevEnv: string | undefined;
  let prevDry: string | undefined;
  let prevJwt: string;
  let prevDbUrl: string;

  beforeEach(() => {
    prevEnv = process.env.SOCGO_ENV;
    prevDry = process.env.DRY_RUN;
    prevJwt = config.jwtSecret;
    prevDbUrl = config.databaseUrl;
    process.env.SOCGO_ENV = 'sandbox';
    process.env.DRY_RUN = 'true';
    (config as { jwtSecret: string }).jwtSecret = prevJwt || 'synthetic-b081-jwt';
    memoryExecutionControlStore.clear();
    approvalSnapshotStore.clear();
    clearInMemoryBrowserLeasesForTest();
    resumeFacebookWorker();
  });

  afterEach(() => {
    if (prevEnv === undefined) delete process.env.SOCGO_ENV;
    else process.env.SOCGO_ENV = prevEnv;
    if (prevDry === undefined) delete process.env.DRY_RUN;
    else process.env.DRY_RUN = prevDry;
    (config as { jwtSecret: string }).jwtSecret = prevJwt;
    (config as { databaseUrl: string }).databaseUrl = prevDbUrl;
    resumeFacebookWorker();
  });

  // ---------------------------------------------------------------------------
  // R01 — Single-use retry grant: attempt 2 UNKNOWN MUST NOT allow attempt 3
  // ---------------------------------------------------------------------------
  it('R01 — Quyền retry cũ chỉ dùng 1 lần: attempt 2 tiếp tục UNKNOWN thì attempt 3 PHẢI bị chặn chờ đối soát mới', async () => {
    (config as { databaseUrl: string }).databaseUrl = 'postgres://synthetic-r01';
    const pgDir = fs.mkdtempSync(path.join(os.tmpdir(), 'socgo-r01-'));
    const harness = await createPgliteHarness(pgDir);
    const poolSpy = vi.spyOn(pgClient, 'getPool').mockReturnValue(harness.pool as never);
    const emergSpy = vi.spyOn(emergencyService, 'readEmergencyStopState').mockResolvedValue({ state: 'inactive' });

    try {
      const apprId = '10000000-0000-4000-8000-000000000001';
      const snap = buildExecutionSnapshot({
        action: 'email.campaign_send',
        channel: 'email',
        senderAccountId: 'acc-r01',
        targetIds: ['r01@example.test'],
        emailSubject: 'Hello R01',
        emailText: 'Body R01',
        emailHtml: '<p>Body R01</p>',
      });
      const digest = computeExecutionSnapshotDigest(snap);
      const apprRec: StoredApprovalRecord = {
        approval_id: apprId,
        company_id: config.defaultCompanyId,
        kind: 'execution',
        version: 1,
        status: 'approved',
        snapshot: snap,
        digest,
      };
      const baseParams = {
        companyId: config.defaultCompanyId,
        action: 'email.campaign_send',
        channel: 'email' as const,
        senderAccountId: 'acc-r01',
        targetId: 'r01@example.test',
        approvalId: apprId,
        approvalDigest: digest,
        businessRunKey: 'r01:occurrence:1',
      };

      // Attempt 1 -> UNKNOWN
      const a1 = await acquireExecutionSlot({ ...baseParams, workerId: 'w1' });
      expect(a1.acquired).toBe(true);
      if (!a1.acquired) return;
      const c1 = await completeExecutionSlot({
        companyId: config.defaultCompanyId,
        idempotencyKey: a1.record.idempotency_key,
        executionToken: a1.executionToken,
        status: 'unknown_result',
        errorCode: 'NETWORK_TIMEOUT',
        errorMessage: 'Attempt 1 timed out',
      });
      expect(c1.incidentId).toBeTruthy();

      const actor = { id: 'dir-1', name: 'GĐ', role: 'director', companyId: config.defaultCompanyId };
      await reconcileIncident({
        companyId: config.defaultCompanyId,
        incidentId: c1.incidentId!,
        actor,
        decision: 'confirmed_not_sent',
        note: 'Verified not sent after attempt 1',
        evidence: VALID_NOT_SENT_PROOF,
      } as never);
      await authorizeIncidentRetry({
        companyId: config.defaultCompanyId,
        incidentId: c1.incidentId!,
        actor,
        note: 'Approve single retry for attempt 2',
        approvedRecordOverride: apprRec,
        currentSnapshotOverride: snap,
      } as never);

      // Attempt 2 consumes the single-use retry grant -> also returns UNKNOWN!
      const a2 = await acquireExecutionSlot({ ...baseParams, workerId: 'w2', allowAuthorizedRetry: true });
      expect(a2.acquired).toBe(true);
      if (!a2.acquired) return;
      expect(a2.record.attempt_no).toBe(2);
      const c2 = await completeExecutionSlot({
        companyId: config.defaultCompanyId,
        idempotencyKey: a2.record.idempotency_key,
        executionToken: a2.executionToken,
        status: 'unknown_result',
        errorCode: 'NETWORK_TIMEOUT',
        errorMessage: 'Attempt 2 ALSO timed out',
      });
      expect(c2.incidentId).toBeTruthy();
      // Attempt 2 MUST open a NEW incident record (preserving Attempt 1's incident history!)
      expect(c2.incidentId).not.toBe(c1.incidentId);

      // Attempt 3 using old retry authorization MUST BE BLOCKED!
      const a3 = await acquireExecutionSlot({ ...baseParams, workerId: 'w3', allowAuthorizedRetry: true });
      expect(a3.acquired).toBe(false);
      if (!a3.acquired) {
        expect(a3.outcome).toBe('RECONCILIATION_REQUIRED');
      }
    } finally {
      poolSpy.mockRestore();
      emergSpy.mockRestore();
      await harness.pg.close();
      fs.rmSync(pgDir, { recursive: true, force: true });
    }
  });

  // ---------------------------------------------------------------------------
  // R02 — Two competing Workers racing on the same retry grant -> ONLY 1 wins
  // ---------------------------------------------------------------------------
  it('R02 — Hai Worker tranh quyền retry cùng lúc: chỉ đúng 1 Worker consume grant thành công', async () => {
    (config as { databaseUrl: string }).databaseUrl = 'postgres://synthetic-r02';
    const pgDir = fs.mkdtempSync(path.join(os.tmpdir(), 'socgo-r02-'));
    const harness = await createPgliteHarness(pgDir);
    const poolSpy = vi.spyOn(pgClient, 'getPool').mockReturnValue(harness.pool as never);
    const emergSpy = vi.spyOn(emergencyService, 'readEmergencyStopState').mockResolvedValue({ state: 'inactive' });

    try {
      const apprId = '10000000-0000-4000-8000-000000000002';
      const snap = buildExecutionSnapshot({
        action: 'zalo.direct_message',
        channel: 'zalo',
        senderAccountId: 'z-r02',
        targetIds: ['uid_r02'],
        contentText: 'Xin chào R02',
      });
      const digest = computeExecutionSnapshotDigest(snap);
      const apprRec: StoredApprovalRecord = {
        approval_id: apprId,
        company_id: config.defaultCompanyId,
        kind: 'execution',
        version: 1,
        status: 'approved',
        snapshot: snap,
        digest,
      };
      const base = {
        companyId: config.defaultCompanyId,
        action: 'zalo.direct_message',
        channel: 'zalo' as const,
        senderAccountId: 'z-r02',
        targetId: 'uid_r02',
        approvalId: apprId,
        approvalDigest: digest,
        businessRunKey: 'r02:occ:1',
      };

      const a1 = await acquireExecutionSlot({ ...base, workerId: 'w1' });
      if (!a1.acquired) throw new Error('expected acquire');
      const c1 = await completeExecutionSlot({
        companyId: config.defaultCompanyId,
        idempotencyKey: a1.record.idempotency_key,
        executionToken: a1.executionToken,
        status: 'unknown_result',
        errorCode: 'TIMEOUT',
        errorMessage: 'Timeout',
      });
      const actor = { id: 'dir-1', name: 'GĐ', role: 'director', companyId: config.defaultCompanyId };
      await reconcileIncident({
        companyId: config.defaultCompanyId,
        incidentId: c1.incidentId!,
        actor,
        decision: 'confirmed_not_sent',
        note: 'Verified not sent',
        evidence: VALID_NOT_SENT_PROOF,
      } as never);
      await authorizeIncidentRetry({
        companyId: config.defaultCompanyId,
        incidentId: c1.incidentId!,
        actor,
        note: 'Allow 1 retry',
        approvedRecordOverride: apprRec,
        currentSnapshotOverride: snap,
      } as never);

      const [rA, rB] = await Promise.all([
        acquireExecutionSlot({ ...base, workerId: 'retry-worker-A', allowAuthorizedRetry: true }),
        acquireExecutionSlot({ ...base, workerId: 'retry-worker-B', allowAuthorizedRetry: true }),
      ]);
      const winners = [rA, rB].filter((r) => r.acquired);
      expect(winners.length).toBe(1);
    } finally {
      poolSpy.mockRestore();
      emergSpy.mockRestore();
      await harness.pg.close();
      fs.rmSync(pgDir, { recursive: true, force: true });
    }
  });

  // ---------------------------------------------------------------------------
  // R03 — Old incident from attempt 1 CANNOT modify attempt 2's ledger
  // ---------------------------------------------------------------------------
  it('R03 — Incident cũ của attempt 1 không thể sửa/đóng/hủy ledger của attempt 2', async () => {
    (config as { databaseUrl: string }).databaseUrl = 'postgres://synthetic-r03';
    const pgDir = fs.mkdtempSync(path.join(os.tmpdir(), 'socgo-r03-'));
    const harness = await createPgliteHarness(pgDir);
    const poolSpy = vi.spyOn(pgClient, 'getPool').mockReturnValue(harness.pool as never);
    const emergSpy = vi.spyOn(emergencyService, 'readEmergencyStopState').mockResolvedValue({ state: 'inactive' });

    try {
      const apprId = '10000000-0000-4000-8000-000000000003';
      const snap = buildExecutionSnapshot({
        action: 'email.campaign_send',
        channel: 'email',
        senderAccountId: 'acc-r03',
        targetIds: ['r03@example.test'],
        emailSubject: 'R03',
        emailText: 'R03',
        emailHtml: '<p>R03</p>',
      });
      const digest = computeExecutionSnapshotDigest(snap);
      const apprRec: StoredApprovalRecord = {
        approval_id: apprId,
        company_id: config.defaultCompanyId,
        kind: 'execution',
        version: 1,
        status: 'approved',
        snapshot: snap,
        digest,
      };
      const base = {
        companyId: config.defaultCompanyId,
        action: 'email.campaign_send',
        channel: 'email' as const,
        senderAccountId: 'acc-r03',
        targetId: 'r03@example.test',
        approvalId: apprId,
        approvalDigest: digest,
        businessRunKey: 'r03:occ:1',
      };

      // Attempt 1 -> UNKNOWN -> incident1
      const a1 = await acquireExecutionSlot({ ...base, workerId: 'w1' });
      if (!a1.acquired) throw new Error('expected a1');
      const c1 = await completeExecutionSlot({
        companyId: config.defaultCompanyId,
        idempotencyKey: a1.record.idempotency_key,
        executionToken: a1.executionToken,
        status: 'unknown_result',
        errorCode: 'TIMEOUT',
        errorMessage: 'Timeout #1',
      });
      const actor = { id: 'dir-1', name: 'GĐ', role: 'director', companyId: config.defaultCompanyId };
      await reconcileIncident({
        companyId: config.defaultCompanyId,
        incidentId: c1.incidentId!,
        actor,
        decision: 'confirmed_not_sent',
        note: 'Verified not sent',
        evidence: VALID_NOT_SENT_PROOF,
      } as never);
      await authorizeIncidentRetry({
        companyId: config.defaultCompanyId,
        incidentId: c1.incidentId!,
        actor,
        note: 'Authorize retry',
        approvedRecordOverride: apprRec,
        currentSnapshotOverride: snap,
      } as never);

      // Attempt 2 starts executing (or succeeds)
      const a2 = await acquireExecutionSlot({ ...base, workerId: 'w2', allowAuthorizedRetry: true });
      if (!a2.acquired) throw new Error('expected a2');
      await completeExecutionSlot({
        companyId: config.defaultCompanyId,
        idempotencyKey: a2.record.idempotency_key,
        executionToken: a2.executionToken,
        status: 'succeeded',
        externalId: 'real_attempt_2_id',
      });

      // Trying to reconcile/cancel old incident1 MUST NOT overwrite attempt 2's ledger!
      await expect(
        reconcileIncident({
          companyId: config.defaultCompanyId,
          incidentId: c1.incidentId!,
          actor,
          decision: 'cancel',
          note: 'Late cancel on old incident 1',
        }),
      ).rejects.toMatchObject({ statusCode: 409 });

      const recAfter = await getExecutionIdempotencyRecord(config.defaultCompanyId, a1.record.idempotency_key);
      expect(recAfter?.status).toBe('succeeded');
      expect(recAfter?.attempt_no).toBe(2);
      expect(recAfter?.external_id).toBe('real_attempt_2_id');
    } finally {
      poolSpy.mockRestore();
      emergSpy.mockRestore();
      await harness.pg.close();
      fs.rmSync(pgDir, { recursive: true, force: true });
    }
  });

  // ---------------------------------------------------------------------------
  // R04 — Scoped Reservation Refund: Request B account-only fail CANNOT decrement Request A's channel quota!
  // ---------------------------------------------------------------------------
  it('R04 — Refund của Request B (chỉ trừ account quota) KHÔNG được trừ channel quota của Request A, nên Request C vẫn bị chặn', async () => {
    (config as { databaseUrl: string }).databaseUrl = 'postgres://synthetic-r04';
    const pgDir = fs.mkdtempSync(path.join(os.tmpdir(), 'socgo-r04-'));
    const harness = await createPgliteHarness(pgDir);
    const poolSpy = vi.spyOn(pgClient, 'getPool').mockReturnValue(harness.pool as never);

    try {
      const fixedNow = Date.parse('2026-12-21T03:00:00Z');

      // Request A reserves channelDailyLimit = 1 -> succeeds
      const sA = await acquireExecutionSlot({
        companyId: config.defaultCompanyId,
        action: 'email.campaign_send',
        channel: 'email',
        senderAccountId: 'acc-A',
        targetId: 'a@example.test',
        approvalDigest: 'dA',
        businessRunKey: 'r04:A',
        workerId: 'wA',
        quota: { channelDailyLimit: 1, nowMs: fixedNow },
      });
      expect(sA.acquired).toBe(true);
      if (!sA.acquired) return;
      await completeExecutionSlot({
        companyId: config.defaultCompanyId,
        idempotencyKey: sA.record.idempotency_key,
        executionToken: sA.executionToken,
        status: 'succeeded',
        externalId: 'msg-A',
        nowMs: fixedNow,
      });

      // Request B reserves ONLY accountDailyLimit = 5 (NO channel limit) -> fails pre-send -> refunds ONLY account!
      const sB = await acquireExecutionSlot({
        companyId: config.defaultCompanyId,
        action: 'email.campaign_send',
        channel: 'email',
        senderAccountId: 'acc-B',
        targetId: 'b@example.test',
        approvalDigest: 'dB',
        businessRunKey: 'r04:B',
        workerId: 'wB',
        quota: { accountDailyLimit: 5, nowMs: fixedNow + 1000 },
      });
      expect(sB.acquired).toBe(true);
      if (!sB.acquired) return;
      await completeExecutionSlot({
        companyId: config.defaultCompanyId,
        idempotencyKey: sB.record.idempotency_key,
        executionToken: sB.executionToken,
        status: 'failed_no_side_effect',
        errorCode: 'PRE_SEND_VALIDATION',
        errorMessage: 'Blocked before leaving process',
        nowMs: fixedNow + 2000,
      });

      // Channel counter MUST still be 1 (NOT decremented to 0 by B's refund!)
      const chSnap = await getQuotaCounterSnapshot({
        companyId: config.defaultCompanyId,
        scopeType: 'channel',
        scopeKey: 'email',
        windowKey: '2026-12-21',
      });
      expect(chSnap.used_count).toBe(1);

      // Request C with channelDailyLimit = 1 MUST BE BLOCKED!
      const sC = await acquireExecutionSlot({
        companyId: config.defaultCompanyId,
        action: 'email.campaign_send',
        channel: 'email',
        senderAccountId: 'acc-C',
        targetId: 'c@example.test',
        approvalDigest: 'dC',
        businessRunKey: 'r04:C',
        workerId: 'wC',
        quota: { channelDailyLimit: 1, nowMs: fixedNow + 3000 },
      });
      expect(sC.acquired).toBe(false);
      if (!sC.acquired) {
        expect(sC.reason_code).toBe('CHANNEL_DAILY_QUOTA_EXCEEDED');
      }
    } finally {
      poolSpy.mockRestore();
      await harness.pg.close();
      fs.rmSync(pgDir, { recursive: true, force: true });
    }
  });

  // ---------------------------------------------------------------------------
  // R05 — Cooldown MUST survive 23:59:59 -> 00:00:01 VN midnight!
  // ---------------------------------------------------------------------------
  it('R05 — Cooldown 120s hoạt động xuyên qua 0h đêm giờ VN (23:59:59 -> 00:00:01), không bị reset theo ngày', async () => {
    (config as { databaseUrl: string }).databaseUrl = 'postgres://synthetic-r05';
    const pgDir = fs.mkdtempSync(path.join(os.tmpdir(), 'socgo-r05-'));
    const harness = await createPgliteHarness(pgDir);
    const poolSpy = vi.spyOn(pgClient, 'getPool').mockReturnValue(harness.pool as never);

    try {
      // 2026-12-21 23:59:59+07:00 = 2026-12-21T16:59:59Z
      const tBeforeMidnight = Date.parse('2026-12-21T16:59:59Z');
      // 2026-12-22 00:00:01+07:00 = 2026-12-21T17:00:01Z (only 2 seconds later, new VN calendar day!)
      const tAfterMidnight = Date.parse('2026-12-21T17:00:01Z');

      const s1 = await acquireExecutionSlot({
        companyId: config.defaultCompanyId,
        action: 'zalo.direct_message',
        channel: 'zalo',
        senderAccountId: 'acc-midnight',
        targetId: 'u1',
        approvalDigest: 'dm1',
        businessRunKey: 'r05:1',
        workerId: 'w1',
        quota: { accountDailyLimit: 20, accountCooldownSec: 120, nowMs: tBeforeMidnight },
      });
      expect(s1.acquired).toBe(true);

      const s2 = await acquireExecutionSlot({
        companyId: config.defaultCompanyId,
        action: 'zalo.direct_message',
        channel: 'zalo',
        senderAccountId: 'acc-midnight',
        targetId: 'u2',
        approvalDigest: 'dm2',
        businessRunKey: 'r05:2',
        workerId: 'w2',
        quota: { accountDailyLimit: 20, accountCooldownSec: 120, nowMs: tAfterMidnight },
      });
      expect(s2.acquired).toBe(false);
      if (!s2.acquired) {
        expect(s2.reason_code).toBe('ACCOUNT_COOLDOWN_ACTIVE');
      }
    } finally {
      poolSpy.mockRestore();
      await harness.pg.close();
      fs.rmSync(pgDir, { recursive: true, force: true });
    }
  });

  // ---------------------------------------------------------------------------
  // R06 — Quota across day/month transitions and runtime config changes (incl. limit=0)
  // ---------------------------------------------------------------------------
  it('R06 — Kiểm soát hạn mức & ngân sách khi đổi ngày, đổi tháng và đổi cấu hình (bao gồm giảm limit xuống 0)', async () => {
    (config as { databaseUrl: string }).databaseUrl = 'postgres://synthetic-r06';
    const pgDir = fs.mkdtempSync(path.join(os.tmpdir(), 'socgo-r06-'));
    const harness = await createPgliteHarness(pgDir);
    const poolSpy = vi.spyOn(pgClient, 'getPool').mockReturnValue(harness.pool as never);

    try {
      const dec31 = Date.parse('2026-12-31T05:00:00Z'); // 2026-12-31 VN
      const jan01 = Date.parse('2027-01-01T05:00:00Z'); // 2027-01-01 VN (new day AND new month!)

      // 1) Limit = 0 explicitly configured -> MUST BLOCK immediately (0 quota allowed!)
      const zeroRes = await acquireExecutionSlot({
        companyId: config.defaultCompanyId,
        action: 'email.campaign_send',
        channel: 'email',
        senderAccountId: 'acc-zero',
        targetId: 'z@example.test',
        approvalDigest: 'dz0',
        businessRunKey: 'r06:zero',
        workerId: 'w0',
        quota: { accountDailyLimit: 0, nowMs: dec31 },
      });
      expect(zeroRes.acquired).toBe(false);
      if (!zeroRes.acquired) {
        expect(zeroRes.reason_code).toBe('ACCOUNT_DAILY_QUOTA_EXCEEDED');
      }

      // 2) Fill Dec 31 daily limit = 1 and monthly budget = 10000 (cost = 8000)
      const d1 = await acquireExecutionSlot({
        companyId: config.defaultCompanyId,
        action: 'email.campaign_send',
        channel: 'email',
        senderAccountId: 'acc-roll',
        targetId: 'r1@example.test',
        approvalDigest: 'dr1',
        businessRunKey: 'r06:dec31:1',
        workerId: 'w1',
        quota: { accountDailyLimit: 1, monthlyBudgetVnd: 10_000, estimatedCostVnd: 8_000, nowMs: dec31 },
      });
      expect(d1.acquired).toBe(true);

      // Same day blocked by daily limit
      const d2 = await acquireExecutionSlot({
        companyId: config.defaultCompanyId,
        action: 'email.campaign_send',
        channel: 'email',
        senderAccountId: 'acc-roll',
        targetId: 'r2@example.test',
        approvalDigest: 'dr2',
        businessRunKey: 'r06:dec31:2',
        workerId: 'w2',
        quota: { accountDailyLimit: 1, monthlyBudgetVnd: 10_000, estimatedCostVnd: 8_000, nowMs: dec31 + 1000 },
      });
      expect(d2.acquired).toBe(false);

      // Next day/month (Jan 01 2027) has fresh day & month windows -> succeeds!
      const j1 = await acquireExecutionSlot({
        companyId: config.defaultCompanyId,
        action: 'email.campaign_send',
        channel: 'email',
        senderAccountId: 'acc-roll',
        targetId: 'r3@example.test',
        approvalDigest: 'dr3',
        businessRunKey: 'r06:jan01:1',
        workerId: 'w3',
        quota: { accountDailyLimit: 1, monthlyBudgetVnd: 10_000, estimatedCostVnd: 8_000, nowMs: jan01 },
      });
      expect(j1.acquired).toBe(true);

      // Simultaneous campaign + company + channel + account limits: campaignDailyLimit=1 blocks 2nd send even if account limit=10!
      const c1 = await acquireExecutionSlot({
        companyId: config.defaultCompanyId,
        action: 'zalo.direct_message',
        channel: 'zalo',
        senderAccountId: 'acc-z-a',
        targetId: 'u1',
        approvalDigest: 'dc1',
        businessRunKey: 'r06:camp:1',
        workerId: 'w4',
        quota: { accountDailyLimit: 10, campaignId: 'camp-01', campaignDailyLimit: 1, nowMs: jan01 },
      });
      expect(c1.acquired).toBe(true);
      const c2 = await acquireExecutionSlot({
        companyId: config.defaultCompanyId,
        action: 'zalo.direct_message',
        channel: 'zalo',
        senderAccountId: 'acc-z-b', // different account!
        targetId: 'u2',
        approvalDigest: 'dc2',
        businessRunKey: 'r06:camp:2',
        workerId: 'w5',
        quota: { accountDailyLimit: 10, campaignId: 'camp-01', campaignDailyLimit: 1, nowMs: jan01 + 1000 },
      });
      expect(c2.acquired).toBe(false);
      if (!c2.acquired) {
        expect(c2.reason_code).toBe('CAMPAIGN_DAILY_QUOTA_EXCEEDED');
      }
    } finally {
      poolSpy.mockRestore();
      await harness.pg.close();
      fs.rmSync(pgDir, { recursive: true, force: true });
    }
  });

  // ---------------------------------------------------------------------------
  // R07 — Stale Worker MUST NOT return success when ledger already moved to unknown_result!
  // ---------------------------------------------------------------------------
  it('R07 — Worker stale hoàn thành sau khi ledger đã chuyển unknown_result KHÔNG được trả thành công', async () => {
    (config as { databaseUrl: string }).databaseUrl = 'postgres://synthetic-r07';
    const pgDir = fs.mkdtempSync(path.join(os.tmpdir(), 'socgo-r07-'));
    const harness = await createPgliteHarness(pgDir);
    const poolSpy = vi.spyOn(pgClient, 'getPool').mockReturnValue(harness.pool as never);
    const emergSpy = vi.spyOn(emergencyService, 'readEmergencyStopState').mockResolvedValue({ state: 'inactive' });

    try {
      await expect(
        runControlledExternalExecution({
          companyId: config.defaultCompanyId,
          action: 'facebook.publish_page',
          channel: 'facebook',
          senderAccountId: 'fb-stale',
          targetId: 'page-stale',
          approvalDigest: 'dstale',
          businessRunKey: 'r07:stale:1',
          workerId: 'slow-worker',
          leaseTtlMs: 5_000,
          fromCachedResult: () => ({ id: 'cached' }),
          toSuccessMeta: (r) => ({ externalId: r.id, payload: r }),
          execute: async ({ record }) => {
            // Simulate lease expiring & recovery transitioning ledger to unknown_result BEFORE slow worker finishes!
            await harness.pg.query(
              `UPDATE public.execution_idempotency_records
                  SET lease_expires_at = NOW() - INTERVAL '2 minutes'
                WHERE id = $1`,
              [record.id],
            );
            await recoverStaleExecutingSlots(config.defaultCompanyId);
            return { id: 'provider-success-too-late' };
          },
        }),
      ).rejects.toMatchObject({ code: 'EXECUTION_COMPLETION_REJECTED_STALE' });
    } finally {
      poolSpy.mockRestore();
      emergSpy.mockRestore();
      await harness.pg.close();
      fs.rmSync(pgDir, { recursive: true, force: true });
    }
  });

  // ---------------------------------------------------------------------------
  // R08 — Generic HTTP 403 / 400 / 401 without verified pre-send proof -> UNKNOWN!
  // ---------------------------------------------------------------------------
  it('R08 — Lỗi HTTP 403/400/401 hoặc regex chuỗi chung chung KHÔNG có xác nhận chắc chắn chưa gửi PHẢI phân loại unknown_result', () => {
    expect(classifyTransportFailure(new Error('HTTP 403 Forbidden')).state).toBe('unknown_result');
    expect(classifyTransportFailure(new Error('HTTP 400 Bad Request')).state).toBe('unknown_result');
    expect(classifyTransportFailure(new Error('HTTP 401 Unauthorized')).state).toBe('unknown_result');
    expect(classifyTransportFailure(new Error('token không hợp lệ sau khi gửi')).state).toBe('unknown_result');

    // ONLY explicit verified local pre-send or provider-confirmed no-side-effect -> failed_no_side_effect!
    const preSendErr = Object.assign(new Error('Local validation blocked before socket'), {
      code: 'VALIDATION_ERROR',
      preSendNoSideEffect: true,
    });
    expect(classifyTransportFailure(preSendErr).state).toBe('failed_no_side_effect');

    const providerNoOpErr = Object.assign(new Error('Provider rejected pre-creation'), {
      code: 'PROVIDER_PRE_CREATE_REJECT',
      providerConfirmedNoSideEffect: true,
    });
    expect(classifyTransportFailure(providerNoOpErr).state).toBe('failed_no_side_effect');
  });

  // ---------------------------------------------------------------------------
  // R09 — Emergency Stop turned ON AFTER acquire MUST block adapter (0 calls!)
  // ---------------------------------------------------------------------------
  it('R09 — Emergency Stop bật SAU KHI acquire slot nhưng trước lúc gọi adapter PHẢI chặn (0 adapter calls)', async () => {
    (config as { databaseUrl: string }).databaseUrl = 'postgres://synthetic-r09';
    const pgDir = fs.mkdtempSync(path.join(os.tmpdir(), 'socgo-r09-'));
    const harness = await createPgliteHarness(pgDir);
    const poolSpy = vi.spyOn(pgClient, 'getPool').mockReturnValue(harness.pool as never);

    let readCount = 0;
    const emergSpy = vi.spyOn(emergencyService, 'readEmergencyStopState').mockImplementation(async () => {
      readCount += 1;
      // 1st read (before acquire) -> inactive; 2nd read (post-acquire right before adapter!) -> active!
      return { state: readCount >= 2 ? 'active' : 'inactive' };
    });

    try {
      let adapterCalls = 0;
      await expect(
        runControlledExternalExecution({
          companyId: config.defaultCompanyId,
          action: 'email.campaign_send',
          channel: 'email',
          senderAccountId: 'acc-r09',
          targetId: 'r09@example.test',
          approvalDigest: 'dr09',
          businessRunKey: 'r09:post-acquire-stop',
          workerId: 'w-r09',
          quota: { accountDailyLimit: 5 },
          fromCachedResult: () => ({ ok: true }),
          toSuccessMeta: () => ({ payload: { ok: true } }),
          execute: async () => {
            adapterCalls += 1;
            return { ok: true };
          },
        }),
      ).rejects.toMatchObject({ code: 'EMERGENCY_STOP_ACTIVE' });
      expect(adapterCalls).toBe(0);
    } finally {
      poolSpy.mockRestore();
      emergSpy.mockRestore();
      await harness.pg.close();
      fs.rmSync(pgDir, { recursive: true, force: true });
    }
  });

  // ---------------------------------------------------------------------------
  // R10 — Live snapshot/approval mutated after acquire -> blocks adapter (0 calls!)
  // ---------------------------------------------------------------------------
  it('R10 — Approval bị thu hồi hoặc snapshot đổi nội dung trước lúc gửi PHẢI chặn (0 adapter calls)', async () => {
    (config as { databaseUrl: string }).databaseUrl = 'postgres://synthetic-r10';
    const pgDir = fs.mkdtempSync(path.join(os.tmpdir(), 'socgo-r10-'));
    const harness = await createPgliteHarness(pgDir);
    const poolSpy = vi.spyOn(pgClient, 'getPool').mockReturnValue(harness.pool as never);
    const emergSpy = vi.spyOn(emergencyService, 'readEmergencyStopState').mockResolvedValue({ state: 'inactive' });

    try {
      let adapterCalls = 0;
      await expect(
        runControlledExternalExecution({
          companyId: config.defaultCompanyId,
          action: 'facebook.publish_page',
          channel: 'facebook',
          senderAccountId: 'fb-r10',
          targetId: 'pg-r10',
          approvalDigest: 'dig-v1',
          businessRunKey: 'r10:snap-changed',
          workerId: 'w-r10',
          reverifyBeforeSend: async () => ({
            ok: false,
            code: 'APPROVAL_VERSION_MISMATCH',
            message: 'Caption đã thay đổi sau khi duyệt.',
          }),
          fromCachedResult: () => ({ ok: true }),
          toSuccessMeta: () => ({ payload: { ok: true } }),
          execute: async () => {
            adapterCalls += 1;
            return { ok: true };
          },
        } as never),
      ).rejects.toMatchObject({ code: 'APPROVAL_VERSION_MISMATCH' });
      expect(adapterCalls).toBe(0);
    } finally {
      poolSpy.mockRestore();
      emergSpy.mockRestore();
      await harness.pg.close();
      fs.rmSync(pgDir, { recursive: true, force: true });
    }
  });

  // ---------------------------------------------------------------------------
  // R11 — Channel / Account / Tenant PAUSE blocks manual & scheduled sends (0 calls!)
  // ---------------------------------------------------------------------------
  it('R11 — Tạm dừng kênh (Email/Zalo/Facebook pause) hoặc tài khoản paused PHẢI chặn thực thi ngay tại adapter (0 calls)', async () => {
    const emergSpy = vi.spyOn(emergencyService, 'readEmergencyStopState').mockResolvedValue({ state: 'inactive' });
    const emailSetSpy = vi
      .spyOn(emailRepo, 'getEmailSettings')
      .mockResolvedValue({ email_global_paused: true, email_tracking_base_url: '' });
    const zaloPauseSpy = vi.spyOn(zaloRepo, 'getGlobalPaused').mockResolvedValue(true);

    let calls = 0;
    try {
      // 1) Email global paused blocks even Director manual send!
      await expect(
        sendAccountEmail({
          account: { id: 'e-p1', company_id: config.defaultCompanyId, email: 'a@socgo.test', status: 'active', daily_limit: 50 } as unknown as EmailAccount,
          to: 'b@example.test',
          subject: 'Hello',
          html: '<p>Hello</p>',
          policyContext: {
            entryPoint: 'manual_api',
            action: 'email.manual_send',
            subject: buildDirectorSubject({ id: 'd1', email: 'd@socgo.vn', role: 'director', name: 'GĐ', companyId: config.defaultCompanyId }),
            executionControl: {
              transportOverride: async () => {
                calls += 1;
                return { messageId: 'never' };
              },
            },
          },
        }),
      ).rejects.toMatchObject({ code: 'CHANNEL_PAUSED' });

      // 2) Zalo global paused blocks manual send!
      await expect(
        zaloPersonalService.sendMessage('z-p1', 'u-p1', {
          content: 'Chào anh/chị',
          policyContext: {
            entryPoint: 'manual_api',
            subject: buildDirectorSubject({ id: 'd1', email: 'd@socgo.vn', role: 'director', name: 'GĐ', companyId: config.defaultCompanyId }),
            verifiedAccountOverride: { id: 'z-p1', company_id: config.defaultCompanyId, status: 'active' },
            executionControl: {
              adapterOverride: async () => {
                calls += 1;
                return { msgId: 'never' };
              },
            },
          },
        }),
      ).rejects.toThrow(/CHANNEL_PAUSED|tạm dừng/i);

      // 3) Facebook worker paused blocks publishToPage!
      pauseFacebookWorker('Paused for audit');
      const fbAcc = {
        id: 'fb-p1',
        company_id: config.defaultCompanyId,
        platform: 'facebook',
        platform_account_id: '103234235617073',
        enabled: true,
        daily_post_limit: 5,
      } as unknown as SocialAccount;
      const fbPost = {
        id: 'fbp-p1',
        platform: 'facebook',
        account_id: 'fb-p1',
        caption: 'Chào buổi sáng',
        media_urls: [],
        hashtags: [],
        approval_id: '10000000-0000-4000-8000-000000000011',
      } as unknown as SocialPost;
      const fbSnap = buildFacebookPostExecutionSnapshot({
        accountId: fbAcc.id,
        pageId: fbAcc.platform_account_id,
        post: fbPost,
      });
      const fbAppr: StoredApprovalRecord = {
        approval_id: fbPost.approval_id!,
        company_id: config.defaultCompanyId,
        kind: 'execution',
        version: 1,
        status: 'approved',
        snapshot: fbSnap,
        digest: computeExecutionSnapshotDigest(fbSnap),
        entity_type: 'social_post',
        entity_id: fbPost.id,
      };
      await expect(
        publishToPage(
          fbAcc,
          fbPost,
          { publishText: vi.fn(async () => { calls += 1; return { external_id: 'x', permalink_url: 'x', visibility_verified: true }; }) } as unknown as FacebookGraphClient,
          {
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
            approvalId: fbAppr.approval_id,
            approvedRecordOverride: fbAppr,
            executionControl: { runMockAdapter: true },
          },
        ),
      ).rejects.toThrow(/CHANNEL_PAUSED|tạm dừng/i);

      expect(calls).toBe(0);
    } finally {
      emergSpy.mockRestore();
      emailSetSpy.mockRestore();
      zaloPauseSpy.mockRestore();
    }
  });

  // ---------------------------------------------------------------------------
  // R12 — DB error or missing DB in production -> 0 adapter calls, NO RAM fallback!
  // ---------------------------------------------------------------------------
  it('R12 — Production thiếu DATABASE_URL hoặc DB lỗi khi acquire PHẢI fail-closed (0 adapter calls, không fallback RAM)', async () => {
    const emergSpy = vi.spyOn(emergencyService, 'readEmergencyStopState').mockResolvedValue({ state: 'inactive' });
    (config as { databaseUrl: string }).databaseUrl = '';
    process.env.SOCGO_ENV = 'production';
    process.env.DRY_RUN = 'false';

    let calls = 0;
    try {
      await expect(
        runControlledExternalExecution({
          companyId: config.defaultCompanyId,
          action: 'email.campaign_send',
          channel: 'email',
          senderAccountId: 'acc-prod-nodb',
          targetId: 'x@example.test',
          approvalDigest: 'dnodb',
          businessRunKey: 'r12:nodb',
          workerId: 'w-prod',
          fromCachedResult: () => ({ ok: true }),
          toSuccessMeta: () => ({ payload: { ok: true } }),
          execute: async () => {
            calls += 1;
            return { ok: true };
          },
        }),
      ).rejects.toMatchObject({ code: 'EXECUTION_DB_ERROR' });
      expect(calls).toBe(0);
    } finally {
      emergSpy.mockRestore();
    }
  });

  // ---------------------------------------------------------------------------
  // R13 & R14 — Browser: finish after lease expiry rejected; DB read error rejected (fail-closed!)
  // ---------------------------------------------------------------------------
  it('R13 & R14 — Browser: result sau hết hạn lease không ghi đè; lỗi đọc DB phải reject fail-closed (không coi expired=false)', async () => {
    (config as { databaseUrl: string }).databaseUrl = 'postgres://synthetic-r13';
    const pgDir = fs.mkdtempSync(path.join(os.tmpdir(), 'socgo-r13-'));
    const harness = await createPgliteHarness(pgDir);
    const poolSpy = vi.spyOn(pgClient, 'getPool').mockReturnValue(harness.pool as never);
    const emergSpy = vi.spyOn(emergencyService, 'readEmergencyStopState').mockResolvedValue({ state: 'inactive' });

    const postId = 'c0111111-1111-4111-8111-000000000013';
    const accId = 'c0222222-2222-4222-8222-000000000013';
    const jobId = 'c0333333-3333-4333-8333-000000000013';
    const apprId = 'c0444444-4444-4444-8444-000000000013';
    const targetUrl = 'https://www.facebook.com/groups/socgor13';

    const post = {
      id: postId,
      company_id: config.defaultCompanyId,
      code: 'MXH-R13',
      platform: 'facebook',
      account_id: accId,
      title: 'R13',
      caption: 'R13 browser test',
      hashtags: [],
      media_urls: [],
      status: 'scheduled',
      approval_id: apprId,
    } as unknown as SocialPost;
    const acc = {
      id: accId,
      company_id: config.defaultCompanyId,
      platform: 'facebook',
      account_type: 'profile',
      name: 'Nick R13',
      enabled: true,
      status: 'active',
      daily_post_limit: 5,
      posted_today: 0,
      last_posted_date: '',
    } as unknown as SocialAccount;
    const snap = buildBrowserJobExecutionSnapshot({ accountId: accId, targetUrl, post });
    const digest = computeExecutionSnapshotDigest(snap);

    const getPostSpy = vi.spyOn(socialRepo, 'getPost').mockResolvedValue(post);
    const getAccSpy = vi.spyOn(socialRepo, 'getAccount').mockResolvedValue(acc);
    const listAccsSpy = vi.spyOn(socialRepo, 'listAccounts').mockResolvedValue([acc]);
    const listPostsSpy = vi.spyOn(socialRepo, 'listPosts').mockResolvedValue([post]);
    const listTargetsSpy = vi.spyOn(socialRepo, 'listTargets').mockResolvedValue([]);
    const updAccSpy = vi.spyOn(socialRepo, 'updateAccount').mockResolvedValue(acc);
    const updPostSpy = vi.spyOn(socialRepo, 'updatePost').mockResolvedValue(post);

    const testRealPolicy = {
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
    const workerScope = {
      serviceScope: 'pc_worker' as const,
      companyId: config.defaultCompanyId,
      env: 'production' as const,
      allowedTools: ['browser'],
    };

    try {
      await harness.pg.query(
        `INSERT INTO public.approvals (id, company_id, title, status) VALUES ($1,$2,'Duyệt R13','approved')`,
        [apprId, config.defaultCompanyId],
      );
      await harness.pg.query(
        `INSERT INTO public.approval_execution_snapshots
           (approval_id, company_id, kind, entity_type, entity_id, version, status, snapshot_json, digest, approved_by_id, approved_by_name, approved_at)
         VALUES ($1,$2,'execution','social_post',$3,1,'approved',$4::jsonb,$5,'dir-1','GĐ',NOW())`,
        [apprId, config.defaultCompanyId, postId, JSON.stringify(snap), digest],
      );
      await harness.pg.query(
        `INSERT INTO public.social_browser_jobs
           (id, company_id, post_id, account_id, target_name, target_url, status, approval_id)
         VALUES ($1,$2,$3,$4,'Nhóm R13',$5,'queued',$6)`,
        [jobId, config.defaultCompanyId, postId, accId, targetUrl, apprId],
      );

      vi.useFakeTimers({ shouldAdvanceTime: true });
      vi.setSystemTime(new Date('2026-12-21T05:00:00Z'));

      const claimed = await claimBrowserJob('pc-r13', workerScope, { envPolicyOverride: testRealPolicy });
      expect(claimed.job?.id).toBe(jobId);
      const token = claimed.claim_token!;

      const auth = await authorizeBrowserJob(jobId, workerScope, {
        claimToken: token,
        payloadDigest: digest,
        envPolicyOverride: testRealPolicy,
      });
      expect(auth.allowed).toBe(true);

      // Verify Browser /authorize ALSO joined the PostgreSQL idempotency ledger & quota!
      const idemRows = await harness.pg.query<{ status: string }>(
        `SELECT status FROM public.execution_idempotency_records WHERE channel='browser' AND entity_id=$1`,
        [jobId],
      );
      expect(idemRows.rows.length).toBe(1);
      expect(idemRows.rows[0].status).toBe('executing');

      // R14: DB read error during expiry check MUST fail-closed (REJECT 503, NEVER treat expired=false!)
      const origQuery = harness.pool.query;
      let throwOnExpiry = true;
      poolSpy.mockReturnValue({
        ...harness.pool,
        query: async (sql: string, params?: unknown[]) => {
          if (throwOnExpiry && /lease_expires_at\s*<=\s*(?:now|clock_timestamp)\(\)/i.test(sql)) {
            throw new Error('DB_READ_FAILURE_SIMULATED');
          }
          return origQuery(sql, params);
        },
      } as never);
      const dbErrRes = await finishBrowserJob(
        jobId,
        { ok: true, url: `${targetUrl}/posts/999` },
        { workerScope, claimToken: token, payloadDigest: digest },
      );
      expect(dbErrRes.accepted).toBe(false);
      expect(dbErrRes.http_status).toBe(503);
      throwOnExpiry = false;
      poolSpy.mockReturnValue(harness.pool as never);

      // R13: Expire the lease in DB, then stale worker sends ok=true -> MUST NOT mark job 'done'!
      await harness.pg.query(
        `UPDATE public.social_browser_jobs SET lease_expires_at = NOW() - INTERVAL '5 minutes' WHERE id=$1`,
        [jobId],
      );
      const lateRes = await finishBrowserJob(
        jobId,
        { ok: true, url: `${targetUrl}/posts/999` },
        { workerScope, claimToken: token, payloadDigest: digest },
      );
      expect(lateRes.accepted).toBe(false);
      expect(lateRes.needs_reconciliation).toBe(true);
      const jobAfter = await harness.pg.query<{ status: string }>(
        `SELECT status FROM public.social_browser_jobs WHERE id=$1`,
        [jobId],
      );
      expect(jobAfter.rows[0].status).toBe('pending_review');
    } finally {
      vi.useRealTimers();
      poolSpy.mockRestore();
      emergSpy.mockRestore();
      getPostSpy.mockRestore();
      getAccSpy.mockRestore();
      listAccsSpy.mockRestore();
      listPostsSpy.mockRestore();
      listTargetsSpy.mockRestore();
      updAccSpy.mockRestore();
      updPostSpy.mockRestore();
      await harness.pg.close();
      fs.rmSync(pgDir, { recursive: true, force: true });
    }
  });

  // ---------------------------------------------------------------------------
  // R15 — Crash & restart BEFORE lease expiry -> periodic recovery catches it AFTER expiry (all companies)
  // ---------------------------------------------------------------------------
  it('R15 — Crash & restart TRƯỚC khi lease hết hạn vẫn được periodic recovery thu hồi thành unknown_result + incident sau khi quá hạn', async () => {
    (config as { databaseUrl: string }).databaseUrl = 'postgres://synthetic-r15';
    const pgDir = fs.mkdtempSync(path.join(os.tmpdir(), 'socgo-r15-'));
    const otherCompanyId = '99999999-9999-4999-8999-000000000015';
    let harness = await createPgliteHarness(pgDir);
    let poolSpy = vi.spyOn(pgClient, 'getPool').mockReturnValue(harness.pool as never);

    try {
      const slot = await acquireExecutionSlot({
        companyId: otherCompanyId,
        action: 'email.campaign_send',
        channel: 'email',
        senderAccountId: 'acc-r15',
        targetId: 'r15@example.test',
        approvalDigest: 'dr15',
        businessRunKey: 'r15:before-expiry',
        workerId: 'w-crash',
        leaseTtlMs: 60_000,
      });
      expect(slot.acquired).toBe(true);
      if (!slot.acquired) return;

      // Restart BEFORE lease expires -> startup recovery finds 0 expired rows!
      poolSpy.mockRestore();
      await harness.pg.close();
      memoryExecutionControlStore.clear();
      harness = await createPgliteHarness(pgDir);
      poolSpy = vi.spyOn(pgClient, 'getPool').mockReturnValue(harness.pool as never);

      const earlySweep = await recoverStaleExecutingSlots(undefined);
      expect(earlySweep.recoveredCount).toBe(0);

      // Now lease expires -> periodic sweep (covering ALL companies!) recovers it to unknown_result + opens incident!
      await harness.pg.query(
        `UPDATE public.execution_idempotency_records SET lease_expires_at = NOW() - INTERVAL '1 minute' WHERE id=$1`,
        [slot.record.id],
      );
      const laterSweep = await recoverStaleExecutingSlots(undefined);
      expect(laterSweep.recoveredCount).toBe(1);
      expect(laterSweep.incidentIds.length).toBe(1);

      const rec = await getExecutionIdempotencyRecord(otherCompanyId, slot.record.idempotency_key);
      expect(rec?.status).toBe('unknown_result');
    } finally {
      poolSpy.mockRestore();
      await harness.pg.close().catch(() => undefined);
      fs.rmSync(pgDir, { recursive: true, force: true });
    }
  });

  // ---------------------------------------------------------------------------
  // R16 — Incident API DTO Whitelist & Redaction: NEVER leak execution_token / secrets!
  // ---------------------------------------------------------------------------
  it('R16 — API /api/incidents KHÔNG trả execution_token, claim_token hay credentials/secret trong payload, error, URL và audit log', async () => {
    (config as { databaseUrl: string }).databaseUrl = 'postgres://synthetic-r16';
    const pgDir = fs.mkdtempSync(path.join(os.tmpdir(), 'socgo-r16-'));
    const harness = await createPgliteHarness(pgDir);
    const poolSpy = vi.spyOn(pgClient, 'getPool').mockReturnValue(harness.pool as never);

    try {
      const slot = await acquireExecutionSlot({
        companyId: config.defaultCompanyId,
        action: 'facebook.publish_page',
        channel: 'facebook',
        senderAccountId: 'fb-r16',
        targetId: 'pg-r16',
        approvalDigest: 'dr16',
        businessRunKey: 'r16:secret-test',
        workerId: 'w-r16',
      });
      if (!slot.acquired) throw new Error('expected slot');
      const rawExecToken = slot.executionToken;

      const comp = await completeExecutionSlot({
        companyId: config.defaultCompanyId,
        idempotencyKey: slot.record.idempotency_key,
        executionToken: rawExecToken,
        status: 'unknown_result',
        errorCode: 'NETWORK_TIMEOUT',
        errorMessage: 'Failed calling https://graph.facebook.com/v27.0/feed?access_token=EAAGSecretToken12345678901234567890123456789012345&password=SuperSecretPassword',
        evidence: {
          authorization: 'Bearer sk-proj-SensitiveSecretKey1234567890123456',
          url: 'https://graph.facebook.com/v27.0/me?access_token=EAAGSecretToken12345678901234567890123456789012345',
        },
      });
      expect(comp.incidentId).toBeTruthy();

      const token = makeDirectorToken();
      const detRes = await request(app)
        .get(`/api/incidents/${comp.incidentId}`)
        .set('Authorization', `Bearer ${token}`);
      expect(detRes.status).toBe(200);

      const rawJson = JSON.stringify(detRes.body);
      expect(detRes.body.data.idempotency_record.execution_token).toBeUndefined();
      expect(rawJson).not.toContain(rawExecToken);
      expect(rawJson).not.toContain('EAAGSecretToken');
      expect(rawJson).not.toContain('SuperSecretPassword');
      expect(rawJson).not.toContain('sk-proj-SensitiveSecretKey');
    } finally {
      poolSpy.mockRestore();
      await harness.pg.close();
      fs.rmSync(pgDir, { recursive: true, force: true });
    }
  });

  // ---------------------------------------------------------------------------
  // R17 — Two distinct legitimate occurrences execute; swapping senderAccountId CANNOT bypass ledger!
  // ---------------------------------------------------------------------------
  it('R17 — Hai occurrence hợp lệ khác nhau chạy bình thường (2 calls); đổi senderAccountId cùng occurrence KHÔNG thể bypass ledger', async () => {
    (config as { databaseUrl: string }).databaseUrl = 'postgres://synthetic-r17';
    const pgDir = fs.mkdtempSync(path.join(os.tmpdir(), 'socgo-r17-'));
    const harness = await createPgliteHarness(pgDir);
    const poolSpy = vi.spyOn(pgClient, 'getPool').mockReturnValue(harness.pool as never);
    const emergSpy = vi.spyOn(emergencyService, 'readEmergencyStopState').mockResolvedValue({ state: 'inactive' });

    try {
      // Swapping senderAccountId OR target casing for the SAME logical occurrence produces the SAME key!
      const keyAcc1 = buildServerIdempotencyKey({
        companyId: config.defaultCompanyId,
        action: 'email.campaign_send',
        channel: 'email',
        senderAccountId: 'acc-1',
        targetId: 'Khach@Example.TEST',
        approvalId: '10000000-0000-4000-8000-000000000017',
        approvalDigest: 'dig17',
        businessRunKey: 'email_camp:c17:step:1:to:khach@example.test',
      });
      const keyAcc2 = buildServerIdempotencyKey({
        companyId: config.defaultCompanyId,
        action: 'email.campaign_send',
        channel: 'email',
        senderAccountId: 'acc-2',
        targetId: 'khach@example.test',
        approvalId: '10000000-0000-4000-8000-000000000017',
        approvalDigest: 'dig17',
        businessRunKey: 'email_camp:c17:step:1:to:khach@example.test',
      });
      expect(keyAcc1).toBe(keyAcc2);

      // Two legitimate occurrences (e.g. step 1 & step 2) BOTH execute!
      let calls = 0;
      for (const step of [1, 2]) {
        await runControlledExternalExecution({
          companyId: config.defaultCompanyId,
          action: 'email.campaign_send',
          channel: 'email',
          senderAccountId: 'acc-1',
          targetId: 'khach@example.test',
          approvalDigest: `dig17_s${step}`,
          businessRunKey: `email_camp:c17:step:${step}:to:khach@example.test`,
          workerId: 'w-r17',
          fromCachedResult: () => ({ step }),
          toSuccessMeta: (r) => ({ externalId: `m${r.step}`, payload: r }),
          execute: async () => {
            calls += 1;
            return { step };
          },
        });
      }
      expect(calls).toBe(2);
    } finally {
      poolSpy.mockRestore();
      emergSpy.mockRestore();
      await harness.pg.close();
      fs.rmSync(pgDir, { recursive: true, force: true });
    }
  });

  // ---------------------------------------------------------------------------
  // R18 — Note-only reconcile blocked (proof required) & Cancelled incident is TERMINAL!
  // ---------------------------------------------------------------------------
  it('R18 — Đối soát chỉ có note thiếu bằng chứng nhà cung cấp bị từ chối; trạng thái cancelled là vĩnh viễn không thể hồi sinh retry', async () => {
    (config as { databaseUrl: string }).databaseUrl = 'postgres://synthetic-r18';
    const pgDir = fs.mkdtempSync(path.join(os.tmpdir(), 'socgo-r18-'));
    const harness = await createPgliteHarness(pgDir);
    const poolSpy = vi.spyOn(pgClient, 'getPool').mockReturnValue(harness.pool as never);

    try {
      const slot = await acquireExecutionSlot({
        companyId: config.defaultCompanyId,
        action: 'email.campaign_send',
        channel: 'email',
        senderAccountId: 'acc-r18',
        targetId: 'r18@example.test',
        approvalDigest: 'dr18',
        businessRunKey: 'r18:cancel-terminal',
        workerId: 'w-r18',
      });
      if (!slot.acquired) throw new Error('expected slot');
      const comp = await completeExecutionSlot({
        companyId: config.defaultCompanyId,
        idempotencyKey: slot.record.idempotency_key,
        executionToken: slot.executionToken,
        status: 'unknown_result',
        errorCode: 'TIMEOUT',
        errorMessage: 'Timeout R18',
      });

      const token = makeDirectorToken();

      // 1) Reconcile confirmed_not_sent with note ONLY (no structured provider evidence) -> 400!
      const noProofRes = await request(app)
        .post(`/api/incidents/${comp.incidentId}/reconcile`)
        .set('Authorization', `Bearer ${token}`)
        .send({
          decision: 'confirmed_not_sent',
          note: 'Tôi nghĩ là chưa gửi',
        });
      expect(noProofRes.status).toBe(400);

      // 2) Cancel incident -> terminal!
      const cancelRes = await request(app)
        .post(`/api/incidents/${comp.incidentId}/reconcile`)
        .set('Authorization', `Bearer ${token}`)
        .send({
          decision: 'cancel',
          note: 'Hủy chiến dịch này vĩnh viễn.',
        });
      expect(cancelRes.status).toBe(200);

      // 3) Attempting to acquire or authorize-retry on cancelled key MUST be rejected forever!
      const afterCancelSlot = await acquireExecutionSlot({
        companyId: config.defaultCompanyId,
        action: 'email.campaign_send',
        channel: 'email',
        senderAccountId: 'acc-r18',
        targetId: 'r18@example.test',
        approvalDigest: 'dr18',
        businessRunKey: 'r18:cancel-terminal',
        workerId: 'w-r18-2',
        allowAuthorizedRetry: true,
      });
      expect(afterCancelSlot.acquired).toBe(false);
      if (!afterCancelSlot.acquired) {
        expect(afterCancelSlot.reason_code).toBe('EXECUTION_CANCELLED');
      }
    } finally {
      poolSpy.mockRestore();
      await harness.pg.close();
      fs.rmSync(pgDir, { recursive: true, force: true });
    }
  });

  // ---------------------------------------------------------------------------
  // R19 — Real server-side controlled retry execution (POST /api/incidents/:id/execute-retry)
  //       WITHOUT any client allowAuthorizedRetry flag, checking LIVE current snapshot!
  // ---------------------------------------------------------------------------
  it('R19 — Đường retry thực tế phía server (/reconcile -> /authorize-retry -> /execute-retry): rebuild live snapshot, không nhận cờ bypass từ client, chạy đúng 1 lần cùng key', async () => {
    (config as { databaseUrl: string }).databaseUrl = 'postgres://synthetic-r19';
    const pgDir = fs.mkdtempSync(path.join(os.tmpdir(), 'socgo-r19-'));
    const harness = await createPgliteHarness(pgDir);
    const poolSpy = vi.spyOn(pgClient, 'getPool').mockReturnValue(harness.pool as never);
    const emergSpy = vi.spyOn(emergencyService, 'readEmergencyStopState').mockResolvedValue({ state: 'inactive' });

    const apprId = '10000000-0000-4000-8000-000000000019';
    const accId = '20000000-0000-4000-8000-000000000019';
    const postId = '30000000-0000-4000-8000-000000000019';
    const fbAcc = {
      id: accId,
      company_id: config.defaultCompanyId,
      platform: 'facebook',
      account_type: 'page',
      name: 'SocGO Official',
      platform_account_id: '103234235617073',
      connection_mode: 'api_token',
      connection_status: 'CONNECTED',
      encrypted_credentials: 'enc',
      enabled: true,
      auto_publish_enabled: true,
      daily_post_limit: 5,
      posted_today: 0,
      last_posted_date: '',
    } as unknown as SocialAccount;
    const fbPost = {
      id: postId,
      company_id: config.defaultCompanyId,
      code: 'MXH-R19',
      platform: 'facebook',
      account_id: accId,
      title: 'Bài đăng R19',
      caption: 'Nội dung sạch đã duyệt R19.',
      hashtags: ['#SocGO'],
      media_urls: [],
      status: 'unknown_result',
      approval_id: apprId,
    } as unknown as SocialPost;

    const snap = buildFacebookPostExecutionSnapshot({
      accountId: fbAcc.id,
      pageId: fbAcc.platform_account_id,
      post: fbPost,
    });
    const digest = computeExecutionSnapshotDigest(snap);

    const getPostSpy = vi.spyOn(socialRepo, 'getPost').mockResolvedValue(fbPost);
    const getAccSpy = vi.spyOn(socialRepo, 'getAccount').mockResolvedValue(fbAcc);

    try {
      await harness.pg.query(
        `INSERT INTO public.approvals (id, company_id, title, status) VALUES ($1,$2,'Duyệt R19','approved')`,
        [apprId, config.defaultCompanyId],
      );
      await harness.pg.query(
        `INSERT INTO public.approval_execution_snapshots
           (approval_id, company_id, kind, entity_type, entity_id, version, status, snapshot_json, digest, approved_by_id, approved_by_name, approved_at)
         VALUES ($1,$2,'execution','social_post',$3,1,'approved',$4::jsonb,$5,'dir-1','GĐ',NOW())`,
        [apprId, config.defaultCompanyId, postId, JSON.stringify(snap), digest],
      );

      // Attempt 1 fails with timeout -> unknown_result + open incident
      await expect(
        runControlledExternalExecution({
          companyId: config.defaultCompanyId,
          action: 'facebook.publish_page',
          channel: 'facebook',
          senderAccountId: accId,
          targetId: fbAcc.platform_account_id,
          approvalId: apprId,
          approvalDigest: digest,
          entityType: 'social_post',
          entityId: postId,
          businessRunKey: `social_post:facebook:${postId}`,
          workerId: 'fb-w1',
          fromCachedResult: () => ({ id: '' }),
          toSuccessMeta: (r) => ({ externalId: r.id, payload: r }),
          execute: async () => {
            throw new Error('ETIMEDOUT contacting Meta Graph API');
          },
        }),
      ).rejects.toThrow(/ETIMEDOUT/);

      const listed = await listIncidents(config.defaultCompanyId, { status: 'open' });
      expect(listed.incidents.length).toBe(1);
      const incidentId = listed.incidents[0].id;
      const token = makeDirectorToken();

      // Reconcile with provider proof
      const recRes = await request(app)
        .post(`/api/incidents/${incidentId}/reconcile`)
        .set('Authorization', `Bearer ${token}`)
        .send({
          decision: 'confirmed_not_sent',
          note: 'Kiểm tra Fanpage Socgo không thấy bài MXH-R19.',
          evidence: VALID_NOT_SENT_PROOF,
        });
      expect(recRes.status).toBe(200);

      // If live post caption mutated AFTER approval -> authorize-retry MUST REJECT (rebuild live snapshot!)
      const mutatedPost = { ...fbPost, caption: 'Nội dung BỊ SỬA TRÁI PHÉP sau khi duyệt!' };
      getPostSpy.mockResolvedValueOnce(mutatedPost as SocialPost);
      const authMutated = await request(app)
        .post(`/api/incidents/${incidentId}/authorize-retry`)
        .set('Authorization', `Bearer ${token}`)
        .send({ note: 'Thử cấp phép khi bài đã bị sửa' });
      expect(authMutated.status).toBe(403);

      // Restore exact approved post -> authorize-retry SUCCEEDS and issues single-use server grant!
      getPostSpy.mockResolvedValue(fbPost);
      const authOk = await request(app)
        .post(`/api/incidents/${incidentId}/authorize-retry`)
        .set('Authorization', `Bearer ${token}`)
        .send({ note: 'Bài viết khớp bản duyệt, cấp phép chạy lại 1 lượt.' });
      expect(authOk.status).toBe(200);
      expect(authOk.body.data.retry_grant_id).toBeTruthy();
      expect(authOk.body.data.grant_token).toBeUndefined();

      // Server-side execute-retry endpoint exists and executes via server-bound grant (NOT client boolean!)
      const execRes = await request(app)
        .post(`/api/incidents/${incidentId}/execute-retry`)
        .set('Authorization', `Bearer ${token}`)
        .send({ note: 'Thực thi lại bài đã được cấp phép' });
      expect(execRes.status).toBe(200);
      expect(execRes.body.data.ok).toBe(true);
      expect(execRes.body.data.attempt_no).toBe(2);
    } finally {
      poolSpy.mockRestore();
      emergSpy.mockRestore();
      getPostSpy.mockRestore();
      getAccSpy.mockRestore();
      await harness.pg.close();
      fs.rmSync(pgDir, { recursive: true, force: true });
    }
  });
});
