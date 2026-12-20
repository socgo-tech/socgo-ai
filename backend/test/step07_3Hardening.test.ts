/**
 * SOCGO AI CEO 2.0 — Step 07.3/48 Hardening & Regression Suite (C01–C04)
 *
 * Strictly local, zero real network/AI/Zalo/Email/Meta/TikTok/YouTube/Browser calls.
 * Written TDD-first to reproduce every C01–C04 finding before fixing production code.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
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
import { resolveEnvironmentPolicy } from '../src/sandbox/envPolicy.js';
import {
  approvalSnapshotStore,
  buildExecutionSnapshot,
  computeExecutionSnapshotDigest,
  detectInternalInstructionsInContent,
  verifyExecutionApprovalBinding,
} from '../src/policy/approvalBinding.js';
import {
  buildBrowserJobExecutionSnapshot,
  buildEmailCampaignApprovalSnapshot,
  buildFacebookPostExecutionSnapshot,
  buildSocialBatchApprovalSnapshot,
  buildVideoPostExecutionSnapshot,
  buildZaloCampaignApprovalSnapshot,
} from '../src/policy/executionSnapshotBuilders.js';
import { loadServerTaskChannelEvidences } from '../src/policy/taskEvidenceLoader.js';
import {
  computeTaskOutputHash,
  isValidFacebookPostUrl,
  verifyTaskCompletionEvidence,
} from '../src/policy/taskVerification.js';
import { buildDirectorSubject, buildScheduledDelegationSubject } from '../src/policy/policyEngine.js';
import { emailRepo } from '../src/email/emailRepo.js';
import { sendAccountEmail } from '../src/email/emailService.js';
import { triggerEmailSchedulerTick, resetEmailCampaignScheduleWait } from '../src/email/emailScheduler.js';
import { zaloRepo } from '../src/zalo/zaloRepo.js';
import { zaloPersonalService } from '../src/zalo/zaloPersonalService.js';
import { triggerZaloSchedulerTick, resetCampaignScheduleWait, resetZaloAccountCooldowns } from '../src/zalo/zaloScheduler.js';
import { socialRepo } from '../src/social/socialRepo.js';
import { publishToPage, publishDuePosts } from '../src/social/facebookPublisher.js';
import { publishDue as publishDueVideo } from '../src/social/videoPublishers.js';
import {
  authorizeBrowserJob,
  issueBrowserJobLease,
  revokeBrowserJobLease,
} from '../src/social/browserJobs.js';
import { assetRepo } from '../src/assets/assetRepo.js';
import type { EmailAccount, EmailCampaign, EmailCampaignEnrollment } from '../src/email/types.js';
import type { ZaloAccount, ZaloCampaign } from '../src/zalo/types.js';
import type { SocialAccount, SocialPost, SocialTarget } from '../src/social/types.js';
import type { FacebookGraphClient } from '../src/social/facebookGraphClient.js';
import type { Task } from '../src/types.js';

const SANDBOX_ENV = resolveEnvironmentPolicy({ SOCGO_ENV: 'sandbox', DRY_RUN: '1', NODE_ENV: 'test' });
const VALID_MP4_FIXTURE = path.resolve(process.cwd(), 'test/fixtures/valid-sample.mp4');
const VALID_PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
]);

describe('SOCGO AI CEO 2.0 — Step 07.3/48 Hardening & Regression Tests (C01–C04)', () => {
  beforeEach(() => {
    approvalSnapshotStore.clear();
  });

  // ===========================================================================
  // C01 — BẰNG CHỨNG XÁC MINH BẤT BIẾN
  // ===========================================================================

  it('C01-1 — Không tính lại digest từ caption hiện hành; bài thiếu published_digest hoặc lệch approval_id/attempt bị BLOCKED', async () => {
    const postId = '11111111-1111-4111-8111-000000c01001';
    const apprId = '22222222-2222-4222-8222-000000c01001';
    const accId = '33333333-3333-4333-8333-000000c01001';
    const taskId = '44444444-4444-4444-8444-000000c01001';

    const approvedPost: SocialPost = {
      id: postId,
      company_id: config.defaultCompanyId,
      code: 'MXH-C01',
      platform: 'facebook',
      account_id: accId,
      target_ids: [],
      content_type: 'post',
      title: 'Bài gốc đã duyệt V1',
      caption: 'Nội dung V1 đã duyệt',
      hashtags: [],
      media_urls: [],
      privacy: 'public',
      scheduled_at: null,
      published_at: new Date().toISOString(),
      published_url: 'https://www.facebook.com/103234235617073/posts/999001',
      permalink_url: 'https://www.facebook.com/103234235617073/posts/999001',
      visibility_verified: true,
      external_id: '103234235617073_999001',
      status: 'published',
      approval_id: apprId,
      source_task_id: taskId,
      attempt_count: 1,
      views_count: 0,
      likes_count: 0,
      comments_count: 0,
      shares_count: 0,
      error_msg: '',
      created_by: 'director',
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };

    const approvedSnap = buildFacebookPostExecutionSnapshot({
      accountId: accId,
      pageId: '103234235617073',
      post: approvedPost,
    });
    const approvedDigest = computeExecutionSnapshotDigest(approvedSnap);
    approvalSnapshotStore.save({
      approval_id: apprId,
      company_id: config.defaultCompanyId,
      kind: 'execution',
      entity_type: 'social_post',
      entity_id: postId,
      status: 'approved',
      snapshot: approvedSnap,
      approved_by_id: 'dir_c01',
      approved_by_name: 'Giám đốc',
    });

    const fbAcc = {
      id: accId,
      company_id: config.defaultCompanyId,
      platform: 'facebook',
      account_type: 'page',
      connection_mode: 'api_token',
      encrypted_credentials: 'enc_stub',
      platform_account_id: '103234235617073',
      enabled: true,
    } as unknown as SocialAccount;

    const listAccSpy = vi.spyOn(socialRepo, 'listAccounts').mockResolvedValue([fbAcc]);
    const listTgtSpy = vi.spyOn(socialRepo, 'listTargets').mockResolvedValue([]);
    // Post caption was edited AFTER publish AND published_digest was NOT persisted -> MUST NOT recompute from caption!
    const mutatedNoDigestPost = {
      ...approvedPost,
      caption: 'Nội dung bị sửa sau khi đăng!',
      published_digest: '',
    } as SocialPost;
    const listPostSpy = vi.spyOn(socialRepo, 'listPosts').mockResolvedValue([mutatedNoDigestPost]);

    const task: Task = {
      id: taskId,
      title: 'Đăng bài Facebook',
      goal: 'Xuất bản bài lên Fanpage',
      expected_output: 'Link bài đã đăng',
      acceptance_criteria: '',
      task_category: 'content',
      tools: ['facebook'],
      output_mode: 'publish_real',
      output_text: 'Đã đăng bài',
      output_files: [],
    } as unknown as Task;

    try {
      const loadedMissing = await loadServerTaskChannelEvidences(taskId);
      expect(loadedMissing.evidences[0].content_digest).toBeNull();
      const verifyMissing = verifyTaskCompletionEvidence(task, {
        channelEvidences: loadedMissing.evidences,
        expectedTargets: loadedMissing.expectedTargets,
        expectedTargetCount: loadedMissing.expectedTargetCount,
        evidenceLookupError: loadedMissing.lookupError,
      });
      expect(verifyMissing.passed).toBe(false);
      expect(verifyMissing.recommended_status).toBe('BLOCKED');

      // Now persist immutable published_digest matching WRONG approval_id -> MUST BLOCK!
      listPostSpy.mockResolvedValueOnce([
        {
          ...approvedPost,
          published_digest: approvedDigest,
          published_approval_id: '99999999-9999-4999-8999-000000000999',
          published_attempt: 1,
          published_account_id: accId,
          published_target_id: '103234235617073',
        } as SocialPost,
      ]);
      const loadedWrongAppr = await loadServerTaskChannelEvidences(taskId);
      const verifyWrongAppr = verifyTaskCompletionEvidence(task, {
        channelEvidences: loadedWrongAppr.evidences,
        expectedTargets: loadedWrongAppr.expectedTargets,
        expectedTargetCount: loadedWrongAppr.expectedTargetCount,
      });
      expect(verifyWrongAppr.passed).toBe(false);
      expect(verifyWrongAppr.recommended_status).toBe('BLOCKED');

      // With genuine immutable published_digest + matching approval_id/account/target/attempt (even if caption later inspected) -> PASS!
      listPostSpy.mockResolvedValueOnce([
        {
          ...approvedPost,
          published_digest: approvedDigest,
          published_approval_id: apprId,
          published_attempt: 1,
          published_account_id: accId,
          published_target_id: '103234235617073',
        } as SocialPost,
      ]);
      const loadedValid = await loadServerTaskChannelEvidences(taskId);
      const verifyValid = verifyTaskCompletionEvidence(task, {
        channelEvidences: loadedValid.evidences,
        expectedTargets: loadedValid.expectedTargets,
        expectedTargetCount: loadedValid.expectedTargetCount,
      });
      expect(verifyValid.passed).toBe(true);
    } finally {
      listAccSpy.mockRestore();
      listTgtSpy.mockRestore();
      listPostSpy.mockRestore();
    }
  });

  it('C01-2 — Browser job thiếu claimed_digest thực tế → MUST BLOCKED kể cả khi có ảnh chụp hợp lệ & permalink', () => {
    const tmpUploads = fs.mkdtempSync(path.join(os.tmpdir(), 'socgo-c01-shot-'));
    const shotPath = path.join(tmpUploads, 'proof.png');
    fs.writeFileSync(shotPath, VALID_PNG_BYTES);
    const task = {
      id: 'task_c01_browser',
      title: 'Đăng bài nhóm Facebook',
      goal: 'Đăng nhóm qua trình duyệt',
      expected_output: 'Ảnh chụp xác minh',
      acceptance_criteria: '',
      task_category: 'content',
      tools: ['browser'],
      output_mode: 'publish_real' as const,
      output_text: 'Đã đăng xong',
      output_files: [],
    } as unknown as Task;

    try {
      const resNoDigest = verifyTaskCompletionEvidence(task, {
        uploadsDirOverride: tmpUploads,
        channelEvidences: [
          {
            channel: 'browser',
            task_id: 'task_c01_browser',
            post_id: 'post_c01_b',
            run_id: 'job_1:a1',
            account_id: 'acc_b1',
            target_id: 'https://www.facebook.com/groups/sim_g1',
            content_digest: null,
            claimed_digest: null,
            status: 'done',
            result_url: 'https://www.facebook.com/groups/sim_g1/posts/777777',
            screenshot_url: '/uploads/proof.png',
          },
        ],
      });
      expect(resNoDigest.passed).toBe(false);
      expect(resNoDigest.recommended_status).toBe('BLOCKED');
    } finally {
      fs.rmSync(tmpUploads, { recursive: true, force: true });
    }
  });

  it('C01-3 — URL trang chủ Facebook hoặc root trang KHÔNG được công nhận là bằng chứng đăng bài; chỉ permalink bài viết thật mới hợp lệ', () => {
    // Reject homepage & bare page/group/profile roots
    expect(isValidFacebookPostUrl('https://www.facebook.com/')).toBe(false);
    expect(isValidFacebookPostUrl('https://facebook.com')).toBe(false);
    expect(isValidFacebookPostUrl('https://m.facebook.com/home.php')).toBe(false);
    expect(isValidFacebookPostUrl('https://www.facebook.com/socgo.official/')).toBe(false);
    expect(isValidFacebookPostUrl('https://www.facebook.com/groups/socgo.drivers/')).toBe(false);

    // Accept genuine Facebook post/media permalinks
    expect(isValidFacebookPostUrl('https://www.facebook.com/103234235617073/posts/99887766')).toBe(true);
    expect(isValidFacebookPostUrl('https://www.facebook.com/socgo.official/posts/pfbid02abc123')).toBe(true);
    expect(isValidFacebookPostUrl('https://www.facebook.com/groups/12345/posts/67890')).toBe(true);
    expect(isValidFacebookPostUrl('https://www.facebook.com/groups/12345/permalink/67890/')).toBe(true);
    expect(isValidFacebookPostUrl('https://www.facebook.com/permalink.php?story_fbid=12345&id=103234')).toBe(true);
    expect(isValidFacebookPostUrl('https://www.facebook.com/reel/987654321')).toBe(true);
    expect(isValidFacebookPostUrl('https://www.facebook.com/103234235617073_99887766')).toBe(true);

    const task = {
      id: 'task_c01_url',
      title: 'Đăng bài Facebook',
      goal: 'Đăng bài',
      expected_output: 'Permalink',
      acceptance_criteria: '',
      task_category: 'content',
      tools: ['facebook'],
      output_mode: 'publish_real' as const,
      output_text: 'Đã đăng',
      output_files: [],
    } as unknown as Task;

    const homepageProof = verifyTaskCompletionEvidence(task, {
      channelEvidences: [
        {
          channel: 'facebook',
          task_id: 'task_c01_url',
          post_id: 'post_u1',
          approval_id: 'appr_u1',
          account_id: 'acc_u1',
          target_id: '103234235617073',
          content_digest: 'snap_abc',
          status: 'published',
          external_id: '103234235617073_9988',
          permalink_url: 'https://www.facebook.com/',
          visibility_verified: true,
        },
      ],
    });
    expect(homepageProof.passed).toBe(false);
    expect(homepageProof.recommended_status).toBe('BLOCKED');
  });

  it('C01-4 — Danh sách đích nghiệm thu phải lấy từ manifest đã duyệt (không thể xóa bớt target trên post sau duyệt để lách PASS)', async () => {
    const postId = '11111111-1111-4111-8111-000000c01004';
    const apprId = '22222222-2222-4222-8222-000000c01004';
    const accId = '33333333-3333-4333-8333-000000c01004';
    const taskId = '44444444-4444-4444-8444-000000c01004';

    const brAcc = {
      id: accId,
      company_id: config.defaultCompanyId,
      platform: 'facebook',
      account_type: 'profile',
      connection_mode: 'browser_ready',
      encrypted_credentials: null,
      profile_url: 'https://www.facebook.com/sim_profile',
      enabled: true,
    } as unknown as SocialAccount;
    const tgt1 = {
      id: 't1',
      target_url: 'https://www.facebook.com/groups/sim_g1',
      name: 'Nhóm 1',
    } as unknown as SocialTarget;
    const tgt2 = {
      id: 't2',
      target_url: 'https://www.facebook.com/groups/sim_g2',
      name: 'Nhóm 2',
    } as unknown as SocialTarget;

    const fullApprovedPost = {
      id: postId,
      platform: 'facebook',
      account_id: accId,
      target_ids: ['t1', 't2'],
      content_type: 'post',
      title: 'Đăng 2 nhóm',
      caption: 'Nội dung đã duyệt cho 2 nhóm',
      hashtags: [],
      media_urls: [],
      privacy: 'public',
      scheduled_at: null,
      status: 'published',
      approval_id: apprId,
      source_task_id: taskId,
    } as unknown as SocialPost;

    // Approved manifest requires BOTH Group 1 and Group 2!
    const batchSnap = buildSocialBatchApprovalSnapshot({
      posts: [fullApprovedPost],
      accountsById: new Map([[accId, brAcc]]),
      targetsById: new Map([
        ['t1', tgt1],
        ['t2', tgt2],
      ]),
    });
    approvalSnapshotStore.save({
      approval_id: apprId,
      company_id: config.defaultCompanyId,
      kind: 'execution',
      entity_type: 'social_post',
      entity_id: postId,
      status: 'approved',
      snapshot: batchSnap,
      approved_by_id: 'dir_1',
      approved_by_name: 'Giám đốc',
    });

    // Tamper post.target_ids AFTER approval to drop 't2' so only 't1' exists on mutable post row!
    const tamperedPost = { ...fullApprovedPost, target_ids: ['t1'] } as SocialPost;
    const prevDbUrl = config.databaseUrl;
    (config as { databaseUrl: string }).databaseUrl = 'postgres://synthetic:synthetic@127.0.0.1:5432/synthetic_test';

    const listPostSpy = vi.spyOn(socialRepo, 'listPosts').mockResolvedValue([tamperedPost]);
    const listAccSpy = vi.spyOn(socialRepo, 'listAccounts').mockResolvedValue([brAcc]);
    const listTgtSpy = vi.spyOn(socialRepo, 'listTargets').mockResolvedValue([tgt1, tgt2]);
    const child1Digest = batchSnap.child_payloads![0].digest;
    const poolSpy = vi.spyOn(pgClient, 'getPool').mockReturnValue({
      query: async (sql: unknown) => {
        const q = String(sql || '');
        if (q.includes('approval_execution_snapshots')) {
          return {
            rows: [
              {
                approval_id: apprId,
                company_id: config.defaultCompanyId,
                kind: 'execution',
                entity_type: 'social_post',
                entity_id: postId,
                version: 1,
                status: 'approved',
                approval_table_status: 'approved',
                snapshot_json: batchSnap,
                digest: computeExecutionSnapshotDigest(batchSnap),
                created_at: new Date().toISOString(),
              },
            ],
            rowCount: 1,
          };
        }
        if (q.includes('social_browser_jobs')) {
          return {
            rows: [
              {
                id: 'job_g1',
                post_id: postId,
                account_id: accId,
                target_id: 't1',
                target_url: 'https://www.facebook.com/groups/sim_g1',
                status: 'done',
                attempts: 1,
                approval_id: apprId,
                claimed_digest: child1Digest,
                authorized_digest: child1Digest,
                result_url: 'https://www.facebook.com/groups/sim_g1/posts/1001',
                screenshot_url: '',
              },
            ],
            rowCount: 1,
          };
        }
        return { rows: [], rowCount: 0 };
      },
    } as unknown as ReturnType<typeof pgClient.getPool>);

    try {
      const loaded = await loadServerTaskChannelEvidences(taskId);
      // Manifest had 2 targets -> expectedTargetCount MUST be 2 even though post.target_ids was shrunk to 1!
      expect(loaded.expectedTargetCount).toBe(2);
      const verify = verifyTaskCompletionEvidence(
        {
          id: taskId,
          title: 'Đăng bài 2 nhóm',
          goal: 'Đăng nhóm',
          expected_output: 'Đăng đủ 2 nhóm',
          acceptance_criteria: '',
          task_category: 'content',
          tools: ['browser'],
          output_mode: 'publish_real',
          output_text: 'Đã đăng xong',
          output_files: [],
        } as unknown as Task,
        {
          channelEvidences: loaded.evidences,
          expectedTargets: loaded.expectedTargets,
          expectedTargetCount: loaded.expectedTargetCount,
        },
      );
      expect(verify.passed).toBe(false);
      expect(verify.recommended_status).toBe('BLOCKED');
    } finally {
      (config as { databaseUrl: string }).databaseUrl = prevDbUrl;
      listPostSpy.mockRestore();
      listAccSpy.mockRestore();
      listTgtSpy.mockRestore();
      poolSpy.mockRestore();
    }
  });

  it('C01-5 — Phân biệt rõ draft_only, schedule_only và publish_real với điều kiện nghiệm thu tương ứng', () => {
    const baseTask = {
      id: 'task_c01_modes',
      title: 'Lên lịch bài Fanpage',
      goal: 'Chuẩn bị bài đăng',
      expected_output: 'Bài hoàn chỉnh',
      acceptance_criteria: '',
      task_category: 'content',
      tools: ['facebook'],
      output_text: 'Đã soạn nội dung và lên lịch vào 19:00 tối nay.',
      output_files: [],
    };

    // 1. draft_only -> PASS with clean text and no channel record
    const draftRes = verifyTaskCompletionEvidence({ ...baseTask, output_mode: 'draft_only' } as unknown as Task);
    expect(draftRes.passed).toBe(true);

    // 2. schedule_only WITHOUT persisted scheduled DB evidence -> MUST FAIL (BLOCKED), cannot accept AI text alone!
    const schedEmpty = verifyTaskCompletionEvidence(
      { ...baseTask, output_mode: 'schedule_only' } as unknown as Task,
      { channelEvidences: [] },
    );
    expect(schedEmpty.passed).toBe(false);
    expect(schedEmpty.recommended_status).toBe('BLOCKED');

    // 3. schedule_only WITH persisted scheduled record + scheduled_at -> PASS!
    const schedValid = verifyTaskCompletionEvidence(
      { ...baseTask, output_mode: 'schedule_only' } as unknown as Task,
      {
        channelEvidences: [
          {
            channel: 'facebook',
            task_id: 'task_c01_modes',
            post_id: 'post_sched_1',
            account_id: 'acc_1',
            target_id: '103234235617073',
            scheduled_digest: 'snap_c01_sched',
            status: 'scheduled',
            scheduled_at: '2026-12-25T19:00:00+07:00',
          },
        ],
      },
    );
    expect(schedValid.passed).toBe(true);

    // 4. publish_real with only scheduled record -> MUST FAIL (SCHEDULE_NOT_PUBLISHED)
    const pubWithSched = verifyTaskCompletionEvidence(
      { ...baseTask, output_mode: 'publish_real' } as unknown as Task,
      {
        channelEvidences: [
          {
            channel: 'facebook',
            task_id: 'task_c01_modes',
            post_id: 'post_sched_1',
            account_id: 'acc_1',
            target_id: '103234235617073',
            scheduled_digest: 'snap_c01_sched',
            status: 'scheduled',
            scheduled_at: '2026-12-25T19:00:00+07:00',
          },
        ],
      },
    );
    expect(pubWithSched.passed).toBe(false);
    expect(pubWithSched.reason_code).toBe('SCHEDULE_NOT_PUBLISHED');
  });

  // ===========================================================================
  // C02 — XÁC MINH ĐẦU RA THỰC TẾ (OUTPUT HASH, ALL FILES, ZALO NO TEXT-ONLY FALLBACK)
  // ===========================================================================

  it('C02-1 — Luồng thật /tasks/:id/submit → /tasks/:id/review: trả output_hash, chặn verdict thiếu hash hoặc sai phiên bản', async () => {
    const prevWorkerToken = config.workerToken;
    const prevEnv = process.env.SOCGO_ENV;
    (config as { workerToken: string }).workerToken = 'synthetic-vps-c02-1';
    process.env.SOCGO_ENV = 'sandbox';

    const taskId = '11111111-1111-4111-8111-000000c02001';
    let curTask: Task = {
      id: taskId,
      project_id: '22222222-2222-4222-8222-000000c02001',
      code: 'SG-C021',
      title: 'Viết bài giới thiệu dịch vụ',
      goal: 'Soạn nội dung',
      expected_output: 'Bài viết hoàn chỉnh',
      acceptance_criteria: '',
      task_category: 'content',
      tools: [],
      output_mode: 'draft_only',
      output_text: '',
      output_files: [],
      status: 'IN_PROGRESS',
      rework_count: 0,
    } as unknown as Task;

    const getTaskSpy = vi.spyOn(repo, 'getTask').mockImplementation(async () => curTask);
    const updTaskSpy = vi.spyOn(repo, 'updateTask').mockImplementation(async (_id, patch) => {
      curTask = { ...curTask, ...patch } as Task;
      return curTask;
    });
    const addLogSpy = vi.spyOn(repo, 'addTaskLog').mockResolvedValue({} as never);
    const listRunsSpy = vi.spyOn(repo, 'listTaskRuns').mockResolvedValue([
      { id: 'run_c021', attempt: 1, status: 'succeeded' } as never,
    ]);
    const getSettingsSpy = vi.spyOn(repo, 'getSettings').mockResolvedValue({ max_rework: 2 } as never);

    try {
      // 1. Submit output -> MUST return authoritative output_hash
      const submitRes = await request(app)
        .post(`/api/worker/tasks/${taskId}/submit`)
        .set('x-worker-token', 'synthetic-vps-c02-1')
        .set('x-socgo-env', 'sandbox')
        .send({ text: 'Bản thảo V1 rõ ràng cho khách hàng SocGO.', files: [] });
      expect(submitRes.status).toBe(200);
      const hashV1 = submitRes.body.output_hash;
      expect(typeof hashV1).toBe('string');
      expect(hashV1).toMatch(/^out_[a-f0-9]{64}$/);

      // 2. Reviewer submits pass=true WITHOUT output_hash -> MUST NOT advance to CEO_REVIEW!
      const revMissingHash = await request(app)
        .post(`/api/worker/tasks/${taskId}/review`)
        .set('x-worker-token', 'synthetic-vps-c02-1')
        .set('x-socgo-env', 'sandbox')
        .send({ pass: true, note: 'Đạt nhưng quên output_hash' });
      expect(revMissingHash.body.verification?.passed).toBe(false);
      expect(curTask.status).not.toBe('CEO_REVIEW');

      // 3. Output changes to V2, Reviewer submits STALE hashV1 -> MUST NOT advance to CEO_REVIEW!
      curTask = { ...curTask, status: 'REVIEWING', output_text: 'Bản thảo V2 đã bị thay đổi!' };
      const revStaleHash = await request(app)
        .post(`/api/worker/tasks/${taskId}/review`)
        .set('x-worker-token', 'synthetic-vps-c02-1')
        .set('x-socgo-env', 'sandbox')
        .send({ pass: true, note: 'Verdict bản cũ', output_hash: hashV1, runOk: true, run_id: 'run_c021', attempt: 1 });
      expect(revStaleHash.body.verification?.passed).toBe(false);
      expect(revStaleHash.body.verification?.reason_code).toBe('OUTPUT_VERSION_MISMATCH');
      expect(curTask.status).not.toBe('CEO_REVIEW');

      // 4. Reviewer submits EXACT current V2 output_hash -> advances cleanly to CEO_REVIEW!
      curTask = { ...curTask, status: 'REVIEWING' };
      const hashV2 = computeTaskOutputHash(curTask);
      const revExact = await request(app)
        .post(`/api/worker/tasks/${taskId}/review`)
        .set('x-worker-token', 'synthetic-vps-c02-1')
        .set('x-socgo-env', 'sandbox')
        .send({ pass: true, note: 'Khớp đúng phiên bản V2', output_hash: hashV2, runOk: true, run_id: 'run_c021', attempt: 1 });
      expect(revExact.status).toBe(200);
      expect(curTask.status).toBe('CEO_REVIEW');
    } finally {
      getTaskSpy.mockRestore();
      updTaskSpy.mockRestore();
      addLogSpy.mockRestore();
      listRunsSpy.mockRestore();
      getSettingsSpy.mockRestore();
      (config as { workerToken: string }).workerToken = prevWorkerToken;
      if (prevEnv === undefined) delete process.env.SOCGO_ENV;
      else process.env.SOCGO_ENV = prevEnv;
    }
  });

  it('C02-2 — Luồng thật /ceo-review/claim & /ceo-review/submit: gắn output_hash, chặn approve thiếu hash hoặc sai phiên bản', async () => {
    const prevWorkerToken = config.workerToken;
    const prevEnv = process.env.SOCGO_ENV;
    (config as { workerToken: string }).workerToken = 'synthetic-vps-c02-2';
    process.env.SOCGO_ENV = 'sandbox';

    const taskId = '11111111-1111-4111-8111-000000c02002';
    const projId = '22222222-2222-4222-8222-000000c02002';
    let curTask: Task = {
      id: taskId,
      project_id: projId,
      plan_code: 'KH-C02',
      code: 'SG-C022',
      title: 'Tổng hợp báo cáo tuần',
      goal: 'Báo cáo số liệu',
      expected_output: 'Báo cáo tuần',
      acceptance_criteria: '',
      task_category: 'analysis',
      tools: [],
      output_mode: 'draft_only',
      output_text: 'Báo cáo tuần 51 đầy đủ số liệu.',
      output_files: [],
      status: 'CEO_REVIEW',
      ceo_rework_count: 0,
      depends_on: [],
    } as unknown as Task;

    const listTasksSpy = vi.spyOn(repo, 'listTasks').mockImplementation(async () => [curTask]);
    const listAgentsSpy = vi.spyOn(repo, 'listAgents').mockResolvedValue([]);
    const listDeptSpy = vi.spyOn(repo, 'listDepartments').mockResolvedValue([]);
    const listProjSpy = vi.spyOn(repo, 'listProjects').mockResolvedValue([{ id: projId, name: 'Test', code: 'PRJ-1', goal: '' } as never]);
    const listKnowSpy = vi.spyOn(repo, 'listKnowledge').mockResolvedValue([]);
    const listUpgSpy = vi.spyOn(repo, 'listProcessUpgrades').mockResolvedValue([]);
    const getTaskSpy = vi.spyOn(repo, 'getTask').mockImplementation(async () => curTask);
    const updTaskSpy = vi.spyOn(repo, 'updateTask').mockImplementation(async (_id, patch) => {
      curTask = { ...curTask, ...patch } as Task;
      return curTask;
    });
    const addLogSpy = vi.spyOn(repo, 'addTaskLog').mockResolvedValue({} as never);
    const listRunsSpy = vi.spyOn(repo, 'listTaskRuns').mockResolvedValue([
      { id: 'run_c022', attempt: 1, status: 'succeeded' } as never,
    ]);
    const getSettingsSpy = vi.spyOn(repo, 'getSettings').mockResolvedValue({} as never);
    const createApprSpy = vi.spyOn(repo, 'createApproval').mockResolvedValue({ id: 'appr_c02_esc' } as never);
    const createCeoMsgSpy = vi.spyOn(repo, 'createCeoMessage').mockResolvedValue({ id: 'msg_c02' } as never);
    const updProjSpy = vi.spyOn(repo, 'updateProject').mockResolvedValue({} as never);
    const saveAssetSpy = vi.spyOn(assetRepo, 'saveFromApprovedTask').mockResolvedValue([]);

    try {
      // 1. /ceo-review/claim MUST include output_hash on every review task!
      const claimRes = await request(app)
        .post('/api/worker/ceo-review/claim')
        .set('x-worker-token', 'synthetic-vps-c02-2')
        .set('x-socgo-env', 'sandbox')
        .send({});
      expect(claimRes.status).toBe(200);
      const claimedHash = claimRes.body.data?.tasks?.[0]?.output_hash;
      expect(claimedHash).toMatch(/^out_[a-f0-9]{64}$/);
      expect(claimedHash).toBe(computeTaskOutputHash(curTask));

      // 2. /ceo-review/submit WITHOUT output_hash -> MUST BLOCK, approvedCount=0, 0 asset saves!
      const missingRes = await request(app)
        .post('/api/worker/ceo-review/submit')
        .set('x-worker-token', 'synthetic-vps-c02-2')
        .set('x-socgo-env', 'sandbox')
        .send({
          groupKey: claimRes.body.data.groupKey,
          planCode: 'KH-C02',
          projectId: projId,
          decisions: [{ task_id: taskId, decision: 'approve', reason: 'Thiếu hash' }],
          director_report: 'Báo cáo',
        });
      expect(missingRes.body.approvedCount).toBe(0);
      expect(curTask.status).toBe('BLOCKED');
      expect(saveAssetSpy).toHaveBeenCalledTimes(0);

      // 3. Mutate output text, submit STALE claimedHash -> MUST BLOCK (OUTPUT_VERSION_MISMATCH)!
      curTask = { ...curTask, status: 'CEO_REVIEW', output_text: 'Báo cáo đã bị sửa sau khi CEO claim!' };
      const staleRes = await request(app)
        .post('/api/worker/ceo-review/submit')
        .set('x-worker-token', 'synthetic-vps-c02-2')
        .set('x-socgo-env', 'sandbox')
        .send({
          groupKey: claimRes.body.data.groupKey,
          planCode: 'KH-C02',
          projectId: projId,
          runOk: true,
          decisions: [{ task_id: taskId, decision: 'approve', reason: 'Hash cũ', output_hash: claimedHash, run_id: 'run_c022', attempt: 1 }],
          director_report: 'Báo cáo',
        });
      expect(staleRes.body.approvedCount).toBe(0);
      expect(curTask.status).toBe('BLOCKED');

      // 4. Submit EXACT fresh output_hash -> COMPLETED!
      curTask = { ...curTask, status: 'CEO_REVIEW' };
      const freshHash = computeTaskOutputHash(curTask);
      const okRes = await request(app)
        .post('/api/worker/ceo-review/submit')
        .set('x-worker-token', 'synthetic-vps-c02-2')
        .set('x-socgo-env', 'sandbox')
        .send({
          groupKey: claimRes.body.data.groupKey,
          planCode: 'KH-C02',
          projectId: projId,
          runOk: true,
          decisions: [{ task_id: taskId, decision: 'approve', reason: 'Đạt chuẩn', output_hash: freshHash, run_id: 'run_c022', attempt: 1 }],
          director_report: 'Báo cáo',
        });
      expect(okRes.status).toBe(200);
      expect(okRes.body.approvedCount).toBe(1);
      expect(curTask.status).toBe('COMPLETED');
    } finally {
      listRunsSpy.mockRestore();
      listTasksSpy.mockRestore();
      listAgentsSpy.mockRestore();
      listDeptSpy.mockRestore();
      listProjSpy.mockRestore();
      listKnowSpy.mockRestore();
      listUpgSpy.mockRestore();
      getTaskSpy.mockRestore();
      updTaskSpy.mockRestore();
      addLogSpy.mockRestore();
      getSettingsSpy.mockRestore();
      createApprSpy.mockRestore();
      createCeoMsgSpy.mockRestore();
      updProjSpy.mockRestore();
      saveAssetSpy.mockRestore();
      (config as { workerToken: string }).workerToken = prevWorkerToken;
      if (prevEnv === undefined) delete process.env.SOCGO_ENV;
      else process.env.SOCGO_ENV = prevEnv;
    }
  });

  it('C02-3 — ffprobe kiểm tra TOÀN BỘ tệp bắt buộc (1 MP4 hợp lệ + 1 MP4 hỏng hoặc thiếu tệp → FAIL, không PASS nhờ .some())', () => {
    const tmpUploads = fs.mkdtempSync(path.join(os.tmpdir(), 'socgo-c02-allfiles-'));
    const good1 = path.join(tmpUploads, 'clip1.mp4');
    const good2 = path.join(tmpUploads, 'clip2.mp4');
    const corrupt2 = path.join(tmpUploads, 'bad2.mp4');
    fs.copyFileSync(VALID_MP4_FIXTURE, good1);
    fs.copyFileSync(VALID_MP4_FIXTURE, good2);
    const fakeHeader = Buffer.alloc(32);
    fakeHeader.writeUInt32BE(20, 0);
    fakeHeader.write('ftypmp42', 4, 'ascii');
    fs.writeFileSync(corrupt2, fakeHeader);

    const videoTask = {
      id: 'task_c02_vid',
      title: 'Dựng bộ 2 video MP4 quảng cáo',
      goal: 'Xuất đủ 2 tệp MP4',
      expected_output: '2 tệp .mp4 phát được',
      acceptance_criteria: '',
      task_category: 'video',
      tools: ['flow'],
      output_mode: 'draft_only' as const,
      output_text: 'Đã xuất 2 video',
    };

    try {
      // 1 good + 1 corrupt 32B header-only MP4 -> MUST FAIL (NOT pass via .some())!
      const mixedRes = verifyTaskCompletionEvidence(
        { ...videoTask, output_files: ['/uploads/clip1.mp4', '/uploads/bad2.mp4'] } as unknown as Task,
        { uploadsDirOverride: tmpUploads },
      );
      expect(mixedRes.passed).toBe(false);
      expect(mixedRes.reason_code).toBe('INVALID_VIDEO_MP4_FILE');

      // 1 good + 1 missing companion file -> MUST FAIL!
      const missingSecond = verifyTaskCompletionEvidence(
        { ...videoTask, output_files: ['/uploads/clip1.mp4', '/uploads/missing-thumb.png'] } as unknown as Task,
        { uploadsDirOverride: tmpUploads },
      );
      expect(missingSecond.passed).toBe(false);

      // BOTH files are genuine playable H.264 MP4s -> PASS!
      const bothGood = verifyTaskCompletionEvidence(
        { ...videoTask, output_files: ['/uploads/clip1.mp4', '/uploads/clip2.mp4'] } as unknown as Task,
        { uploadsDirOverride: tmpUploads },
      );
      expect(bothGood.passed).toBe(true);
    } finally {
      fs.rmSync(tmpUploads, { recursive: true, force: true });
    }
  });

  it('C02-4 — Zalo Scheduler KHÔNG được chuyển sang gửi text-only khi tệp đính kèm đã duyệt bị mất hoặc sửa byte trên đĩa', async () => {
    const tmpUploads = fs.mkdtempSync(path.join(os.tmpdir(), 'socgo-c02-zalo-'));
    fs.mkdirSync(path.join(tmpUploads, 'zalo'), { recursive: true });
    const imgPath = path.join(tmpUploads, 'zalo', 'promo.png');
    fs.writeFileSync(imgPath, VALID_PNG_BYTES);
    const prevUploads = config.uploadsDir;
    const prevEnv = process.env.SOCGO_ENV;
    (config as { uploadsDir: string }).uploadsDir = tmpUploads;
    process.env.SOCGO_ENV = 'sandbox';

    const campId = '11111111-1111-4111-8111-000000c02004';
    const apprId = '22222222-2222-4222-8222-000000c02004';
    const accId = '33333333-3333-4333-8333-000000c02004';
    const acc: ZaloAccount = {
      id: accId,
      company_id: config.defaultCompanyId,
      zalo_id: 'z_uid_1',
      name: 'Zalo 1',
      phone: '0900000001',
      avatar: null,
      status: 'active',
      enabled: true,
      daily_stranger_limit: 50,
      daily_friend_limit: 50,
      daily_group_post_limit: 50,
      sent_today: 0,
      friends_sent_today: 0,
      posts_sent_today: 0,
      last_reset_date: null,
      notes: '',
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
    const camp: ZaloCampaign = {
      id: campId,
      company_id: config.defaultCompanyId,
      code: 'ZL-C024',
      title: 'Zalo kèm ảnh',
      task_type: 'message',
      status: 'running',
      approval_id: apprId,
      source_task_id: null,
      content_task_id: null,
      account_ids: [accId],
      target_source: 'test',
      targets: [{ uid: 'sim_peer_z1', name: 'Chị Lan' }],
      message_content: 'Chào {ten}!\n---\nGửi anh/chị bảng giá kèm ảnh ạ.',
      variant_content: '',
      attachments: ['/uploads/zalo/promo.png'],
      start_time: '00:00',
      end_time: '23:59',
      daily_limit: 50,
      min_delay_sec: 10,
      max_delay_sec: 10,
      distribution_mode: 'rotate',
      target_count: 1,
      sent_count: 0,
      success_count: 0,
      error_count: 0,
      reply_count: 0,
      sent_today: 0,
      last_run_at: null,
      last_run_date: null,
      approved_version: 1,
      created_by: 'director',
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };

    const snap = buildZaloCampaignApprovalSnapshot({
      campaignId: campId,
      taskType: 'message',
      accounts: [acc],
      targets: camp.targets,
      messageContent: camp.message_content,
      attachments: camp.attachments,
      scheduleWindow: `${camp.start_time}-${camp.end_time}`,
      dailyLimit: camp.daily_limit,
      minDelaySec: camp.min_delay_sec,
      maxDelaySec: camp.max_delay_sec,
      distributionMode: camp.distribution_mode,
      approvedVersion: camp.approved_version,
    });
    approvalSnapshotStore.save({
      approval_id: apprId,
      company_id: config.defaultCompanyId,
      kind: 'execution',
      entity_type: 'zalo_campaign',
      entity_id: campId,
      status: 'approved',
      snapshot: snap,
      approved_by_id: 'dir_1',
      approved_by_name: 'Giám đốc',
    });

    // DELETE the approved attachment from disk BEFORE the real scheduler tick runs!
    fs.unlinkSync(imgPath);

    const emergencySpy = vi.spyOn(emergencyService, 'readEmergencyStopState').mockResolvedValue({ state: 'inactive' });
    const emBoolSpy = vi.spyOn(emergencyService, 'isEmergencyStopActive').mockResolvedValue(false);
    const sendMsgSpy = vi.spyOn(zaloPersonalService, 'sendMessage');
    const pausedSpy = vi.spyOn(zaloRepo, 'getGlobalPaused').mockResolvedValue(false);
    const listCampSpy = vi.spyOn(zaloRepo, 'listCampaigns').mockResolvedValue([camp]);
    const listAccSpy = vi.spyOn(zaloRepo, 'listAccounts').mockResolvedValue([acc]);
    const getApprSpy = vi.spyOn(repo, 'getApproval').mockResolvedValue({ id: apprId, status: 'approved' } as never);
    const logged: Array<{ status: string; error_msg: string }> = [];
    const addLogSpy = vi.spyOn(zaloRepo, 'addCampaignLog').mockImplementation(async (row) => {
      logged.push({ status: row.status, error_msg: row.error_msg });
      return {} as never;
    });
    const recResSpy = vi.spyOn(zaloRepo, 'recordCampaignSendResult').mockResolvedValue({} as never);
    const updCampSpy = vi.spyOn(zaloRepo, 'updateCampaign').mockResolvedValue(camp);
    const claimSlotSpy = vi.spyOn(zaloRepo, 'claimCampaignSlot').mockResolvedValue(true);
    const hasLogSpy = vi.spyOn(zaloRepo, 'hasSuccessfulCampaignLog').mockResolvedValue(false);
    const avatarSpy = vi.spyOn(zaloRepo, 'findAvatarsByUids').mockResolvedValue(new Map());
    const getCampSpy = vi.spyOn(zaloRepo, 'getCampaign').mockResolvedValue(camp);

    try {
      resetCampaignScheduleWait(campId);
      resetZaloAccountCooldowns();
      await triggerZaloSchedulerTick({ allowSimulatedTick: true, skipShortMessageDelay: true });

      // MUST NOT fall back to text-only! ZERO sendMessage calls (even for Part 1)!
      expect(sendMsgSpy).toHaveBeenCalledTimes(0);
      expect(logged.some((l) => l.status === 'error' && /MEDIA_FILE_UNVERIFIABLE/.test(l.error_msg))).toBe(true);
    } finally {
      (config as { uploadsDir: string }).uploadsDir = prevUploads;
      if (prevEnv === undefined) delete process.env.SOCGO_ENV;
      else process.env.SOCGO_ENV = prevEnv;
      fs.rmSync(tmpUploads, { recursive: true, force: true });
      emergencySpy.mockRestore();
      emBoolSpy.mockRestore();
      sendMsgSpy.mockRestore();
      pausedSpy.mockRestore();
      listCampSpy.mockRestore();
      listAccSpy.mockRestore();
      getApprSpy.mockRestore();
      addLogSpy.mockRestore();
      recResSpy.mockRestore();
      updCampSpy.mockRestore();
      claimSlotSpy.mockRestore();
      hasLogSpy.mockRestore();
      avatarSpy.mockRestore();
      getCampSpy.mockRestore();
    }
  });

  // ===========================================================================
  // C03 — KIỂM THỬ SCHEDULER THỰC TẾ (EMAIL, ZALO, FACEBOOK, VIDEO + SCHEDULE/VERSION DRIFT + APPROVAL ID)
  // ===========================================================================

  it('C03-1 — Email Scheduler tick thực tế: đa tài khoản, đa bước, đa người nhận chạy sạch ở Sandbox; đổi lịch/điều kiện sau duyệt → dừng về pending_approval, 0 lần gửi', async () => {
    const prevEnv = process.env.SOCGO_ENV;
    process.env.SOCGO_ENV = 'sandbox';

    const campId = '11111111-1111-4111-8111-000000c03001';
    const apprId = '22222222-2222-4222-8222-000000c03001';
    const acc1: EmailAccount = {
      id: '33333333-3333-4333-8333-000000c03001',
      company_id: config.defaultCompanyId,
      email: 'sales1@sandbox.local',
      display_name: 'Sales 1',
      provider: 'gmail',
      smtp_host: 'smtp.sandbox.local',
      smtp_port: 465,
      smtp_secure: true,
      imap_host: 'imap.sandbox.local',
      imap_port: 993,
      imap_secure: true,
      encrypted_credentials: 'enc_1',
      status: 'active',
      enabled: true,
      is_default: true,
      daily_limit: 100,
      sent_today: 0,
      last_reset_date: null,
      signature_html: '<p>Sales 1</p>',
      auto_reply_enabled: false,
      last_error: '',
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
    const acc2: EmailAccount = {
      ...acc1,
      id: '33333333-3333-4333-8333-000000c03002',
      email: 'sales2@sandbox.local',
      display_name: 'Sales 2',
      signature_html: '<p>Sales 2</p>',
    };

    const steps = [
      { id: 's1', step_order: 1, delay_days: 0, delay_hours: 0, condition: 'all' as const, subject: 'Bước 1 cho {{name}}', variant_subject: '', body_html: '<p>Xin chào {{name}}, giới thiệu SocGO.</p>' },
      { id: 's2', step_order: 2, delay_days: 1, delay_hours: 0, condition: 'if_not_replied' as const, subject: 'Bước 2 nhắc {{name}}', variant_subject: '', body_html: '<p>Gửi lại ưu đãi cho {{name}}.</p>' },
    ];
    const camp: EmailCampaign = {
      id: campId,
      company_id: config.defaultCompanyId,
      code: 'EM-C031',
      title: 'Email Scheduler Real Tick',
      status: 'running',
      approval_id: apprId,
      account_ids: [acc1.id, acc2.id],
      target_source: 'test',
      steps,
      total_contacts: 2,
      sent_count: 0,
      sent_today: 0,
      open_count: 0,
      click_count: 0,
      reply_count: 0,
      bounce_count: 0,
      daily_limit: 50,
      min_delay_sec: 10,
      max_delay_sec: 10,
      start_time: '07:00',
      end_time: '21:00',
      stop_on_reply: true,
      auto_reply_enabled: false,
      track_opens: true,
      track_clicks: true,
      last_run_at: null,
      last_run_date: null,
      created_by: 'director',
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };

    const noonVnEpoch = Date.UTC(2026, 11, 20, 5, 0, 0);
    const enrollments: EmailCampaignEnrollment[] = [
      {
        id: 'enr_1',
        company_id: config.defaultCompanyId,
        campaign_id: campId,
        contact_email: 'sim_lead1@sandbox.local',
        contact_name: 'Anh Minh',
        custom_vars: {},
        current_step: 0,
        status: 'active',
        has_opened: false,
        has_clicked: false,
        has_replied: false,
        next_send_at: new Date(noonVnEpoch - 60_000).toISOString(),
        last_sent_at: null,
        created_at: new Date(noonVnEpoch - 120_000).toISOString(),
      },
      {
        id: 'enr_2',
        company_id: config.defaultCompanyId,
        campaign_id: campId,
        contact_email: 'sim_lead2@sandbox.local',
        contact_name: 'Chị Hoa',
        custom_vars: {},
        current_step: 0,
        status: 'active',
        has_opened: false,
        has_clicked: false,
        has_replied: false,
        next_send_at: new Date(noonVnEpoch - 60_000).toISOString(),
        last_sent_at: null,
        created_at: new Date(noonVnEpoch - 120_000).toISOString(),
      },
    ];

    const trackingBaseUrl = 'https://socgo.vn';
    const campSnap = buildEmailCampaignApprovalSnapshot({
      campaignId: campId,
      accounts: [acc1, acc2],
      steps,
      targets: enrollments.map((e) => ({ email: e.contact_email, name: e.contact_name })),
      trackOpens: camp.track_opens,
      trackClicks: camp.track_clicks,
      trackingBaseUrl,
      startTime: camp.start_time,
      endTime: camp.end_time,
      dailyLimit: camp.daily_limit,
      stopOnReply: camp.stop_on_reply,
    });
    approvalSnapshotStore.save({
      approval_id: apprId,
      company_id: config.defaultCompanyId,
      kind: 'execution',
      entity_type: 'email_campaign',
      entity_id: campId,
      status: 'approved',
      snapshot: campSnap,
      approved_by_id: 'dir_1',
      approved_by_name: 'Giám đốc',
    });

    const sentLogs: Array<{ account_id: string | null; recipient_email: string; step_order: number; status: string }> = [];
    const emergencySpy = vi.spyOn(emergencyService, 'readEmergencyStopState').mockResolvedValue({ state: 'inactive' });
    const emBoolSpy = vi.spyOn(emergencyService, 'isEmergencyStopActive').mockResolvedValue(false);
    const settingsSpy = vi.spyOn(emailRepo, 'getEmailSettings').mockResolvedValue({
      email_global_paused: false,
      email_tracking_base_url: trackingBaseUrl,
    } as never);
    const listAccSpy = vi.spyOn(emailRepo, 'listAccounts').mockResolvedValue([acc1, acc2]);
    const listCampSpy = vi.spyOn(emailRepo, 'listCampaigns').mockImplementation(async () => [camp]);
    const listContactsSpy = vi.spyOn(emailRepo, 'listContacts').mockResolvedValue([]);
    const listEnrSpy = vi.spyOn(emailRepo, 'listEnrollments').mockImplementation(async () => enrollments);
    const getApprSpy = vi.spyOn(repo, 'getApproval').mockResolvedValue({ id: apprId, status: 'approved' } as never);
    const updCampSpy = vi.spyOn(emailRepo, 'updateCampaign').mockImplementation(async (_id, patch) => {
      Object.assign(camp, patch);
      return camp;
    });
    const updEnrSpy = vi.spyOn(emailRepo, 'updateEnrollment').mockImplementation(async (id, patch) => {
      const e = enrollments.find((x) => x.id === id)!;
      Object.assign(e, patch);
      return e;
    });
    const incAccSpy = vi.spyOn(emailRepo, 'incrementAccountSent').mockResolvedValue(undefined);
    const createLogSpy = vi.spyOn(emailRepo, 'createCampaignLog').mockImplementation(async (log) => {
      sentLogs.push({
        account_id: log.account_id,
        recipient_email: log.recipient_email,
        step_order: log.step_order,
        status: log.status,
      });
      return {} as never;
    });
    const upsertThrSpy = vi.spyOn(emailRepo, 'upsertThread').mockResolvedValue({ id: 'thr_1' } as never);
    const addMsgSpy = vi.spyOn(emailRepo, 'addThreadMessage').mockResolvedValue({} as never);

    try {
      // Tick 1: Recipient 1, Step 1, Account 1 (simulated Sandbox!)
      resetEmailCampaignScheduleWait(campId);
      await triggerEmailSchedulerTick({ allowSimulatedTick: true, nowMs: noonVnEpoch, skipImapSync: true });
      // Tick 2: Recipient 2, Step 1, Account 2 (multi-account rotation!)
      resetEmailCampaignScheduleWait(campId);
      await triggerEmailSchedulerTick({ allowSimulatedTick: true, nowMs: noonVnEpoch, skipImapSync: true });

      // Advance Recipient 1's next_send_at to due for Step 2, Tick 3 -> Step 2 executes cleanly!
      enrollments[0].next_send_at = new Date(noonVnEpoch - 10_000).toISOString();
      resetEmailCampaignScheduleWait(campId);
      await triggerEmailSchedulerTick({ allowSimulatedTick: true, nowMs: noonVnEpoch, skipImapSync: true });

      expect(sentLogs.filter((l) => l.status === 'sent')).toHaveLength(3);
      expect(new Set(sentLogs.map((l) => l.account_id)).size).toBe(2); // Both accounts used!
      expect(sentLogs.some((l) => l.step_order === 2 && l.recipient_email === 'sim_lead1@sandbox.local')).toBe(true);

      // Now MUTATE campaign schedule (end_time 21:00 -> 23:00) AFTER approval -> MUST pause to pending_approval & 0 more sends!
      camp.end_time = '23:00';
      enrollments[1].next_send_at = new Date(noonVnEpoch - 10_000).toISOString();
      resetEmailCampaignScheduleWait(campId);
      await triggerEmailSchedulerTick({ allowSimulatedTick: true, nowMs: noonVnEpoch, skipImapSync: true });
      expect(camp.status).toBe('pending_approval');
      expect(sentLogs.filter((l) => l.status === 'sent')).toHaveLength(3);
    } finally {
      if (prevEnv === undefined) delete process.env.SOCGO_ENV;
      else process.env.SOCGO_ENV = prevEnv;
      emergencySpy.mockRestore();
      emBoolSpy.mockRestore();
      settingsSpy.mockRestore();
      listAccSpy.mockRestore();
      listCampSpy.mockRestore();
      listContactsSpy.mockRestore();
      listEnrSpy.mockRestore();
      getApprSpy.mockRestore();
      updCampSpy.mockRestore();
      updEnrSpy.mockRestore();
      incAccSpy.mockRestore();
      createLogSpy.mockRestore();
      upsertThrSpy.mockRestore();
      addMsgSpy.mockRestore();
    }
  });

  it('C03-2 — Zalo Scheduler tick thực tế: đa tài khoản + đa người nhận + ảnh thật; đổi khung giờ/phiên bản sau duyệt → dừng về pending_approval, 0 lần gửi', async () => {
    const tmpUploads = fs.mkdtempSync(path.join(os.tmpdir(), 'socgo-c03-zalo-'));
    fs.mkdirSync(path.join(tmpUploads, 'zalo'), { recursive: true });
    fs.writeFileSync(path.join(tmpUploads, 'zalo', 'card.png'), VALID_PNG_BYTES);
    const prevUploads = config.uploadsDir;
    const prevEnv = process.env.SOCGO_ENV;
    (config as { uploadsDir: string }).uploadsDir = tmpUploads;
    process.env.SOCGO_ENV = 'sandbox';

    const campId = '11111111-1111-4111-8111-000000c03002';
    const apprId = '22222222-2222-4222-8222-000000c03002';
    const acc1: ZaloAccount = {
      id: '33333333-3333-4333-8333-000000c03101',
      company_id: config.defaultCompanyId,
      zalo_id: 'z1',
      name: 'Zalo 1',
      phone: '0900000101',
      avatar: null,
      status: 'active',
      enabled: true,
      daily_stranger_limit: 50,
      daily_friend_limit: 50,
      daily_group_post_limit: 50,
      sent_today: 0,
      friends_sent_today: 0,
      posts_sent_today: 0,
      last_reset_date: null,
      notes: '',
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
    const acc2: ZaloAccount = { ...acc1, id: '33333333-3333-4333-8333-000000c03102', zalo_id: 'z2', name: 'Zalo 2' };

    const camp: ZaloCampaign = {
      id: campId,
      company_id: config.defaultCompanyId,
      code: 'ZL-C032',
      title: 'Zalo Real Tick',
      task_type: 'message',
      status: 'running',
      approval_id: apprId,
      source_task_id: null,
      content_task_id: null,
      account_ids: [acc1.id, acc2.id],
      target_source: 'test',
      targets: [
        { uid: 'sim_u1', name: 'Anh Hùng' },
        { uid: 'sim_u2', name: 'Chị Mai' },
        { uid: 'sim_u3', name: 'Anh Dũng' },
      ],
      message_content: 'Chào {ten}!\n---\nGửi anh/chị thông tin SocGO ạ.',
      variant_content: '',
      attachments: ['/uploads/zalo/card.png'],
      start_time: '07:00',
      end_time: '21:00',
      daily_limit: 30,
      min_delay_sec: 25,
      max_delay_sec: 60,
      distribution_mode: 'rotate',
      target_count: 3,
      sent_count: 0,
      success_count: 0,
      error_count: 0,
      reply_count: 0,
      sent_today: 0,
      last_run_at: null,
      last_run_date: null,
      approved_version: 1,
      created_by: 'director',
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };

    const snap = buildZaloCampaignApprovalSnapshot({
      campaignId: campId,
      taskType: 'message',
      accounts: [acc1, acc2],
      targets: camp.targets,
      messageContent: camp.message_content,
      attachments: camp.attachments,
      scheduleWindow: `${camp.start_time}-${camp.end_time}`,
      dailyLimit: camp.daily_limit,
      minDelaySec: camp.min_delay_sec,
      maxDelaySec: camp.max_delay_sec,
      distributionMode: camp.distribution_mode,
      approvedVersion: camp.approved_version,
    });
    approvalSnapshotStore.save({
      approval_id: apprId,
      company_id: config.defaultCompanyId,
      kind: 'execution',
      entity_type: 'zalo_campaign',
      entity_id: campId,
      status: 'approved',
      snapshot: snap,
      approved_by_id: 'dir_1',
      approved_by_name: 'Giám đốc',
    });

    const sdkSend = vi.fn();
    const sessSpy = vi.spyOn(zaloPersonalService, 'getSession').mockReturnValue({ sendMessage: sdkSend });
    const emergencySpy = vi.spyOn(emergencyService, 'readEmergencyStopState').mockResolvedValue({ state: 'inactive' });
    const emBoolSpy = vi.spyOn(emergencyService, 'isEmergencyStopActive').mockResolvedValue(false);
    const pausedSpy = vi.spyOn(zaloRepo, 'getGlobalPaused').mockResolvedValue(false);
    const listCampSpy = vi.spyOn(zaloRepo, 'listCampaigns').mockImplementation(async () => (camp.status === 'running' ? [camp] : []));
    const listAccSpy = vi.spyOn(zaloRepo, 'listAccounts').mockResolvedValue([acc1, acc2]);
    const getAccSpy = vi.spyOn(zaloRepo, 'getAccount').mockImplementation(async (id) => (id === acc1.id ? acc1 : acc2));
    const getApprSpy = vi.spyOn(repo, 'getApproval').mockResolvedValue({ id: apprId, status: 'approved' } as never);
    const updCampSpy = vi.spyOn(zaloRepo, 'updateCampaign').mockImplementation(async (_id, patch) => {
      Object.assign(camp, patch);
      return camp;
    });
    const sentLogs: Array<{ account_id: string | null; status: string }> = [];
    const addLogSpy = vi.spyOn(zaloRepo, 'addCampaignLog').mockImplementation(async (row) => {
      sentLogs.push({ account_id: row.account_id, status: row.status });
      return {} as never;
    });
    const incSpy = vi.spyOn(zaloRepo, 'incrementAccountDailyUsage').mockResolvedValue(undefined);
    const recResSpy = vi.spyOn(zaloRepo, 'recordCampaignSendResult').mockImplementation(async (_id, r) => {
      camp.sent_count += 1;
      if (r.ok) camp.success_count += 1;
      return camp;
    });
    const upsertConvSpy = vi.spyOn(zaloRepo, 'upsertConversation').mockResolvedValue({ id: 'conv_1' } as never);
    const addMsgSpy = vi.spyOn(zaloRepo, 'addChatMessage').mockResolvedValue({} as never);
    const avatarSpy = vi.spyOn(zaloRepo, 'findAvatarsByUids').mockResolvedValue(new Map());
    const claimSlotSpy = vi.spyOn(zaloRepo, 'claimCampaignSlot').mockResolvedValue(true);
    const hasLogSpy = vi.spyOn(zaloRepo, 'hasSuccessfulCampaignLog').mockResolvedValue(false);

    try {
      const noonVnEpoch = Date.UTC(2026, 11, 20, 5, 0, 0);

      // Tick 1 & 2: rotate across acc1 & acc2 cleanly in simulated mode (0 zca-js SDK calls!)
      resetCampaignScheduleWait(campId);
      resetZaloAccountCooldowns();
      await triggerZaloSchedulerTick({ allowSimulatedTick: true, nowMs: noonVnEpoch, skipShortMessageDelay: true });
      resetCampaignScheduleWait(campId);
      resetZaloAccountCooldowns();
      await triggerZaloSchedulerTick({ allowSimulatedTick: true, nowMs: noonVnEpoch, skipShortMessageDelay: true });

      expect(sentLogs.filter((l) => l.status === 'success')).toHaveLength(2);
      expect(new Set(sentLogs.map((l) => l.account_id)).size).toBe(2);
      expect(sdkSend).toHaveBeenCalledTimes(0);

      // Mutate campaign schedule/version (approved_version 1 -> 2, or daily_limit 30 -> 100) AFTER approval -> MUST pause to pending_approval, 0 sends!
      camp.daily_limit = 100;
      resetCampaignScheduleWait(campId);
      await triggerZaloSchedulerTick({ allowSimulatedTick: true, nowMs: noonVnEpoch, skipShortMessageDelay: true });
      expect(camp.status).toBe('pending_approval');
      expect(sentLogs.filter((l) => l.status === 'success')).toHaveLength(2);
      expect(sdkSend).toHaveBeenCalledTimes(0);
    } finally {
      (config as { uploadsDir: string }).uploadsDir = prevUploads;
      if (prevEnv === undefined) delete process.env.SOCGO_ENV;
      else process.env.SOCGO_ENV = prevEnv;
      fs.rmSync(tmpUploads, { recursive: true, force: true });
      sessSpy.mockRestore();
      emergencySpy.mockRestore();
      emBoolSpy.mockRestore();
      pausedSpy.mockRestore();
      listCampSpy.mockRestore();
      listAccSpy.mockRestore();
      getAccSpy.mockRestore();
      getApprSpy.mockRestore();
      updCampSpy.mockRestore();
      addLogSpy.mockRestore();
      incSpy.mockRestore();
      recResSpy.mockRestore();
      upsertConvSpy.mockRestore();
      addMsgSpy.mockRestore();
      avatarSpy.mockRestore();
      claimSlotSpy.mockRestore();
      hasLogSpy.mockRestore();
    }
  });

  it('C03-3 — Facebook & Video Scheduler ticks thực tế chạy bài đến giờ và lưu bằng chứng digest/approval/attempt bất biến; đổi lịch sau duyệt bị chặn', async () => {
    const tmpUploads = fs.mkdtempSync(path.join(os.tmpdir(), 'socgo-c03-social-'));
    fs.mkdirSync(path.join(tmpUploads, 'social'), { recursive: true });
    fs.copyFileSync(VALID_MP4_FIXTURE, path.join(tmpUploads, 'social', 'reel.mp4'));
    const prevUploads = config.uploadsDir;
    const prevEnv = process.env.SOCGO_ENV;
    (config as { uploadsDir: string }).uploadsDir = tmpUploads;
    process.env.SOCGO_ENV = 'sandbox';

    const fbAccId = '33333333-3333-4333-8333-000000c03301';
    const ytAccId = '33333333-3333-4333-8333-000000c03302';
    const fbPostId = '11111111-1111-4111-8111-000000c03301';
    const ytPostId = '11111111-1111-4111-8111-000000c03302';
    const apprFbId = '22222222-2222-4222-8222-000000c03301';
    const apprYtId = '22222222-2222-4222-8222-000000c03302';

    const dueTime = new Date(Date.now() - 60_000).toISOString();
    const fbAcc = {
      id: fbAccId,
      company_id: config.defaultCompanyId,
      platform: 'facebook',
      account_type: 'page',
      name: 'SocGO Page',
      platform_account_id: '103234235617073',
      connection_mode: 'api_token',
      connection_status: 'CONNECTED',
      encrypted_credentials: 'enc_fb',
      auto_publish_enabled: true,
      require_approval: true,
      enabled: true,
      daily_post_limit: 5,
      posted_today: 0,
      last_posted_date: null,
    } as unknown as SocialAccount;
    const ytAcc = {
      id: ytAccId,
      company_id: config.defaultCompanyId,
      platform: 'youtube',
      account_type: 'channel',
      name: 'SocGO YT',
      platform_account_id: 'UC_SOCGO',
      connection_mode: 'api_token',
      encrypted_credentials: 'enc_yt',
      enabled: true,
      daily_post_limit: 5,
      posted_today: 0,
      last_posted_date: null,
    } as unknown as SocialAccount;

    const fbPost: SocialPost = {
      id: fbPostId,
      company_id: config.defaultCompanyId,
      code: 'MXH-FB03',
      platform: 'facebook',
      account_id: fbAccId,
      target_ids: [],
      content_type: 'post',
      title: 'FB Real Tick',
      caption: 'Bài Facebook chạy qua scheduler thật',
      hashtags: ['#SocGO'],
      media_urls: [],
      privacy: 'public',
      scheduled_at: dueTime,
      published_at: null,
      published_url: '',
      status: 'scheduled',
      approval_id: apprFbId,
      source_task_id: null,
      attempt_count: 1,
      views_count: 0,
      likes_count: 0,
      comments_count: 0,
      shares_count: 0,
      error_msg: '',
      created_by: 'director',
      created_at: dueTime,
      updated_at: dueTime,
    };
    const ytPost: SocialPost = {
      ...fbPost,
      id: ytPostId,
      code: 'MXH-YT03',
      platform: 'youtube',
      account_id: ytAccId,
      content_type: 'short',
      title: 'YT Real Tick',
      caption: 'Video YouTube chạy qua scheduler thật',
      media_urls: ['/uploads/social/reel.mp4'],
      approval_id: apprYtId,
    };

    const fbSnap = buildFacebookPostExecutionSnapshot({ accountId: fbAccId, pageId: '103234235617073', post: fbPost });
    const fbDigest = computeExecutionSnapshotDigest(fbSnap);
    approvalSnapshotStore.save({
      approval_id: apprFbId,
      company_id: config.defaultCompanyId,
      kind: 'execution',
      entity_type: 'social_post',
      entity_id: fbPostId,
      status: 'approved',
      snapshot: fbSnap,
      approved_by_id: 'dir_1',
      approved_by_name: 'Giám đốc',
    });

    const ytSnap = buildVideoPostExecutionSnapshot({ platform: 'youtube', accountId: ytAccId, channelId: 'UC_SOCGO', post: ytPost });
    const ytDigest = computeExecutionSnapshotDigest(ytSnap);
    approvalSnapshotStore.save({
      approval_id: apprYtId,
      company_id: config.defaultCompanyId,
      kind: 'execution',
      entity_type: 'social_post',
      entity_id: ytPostId,
      status: 'approved',
      snapshot: ytSnap,
      approved_by_id: 'dir_1',
      approved_by_name: 'Giám đốc',
    });

    const releasedPatches: Record<string, Partial<SocialPost>> = {};
    const emergencySpy = vi.spyOn(emergencyService, 'readEmergencyStopState').mockResolvedValue({ state: 'inactive' });
    const emBoolSpy = vi.spyOn(emergencyService, 'isEmergencyStopActive').mockResolvedValue(false);
    const listPostSpy = vi.spyOn(socialRepo, 'listPosts').mockImplementation(async (p) => (p === 'facebook' ? [fbPost] : [ytPost]));
    const listAccSpy = vi.spyOn(socialRepo, 'listAccounts').mockImplementation(async (p) => (p === 'facebook' ? [fbAcc] : [ytAcc]));
    const getPostSpy = vi.spyOn(socialRepo, 'getPost').mockImplementation(async (id) => (id === fbPostId ? fbPost : ytPost));
    const getAccSpy = vi.spyOn(socialRepo, 'getAccount').mockImplementation(async (id) => (id === fbAccId ? fbAcc : ytAcc));
    const lockSpy = vi.spyOn(socialRepo, 'acquirePublishLock').mockResolvedValue({ acquired: true, lockToken: 'lk_1', post: fbPost });
    const relSpy = vi.spyOn(socialRepo, 'releasePublishLock').mockImplementation(async (id, _tok, patch) => {
      releasedPatches[id] = patch;
      return { ...fbPost, ...patch } as SocialPost;
    });
    const updPostSpy = vi.spyOn(socialRepo, 'updatePost').mockImplementation(async (id, patch) => {
      releasedPatches[id] = { ...(releasedPatches[id] || {}), ...patch };
      return { ...ytPost, ...patch } as SocialPost;
    });
    const updAccSpy = vi.spyOn(socialRepo, 'updateAccount').mockResolvedValue(fbAcc);
    const recAttSpy = vi.spyOn(socialRepo, 'recordPublishAttempt').mockResolvedValue({} as never);
    const auditSpy = vi.spyOn(socialRepo, 'writeAuditLog').mockResolvedValue({} as never);

    try {
      await publishDuePosts();
      expect(releasedPatches[fbPostId]?.status).toBe('published');
      expect(releasedPatches[fbPostId]?.published_digest).toBe(fbDigest);
      expect(releasedPatches[fbPostId]?.published_approval_id).toBe(apprFbId);
      expect(releasedPatches[fbPostId]?.published_target_id).toBe('103234235617073');

      await publishDueVideo('youtube');
      expect(releasedPatches[ytPostId]?.status).toBe('published');
      expect(releasedPatches[ytPostId]?.published_digest).toBe(ytDigest);
      expect(releasedPatches[ytPostId]?.published_approval_id).toBe(apprYtId);
    } finally {
      (config as { uploadsDir: string }).uploadsDir = prevUploads;
      if (prevEnv === undefined) delete process.env.SOCGO_ENV;
      else process.env.SOCGO_ENV = prevEnv;
      fs.rmSync(tmpUploads, { recursive: true, force: true });
      emergencySpy.mockRestore();
      emBoolSpy.mockRestore();
      listPostSpy.mockRestore();
      listAccSpy.mockRestore();
      getPostSpy.mockRestore();
      getAccSpy.mockRestore();
      lockSpy.mockRestore();
      relSpy.mockRestore();
      updPostSpy.mockRestore();
      updAccSpy.mockRestore();
      recAttSpy.mockRestore();
      auditSpy.mockRestore();
    }
  });

  it('C03-4 — Kiểm tra approval_id khớp tuyệt đối giữa yêu cầu và bản ghi phê duyệt được xác minh', () => {
    const snap = buildExecutionSnapshot({
      action: 'facebook.publish_page',
      channel: 'facebook',
      entityType: 'social_post',
      entityId: 'post_c034',
      senderAccountId: 'acc_1',
      targetIds: ['page_1'],
      caption: 'Nội dung chuẩn',
      mediaRefs: [],
      scheduledAt: null,
    });
    const stored = approvalSnapshotStore.save({
      approval_id: 'appr_REAL_A',
      company_id: config.defaultCompanyId,
      kind: 'execution',
      entity_type: 'social_post',
      entity_id: 'post_c034',
      status: 'approved',
      snapshot: snap,
      approved_by_id: 'dir_1',
      approved_by_name: 'Giám đốc',
    });

    // Pass DIFFERENT approvalId ('appr_OTHER_B') with record belonging to 'appr_REAL_A' -> MUST REJECT!
    const check = verifyExecutionApprovalBinding({
      approvalId: 'appr_OTHER_B',
      companyId: config.defaultCompanyId,
      currentSnapshot: snap,
      approvedRecordOverride: stored,
      expectedEntityType: 'social_post',
      expectedEntityId: 'post_c034',
    });
    expect(check.ok).toBe(false);
    expect(check.decision).toBe('REQUIRE_APPROVAL');
  });

  // ===========================================================================
  // C04 — KHẮC PHỤC HỒI QUY BỘ LỌC NỘI DUNG CHỈ DẪN NỘI BỘ
  // ===========================================================================

  it('C04-1 — Khôi phục toàn bộ quy tắc B07 + B07.2: chặn SYSTEM INSTRUCTION, [TODO], AI Reviewer, Đầu ra kỳ vọng & biến thể tiếng Việt; không chặn sai văn bản sạch', () => {
    const leakedSamples = [
      'SYSTEM INSTRUCTION: Viết bài quảng cáo cho SocGO.',
      'Ưu đãi tháng 12 — [TODO] điền số hotline sau.',
      'Mời AI Reviewer kiểm tra lại đoạn mở đầu này.',
      'Đầu ra kỳ vọng: 1 caption bán hàng ngắn gọn.',
      'QUY TẮC BẮT BUỘC: Không nhắc tới đối thủ.',
      'CHỈ DẪN NỘI BỘ: Nhớ chèn CTA ở cuối bài.',
      'INTERNAL NOTE: Khách VIP cần giảm 10%.',
      'Mục tiêu phiếu: Tăng tương tác Fanpage tháng 12.',
      'Tiêu chí nghiệm thu: Đủ 3 hashtag SocGO.',
      'Gửi [Tên Doanh Nghiệp] bảng báo giá tại [Điền link].',
      'Nhờ AI Designer vẽ thêm banner [Chèn ảnh] rồi chuyển sang CEO_REVIEW.',
      'giao phòng Marketing duyệt trước khi đăng.',
      'KET_QUA: {"pass": true}',
    ];
    for (const sample of leakedSamples) {
      const res = detectInternalInstructionsInContent(sample);
      expect(res.clean, `MUST block: ${sample}`).toBe(false);
      expect(res.matchedSignals.length, `signals for: ${sample}`).toBeGreaterThan(0);
    }

    // Genuine clean Vietnamese marketing messages -> 0 false positives!
    const cleanSamples = [
      'Chào anh Hùng, SocGO gửi ưu đãi đặt xe sân bay tháng 12 giảm ngay 15% cho chuyến khứ hồi!',
      'Đặt xe nhanh chóng, tài xế chuyên nghiệp, giá cước minh bạch tại https://socgo.vn.',
      'Chúc chị Tuyết buổi tối vui vẻ và nhiều năng lượng cho tuần làm việc mới ạ!',
    ];
    for (const clean of cleanSamples) {
      const res = detectInternalInstructionsInContent(clean);
      expect(res.clean, `MUST allow clean copy: ${clean}`).toBe(true);
    }
  });

  it('C04-2 — Chặn chỉ dẫn nội bộ (SYSTEM INSTRUCTION, [TODO], AI Reviewer, Đầu ra kỳ vọng) trên luồng thực tế Email, Zalo, Facebook, Browser, Approvals & Asset Library', async () => {
    const director = buildDirectorSubject(
      { id: 'dir_c04', email: 'dir@sandbox.local', role: 'director', name: 'Giám đốc', companyId: config.defaultCompanyId },
      config.defaultCompanyId,
    )!;
    const emergencySpy = vi.spyOn(emergencyService, 'readEmergencyStopState').mockResolvedValue({ state: 'inactive' });

    const prevJwt = config.jwtSecret;
    (config as { jwtSecret: string }).jwtSecret = prevJwt || 'synthetic-c04-jwt';

    try {
      // 1. Email blocks SYSTEM INSTRUCTION (even on Director manual_send!)
      await expect(
        sendAccountEmail({
          account: { id: 'e1', company_id: config.defaultCompanyId, email: 's@sandbox.local', status: 'active' } as unknown as EmailAccount,
          to: 'sim@sandbox.local',
          subject: 'Ưu đãi tháng 12',
          text: 'SYSTEM INSTRUCTION: gửi khách này',
          html: '<p>SYSTEM INSTRUCTION: gửi khách này</p>',
          policyContext: { entryPoint: 'manual_api', action: 'email.manual_send', subject: director, policyOverride: SANDBOX_ENV, emergencyStopStateOverride: 'inactive' },
        }),
      ).rejects.toThrow(/INTERNAL_INSTRUCTIONS_LEAKED/);

      // 2. Zalo blocks [TODO]
      const sdkSend = vi.fn();
      const sessSpy = vi.spyOn(zaloPersonalService, 'getSession').mockReturnValue({ sendMessage: sdkSend });
      try {
        await expect(
          zaloPersonalService.sendMessage('z1', 'sim_peer', {
            content: 'Chào anh/chị, liên hệ hotline [TODO] nhé!',
            policyContext: {
              entryPoint: 'manual_api',
              subject: director,
              verifiedAccountOverride: { id: 'z1', company_id: config.defaultCompanyId, status: 'active' },
              emergencyStopStateOverride: 'inactive',
              policyOverride: SANDBOX_ENV,
            },
          }),
        ).rejects.toThrow(/INTERNAL_INSTRUCTIONS_LEAKED/);
        expect(sdkSend).toHaveBeenCalledTimes(0);
      } finally {
        sessSpy.mockRestore();
      }

      // 3. Facebook blocks AI Reviewer
      const fbSpy = { publishText: vi.fn() } as unknown as FacebookGraphClient;
      await expect(
        publishToPage(
          { id: 'fb1', company_id: config.defaultCompanyId, platform: 'facebook', platform_account_id: '103234', enabled: true } as unknown as SocialAccount,
          { id: 'p_c04', status: 'scheduled', title: 'T', caption: 'Đã sửa theo góp ý của AI Reviewer!', hashtags: [], media_urls: [] } as unknown as SocialPost,
          fbSpy,
          { entryPoint: 'scheduler', subject: buildScheduledDelegationSubject({ serviceId: 'fb', companyId: config.defaultCompanyId, tool: 'facebook', delegationRecordId: 'p_c04' })! },
        ),
      ).rejects.toThrow(/INTERNAL_INSTRUCTIONS_LEAKED/);
      expect(fbSpy.publishText).toHaveBeenCalledTimes(0);

      // 4. POST /api/approvals blocks [TODO]
      const tok = signJwt({ id: 'dir_c04', email: 'dir@sandbox.local', role: 'director', name: 'Giám đốc' });
      const apprRes = await request(app)
        .post('/api/approvals')
        .set('Authorization', `Bearer ${tok}`)
        .send({
          title: 'Duyệt bài có TODO',
          level: 'red',
          execution_snapshot: {
            action: 'facebook.publish_page',
            channel: 'facebook',
            sender_account_id: 'fb1',
            target_ids: ['103234'],
            content_text: 'Đặt xe ngay tại [TODO]!',
            media_refs: [],
            scheduled_at: null,
          },
        });
      expect(apprRes.status).toBe(400);
      expect(apprRes.body.error.code).toBe('INTERNAL_INSTRUCTIONS_LEAKED');

      // 5. Asset Library blocks Đầu ra kỳ vọng / SYSTEM INSTRUCTION
      const saved = await assetRepo.saveFromApprovedTask(
        {
          id: 'task_c04_asset',
          title: 'Soạn caption Facebook',
          goal: 'Caption Fanpage',
          expected_output: 'Caption',
          acceptance_criteria: '',
          task_category: 'content',
          tools: [],
          output_text: 'SYSTEM INSTRUCTION — [TODO] thay số điện thoại',
          output_files: [],
          status: 'COMPLETED',
        } as unknown as Task,
        null,
        'AI Content',
      );
      expect(saved).toEqual([]);

      // 6. Browser /authorize blocks AI Reviewer leak
      const prevSocgoEnv = process.env.SOCGO_ENV;
      process.env.SOCGO_ENV = 'sandbox';
      const brSnap = buildBrowserJobExecutionSnapshot({
        accountId: 'acc_br_c04',
        targetUrl: 'https://www.facebook.com/groups/sim_c04',
        post: { id: 'post_br_c04', title: 'T', caption: 'Gửi AI Reviewer duyệt bài', hashtags: [], media_urls: [], scheduled_at: null },
      });
      const brDigest = computeExecutionSnapshotDigest(brSnap);
      const pcScope = { serviceScope: 'pc_worker' as const, companyId: config.defaultCompanyId, env: 'sandbox' as const, allowedTools: ['browser'] };
      const brTok = issueBrowserJobLease('job_c04', pcScope, brDigest, 60_000, 1);
      const poolSpy = vi.spyOn(pgClient, 'getPool').mockReturnValue({
        query: async () => ({
          rows: [{ id: 'job_c04', post_id: 'post_br_c04', account_id: 'acc_br_c04', target_url: 'https://www.facebook.com/groups/sim_c04', status: 'running', attempts: 1 }],
          rowCount: 1,
        }),
      } as unknown as ReturnType<typeof pgClient.getPool>);
      const getAccSpy = vi.spyOn(socialRepo, 'getAccount').mockResolvedValue({ id: 'acc_br_c04', company_id: config.defaultCompanyId, enabled: true, status: 'connected' } as unknown as SocialAccount);
      const getPostSpy = vi.spyOn(socialRepo, 'getPost').mockResolvedValue({ id: 'post_br_c04', title: 'T', caption: 'Gửi AI Reviewer duyệt bài', hashtags: [], media_urls: [], scheduled_at: null } as unknown as SocialPost);
      try {
        const authRes = await authorizeBrowserJob('job_c04', pcScope, { claimToken: brTok, payloadDigest: brDigest });
        expect(authRes.allowed).toBe(false);
        expect(authRes.reason_code).toBe('INTERNAL_INSTRUCTIONS_LEAKED');
      } finally {
        revokeBrowserJobLease('job_c04');
        poolSpy.mockRestore();
        getAccSpy.mockRestore();
        getPostSpy.mockRestore();
        if (prevSocgoEnv === undefined) delete process.env.SOCGO_ENV;
        else process.env.SOCGO_ENV = prevSocgoEnv;
      }
    } finally {
      (config as { jwtSecret: string }).jwtSecret = prevJwt;
      emergencySpy.mockRestore();
    }
  });
});
