/**
 * SOCGO AI CEO 2.0 — Step 08/48:
 * Incident Control, PostgreSQL Idempotency Engine, Atomic Quota/Cooldown/Budget,
 * Reconciliation Lifecycle, Durable Browser Leases & B08.0 Draft-Only Fail-Closed Verification.
 *
 * Strictly local, zero real network/AI/SMTP/Zalo/Meta/TikTok/YouTube/Browser calls.
 * Uses real embedded PostgreSQL SQL engine (PGlite WASM) running migrations 067 + 068
 * alongside mock adapters to verify real SQL constraints, transactions, and restart durability.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { app } from '../src/index.js';
import { config } from '../src/config.js';
import { repo } from '../src/db/index.js';
import * as pgClient from '../src/db/pgClient.js';
import * as emergencyService from '../src/emergency/emergencyService.js';
import { signJwt } from '../src/middleware/auth.js';
import {
  approvalSnapshotStore,
  computeExecutionSnapshotDigest,
  type StoredApprovalRecord,
} from '../src/policy/approvalBinding.js';
import {
  buildBrowserJobExecutionSnapshot,
  buildFacebookPostExecutionSnapshot,
  buildVideoPostExecutionSnapshot,
} from '../src/policy/executionSnapshotBuilders.js';
import { buildExecutionSnapshot } from '../src/policy/approvalBinding.js';
import {
  loadServerTaskChannelEvidences,
  loadTaskChannelEvidencesForGate,
  taskExecutionManifestStore,
} from '../src/policy/taskEvidenceLoader.js';
import {
  computeTaskOutputHash,
  verifyTaskCompletionEvidence,
} from '../src/policy/taskVerification.js';
import {
  buildScheduledDelegationSubject,
  buildDirectorSubject,
} from '../src/policy/policyEngine.js';
import {
  acquireExecutionSlot,
  buildServerIdempotencyKey,
  completeExecutionSlot,
  createVerifiedPreSendError,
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
import { zaloPersonalService } from '../src/zalo/zaloPersonalService.js';
import { publishToPage } from '../src/social/facebookPublisher.js';
import { publishYouTube, publishTikTok } from '../src/social/videoPublishers.js';
import type { FacebookGraphClient } from '../src/social/facebookGraphClient.js';
import {
  authorizeBrowserJob,
  claimBrowserJob,
  clearInMemoryBrowserLeasesForTest,
  finishBrowserJob,
} from '../src/social/browserJobs.js';
import { socialRepo } from '../src/social/socialRepo.js';
import { assetRepo } from '../src/assets/assetRepo.js';
import type { EmailAccount } from '../src/email/types.js';
import type { SocialAccount, SocialPost } from '../src/social/types.js';
import type { Task, TaskRun } from '../src/types.js';

const MIGRATION_067_PATH = path.resolve(__dirname, '../db/067_approval_execution_snapshots.sql');
const MIGRATION_068_PATH = path.resolve(__dirname, '../db/068_idempotency_quota_incidents.sql');
const MIGRATION_069_PATH = path.resolve(__dirname, '../db/069_step08_1_hardening.sql');
const MIGRATION_070_PATH = path.resolve(__dirname, '../db/070_step08_2_hardening.sql');
const MIGRATION_071_PATH = path.resolve(__dirname, '../db/071_step08_3_hardening.sql');
const MIGRATION_072_PATH = path.resolve(__dirname, '../db/072_step08_4_hardening.sql');
const MIGRATION_073_PATH = path.resolve(__dirname, '../db/073_step08_5_hardening.sql');
const MIGRATION_074_PATH = path.resolve(__dirname, '../db/074_step08_6_hardening.sql');
const MIGRATION_075_PATH = path.resolve(__dirname, '../db/075_step08_7_hardening.sql');

/**
 * Creates a real PGlite-backed pg.Pool shim with serialized connection mutex so concurrent
 * `Promise.all` Workers execute true atomic PostgreSQL BEGIN/FOR UPDATE/COMMIT transactions.
 */
async function createPglitePoolHarness(pgDir: string) {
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
  await pg.exec(fs.readFileSync(MIGRATION_070_PATH, 'utf8'));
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
  await pg.query(
    `INSERT INTO public.company_settings (company_id, email_global_paused, zalo_global_paused, emergency_stop)
     VALUES ($1, FALSE, FALSE, FALSE) ON CONFLICT (company_id) DO NOTHING`,
    [config.defaultCompanyId],
  );

  // Serialize transactional connections (equivalent to pg.Pool max=1) so BEGIN/COMMIT never interleave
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

function makeDirectorToken(companyId = config.defaultCompanyId, role: 'director' | 'viewer' = 'director') {
  return signJwt({
    id: role === 'director' ? 'dir-b08-verified' : 'viewer-b08',
    email: role === 'director' ? 'giamdoc@socgo.vn' : 'viewer@socgo.vn',
    role,
    name: role === 'director' ? 'Giám đốc SocGO' : 'Người xem',
    companyId,
  });
}

describe('SOCGO AI CEO 2.0 — Step 08/48 (Idempotency, Quota, Incidents, Reconciliation & B08.0)', () => {
  let prevSocgoEnv: string | undefined;
  let prevDryRun: string | undefined;

  beforeEach(() => {
    prevSocgoEnv = process.env.SOCGO_ENV;
    prevDryRun = process.env.SOCGO_DRY_RUN;
    process.env.SOCGO_ENV = 'sandbox';
    process.env.SOCGO_DRY_RUN = 'true';
    memoryExecutionControlStore.clear();
    approvalSnapshotStore.clear();
    taskExecutionManifestStore.clear();
    clearInMemoryBrowserLeasesForTest();
  });

  afterEach(() => {
    if (prevSocgoEnv === undefined) delete process.env.SOCGO_ENV;
    else process.env.SOCGO_ENV = prevSocgoEnv;
    if (prevDryRun === undefined) delete process.env.SOCGO_DRY_RUN;
    else process.env.SOCGO_DRY_RUN = prevDryRun;
  });

  // ===========================================================================
  // B08.0 — DRAFT_ONLY DB ERROR MUST FAIL-CLOSED ACROSS ALL 4 GATES
  // ===========================================================================

  it('B08.0-1 — Lỗi DB khi đọc manifest của phiếu draft_only phải BLOCKED ở mọi cổng nghiệm thu (Verifier, Manual Review, Reviewer, CEO, AssetRepo)', async () => {
    const prevDbUrl = config.databaseUrl;
    const prevJwt = config.jwtSecret;
    const prevWorkerToken = config.workerToken;
    (config as { databaseUrl: string }).databaseUrl = 'postgres://synthetic-b08-err';
    (config as { jwtSecret: string }).jwtSecret = prevJwt || 'synthetic-b08-jwt';
    (config as { workerToken: string }).workerToken = prevWorkerToken || 'synthetic-b08-worker';

    const taskId = '11111111-1111-4111-8111-000000b08001';
    const runId = '22222222-2222-4222-8222-000000b08001';
    const outputText = 'Bản nháp bài viết sản phẩm SocGO hoàn chỉnh cho Giám đốc xem trước.';

    const draftTask = {
      id: taskId,
      project_id: '33333333-3333-4333-8333-000000b08001',
      code: 'SG-B080',
      title: 'Viết bản nháp bài giới thiệu SocGO',
      goal: 'Soạn nháp nội dung',
      expected_output: 'Bản nháp sẵn sàng',
      acceptance_criteria: '',
      task_category: 'content',
      tools: ['content'],
      output_mode: 'draft_only' as const,
      output_text: outputText,
      output_files: [],
      status: 'REVIEWING',
    } as unknown as Task;
    const outputHash = computeTaskOutputHash(draftTask);

    const validRun = {
      id: runId,
      task_id: taskId,
      attempt: 1,
      status: 'succeeded',
      output_text: outputText,
    } as unknown as TaskRun;

    // Simulate PostgreSQL failure on manifest table lookup
    const poolSpy = vi.spyOn(pgClient, 'getPool').mockReturnValue({
      query: vi.fn().mockRejectedValue(new Error('PGRST_CONN_LOST: manifest table unreachable')),
    } as never);
    const getTaskSpy = vi.spyOn(repo, 'getTask').mockResolvedValue(draftTask);
    const getSettingsSpy = vi.spyOn(repo, 'getSettings').mockResolvedValue({ max_rework: 2 } as never);
    const createApprSpy = vi.spyOn(repo, 'createApproval').mockResolvedValue({ id: 'esc-b080' } as never);
    const listRunsSpy = vi.spyOn(repo, 'listTaskRuns').mockResolvedValue([validRun]);
    const updTaskSpy = vi.spyOn(repo, 'updateTask').mockResolvedValue(draftTask);
    const addLogSpy = vi.spyOn(repo, 'addTaskLog').mockResolvedValue({} as never);
    const listPostsSpy = vi.spyOn(socialRepo, 'listPosts').mockResolvedValue([]);
    const createAssetSpy = vi.spyOn(assetRepo, 'create').mockResolvedValue({} as never);

    try {
      // 1. Evidence loader explicitly distinguishes db_error
      const loaded = await loadTaskChannelEvidencesForGate(draftTask.id, 'draft_only');
      expect(loaded.lookupError).toBe(true);
      expect(loaded.manifestLookupState).toBe('db_error');

      // 2. Direct verifier MUST BLOCK even though output_mode === 'draft_only'!
      const directVerify = verifyTaskCompletionEvidence(draftTask, {
        channelEvidences: loaded.evidences,
        expectedTargets: loaded.expectedTargets,
        expectedTargetCount: loaded.expectedTargetCount,
        evidenceLookupError: loaded.lookupError,
        missingApprovalManifest: loaded.missingApprovalManifest,
        manifestOutputMode: loaded.manifestOutputMode,
      });
      expect(directVerify.passed).toBe(false);
      expect(directVerify.reason_code).toBe('EVIDENCE_LOOKUP_ERROR');

      // 3. Manual Director review route -> HTTP 400 BLOCKED (EVIDENCE_LOOKUP_ERROR)
      const dirToken = makeDirectorToken();
      const manualRes = await request(app)
        .post(`/api/tasks/${taskId}/review`)
        .set('Authorization', `Bearer ${dirToken}`)
        .send({ pass: true, note: 'Duyệt thử khi DB manifest lỗi' });
      expect(manualRes.status).toBe(400);
      expect(manualRes.body.error?.code).toBe('EVIDENCE_LOOKUP_ERROR');

      // 4. AI Reviewer route -> BLOCKED (cannot mark COMPLETED)
      const revRes = await request(app)
        .post(`/api/worker/tasks/${taskId}/review`)
        .set('x-worker-token', config.workerToken)
        .set('x-socgo-env', 'sandbox')
        .send({
          pass: true,
          note: 'OK',
          actor: 'AI Reviewer',
          runOk: true,
          output_hash: outputHash,
          run_id: runId,
          attempt: 1,
        });
      expect(revRes.status).toBe(200);
      expect(revRes.body.verification?.passed).toBe(false);
      expect(revRes.body.verification?.reason_code).toBe('EVIDENCE_LOOKUP_ERROR');
      expect(updTaskSpy).toHaveBeenLastCalledWith(
        taskId,
        expect.objectContaining({ status: 'BLOCKED' }),
      );

      // 5. AI CEO review submit route -> BLOCKED
      (draftTask as { status: string }).status = 'CEO_REVIEW';
      const ceoRes = await request(app)
        .post('/api/worker/ceo-review/submit')
        .set('x-worker-token', config.workerToken)
        .set('x-socgo-env', 'sandbox')
        .send({
          groupKey: 'b080-group',
          director_report: 'Báo cáo nghiệm thu thử khi DB manifest lỗi.',
          runOk: true,
          decisions: [
            {
              task_id: taskId,
              decision: 'approve',
              note: 'Tốt',
              score: 95,
              runOk: true,
              output_hash: outputHash,
              run_id: runId,
              attempt: 1,
            },
          ],
        });
      expect(ceoRes.status).toBe(200);
      expect(ceoRes.body.approvedCount).toBe(0);
      expect(updTaskSpy).toHaveBeenLastCalledWith(
        taskId,
        expect.objectContaining({
          status: 'BLOCKED',
          ceo_review_note: expect.stringContaining('EVIDENCE_LOOKUP_ERROR'),
        }),
      );

      // 6. AssetRepo gate -> refuses to save assets when manifest DB errors!
      const savedAssets = await assetRepo.saveFromApprovedTask(draftTask);
      expect(savedAssets).toEqual([]);
      expect(createAssetSpy).not.toHaveBeenCalled();
    } finally {
      poolSpy.mockRestore();
      getTaskSpy.mockRestore();
      getSettingsSpy.mockRestore();
      createApprSpy.mockRestore();
      listRunsSpy.mockRestore();
      updTaskSpy.mockRestore();
      addLogSpy.mockRestore();
      listPostsSpy.mockRestore();
      createAssetSpy.mockRestore();
      (config as { databaseUrl: string }).databaseUrl = prevDbUrl;
      (config as { jwtSecret: string }).jwtSecret = prevJwt;
      (config as { workerToken: string }).workerToken = prevWorkerToken;
    }
  });

  it('B08.0-2 — Truy vấn DB thành công và không có manifest (verified_none): phiếu draft_only hợp lệ vẫn PASS bình thường', async () => {
    const prevDbUrl = config.databaseUrl;
    (config as { databaseUrl: string }).databaseUrl = 'postgres://synthetic-b08-ok';
    const pgDir = fs.mkdtempSync(path.join(os.tmpdir(), 'socgo-b080-clean-'));
    const harness = await createPglitePoolHarness(pgDir);
    const poolSpy = vi.spyOn(pgClient, 'getPool').mockReturnValue(harness.pool as never);
    const listPostsSpy = vi.spyOn(socialRepo, 'listPosts').mockResolvedValue([]);

    try {
      const draftTask = {
        id: '11111111-1111-4111-8111-000000b08002',
        code: 'SG-B080-OK',
        title: 'Viết bản nháp bài blog tuần mới',
        goal: 'Soạn nháp nội dung',
        expected_output: 'Bản nháp',
        acceptance_criteria: '',
        task_category: 'content',
        tools: ['content'],
        output_mode: 'draft_only' as const,
        output_text: 'Nội dung bản nháp blog SocGO đầy đủ, sạch chỉ dẫn nội bộ.',
        output_files: [],
        status: 'REVIEWING',
      } as unknown as Task;

      const loaded = await loadTaskChannelEvidencesForGate(draftTask.id, 'draft_only');
      expect(loaded.lookupError).toBe(false);
      expect(loaded.manifestLookupState).toBe('verified_none');
      expect(loaded.manifestOutputMode).toBeNull();

      const verify = verifyTaskCompletionEvidence(draftTask, {
        channelEvidences: loaded.evidences,
        expectedTargets: loaded.expectedTargets,
        expectedTargetCount: loaded.expectedTargetCount,
        evidenceLookupError: loaded.lookupError,
        missingApprovalManifest: loaded.missingApprovalManifest,
        manifestOutputMode: loaded.manifestOutputMode,
      });
      expect(verify.passed).toBe(true);
      expect(verify.reason_code).toBe('VERIFIED');
    } finally {
      poolSpy.mockRestore();
      listPostsSpy.mockRestore();
      await harness.pg.close();
      fs.rmSync(pgDir, { recursive: true, force: true });
      (config as { databaseUrl: string }).databaseUrl = prevDbUrl;
    }
  });

  // ===========================================================================
  // B08.1 & B08.5 #1 — TWO COMPETING WORKERS EXECUTE ONLY ONCE ACROSS CHANNELS
  // ===========================================================================

  it('B08.5 #1 — Hai Worker cạnh tranh trên cùng việc thực thi (Email, Zalo, Facebook, YouTube, TikTok): chỉ 1 Worker gọi adapter, trùng trả kết quả đã ghi nhận', async () => {
    const prevDbUrl = config.databaseUrl;
    (config as { databaseUrl: string }).databaseUrl = 'postgres://synthetic-b08-race';
    const pgDir = fs.mkdtempSync(path.join(os.tmpdir(), 'socgo-b081-race-'));
    const harness = await createPglitePoolHarness(pgDir);
    const poolSpy = vi.spyOn(pgClient, 'getPool').mockReturnValue(harness.pool as never);
    const emergSpy = vi.spyOn(emergencyService, 'readEmergencyStopState').mockResolvedValue({ state: 'inactive' });

    // Create a tiny real video file inside configured uploadsDir for YouTube/TikTok upload snapshot verification
    const prevUploads = config.uploadsDir;
    (config as { uploadsDir: string }).uploadsDir = pgDir;
    const tmpVid = path.join(pgDir, 'demo_video.mp4');
    fs.writeFileSync(tmpVid, Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32]));

    try {
      // Verify deterministic key ignores workerId/retry
      const k1 = buildServerIdempotencyKey({
        companyId: config.defaultCompanyId,
        action: 'email.campaign_send',
        channel: 'email',
        senderAccountId: 'acc-1',
        targetId: 'khach@example.test',
        approvalId: 'aaaa1111-1111-4111-8111-000000000001',
        approvalDigest: 'digest_abc',
        businessRunKey: 'email_camp:c1:step:1:to:khach@example.test',
      });
      const k2 = buildServerIdempotencyKey({
        companyId: config.defaultCompanyId,
        action: 'email.campaign_send',
        channel: 'email',
        senderAccountId: 'acc-1',
        targetId: 'khach@example.test',
        approvalId: 'aaaa1111-1111-4111-8111-000000000001',
        approvalDigest: 'digest_abc',
        businessRunKey: 'email_camp:c1:step:1:to:khach@example.test',
      });
      expect(k1).toBe(k2);

      // 1) EMAIL: 2 competing Workers -> 1 SMTP call; 3rd call returns cached messageId
      const emailAcc = {
        id: 'acc-email-b08',
        company_id: config.defaultCompanyId,
        email: 'sales@socgo.test',
        display_name: 'SocGO Sales',
        status: 'active',
        daily_limit: 50,
      } as unknown as EmailAccount;
      const emailSnap = buildExecutionSnapshot({
        action: 'email.campaign_send',
        channel: 'email',
        entityType: 'email_campaign',
        entityId: 'camp-e1',
        senderAccountId: emailAcc.id,
        targetIds: ['khach@example.test'],
        emailSubject: 'Chào anh/chị từ SocGO',
        emailText: 'Nội dung email sạch cho khách hàng.',
        emailHtml: '<p>Nội dung email sạch cho khách hàng.</p>',
      });
      const emailAppr: StoredApprovalRecord = {
        approval_id: 'aaaa1111-1111-4111-8111-000000000010',
        company_id: config.defaultCompanyId,
        kind: 'execution',
        version: 1,
        status: 'approved',
        snapshot: emailSnap,
        digest: computeExecutionSnapshotDigest(emailSnap),
        entity_type: 'email_campaign',
        entity_id: 'camp-e1',
      };
      const emailSubj = buildScheduledDelegationSubject({
        serviceId: 'email_scheduler',
        companyId: config.defaultCompanyId,
        tool: 'email',
        delegationRecordId: 'camp-e1',
        allowedSenderAccountIds: [emailAcc.id],
        allowedTargetIds: ['khach@example.test'],
        active: true,
      });

      let emailSendCalls = 0;
      const slowSmtp = async () => {
        emailSendCalls += 1;
        await new Promise((r) => setTimeout(r, 40));
        return { messageId: '<msg-b08-once@socgo.test>' };
      };
      const [eA, eB] = await Promise.allSettled([
        sendAccountEmail({
          account: emailAcc,
          to: 'khach@example.test',
          subject: 'Chào anh/chị từ SocGO',
          text: 'Nội dung email sạch cho khách hàng.',
          html: '<p>Nội dung email sạch cho khách hàng.</p>',
          policyContext: {
            entryPoint: 'scheduler',
            action: 'email.campaign_send',
            entityType: 'email_campaign',
            entityId: 'camp-e1',
            subject: emailSubj,
            approvalId: emailAppr.approval_id,
            approvedRecordOverride: emailAppr,
            executionControl: {
              businessRunKey: 'email_camp:camp-e1:step:1:to:khach@example.test',
              workerId: 'worker-email-A',
              transportOverride: slowSmtp,
            },
          },
        }),
        sendAccountEmail({
          account: emailAcc,
          to: 'khach@example.test',
          subject: 'Chào anh/chị từ SocGO',
          text: 'Nội dung email sạch cho khách hàng.',
          html: '<p>Nội dung email sạch cho khách hàng.</p>',
          policyContext: {
            entryPoint: 'scheduler',
            action: 'email.campaign_send',
            entityType: 'email_campaign',
            entityId: 'camp-e1',
            subject: emailSubj,
            approvalId: emailAppr.approval_id,
            approvedRecordOverride: emailAppr,
            executionControl: {
              businessRunKey: 'email_camp:camp-e1:step:1:to:khach@example.test',
              workerId: 'worker-email-B',
              transportOverride: slowSmtp,
            },
          },
        }),
      ]);
      expect(emailSendCalls).toBe(1);
      const fulfilledEmail = [eA, eB].filter((r) => r.status === 'fulfilled');
      const rejectedEmail = [eA, eB].filter((r) => r.status === 'rejected');
      expect(fulfilledEmail.length).toBe(1);
      expect(rejectedEmail.length).toBe(1);
      expect((rejectedEmail[0] as PromiseRejectedResult).reason?.code).toBe('IDEMPOTENT_IN_FLIGHT');

      // Subsequent duplicate call by a different Worker returns cached result with 0 extra SMTP calls!
      const emailDup = await sendAccountEmail({
        account: emailAcc,
        to: 'khach@example.test',
        subject: 'Chào anh/chị từ SocGO',
        text: 'Nội dung email sạch cho khách hàng.',
        html: '<p>Nội dung email sạch cho khách hàng.</p>',
        policyContext: {
          entryPoint: 'scheduler',
          action: 'email.campaign_send',
          entityType: 'email_campaign',
          entityId: 'camp-e1',
          subject: emailSubj,
          approvalId: emailAppr.approval_id,
          approvedRecordOverride: emailAppr,
          executionControl: {
            businessRunKey: 'email_camp:camp-e1:step:1:to:khach@example.test',
            workerId: 'worker-email-C',
            transportOverride: slowSmtp,
          },
        },
      });
      expect(emailDup.messageId).toBe('<msg-b08-once@socgo.test>');
      expect(emailSendCalls).toBe(1);

      // 2) ZALO: 2 competing Workers -> 1 SDK call
      const zaloSnap = buildExecutionSnapshot({
        action: 'zalo.direct_message',
        channel: 'zalo',
        entityType: 'zalo_campaign',
        entityId: 'camp-z1',
        senderAccountId: 'zalo-acc-1',
        targetIds: ['uid_999'],
        contentText: 'Chào chị Tuyết, SocGO gửi lời chào buổi sáng.',
      });
      const zaloAppr: StoredApprovalRecord = {
        approval_id: 'aaaa1111-1111-4111-8111-000000000011',
        company_id: config.defaultCompanyId,
        kind: 'execution',
        version: 1,
        status: 'approved',
        snapshot: zaloSnap,
        digest: computeExecutionSnapshotDigest(zaloSnap),
        entity_type: 'zalo_campaign',
        entity_id: 'camp-z1',
      };
      const zaloSubj = buildScheduledDelegationSubject({
        serviceId: 'zalo_scheduler',
        companyId: config.defaultCompanyId,
        tool: 'zalo',
        delegationRecordId: 'camp-z1',
        allowedSenderAccountIds: ['zalo-acc-1'],
        allowedTargetIds: ['uid_999'],
        active: true,
      });
      let zaloCalls = 0;
      const slowZalo = async () => {
        zaloCalls += 1;
        await new Promise((r) => setTimeout(r, 35));
        return { msgId: 'zalo-msg-001' };
      };
      await Promise.allSettled([
        zaloPersonalService.sendMessage('zalo-acc-1', 'uid_999', {
          content: 'Chào chị Tuyết, SocGO gửi lời chào buổi sáng.',
          policyContext: {
            entryPoint: 'scheduler',
            subject: zaloSubj,
            approvalId: zaloAppr.approval_id,
            approvedRecordOverride: zaloAppr,
            entityType: 'zalo_campaign',
            entityId: 'camp-z1',
            verifiedAccountOverride: { id: 'zalo-acc-1', company_id: config.defaultCompanyId, status: 'active' },
            executionControl: {
              businessRunKey: 'zalo_camp:camp-z1:slot:0:to:uid_999',
              workerId: 'zalo-worker-1',
              adapterOverride: slowZalo,
            },
          },
        }),
        zaloPersonalService.sendMessage('zalo-acc-1', 'uid_999', {
          content: 'Chào chị Tuyết, SocGO gửi lời chào buổi sáng.',
          policyContext: {
            entryPoint: 'scheduler',
            subject: zaloSubj,
            approvalId: zaloAppr.approval_id,
            approvedRecordOverride: zaloAppr,
            entityType: 'zalo_campaign',
            entityId: 'camp-z1',
            verifiedAccountOverride: { id: 'zalo-acc-1', company_id: config.defaultCompanyId, status: 'active' },
            executionControl: {
              businessRunKey: 'zalo_camp:camp-z1:slot:0:to:uid_999',
              workerId: 'zalo-worker-2',
              adapterOverride: slowZalo,
            },
          },
        }),
      ]);
      expect(zaloCalls).toBe(1);

      // 3) FACEBOOK: 2 competing Workers -> 1 Graph publishText call
      const fbAcc = {
        id: 'acc-fb-b08',
        company_id: config.defaultCompanyId,
        platform: 'facebook',
        account_type: 'page',
        name: 'SocGO Official',
        platform_account_id: '103234235617073',
        enabled: true,
        graph_api_version: 'v27.0',
      } as unknown as SocialAccount;
      const fbPost = {
        id: 'post-fb-b08',
        platform: 'facebook',
        account_id: fbAcc.id,
        title: 'Thông báo SocGO',
        caption: 'Chào tuần mới cùng dịch vụ đưa đón sân bay SocGO!',
        hashtags: ['#SocGO'],
        media_urls: [],
        approval_id: 'aaaa1111-1111-4111-8111-000000000012',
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
      const fbSubj = buildScheduledDelegationSubject({
        serviceId: 'facebook_scheduler',
        companyId: config.defaultCompanyId,
        tool: 'facebook',
        delegationRecordId: fbPost.id,
        allowedSenderAccountIds: [fbAcc.id],
        allowedTargetIds: [fbAcc.platform_account_id],
        active: true,
      });
      let fbCalls = 0;
      const mockFbClient = {
        publishText: vi.fn(async () => {
          fbCalls += 1;
          await new Promise((r) => setTimeout(r, 35));
          return {
            external_id: '103234235617073_999888',
            permalink_url: 'https://www.facebook.com/103234235617073/posts/999888',
            visibility_verified: true,
          };
        }),
      } as unknown as FacebookGraphClient;

      await Promise.allSettled([
        publishToPage(fbAcc, fbPost, mockFbClient, {
          entryPoint: 'scheduler',
          subject: fbSubj,
          approvalId: fbAppr.approval_id,
          approvedRecordOverride: fbAppr,
          executionControl: {
            businessRunKey: `fb_post:${fbPost.id}`,
            workerId: 'fb-worker-1',
            runMockAdapter: true,
          },
        }),
        publishToPage(fbAcc, fbPost, mockFbClient, {
          entryPoint: 'scheduler',
          subject: fbSubj,
          approvalId: fbAppr.approval_id,
          approvedRecordOverride: fbAppr,
          executionControl: {
            businessRunKey: `fb_post:${fbPost.id}`,
            workerId: 'fb-worker-2',
            runMockAdapter: true,
          },
        }),
      ]);
      expect(fbCalls).toBe(1);

      // 4) YOUTUBE & TIKTOK: 2 competing Workers each -> strictly 1 mock upload per platform
      for (const platform of ['youtube', 'tiktok'] as const) {
        const vidAcc = {
          id: `acc-${platform}-b08`,
          company_id: config.defaultCompanyId,
          platform,
          account_type: 'channel',
          name: `SocGO ${platform}`,
          platform_account_id: `ch_${platform}_01`,
          enabled: true,
        } as unknown as SocialAccount;
        const vidPost = {
          id: `post-${platform}-b08`,
          platform,
          account_id: vidAcc.id,
          title: `Video giới thiệu SocGO trên ${platform}`,
          caption: 'Đặt xe sân bay chuẩn giờ cùng SocGO.',
          hashtags: ['#SocGO'],
          media_urls: [tmpVid],
          approval_id:
            platform === 'youtube'
              ? 'aaaa1111-1111-4111-8111-000000000013'
              : 'aaaa1111-1111-4111-8111-000000000014',
        } as unknown as SocialPost;
        const vidSnap = buildVideoPostExecutionSnapshot({
          platform,
          accountId: vidAcc.id,
          channelId: vidAcc.platform_account_id,
          post: vidPost,
        });
        const vidAppr: StoredApprovalRecord = {
          approval_id: vidPost.approval_id!,
          company_id: config.defaultCompanyId,
          kind: 'execution',
          version: 1,
          status: 'approved',
          snapshot: vidSnap,
          digest: computeExecutionSnapshotDigest(vidSnap),
          entity_type: 'social_post',
          entity_id: vidPost.id,
        };
        const vidSubj = buildScheduledDelegationSubject({
          serviceId: `${platform}_scheduler`,
          companyId: config.defaultCompanyId,
          tool: platform,
          delegationRecordId: vidPost.id,
          allowedSenderAccountIds: [vidAcc.id],
          allowedTargetIds: [vidAcc.platform_account_id],
          active: true,
        });
        let vidCalls = 0;
        const mockUpload = async () => {
          vidCalls += 1;
          await new Promise((r) => setTimeout(r, 30));
          return {
            done: true,
            external_id: `${platform}_vid_001`,
            url:
              platform === 'youtube'
                ? 'https://www.youtube.com/watch?v=socgo001'
                : 'https://www.tiktok.com/@socgo/video/777888999',
            note: '',
          };
        };
        const fn = platform === 'youtube' ? publishYouTube : publishTikTok;
        await Promise.allSettled([
          fn(vidAcc, vidPost, {
            subject: vidSubj,
            approvalId: vidAppr.approval_id,
            approvedRecordOverride: vidAppr,
            executionControl: {
              businessRunKey: `video_post:${platform}:${vidPost.id}`,
              workerId: `${platform}-w1`,
              uploadOverride: mockUpload,
            },
          }),
          fn(vidAcc, vidPost, {
            subject: vidSubj,
            approvalId: vidAppr.approval_id,
            approvedRecordOverride: vidAppr,
            executionControl: {
              businessRunKey: `video_post:${platform}:${vidPost.id}`,
              workerId: `${platform}-w2`,
              uploadOverride: mockUpload,
            },
          }),
        ]);
        expect(vidCalls).toBe(1);
      }
    } finally {
      poolSpy.mockRestore();
      emergSpy.mockRestore();
      (config as { uploadsDir: string }).uploadsDir = prevUploads;
      await harness.pg.close();
      fs.rmSync(pgDir, { recursive: true, force: true });
      (config as { databaseUrl: string }).databaseUrl = prevDbUrl;
    }
  });

  // ===========================================================================
  // B08.3 & B08.5 #2 — RESTART DURABILITY (CLOSE PGLITE, CLEAR RAM, REOPEN)
  // ===========================================================================

  it('B08.5 #2 — Restart Backend/Worker không mất lịch sử thực thi; slot đang chạy bị đứt giữa chừng khôi phục thành unknown_result + mở sự cố đối soát', async () => {
    const prevDbUrl = config.databaseUrl;
    (config as { databaseUrl: string }).databaseUrl = 'postgres://synthetic-b08-restart';
    const pgDir = fs.mkdtempSync(path.join(os.tmpdir(), 'socgo-b082-restart-'));
    const emergSpy = vi.spyOn(emergencyService, 'readEmergencyStopState').mockResolvedValue({ state: 'inactive' });

    let harness1 = await createPglitePoolHarness(pgDir);
    let poolSpy = vi.spyOn(pgClient, 'getPool').mockReturnValue(harness1.pool as never);

    try {
      // 1) Before restart: execution #1 completes succeeded; execution #2 crashes mid-flight with expired lease
      let run1Calls = 0;
      const out1 = await runControlledExternalExecution({
        companyId: config.defaultCompanyId,
        action: 'facebook.publish_page',
        channel: 'facebook',
        senderAccountId: 'fb-acc-restart',
        targetId: 'page-restart',
        approvalId: 'bbbb1111-1111-4111-8111-000000000001',
        approvalDigest: 'digest_r1',
        businessRunKey: 'post:restart-ok',
        workerId: 'worker-before-restart',
        fromCachedResult: (c) => ({ postId: String(c.postId || '') }),
        toSuccessMeta: (r) => ({ externalId: r.postId, payload: r }),
        execute: async () => {
          run1Calls += 1;
          return { postId: 'fb_post_survived_restart' };
        },
      });
      expect(out1.postId).toBe('fb_post_survived_restart');
      expect(run1Calls).toBe(1);

      // Execution #2 acquires lease with 50ms TTL and NEVER calls complete (simulates hard process kill mid-API!)
      const crashSlot = await acquireExecutionSlot({
        companyId: config.defaultCompanyId,
        action: 'email.campaign_send',
        channel: 'email',
        senderAccountId: 'email-acc-crash',
        targetId: 'khach-crash@example.test',
        approvalId: 'bbbb1111-1111-4111-8111-000000000002',
        approvalDigest: 'digest_r2',
        businessRunKey: 'email:crash-mid-flight',
        workerId: 'worker-crashed',
        leaseTtlMs: 1_000,
      });
      expect(crashSlot.acquired).toBe(true);
      // Force lease_expires_at into the past to represent crash detected on reboot
      await harness1.pg.query(
        `UPDATE public.execution_idempotency_records
            SET lease_expires_at = NOW() - INTERVAL '5 minutes'
          WHERE idempotency_key = $1`,
        [crashSlot.acquired ? crashSlot.record.idempotency_key : ''],
      );

      // SIMULATE HARD SERVER RESTART: close PGlite + wipe ALL RAM stores!
      poolSpy.mockRestore();
      await harness1.pg.close();
      memoryExecutionControlStore.clear();
      approvalSnapshotStore.clear();
      clearInMemoryBrowserLeasesForTest();

      // Reopen the SAME PostgreSQL storage directory
      const harness2 = await createPglitePoolHarness(pgDir);
      harness1 = harness2;
      poolSpy = vi.spyOn(pgClient, 'getPool').mockReturnValue(harness2.pool as never);

      // Boot recovery detects crashed in-flight execution -> unknown_result + open incident!
      const recovered = await recoverStaleExecutingSlots(config.defaultCompanyId);
      expect(recovered.recoveredCount).toBe(1);
      expect(recovered.incidentIds.length).toBe(1);

      // After restart: calling execution #1 again returns cached postId with 0 extra sends!
      const out1AfterRestart = await runControlledExternalExecution({
        companyId: config.defaultCompanyId,
        action: 'facebook.publish_page',
        channel: 'facebook',
        senderAccountId: 'fb-acc-restart',
        targetId: 'page-restart',
        approvalId: 'bbbb1111-1111-4111-8111-000000000001',
        approvalDigest: 'digest_r1',
        businessRunKey: 'post:restart-ok',
        workerId: 'worker-after-restart',
        fromCachedResult: (c) => ({ postId: String(c.postId || '') }),
        toSuccessMeta: (r) => ({ externalId: r.postId, payload: r }),
        execute: async () => {
          run1Calls += 1;
          return { postId: 'MUST_NOT_SEND_AGAIN' };
        },
      });
      expect(out1AfterRestart.postId).toBe('fb_post_survived_restart');
      expect(run1Calls).toBe(1);

      // Crashed execution #2 is now unknown_result and BLOCKED from auto-retry until reconciled!
      const rec2 = await getExecutionIdempotencyRecord(
        config.defaultCompanyId,
        crashSlot.acquired ? crashSlot.record.idempotency_key : '',
      );
      expect(rec2?.status).toBe('unknown_result');

      const incList = await listIncidents(config.defaultCompanyId, { status: 'open' });
      expect(incList.incidents.length).toBe(1);
      expect(incList.incidents[0].reason_code).toBe('SERVER_RESTART_OR_LEASE_EXPIRED');
    } finally {
      poolSpy.mockRestore();
      emergSpy.mockRestore();
      await harness1.pg.close().catch(() => undefined);
      fs.rmSync(pgDir, { recursive: true, force: true });
      (config as { databaseUrl: string }).databaseUrl = prevDbUrl;
    }
  });

  // ===========================================================================
  // B08.3 & B08.5 #3 — TIMEOUT DOES NOT AUTO-RETRY & DISTINGUISHES FAILURE TYPES
  // ===========================================================================

  it('B08.5 #3 — Timeout/rớt mạng lưu unknown_result + mở sự cố và KHÔNG tự gửi lại; lỗi trước khi gửi lưu failed_no_side_effect và hoàn hạn mức', async () => {
    const prevDbUrl = config.databaseUrl;
    (config as { databaseUrl: string }).databaseUrl = 'postgres://synthetic-b08-timeout';
    const pgDir = fs.mkdtempSync(path.join(os.tmpdir(), 'socgo-b083-timeout-'));
    const harness = await createPglitePoolHarness(pgDir);
    const poolSpy = vi.spyOn(pgClient, 'getPool').mockReturnValue(harness.pool as never);
    const emergSpy = vi.spyOn(emergencyService, 'readEmergencyStopState').mockResolvedValue({ state: 'inactive' });

    try {
      // Case A: Network timeout -> unknown_result, quota stays reserved, incident opens, 2nd attempt BLOCKED!
      let timeoutCalls = 0;
      await expect(
        runControlledExternalExecution({
          companyId: config.defaultCompanyId,
          action: 'email.campaign_send',
          channel: 'email',
          senderAccountId: 'acc-timeout',
          targetId: 'timeout@example.test',
          approvalId: 'cccc1111-1111-4111-8111-000000000001',
          approvalDigest: 'digest_t1',
          businessRunKey: 'email:timeout-case',
          workerId: 'w-timeout-1',
          quota: { accountDailyLimit: 5 },
          fromCachedResult: () => ({ ok: true }),
          toSuccessMeta: () => ({}),
          execute: async () => {
            timeoutCalls += 1;
            throw new Error('ETIMEDOUT: socket hang up after sending MAIL DATA');
          },
        }),
      ).rejects.toThrow(/ETIMEDOUT/i);
      expect(timeoutCalls).toBe(1);

      const tKey = buildServerIdempotencyKey({
        companyId: config.defaultCompanyId,
        action: 'email.campaign_send',
        channel: 'email',
        senderAccountId: 'acc-timeout',
        targetId: 'timeout@example.test',
        approvalId: 'cccc1111-1111-4111-8111-000000000001',
        approvalDigest: 'digest_t1',
        businessRunKey: 'email:timeout-case',
      });
      const tRec = await getExecutionIdempotencyRecord(config.defaultCompanyId, tKey);
      expect(tRec?.status).toBe('unknown_result');
      expect(tRec?.quota_charged).toBe(true);

      // Immediate blind retry MUST be blocked with RECONCILIATION_REQUIRED (0 extra calls!)
      await expect(
        runControlledExternalExecution({
          companyId: config.defaultCompanyId,
          action: 'email.campaign_send',
          channel: 'email',
          senderAccountId: 'acc-timeout',
          targetId: 'timeout@example.test',
          approvalId: 'cccc1111-1111-4111-8111-000000000001',
          approvalDigest: 'digest_t1',
          businessRunKey: 'email:timeout-case',
          workerId: 'w-timeout-retry',
          quota: { accountDailyLimit: 5 },
          fromCachedResult: () => ({ ok: true }),
          toSuccessMeta: () => ({}),
          execute: async () => {
            timeoutCalls += 1;
            return { ok: true };
          },
        }),
      ).rejects.toMatchObject({ code: 'RECONCILIATION_REQUIRED' });
      expect(timeoutCalls).toBe(1);

      // Case B: Verified pre-send rejection (explicit preSendNoSideEffect) -> failed_no_side_effect & quota refunded!
      await expect(
        runControlledExternalExecution({
          companyId: config.defaultCompanyId,
          action: 'facebook.publish_page',
          channel: 'facebook',
          senderAccountId: 'acc-presend-fail',
          targetId: 'page-presend',
          approvalId: 'cccc1111-1111-4111-8111-000000000002',
          approvalDigest: 'digest_t2',
          businessRunKey: 'fb:presend-fail',
          workerId: 'w-presend',
          quota: { accountDailyLimit: 5 },
          fromCachedResult: () => ({ ok: true }),
          toSuccessMeta: () => ({}),
          execute: async () => {
            throw createVerifiedPreSendError(
              'Local validation rejected invalid media payload before Meta Graph request',
              'PRE_SEND_VALIDATION_ERROR',
            );
          },
        }),
      ).rejects.toThrow(/Local validation rejected/);

      const fKey = buildServerIdempotencyKey({
        companyId: config.defaultCompanyId,
        action: 'facebook.publish_page',
        channel: 'facebook',
        senderAccountId: 'acc-presend-fail',
        targetId: 'page-presend',
        approvalId: 'cccc1111-1111-4111-8111-000000000002',
        approvalDigest: 'digest_t2',
        businessRunKey: 'fb:presend-fail',
      });
      const fRec = await getExecutionIdempotencyRecord(config.defaultCompanyId, fKey);
      expect(fRec?.status).toBe('failed_no_side_effect');
      expect(fRec?.quota_charged).toBe(false);

      const qSnap = await getQuotaCounterSnapshot({
        companyId: config.defaultCompanyId,
        scopeType: 'account',
        scopeKey: 'facebook:acc-presend-fail',
      });
      expect(qSnap.used_count).toBe(0);
    } finally {
      poolSpy.mockRestore();
      emergSpy.mockRestore();
      await harness.pg.close();
      fs.rmSync(pgDir, { recursive: true, force: true });
      (config as { databaseUrl: string }).databaseUrl = prevDbUrl;
    }
  });

  // ===========================================================================
  // B08.3 & B08.5 #4 — STALE WORKER RESULT CANNOT OVERWRITE NEWER RESULT
  // ===========================================================================

  it('B08.5 #4 — Worker cũ quay lại muộn với execution_token cũ KHÔNG được ghi đè kết quả lượt mới hơn', async () => {
    const prevDbUrl = config.databaseUrl;
    (config as { databaseUrl: string }).databaseUrl = 'postgres://synthetic-b08-stale';
    const pgDir = fs.mkdtempSync(path.join(os.tmpdir(), 'socgo-b084-stale-'));
    const harness = await createPglitePoolHarness(pgDir);
    const poolSpy = vi.spyOn(pgClient, 'getPool').mockReturnValue(harness.pool as never);
    const emergSpy = vi.spyOn(emergencyService, 'readEmergencyStopState').mockResolvedValue({ state: 'inactive' });

    try {
      const slotParams = {
        companyId: config.defaultCompanyId,
        action: 'zalo.direct_message',
        channel: 'zalo' as const,
        senderAccountId: 'zalo-stale-acc',
        targetId: 'uid_stale_01',
        approvalId: 'dddd1111-1111-4111-8111-000000000001',
        approvalDigest: 'digest_stale',
        businessRunKey: 'zalo:stale-test',
      };

      // Worker 1 acquires attempt #1
      const s1 = await acquireExecutionSlot({ ...slotParams, workerId: 'worker-stale-1' });
      expect(s1.acquired).toBe(true);
      if (!s1.acquired) return;
      const staleToken = s1.executionToken;

      // Worker 1 times out -> unknown_result + open incident
      const c1 = await completeExecutionSlot({
        companyId: config.defaultCompanyId,
        idempotencyKey: s1.record.idempotency_key,
        executionToken: staleToken,
        status: 'unknown_result',
        errorCode: 'NETWORK_TIMEOUT',
        errorMessage: 'Worker 1 mất mạng',
      });
      expect(c1.applied).toBe(true);
      expect(c1.incidentId).toBeTruthy();

      // Director reconciles confirmed_not_sent and authorizes retry (with valid approval snapshot)
      const zSnap = buildExecutionSnapshot({
        action: 'zalo.direct_message',
        channel: 'zalo',
        senderAccountId: 'zalo-stale-acc',
        targetIds: ['uid_stale_01'],
        contentText: 'Chào anh/chị từ SocGO',
      });
      const zAppr: StoredApprovalRecord = {
        approval_id: slotParams.approvalId,
        company_id: config.defaultCompanyId,
        kind: 'execution',
        version: 1,
        status: 'approved',
        snapshot: zSnap,
        digest: computeExecutionSnapshotDigest(zSnap),
      };
      const actor = {
        id: 'dir-1',
        name: 'Giám đốc SocGO',
        role: 'director',
        companyId: config.defaultCompanyId,
      };
      await reconcileIncident({
        companyId: config.defaultCompanyId,
        incidentId: c1.incidentId!,
        actor,
        decision: 'confirmed_not_sent',
        note: 'Đã kiểm tra Zalo không thấy tin gửi đi.',
        evidence: {
          evidence_type: 'provider_dashboard_check',
          provider_check_ref: 'zalo-thread-uid_stale_01-verified-absent',
          checked_at: new Date(Date.now() + 2000).toISOString(),
        },
      });
      const authGrant = await authorizeIncidentRetry({
        companyId: config.defaultCompanyId,
        incidentId: c1.incidentId!,
        actor,
        note: 'Cho phép Worker 2 chạy lại.',
        approvedRecordOverride: zAppr,
        currentSnapshotOverride: zSnap,
      });

      // Worker 2 acquires attempt #2 using the single-use retry grant and finishes succeeded
      const s2 = await acquireExecutionSlot({
        ...slotParams,
        workerId: 'worker-new-2',
        retryGrantId: authGrant.retry_grant_id,
      });
      expect(s2.acquired).toBe(true);
      if (!s2.acquired) return;
      expect(s2.record.attempt_no).toBe(2);

      const c2 = await completeExecutionSlot({
        companyId: config.defaultCompanyId,
        idempotencyKey: s2.record.idempotency_key,
        executionToken: s2.executionToken,
        status: 'succeeded',
        externalId: 'zalo_real_v2',
        resultPayload: { msgId: 'zalo_real_v2' },
      });
      expect(c2.applied).toBe(true);

      // Stale Worker 1 wakes up late and tries to overwrite with staleToken -> REJECTED!
      const staleOverwrite = await completeExecutionSlot({
        companyId: config.defaultCompanyId,
        idempotencyKey: s1.record.idempotency_key,
        executionToken: staleToken,
        status: 'failed_no_side_effect',
        externalId: 'stale_wrong_v1',
        errorMessage: 'Late stale error',
      });
      expect(staleOverwrite.applied).toBe(false);
      expect(staleOverwrite.staleWorkerRejected).toBe(true);

      // Verify PostgreSQL still preserves Worker 2's succeeded record untouched!
      const finalRec = await getExecutionIdempotencyRecord(
        config.defaultCompanyId,
        s1.record.idempotency_key,
      );
      expect(finalRec?.status).toBe('succeeded');
      expect(finalRec?.attempt_no).toBe(2);
      expect(finalRec?.external_id).toBe('zalo_real_v2');
    } finally {
      poolSpy.mockRestore();
      emergSpy.mockRestore();
      await harness.pg.close();
      fs.rmSync(pgDir, { recursive: true, force: true });
      (config as { databaseUrl: string }).databaseUrl = prevDbUrl;
    }
  });

  // ===========================================================================
  // B08.2 & B08.5 #5 — PARALLEL QUOTA, NO DOUBLE-CHARGE, COOLDOWN, BUDGET & DB FAIL-CLOSED
  // ===========================================================================

  it('B08.5 #5 — Nhiều Worker chạy song song không vượt hạn mức, yêu cầu trùng không trừ hạn mức 2 lần, kiểm soát cooldown/ngân sách và fail-closed khi DB lỗi', async () => {
    const prevDbUrl = config.databaseUrl;
    (config as { databaseUrl: string }).databaseUrl = 'postgres://synthetic-b08-quota';
    const pgDir = fs.mkdtempSync(path.join(os.tmpdir(), 'socgo-b085-quota-'));
    const harness = await createPglitePoolHarness(pgDir);
    const poolSpy = vi.spyOn(pgClient, 'getPool').mockReturnValue(harness.pool as never);
    const emergSpy = vi.spyOn(emergencyService, 'readEmergencyStopState').mockResolvedValue({ state: 'inactive' });

    try {
      // 1) 5 parallel Workers on 5 distinct targets competing for accountDailyLimit = 2
      let sendCount = 0;
      const targets = ['u1', 'u2', 'u3', 'u4', 'u5'];
      const results = await Promise.allSettled(
        targets.map((t, idx) =>
          runControlledExternalExecution({
            companyId: config.defaultCompanyId,
            action: 'email.campaign_send',
            channel: 'email',
            senderAccountId: 'acc-quota-race',
            targetId: `${t}@example.test`,
            approvalId: 'eeee1111-1111-4111-8111-000000000001',
            approvalDigest: `dig_${t}`,
            businessRunKey: `quota_race:${t}`,
            workerId: `worker-q-${idx}`,
            quota: { accountDailyLimit: 2 },
            fromCachedResult: (c) => ({ sentTo: String(c.sentTo || '') }),
            toSuccessMeta: (r) => ({ externalId: r.sentTo, payload: r }),
            execute: async () => {
              sendCount += 1;
              await new Promise((r) => setTimeout(r, 15));
              return { sentTo: t };
            },
          }),
        ),
      );
      const passed = results.filter((r) => r.status === 'fulfilled');
      const blocked = results.filter((r) => r.status === 'rejected');
      expect(passed.length).toBe(2);
      expect(blocked.length).toBe(3);
      expect(sendCount).toBe(2);
      for (const b of blocked) {
        expect((b as PromiseRejectedResult).reason?.code).toBe('ACCOUNT_DAILY_QUOTA_EXCEEDED');
      }

      const accSnap = await getQuotaCounterSnapshot({
        companyId: config.defaultCompanyId,
        scopeType: 'account',
        scopeKey: 'email:acc-quota-race',
      });
      expect(accSnap.used_count).toBe(2);

      // 2) Replaying the succeeded target (duplicate) returns cached result & NEVER double-charges quota!
      const succeededTarget = (passed[0] as PromiseFulfilledResult<{ sentTo: string }>).value.sentTo;
      const replay = await runControlledExternalExecution({
        companyId: config.defaultCompanyId,
        action: 'email.campaign_send',
        channel: 'email',
        senderAccountId: 'acc-quota-race',
        targetId: `${succeededTarget}@example.test`,
        approvalId: 'eeee1111-1111-4111-8111-000000000001',
        approvalDigest: `dig_${succeededTarget}`,
        businessRunKey: `quota_race:${succeededTarget}`,
        workerId: 'worker-dup-replay',
        quota: { accountDailyLimit: 2 },
        fromCachedResult: (c) => ({ sentTo: String(c.sentTo || '') }),
        toSuccessMeta: (r) => ({ externalId: r.sentTo, payload: r }),
        execute: async () => {
          sendCount += 1;
          return { sentTo: 'SHOULD_NOT_RUN' };
        },
      });
      expect(replay.sentTo).toBe(succeededTarget);
      expect(sendCount).toBe(2);
      const accSnapAfterDup = await getQuotaCounterSnapshot({
        companyId: config.defaultCompanyId,
        scopeType: 'account',
        scopeKey: 'email:acc-quota-race',
      });
      expect(accSnapAfterDup.used_count).toBe(2);

      // 3) Cooldown enforcement (accountCooldownSec = 120)
      const fixedNow = Date.parse('2026-12-20T10:00:00Z');
      await runControlledExternalExecution({
        companyId: config.defaultCompanyId,
        action: 'zalo.direct_message',
        channel: 'zalo',
        senderAccountId: 'acc-cooldown',
        targetId: 'z1',
        approvalDigest: 'dc1',
        businessRunKey: 'cd:1',
        workerId: 'w-cd',
        quota: { accountDailyLimit: 10, accountCooldownSec: 120, nowMs: fixedNow },
        fromCachedResult: () => ({ ok: true }),
        toSuccessMeta: () => ({}),
        execute: async () => ({ ok: true }),
      });
      await expect(
        runControlledExternalExecution({
          companyId: config.defaultCompanyId,
          action: 'zalo.direct_message',
          channel: 'zalo',
          senderAccountId: 'acc-cooldown',
          targetId: 'z2',
          approvalDigest: 'dc2',
          businessRunKey: 'cd:2',
          workerId: 'w-cd',
          quota: { accountDailyLimit: 10, accountCooldownSec: 120, nowMs: fixedNow + 30_000 },
          fromCachedResult: () => ({ ok: true }),
          toSuccessMeta: () => ({}),
          execute: async () => ({ ok: true }),
        }),
      ).rejects.toMatchObject({ code: 'ACCOUNT_COOLDOWN_ACTIVE' });

      // 4) Channel daily limit & Monthly budget control
      await runControlledExternalExecution({
        companyId: config.defaultCompanyId,
        action: 'facebook.publish_page',
        channel: 'facebook',
        senderAccountId: 'acc-budget-1',
        targetId: 'pg1',
        approvalDigest: 'db1',
        businessRunKey: 'bg:1',
        workerId: 'w-bg',
        quota: { channelDailyLimit: 5, monthlyBudgetVnd: 10_000, estimatedCostVnd: 6_000, nowMs: fixedNow },
        fromCachedResult: () => ({ ok: true }),
        toSuccessMeta: () => ({}),
        execute: async () => ({ ok: true }),
      });
      await expect(
        runControlledExternalExecution({
          companyId: config.defaultCompanyId,
          action: 'facebook.publish_page',
          channel: 'facebook',
          senderAccountId: 'acc-budget-2',
          targetId: 'pg2',
          approvalDigest: 'db2',
          businessRunKey: 'bg:2',
          workerId: 'w-bg',
          quota: { channelDailyLimit: 5, monthlyBudgetVnd: 10_000, estimatedCostVnd: 6_000, nowMs: fixedNow + 1000 },
          fromCachedResult: () => ({ ok: true }),
          toSuccessMeta: () => ({}),
          execute: async () => ({ ok: true }),
        }),
      ).rejects.toMatchObject({ code: 'MONTHLY_BUDGET_EXCEEDED' });

      // 5) DB outage -> fail-closed EXECUTION_DB_ERROR (0 adapter calls, NO RAM fallback!)
      poolSpy.mockReturnValue({
        connect: vi.fn().mockRejectedValue(new Error('ECONNREFUSED postgres down')),
      } as never);
      let failClosedCalls = 0;
      await expect(
        runControlledExternalExecution({
          companyId: config.defaultCompanyId,
          action: 'email.campaign_send',
          channel: 'email',
          senderAccountId: 'acc-db-down',
          targetId: 'down@example.test',
          approvalDigest: 'ddown',
          businessRunKey: 'db:down',
          workerId: 'w-down',
          fromCachedResult: () => ({ ok: true }),
          toSuccessMeta: () => ({}),
          execute: async () => {
            failClosedCalls += 1;
            return { ok: true };
          },
        }),
      ).rejects.toMatchObject({ code: 'EXECUTION_DB_ERROR' });
      expect(failClosedCalls).toBe(0);
    } finally {
      poolSpy.mockRestore();
      emergSpy.mockRestore();
      await harness.pg.close();
      fs.rmSync(pgDir, { recursive: true, force: true });
      (config as { databaseUrl: string }).databaseUrl = prevDbUrl;
    }
  });

  // ===========================================================================
  // B08.2 & B08.5 #6 — EMERGENCY STOP BLOCKS ALL 6 CHANNELS AT SEND BOUNDARY
  // ===========================================================================

  it('B08.5 #6 — Emergency Stop (active và unverified) chặn ngay tại điểm gửi trên đủ 6 kênh: Email, Zalo, Facebook, YouTube, TikTok, Browser (0 adapter calls)', async () => {
    const prevDbUrl = config.databaseUrl;
    (config as { databaseUrl: string }).databaseUrl = 'postgres://synthetic-b08-emerg';
    const pgDir = fs.mkdtempSync(path.join(os.tmpdir(), 'socgo-b086-emerg-'));
    const harness = await createPglitePoolHarness(pgDir);
    const poolSpy = vi.spyOn(pgClient, 'getPool').mockReturnValue(harness.pool as never);
    const prevUploads = config.uploadsDir;
    (config as { uploadsDir: string }).uploadsDir = pgDir;
    const tmpVid = path.join(pgDir, 'emerg.mp4');
    fs.writeFileSync(tmpVid, Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70]));

    let adapterCalls = 0;
    const countCall = async () => {
      adapterCalls += 1;
      return { ok: true };
    };

    try {
      for (const state of ['active', 'unverified'] as const) {
        const emergSpy = vi.spyOn(emergencyService, 'readEmergencyStopState').mockResolvedValue({ state });
        try {
          // 1. Email
          await expect(
            sendAccountEmail({
              account: { id: 'e1', company_id: config.defaultCompanyId, email: 'a@socgo.test', status: 'active' } as unknown as EmailAccount,
              to: 'b@example.test',
              subject: 'Test',
              html: '<p>Test</p>',
              policyContext: {
                entryPoint: 'manual_api',
                action: 'email.manual_send',
                subject: buildDirectorSubject({ id: 'd1', email: 'd@socgo.vn', role: 'director', name: 'GĐ', companyId: config.defaultCompanyId }),
                executionControl: {
                  transportOverride: async () => {
                    await countCall();
                    return { messageId: 'never' };
                  },
                },
              },
            }),
          ).rejects.toThrow(/dừng khẩn cấp|EMERGENCY/i);

          // 2. Zalo
          await expect(
            zaloPersonalService.sendMessage('z1', 'u1', {
              content: 'Xin chào',
              policyContext: {
                entryPoint: 'manual_api',
                subject: buildDirectorSubject({ id: 'd1', email: 'd@socgo.vn', role: 'director', name: 'GĐ', companyId: config.defaultCompanyId }),
                verifiedAccountOverride: { id: 'z1', company_id: config.defaultCompanyId, status: 'active' },
                executionControl: { adapterOverride: countCall },
              },
            }),
          ).rejects.toThrow(/dừng khẩn cấp|EMERGENCY/i);

          // 3. Facebook
          const fbAcc = { id: 'fb1', company_id: config.defaultCompanyId, platform: 'facebook', platform_account_id: '103234235617073', enabled: true } as unknown as SocialAccount;
          const fbPost = { id: 'fbp1', platform: 'facebook', account_id: 'fb1', caption: 'Chào', media_urls: [], hashtags: [] } as unknown as SocialPost;
          await expect(
            publishToPage(
              fbAcc,
              fbPost,
              { publishText: vi.fn(countCall) } as unknown as FacebookGraphClient,
              {
                entryPoint: 'scheduler',
                subject: buildDirectorSubject({ id: 'd1', email: 'd@socgo.vn', role: 'director', name: 'GĐ', companyId: config.defaultCompanyId }),
                executionControl: { runMockAdapter: true },
              },
            ),
          ).rejects.toThrow(/dừng khẩn cấp|EMERGENCY/i);

          // 4. YouTube & 5. TikTok
          for (const platform of ['youtube', 'tiktok'] as const) {
            const acc = { id: `${platform}1`, company_id: config.defaultCompanyId, platform, platform_account_id: 'ch1', enabled: true } as unknown as SocialAccount;
            const post = { id: `${platform}p1`, platform, account_id: acc.id, title: 'T', caption: 'C', media_urls: [tmpVid], hashtags: [] } as unknown as SocialPost;
            const fn = platform === 'youtube' ? publishYouTube : publishTikTok;
            await expect(
              fn(acc, post, {
                subject: buildDirectorSubject({ id: 'd1', email: 'd@socgo.vn', role: 'director', name: 'GĐ', companyId: config.defaultCompanyId }),
                executionControl: {
                  uploadOverride: async () => {
                    await countCall();
                    return { done: true, external_id: 'never', url: '', note: '' };
                  },
                },
              }),
            ).rejects.toThrow(/dừng khẩn cấp|EMERGENCY/i);
          }

          // 6. Browser execution boundary
          await expect(
            runControlledExternalExecution({
              companyId: config.defaultCompanyId,
              action: 'facebook.browser_post',
              channel: 'browser',
              senderAccountId: 'br1',
              targetId: 'grp1',
              approvalDigest: 'dbr1',
              businessRunKey: `br_emerg_${state}`,
              workerId: 'fbBrowser-1',
              fromCachedResult: () => ({ ok: true }),
              toSuccessMeta: () => ({}),
              execute: countCall,
            }),
          ).rejects.toMatchObject({
            code: state === 'active' ? 'EMERGENCY_STOP_ACTIVE' : 'EMERGENCY_STATE_UNVERIFIED',
          });
        } finally {
          emergSpy.mockRestore();
        }
      }
      expect(adapterCalls).toBe(0);
    } finally {
      poolSpy.mockRestore();
      (config as { uploadsDir: string }).uploadsDir = prevUploads;
      await harness.pg.close();
      fs.rmSync(pgDir, { recursive: true, force: true });
      (config as { databaseUrl: string }).databaseUrl = prevDbUrl;
    }
  });

  // ===========================================================================
  // B08.3, B08.4 & B08.5 #7 — DIRECTOR RECONCILIATION API, RBAC, AUDIT & RETRY
  // ===========================================================================

  it('B08.5 #7 — Không cho thực thi lại trước đối soát; Giám đốc đối soát + cấp phép qua /api/incidents ghi đủ audit log rồi chạy lại đúng 1 lần', async () => {
    const prevDbUrl = config.databaseUrl;
    const prevJwt = config.jwtSecret;
    (config as { databaseUrl: string }).databaseUrl = 'postgres://synthetic-b08-api';
    (config as { jwtSecret: string }).jwtSecret = prevJwt || 'synthetic-b08-jwt';
    const pgDir = fs.mkdtempSync(path.join(os.tmpdir(), 'socgo-b087-api-'));
    const harness = await createPglitePoolHarness(pgDir);
    const poolSpy = vi.spyOn(pgClient, 'getPool').mockReturnValue(harness.pool as never);
    let currentEmergState: 'active' | 'inactive' = 'inactive';
    const emergSpy = vi.spyOn(emergencyService, 'readEmergencyStopState').mockImplementation(async () => ({
      state: currentEmergState,
    }));

    const apprId = 'ffff1111-1111-4111-8111-000000000001';
    const fbAccId = 'ffff2222-2222-4222-8222-000000000001';
    const fbPostId = 'ffff3333-3333-4333-8333-000000000001';
    const taskId = 'ffff4444-4444-4444-8444-000000000001';

    const fbAcc = {
      id: fbAccId,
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
    const fbPost = {
      id: fbPostId,
      platform: 'facebook',
      account_id: fbAccId,
      title: 'Ưu đãi tháng 12',
      caption: 'Đặt xe sân bay SocGO an toàn, đúng giờ!',
      hashtags: ['#SocGO'],
      media_urls: [],
      approval_id: apprId,
      source_task_id: taskId,
    } as unknown as SocialPost;
    const getFbPostSpy = vi.spyOn(socialRepo, 'getPost').mockResolvedValue(fbPost);
    const getFbAccSpy = vi.spyOn(socialRepo, 'getAccount').mockResolvedValue(fbAcc);

    try {
      // Seed real approval + snapshot in PGlite so authorize-retry verifies against PostgreSQL!
      const snap = buildFacebookPostExecutionSnapshot({
        accountId: fbAccId,
        pageId: '103234235617073',
        post: fbPost,
      });
      const digest = computeExecutionSnapshotDigest(snap);
      await harness.pg.query(
        `INSERT INTO public.approvals (id, company_id, task_id, title, status) VALUES ($1,$2,$3,'Duyệt đăng FB','approved')`,
        [apprId, config.defaultCompanyId, taskId],
      );
      await harness.pg.query(
        `INSERT INTO public.approval_execution_snapshots
           (approval_id, company_id, kind, entity_type, entity_id, version, status, snapshot_json, digest, approved_by_id, approved_by_name, approved_at)
         VALUES ($1,$2,'execution','social_post',$3,1,'approved',$4::jsonb,$5,'dir-b08-verified','Giám đốc SocGO',NOW())`,
        [apprId, config.defaultCompanyId, fbPostId, JSON.stringify(snap), digest],
      );

      // Step 1: Execution times out -> unknown_result + open incident
      let fbExecCalls = 0;
      await expect(
        runControlledExternalExecution({
          companyId: config.defaultCompanyId,
          action: 'facebook.publish_page',
          channel: 'facebook',
          senderAccountId: fbAccId,
          targetId: '103234235617073',
          taskId,
          approvalId: apprId,
          approvalDigest: digest,
          entityType: 'social_post',
          entityId: fbPostId,
          businessRunKey: `fb_post:${fbPostId}`,
          workerId: 'fb-worker-1',
          fromCachedResult: (c) => ({ postId: String(c.postId || '') }),
          toSuccessMeta: (r) => ({ externalId: r.postId, payload: r }),
          execute: async () => {
            fbExecCalls += 1;
            throw new Error('Request timed out contacting Meta Graph API');
          },
        }),
      ).rejects.toThrow(/timed out/i);
      expect(fbExecCalls).toBe(1);

      const dirToken = makeDirectorToken(config.defaultCompanyId, 'director');

      // Auth & RBAC/Tenant checks: unauthenticated -> 401; non-director / wrong-tenant at service layer -> 403!
      expect((await request(app).get('/api/incidents')).status).toBe(401);

      // Director lists incidents & inspects detail
      const listRes = await request(app).get('/api/incidents').set('Authorization', `Bearer ${dirToken}`);
      expect(listRes.status).toBe(200);
      expect(listRes.body.data.length).toBe(1);
      expect(listRes.body.summary.open).toBe(1);
      const incidentId = listRes.body.data[0].id as string;

      // Service-layer RBAC & Tenant isolation checks
      await expect(
        reconcileIncident({
          companyId: config.defaultCompanyId,
          incidentId,
          actor: { id: 'v1', name: 'Viewer', role: 'viewer', companyId: config.defaultCompanyId },
          decision: 'confirmed_not_sent',
          note: 'Unauthorized',
        }),
      ).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN' });
      await expect(
        reconcileIncident({
          companyId: config.defaultCompanyId,
          incidentId,
          actor: { id: 'd2', name: 'Other Director', role: 'director', companyId: '99999999-9999-4999-8999-999999999999' },
          decision: 'confirmed_not_sent',
          note: 'Wrong tenant',
        }),
      ).rejects.toMatchObject({ statusCode: 403, code: 'TENANT_OUT_OF_SCOPE' });

      const detRes = await request(app)
        .get(`/api/incidents/${incidentId}`)
        .set('Authorization', `Bearer ${dirToken}`);
      expect(detRes.status).toBe(200);
      expect(detRes.body.data.incident.channel).toBe('facebook');
      expect(detRes.body.data.idempotency_record.status).toBe('unknown_result');
      expect(detRes.body.data.audit_logs.length).toBe(1);

      // Step 2: Authorizing retry BEFORE reconciliation -> 409 RECONCILIATION_REQUIRED!
      const prematureRetry = await request(app)
        .post(`/api/incidents/${incidentId}/authorize-retry`)
        .set('Authorization', `Bearer ${dirToken}`)
        .send({ note: 'Thử chạy lại khi chưa đối soát' });
      expect(prematureRetry.status).toBe(409);
      expect(prematureRetry.body.error?.code).toBe('RECONCILIATION_REQUIRED');

      // Step 3: Director reconciles confirmed_not_sent with structured provider proof
      const recRes = await request(app)
        .post(`/api/incidents/${incidentId}/reconcile`)
        .set('Authorization', `Bearer ${dirToken}`)
        .send({
          decision: 'confirmed_not_sent',
          note: 'Đã mở Fanpage Socgo xác nhận bài chưa lên bảng tin.',
          evidence: {
            evidence_type: 'provider_dashboard_check',
            provider_check_ref: 'fb-page-103234235617073-feed-checked-absent',
            checked_at: new Date(Date.now() + 2000).toISOString(),
          },
        });
      expect(recRes.status).toBe(200);
      expect(recRes.body.data.incident.incident_status).toBe('reconciled_not_sent');

      // Step 4: While Emergency Stop is active -> authorize-retry MUST fail 409!
      currentEmergState = 'active';
      const emergRetry = await request(app)
        .post(`/api/incidents/${incidentId}/authorize-retry`)
        .set('Authorization', `Bearer ${dirToken}`)
        .send({ note: 'Cấp phép lúc đang dừng khẩn cấp' });
      expect(emergRetry.status).toBe(409);
      expect(emergRetry.body.error?.code).toBe('EMERGENCY_STOP_ACTIVE');

      // Step 5: Emergency Stop cleared -> authorize-retry passes live Policy + Approval check & logs audit!
      currentEmergState = 'inactive';
      const authRes = await request(app)
        .post(`/api/incidents/${incidentId}/authorize-retry`)
        .set('Authorization', `Bearer ${dirToken}`)
        .send({ note: 'Đủ điều kiện chạy lại an toàn.' });
      expect(authRes.status).toBe(200);
      expect(authRes.body.data.incident.incident_status).toBe('retry_approved');
      const retryGrantId = authRes.body.data.retry_grant_id as string;
      expect(retryGrantId).toBeTruthy();

      // Audit log now has 3 immutable entries: created -> reconciled_not_sent -> retry_authorized
      const detAfterAuth = await getIncidentDetail(config.defaultCompanyId, incidentId);
      expect(detAfterAuth.audit_logs.map((l) => l.action)).toEqual([
        'incident_created',
        'reconciled_not_sent',
        'retry_authorized',
      ]);

      // Step 6: Execute authorized retry ONCE using the single-use grant under same idempotency key -> succeeds!
      const retryOut = await runControlledExternalExecution({
        companyId: config.defaultCompanyId,
        action: 'facebook.publish_page',
        channel: 'facebook',
        senderAccountId: fbAccId,
        targetId: '103234235617073',
        taskId,
        approvalId: apprId,
        approvalDigest: digest,
        entityType: 'social_post',
        entityId: fbPostId,
        businessRunKey: `fb_post:${fbPostId}`,
        workerId: 'fb-worker-retry-2',
        retryGrantId,
        fromCachedResult: (c) => ({ postId: String(c.postId || '') }),
        toSuccessMeta: (r) => ({ externalId: r.postId, payload: r }),
        execute: async () => {
          fbExecCalls += 1;
          return { postId: '103234235617073_retry_ok' };
        },
      });
      expect(retryOut.postId).toBe('103234235617073_retry_ok');
      expect(fbExecCalls).toBe(2);

      // Step 7: Also verify `confirmed_sent` closes incident & returns verified external_id without re-sending!
      const sentSlot = await acquireExecutionSlot({
        companyId: config.defaultCompanyId,
        action: 'email.campaign_send',
        channel: 'email',
        senderAccountId: 'e-acc-cs',
        targetId: 'cs@example.test',
        approvalDigest: 'dig-cs',
        businessRunKey: 'email:confirmed-sent-case',
        workerId: 'w-cs',
      });
      expect(sentSlot.acquired).toBe(true);
      if (!sentSlot.acquired) return;
      const csComp = await completeExecutionSlot({
        companyId: config.defaultCompanyId,
        idempotencyKey: sentSlot.record.idempotency_key,
        executionToken: sentSlot.executionToken,
        status: 'unknown_result',
        errorCode: 'NETWORK_TIMEOUT',
        errorMessage: 'Mất kết nối sau gửi',
      });
      const recSentRes = await request(app)
        .post(`/api/incidents/${csComp.incidentId}/reconcile`)
        .set('Authorization', `Bearer ${dirToken}`)
        .send({
          decision: 'confirmed_sent',
          note: 'Đã kiểm tra hộp thư gửi: email đã tới khách.',
          external_id: '<verified-sent-123@socgo.test>',
          evidence: {
            evidence_type: 'provider_delivery_log',
            provider_check_ref: 'smtp-sent-folder-verified-123',
            checked_at: new Date(Date.now() + 2000).toISOString(),
          },
        });
      expect(recSentRes.status).toBe(200);
      expect(recSentRes.body.data.incident.incident_status).toBe('reconciled_sent');

      // Re-acquiring that key now returns DUPLICATE_SUCCEEDED with verified external_id (NEVER re-sends!)
      const afterConfirm = await acquireExecutionSlot({
        companyId: config.defaultCompanyId,
        action: 'email.campaign_send',
        channel: 'email',
        senderAccountId: 'e-acc-cs',
        targetId: 'cs@example.test',
        approvalDigest: 'dig-cs',
        businessRunKey: 'email:confirmed-sent-case',
        workerId: 'w-cs-2',
      });
      expect(afterConfirm.acquired).toBe(false);
      if (!afterConfirm.acquired) {
        expect(afterConfirm.outcome).toBe('DUPLICATE_SUCCEEDED');
        expect(afterConfirm.record?.external_id).toBe('<verified-sent-123@socgo.test>');
      }
    } finally {
      poolSpy.mockRestore();
      emergSpy.mockRestore();
      getFbPostSpy.mockRestore();
      getFbAccSpy.mockRestore();
      await harness.pg.close();
      fs.rmSync(pgDir, { recursive: true, force: true });
      (config as { databaseUrl: string }).databaseUrl = prevDbUrl;
      (config as { jwtSecret: string }).jwtSecret = prevJwt;
    }
  });

  // ===========================================================================
  // B08.3 — DURABLE POSTGRESQL BROWSER LEASE ACROSS RESTART & MULTI-BACKEND
  // ===========================================================================

  it('B08.3 — Browser claim/authorize/result bền vững trên PostgreSQL qua restart & nhiều Backend (không phụ thuộc RAM)', async () => {
    const prevDbUrl = config.databaseUrl;
    (config as { databaseUrl: string }).databaseUrl = 'postgres://synthetic-b08-browser';
    const pgDir = fs.mkdtempSync(path.join(os.tmpdir(), 'socgo-b08-browser-'));
    const harness = await createPglitePoolHarness(pgDir);
    const poolSpy = vi.spyOn(pgClient, 'getPool').mockReturnValue(harness.pool as never);
    const emergSpy = vi.spyOn(emergencyService, 'readEmergencyStopState').mockResolvedValue({ state: 'inactive' });

    const postId = 'ab111111-1111-4111-8111-000000000001';
    const accId = 'ab222222-2222-4222-8222-000000000001';
    const jobId = 'ab333333-3333-4333-8333-000000000001';
    const apprId = 'ab444444-4444-4444-8444-000000000001';
    const targetUrl = 'https://www.facebook.com/groups/socgodulich';

    const post = {
      id: postId,
      company_id: config.defaultCompanyId,
      code: 'MXH-BR08',
      platform: 'facebook',
      account_id: accId,
      title: 'Bài đăng nhóm du lịch',
      caption: 'SocGO đưa đón sân bay Nội Bài đúng giờ 24/7.',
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
      name: 'Nick Facebook SocGO',
      enabled: true,
      status: 'active',
      daily_post_limit: 5,
      posted_today: 0,
      last_posted_date: '',
    } as unknown as SocialAccount;

    const snap = buildBrowserJobExecutionSnapshot({
      accountId: accId,
      targetUrl,
      post,
    });
    const digest = computeExecutionSnapshotDigest(snap);

    const getPostSpy = vi.spyOn(socialRepo, 'getPost').mockResolvedValue(post);
    const getAccSpy = vi.spyOn(socialRepo, 'getAccount').mockResolvedValue(acc);
    const listAccsSpy = vi.spyOn(socialRepo, 'listAccounts').mockResolvedValue([acc]);
    const listPostsSpy = vi.spyOn(socialRepo, 'listPosts').mockResolvedValue([post]);
    const listTargetsSpy = vi.spyOn(socialRepo, 'listTargets').mockResolvedValue([]);
    const updAccSpy = vi.spyOn(socialRepo, 'updateAccount').mockResolvedValue(acc);
    const updPostSpy = vi.spyOn(socialRepo, 'updatePost').mockResolvedValue(post);

    // Create a valid 1x1 PNG screenshot file for finishBrowserJob verification
    const realPng = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64',
    );
    const prevUploads = config.uploadsDir;
    (config as { uploadsDir: string }).uploadsDir = pgDir;
    fs.writeFileSync(path.join(pgDir, 'proof_b08.png'), realPng);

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
    try {
      // Seed DB rows (approval + snapshot + queued browser job)
      await harness.pg.query(
        `INSERT INTO public.approvals (id, company_id, title, status) VALUES ($1,$2,'Duyệt nhóm FB','approved')`,
        [apprId, config.defaultCompanyId],
      );
      await harness.pg.query(
        `INSERT INTO public.approval_execution_snapshots
           (approval_id, company_id, kind, entity_type, entity_id, version, status, snapshot_json, digest, approved_by_id, approved_by_name, approved_at)
         VALUES ($1,$2,'execution','social_post',$3,1,'approved',$4::jsonb,$5,'dir-b08','Giám đốc',NOW())`,
        [apprId, config.defaultCompanyId, postId, JSON.stringify(snap), digest],
      );
      await harness.pg.query(
        `INSERT INTO public.social_browser_jobs
           (id, company_id, post_id, account_id, target_name, target_url, status, approval_id)
         VALUES ($1,$2,$3,$4,'Nhóm Du lịch SocGO',$5,'queued',$6)`,
        [jobId, config.defaultCompanyId, postId, accId, targetUrl, apprId],
      );

      const workerScope = {
        serviceScope: 'pc_worker' as const,
        companyId: config.defaultCompanyId,
        env: 'production' as const,
        allowedTools: ['browser'],
      };

      // 1) Backend Instance #1 claims the job -> persists claim_token_hash & lease_state='CLAIMED' in PostgreSQL!
      // Note: Force daytime VN hour via claiming directly at current time (only skip if outside 7-22h by mocking Date)
      vi.useFakeTimers({ shouldAdvanceTime: true });
      vi.setSystemTime(new Date('2026-12-20T05:00:00Z')); // 12:00 UTC+7 (noon VN!)

      const claimed = await claimBrowserJob('fbBrowser-pc1', workerScope, {
        envPolicyOverride: testRealPolicy,
      });
      expect(claimed.job?.id).toBe(jobId);
      expect(claimed.claim_token).toBeTruthy();
      const claimToken = claimed.claim_token!;

      // Verify PostgreSQL stored ONLY SHA-256 hash (never plaintext token!) and idempotency_key
      const dbAfterClaim = await harness.pg.query<{
        claim_token_hash: string;
        lease_state: string;
        lease_owner_scope: string;
        idempotency_key: string;
      }>(
        `SELECT claim_token_hash, lease_state, lease_owner_scope, idempotency_key FROM public.social_browser_jobs WHERE id=$1`,
        [jobId],
      );
      expect(dbAfterClaim.rows[0].lease_state).toBe('CLAIMED');
      expect(dbAfterClaim.rows[0].lease_owner_scope).toBe('pc_worker');
      expect(dbAfterClaim.rows[0].claim_token_hash).not.toBe(claimToken);
      expect(dbAfterClaim.rows[0].claim_token_hash.length).toBe(64);
      expect(dbAfterClaim.rows[0].idempotency_key).toContain('idem_');

      // 2) SIMULATE MULTI-BACKEND / RESTART: wipe ALL RAM leases on Backend Instance #2!
      clearInMemoryBrowserLeasesForTest();

      // 3) Wrong Worker scope on Backend #2 is rejected
      const wrongScopeAuth = await authorizeBrowserJob(
        jobId,
        {
          serviceScope: 'vps_worker' as const,
          companyId: config.defaultCompanyId,
          env: 'production' as const,
          allowedTools: ['browser'],
        },
        {
          claimToken,
          payloadDigest: digest,
          envPolicyOverride: testRealPolicy,
        },
      );
      expect(wrongScopeAuth.allowed).toBe(false);
      expect(wrongScopeAuth.reason_code).toBe('JOB_LEASE_MISMATCH');

      // 4) Correct Worker on Backend #2 authorizes via durable PostgreSQL lease (even with empty RAM!)
      const [auth1, auth2] = await Promise.all([
        authorizeBrowserJob(jobId, workerScope, {
          claimToken,
          payloadDigest: digest,
          envPolicyOverride: testRealPolicy,
        }),
        authorizeBrowserJob(jobId, workerScope, {
          claimToken,
          payloadDigest: digest,
          envPolicyOverride: testRealPolicy,
        }),
      ]);
      // Atomic DB `WHERE lease_state='CLAIMED'` ensures AT MOST ONE concurrent authorize succeeds!
      const okAuths = [auth1, auth2].filter((a) => a.allowed);
      expect(okAuths.length).toBe(1);

      // 5) Wipe RAM again before /result (simulates Backend #3 receiving result!)
      clearInMemoryBrowserLeasesForTest();

      // Stale/wrong token on /result MUST fail 403
      const badFinish = await finishBrowserJob(
        jobId,
        { ok: true, url: `${targetUrl}/posts/123456`, screenshot_url: '/uploads/proof_b08.png' },
        { workerScope, claimToken: 'lease_wrong_token' },
      );
      expect(badFinish.accepted).toBe(false);
      expect(badFinish.http_status).toBe(403);
      expect(badFinish.reason_code).toBe('JOB_LEASE_MISMATCH');

      // Exact claimToken + payloadDigest on Backend #3 succeeds and atomically consumes DB lease!
      const okFinish = await finishBrowserJob(
        jobId,
        { ok: true, url: `${targetUrl}/posts/123456`, screenshot_url: '/uploads/proof_b08.png' },
        { workerScope, claimToken, payloadDigest: digest },
      );
      expect(okFinish.accepted).toBe(true);
      const dbAfterFinish = await harness.pg.query<{ status: string; lease_state: string }>(
        `SELECT status, lease_state FROM public.social_browser_jobs WHERE id=$1`,
        [jobId],
      );
      expect(dbAfterFinish.rows[0].status).toBe('done');
      expect(dbAfterFinish.rows[0].lease_state).toBe('CONSUMED');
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
      (config as { uploadsDir: string }).uploadsDir = prevUploads;
      await harness.pg.close();
      fs.rmSync(pgDir, { recursive: true, force: true });
      (config as { databaseUrl: string }).databaseUrl = prevDbUrl;
    }
  });
});
