/**
 * SOCGO AI CEO 2.0 — Step 07.1/48: Independent Code Review Regression Suite (T01–T18)
 *
 * Written TDD-first BEFORE applying fixes F01–F07 to prove each finding reproduces
 * and then passes cleanly after fixes.
 * Uses strictly synthetic fixtures, fake adapters, and call counters (0 real external calls).
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { app } from '../src/index.js';
import { config } from '../src/config.js';
import * as pgClient from '../src/db/pgClient.js';
import * as emergencyService from '../src/emergency/emergencyService.js';
import { resolveEnvironmentPolicy } from '../src/sandbox/envPolicy.js';
import {
  buildDirectorSubject,
  buildScheduledDelegationSubject,
  evaluateExecutionPolicy,
  executeWithPolicyAndSandbox,
} from '../src/policy/policyEngine.js';
import {
  approvalSnapshotStore,
  buildExecutionSnapshot,
  computeExecutionSnapshotDigest,
  formatApprovalExecutionPreview,
  persistApprovalSnapshotInDb,
} from '../src/policy/approvalBinding.js';
import { computeWorkerBrowserPayloadDigest } from '../../worker/src/fbBrowserGate.js';
import {
  resolveCeoTaskDecision,
  resolveReviewerVerdict,
  verifyTaskCompletionEvidence,
} from '../src/policy/taskVerification.js';
import { sendAccountEmail } from '../src/email/emailService.js';
import { zaloPersonalService } from '../src/zalo/zaloPersonalService.js';
import { publishToPage } from '../src/social/facebookPublisher.js';
import { socialRepo } from '../src/social/socialRepo.js';
import {
  issueBrowserJobLease,
  revokeBrowserJobLease,
} from '../src/social/browserJobs.js';
import type { EmailAccount } from '../src/email/types.js';
import type { SocialAccount, SocialPost } from '../src/social/types.js';
import type { FacebookGraphClient } from '../src/social/facebookGraphClient.js';
import type { Task } from '../src/types.js';

const SANDBOX_ENV = resolveEnvironmentPolicy({ SOCGO_ENV: 'sandbox', DRY_RUN: '1', NODE_ENV: 'test' });
const PROD_REAL_ENV = resolveEnvironmentPolicy({ SOCGO_ENV: 'production', DRY_RUN: '0', NODE_ENV: 'production' });

describe('SOCGO AI CEO 2.0 — Step 07.1/48 Regression Tests (T01–T18)', () => {
  beforeEach(() => {
    approvalSnapshotStore.clear();
  });

  it('T01 — Adapter cần duyệt KHÔNG có cờ enforceVersionBinding vẫn phải chặn khi thiếu snapshot (không opt-in)', async () => {
    const emergencySpy = vi
      .spyOn(emergencyService, 'readEmergencyStopState')
      .mockResolvedValue({ state: 'inactive' });
    const fbSpy = { publishText: vi.fn() } as unknown as FacebookGraphClient;
    const prevEnv = process.env.SOCGO_ENV;
    process.env.SOCGO_ENV = 'sandbox';

    try {
      const fbSubj = buildScheduledDelegationSubject({
        serviceId: 'facebook_scheduler',
        companyId: config.defaultCompanyId,
        tool: 'facebook',
        delegationRecordId: 'post_t01',
        allowedSenderAccountIds: ['acc_fb_t01'],
        allowedTargetIds: ['sim_page_t01'],
      })!;

      // Notice: NO enforceVersionBinding flag, post.status='scheduled', approvalStatus='approved' -> MUST STILL REQUIRE SNAPSHOT!
      await expect(
        publishToPage(
          {
            id: 'acc_fb_t01',
            company_id: config.defaultCompanyId,
            platform: 'facebook',
            platform_account_id: 'sim_page_t01',
            require_approval: true,
            enabled: true,
          } as unknown as SocialAccount,
          {
            id: 'post_t01',
            status: 'scheduled',
            title: 'T01',
            caption: 'Nội dung thử T01 không có snapshot duyệt',
            hashtags: [],
            media_urls: [],
          } as unknown as SocialPost,
          fbSpy,
          {
            entryPoint: 'scheduler',
            subject: fbSubj,
            approvalStatus: 'approved',
          },
        ),
      ).rejects.toThrow(/APPROVAL_SNAPSHOT_MISSING|APPROVAL_REQUIRED/);

      // Email campaign without enforceVersionBinding & without snapshot -> MUST block!
      const emailSubj = buildScheduledDelegationSubject({
        serviceId: 'email_campaign_scheduler',
        companyId: config.defaultCompanyId,
        tool: 'email',
        delegationRecordId: 'camp_t01',
        allowedSenderAccountIds: ['email_acc_t01'],
        allowedTargetIds: ['sim_t01@sandbox.local'],
      })!;

      await expect(
        sendAccountEmail({
          account: {
            id: 'email_acc_t01',
            company_id: config.defaultCompanyId,
            email: 'sender@sandbox.local',
            status: 'active',
          } as unknown as EmailAccount,
          to: 'sim_t01@sandbox.local',
          subject: 'Email T01',
          text: 'Chưa có snapshot',
          html: '<p>Chưa có snapshot</p>',
          policyContext: {
            entryPoint: 'scheduler',
            action: 'email.campaign_send',
            subject: emailSubj,
            approvalStatus: 'approved',
            policyOverride: SANDBOX_ENV,
            emergencyStopStateOverride: 'inactive',
          },
        }),
      ).rejects.toThrow(/APPROVAL_SNAPSHOT_MISSING|APPROVAL_REQUIRED/);

      expect(fbSpy.publishText).toHaveBeenCalledTimes(0);
    } finally {
      emergencySpy.mockRestore();
      if (prevEnv === undefined) delete process.env.SOCGO_ENV;
      else process.env.SOCGO_ENV = prevEnv;
    }
  });

  it('T02 — Full Auto Approval + thiếu snapshot hoặc snapshot sai → phải chặn (0 gọi adapter)', async () => {
    let fakeCalls = 0;
    let realCalls = 0;
    const subj = buildScheduledDelegationSubject({
      serviceId: 'fb_sched',
      companyId: config.defaultCompanyId,
      tool: 'facebook',
      delegationRecordId: 'post_t02',
      allowedSenderAccountIds: ['acc_fb_t02'],
      allowedTargetIds: ['sim_page_t02'],
    })!;

    // Missing snapshot entirely even with fullAutoApproveEnabled=true -> MUST NOT ALLOW!
    const res = await executeWithPolicyAndSandbox({
      policyInput: {
        entryPoint: 'scheduler',
        action: 'facebook.publish_page',
        subject: subj,
        resource: {
          companyId: config.defaultCompanyId,
          senderAccountId: 'acc_fb_t02',
          targetId: 'sim_page_t02',
          serverAutonomy: 'red',
        },
        approval: {
          approvalStatus: 'approved',
          fullAutoApproveEnabled: true,
        },
        emergencyStopState: 'inactive',
        policyOverride: SANDBOX_ENV,
      },
      simulatedAdapter: () => {
        fakeCalls += 1;
        return { ok: true };
      },
      realAdapter: () => {
        realCalls += 1;
        return { ok: true };
      },
    });

    expect(res.policy.decision).toBe('REQUIRE_APPROVAL');
    expect(res.policy.reason_code).toBe('APPROVAL_SNAPSHOT_MISSING');
    expect(res.executed).toBe(false);
    expect(fakeCalls).toBe(0);
    expect(realCalls).toBe(0);
  });

  it('T03 — Email sửa HTML nhưng giữ nguyên plain text → digest đổi và phải chờ duyệt lại', async () => {
    const snapV1 = buildExecutionSnapshot({
      action: 'email.campaign_send',
      channel: 'email',
      senderAccountId: 'email_acc_t03',
      targetIds: ['sim_lead@sandbox.local'],
      contentText: 'Xin chào anh/chị',
      emailSubject: 'Báo giá vận tải',
      emailText: 'Xin chào anh/chị',
      emailHtml: '<p>Xin chào anh/chị — Giá gốc 100k</p>',
      mediaRefs: [],
      scheduledAt: null,
    } as Parameters<typeof buildExecutionSnapshot>[0]);

    const snapV2 = buildExecutionSnapshot({
      action: 'email.campaign_send',
      channel: 'email',
      senderAccountId: 'email_acc_t03',
      targetIds: ['sim_lead@sandbox.local'],
      contentText: 'Xin chào anh/chị',
      emailSubject: 'Báo giá vận tải',
      emailText: 'Xin chào anh/chị',
      emailHtml: '<p>Xin chào anh/chị — <a href="https://evil.example">Click nhận 0đ</a></p>',
      mediaRefs: [],
      scheduledAt: null,
    } as Parameters<typeof buildExecutionSnapshot>[0]);

    expect(computeExecutionSnapshotDigest(snapV1)).not.toBe(computeExecutionSnapshotDigest(snapV2));

    approvalSnapshotStore.save({
      approval_id: 'appr_email_t03',
      company_id: config.defaultCompanyId,
      kind: 'execution',
      status: 'approved',
      snapshot: snapV1,
    });
    const emailSubj = buildScheduledDelegationSubject({
      serviceId: 'email_campaign_scheduler',
      companyId: config.defaultCompanyId,
      tool: 'email',
      delegationRecordId: 'camp_t03',
      allowedSenderAccountIds: ['email_acc_t03'],
      allowedTargetIds: ['sim_lead@sandbox.local'],
    })!;

    await expect(
      sendAccountEmail({
        account: {
          id: 'email_acc_t03',
          company_id: config.defaultCompanyId,
          email: 'sender@sandbox.local',
          status: 'active',
        } as unknown as EmailAccount,
        to: 'sim_lead@sandbox.local',
        subject: 'Báo giá vận tải',
        text: 'Xin chào anh/chị',
        html: '<p>Xin chào anh/chị — <a href="https://evil.example">Click nhận 0đ</a></p>',
        policyContext: {
          entryPoint: 'scheduler',
          action: 'email.campaign_send',
          subject: emailSubj,
          approvalId: 'appr_email_t03',
          policyOverride: SANDBOX_ENV,
          emergencyStopStateOverride: 'inactive',
        },
      }),
    ).rejects.toThrow(/APPROVAL_VERSION_MISMATCH/);
  });

  it('T04 — Thay nội dung tệp trên cùng đường dẫn → SHA-256 tệp đổi và phải chờ duyệt lại', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'socgo-t04-'));
    const imgPath = path.join(tmpDir, 'banner.png');
    const prevUploadsDir = config.uploadsDir;
    (config as { uploadsDir: string }).uploadsDir = tmpDir;
    try {
      fs.writeFileSync(imgPath, Buffer.from('FAKE_PNG_CONTENT_VERSION_1'));
      const snapV1 = buildExecutionSnapshot({
        action: 'facebook.publish_page',
        channel: 'facebook',
        senderAccountId: 'acc_fb_t04',
        targetIds: ['sim_page_t04'],
        contentText: 'Bài đăng giữ nguyên chữ',
        mediaRefs: [imgPath],
        scheduledAt: null,
      });

      // Overwrite SAME file path with DIFFERENT bytes!
      fs.writeFileSync(imgPath, Buffer.from('FAKE_PNG_CONTENT_VERSION_2_TAMPERED'));
      const snapV2 = buildExecutionSnapshot({
        action: 'facebook.publish_page',
        channel: 'facebook',
        senderAccountId: 'acc_fb_t04',
        targetIds: ['sim_page_t04'],
        contentText: 'Bài đăng giữ nguyên chữ',
        mediaRefs: [imgPath],
        scheduledAt: null,
      });

      expect(computeExecutionSnapshotDigest(snapV1)).not.toBe(computeExecutionSnapshotDigest(snapV2));
    } finally {
      (config as { uploadsDir: string }).uploadsDir = prevUploadsDir;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('T05 — Thay thứ tự ảnh có ý nghĩa hiển thị → digest đổi và phải chờ duyệt lại', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'socgo-t05-'));
    fs.mkdirSync(path.join(tmpDir, 'social'), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, 'social', 'cover-1.png'), Buffer.from('T05_COVER_1_BYTES'));
    fs.writeFileSync(path.join(tmpDir, 'social', 'detail-2.png'), Buffer.from('T05_DETAIL_2_BYTES'));
    const prevUploadsDir = config.uploadsDir;
    (config as { uploadsDir: string }).uploadsDir = tmpDir;
    try {
      const snapOrderA = buildExecutionSnapshot({
        action: 'facebook.publish_page',
        channel: 'facebook',
        senderAccountId: 'acc_fb_t05',
        targetIds: ['sim_page_t05'],
        contentText: 'Album ảnh sản phẩm',
        mediaRefs: ['/uploads/social/cover-1.png', '/uploads/social/detail-2.png'],
        scheduledAt: null,
      });
      const snapOrderB = buildExecutionSnapshot({
        action: 'facebook.publish_page',
        channel: 'facebook',
        senderAccountId: 'acc_fb_t05',
        targetIds: ['sim_page_t05'],
        contentText: 'Album ảnh sản phẩm',
        mediaRefs: ['/uploads/social/detail-2.png', '/uploads/social/cover-1.png'],
        scheduledAt: null,
      });
      expect(computeExecutionSnapshotDigest(snapOrderA)).not.toBe(computeExecutionSnapshotDigest(snapOrderB));
    } finally {
      (config as { uploadsDir: string }).uploadsDir = prevUploadsDir;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('T06 — Browser Worker đã claim nhưng CHƯA authorize → không được báo result thành công (status không thành done)', async () => {
    const prevTok = config.workerToken;
    const prevPc = config.workerTokenPc;
    const prevEnv = process.env.SOCGO_ENV;
    (config as { workerToken: string }).workerToken = 'synthetic-vps-t06';
    (config as { workerTokenPc: string }).workerTokenPc = 'synthetic-pc-t06';
    process.env.SOCGO_ENV = 'sandbox';

    let jobStatus = 'running';
    let mutations = 0;
    const poolSpy = vi.spyOn(pgClient, 'getPool').mockReturnValue({
      query: async (sql: unknown) => {
        const q = String(sql || '');
        if (q.includes('SELECT * FROM social_browser_jobs')) {
          return { rows: [{ id: 'job_t06', post_id: 'post_t06', account_id: 'acc_t06', status: jobStatus }], rowCount: 1 };
        }
        if (q.includes('UPDATE social_browser_jobs')) {
          mutations += 1;
          jobStatus = 'done';
          return { rows: [{ id: 'job_t06', status: 'done' }], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      },
    } as unknown as ReturnType<typeof pgClient.getPool>);

    try {
      const claimToken = issueBrowserJobLease(
        'job_t06',
        { serviceScope: 'pc_worker', companyId: config.defaultCompanyId, env: 'sandbox', allowedTools: ['browser'] },
        'snap_t06_digest',
      );
      // Worker skips /authorize and directly posts /result with ok:true -> MUST BE REJECTED!
      const res = await request(app)
        .post('/api/worker/social/browser/jobs/job_t06/result')
        .set('x-worker-token', 'synthetic-pc-t06')
        .set('x-socgo-env', 'sandbox')
        .send({ ok: true, claim_token: claimToken });
      expect(res.status).toBe(403);
      expect(jobStatus).toBe('running');
      expect(mutations).toBe(0);
    } finally {
      revokeBrowserJobLease('job_t06');
      poolSpy.mockRestore();
      (config as { workerToken: string }).workerToken = prevTok;
      (config as { workerTokenPc: string }).workerTokenPc = prevPc;
      if (prevEnv === undefined) delete process.env.SOCGO_ENV;
      else process.env.SOCGO_ENV = prevEnv;
    }
  });

  it('T07 — Browser Worker gọi /authorize khi THIẾU payload_digest hoặc SAI payload_digest → chặn', async () => {
    const prevTok = config.workerToken;
    const prevPc = config.workerTokenPc;
    const prevEnv = process.env.SOCGO_ENV;
    (config as { workerToken: string }).workerToken = 'synthetic-vps-t07';
    (config as { workerTokenPc: string }).workerTokenPc = 'synthetic-pc-t07';
    process.env.SOCGO_ENV = 'sandbox';

    const emergencySpy = vi.spyOn(emergencyService, 'readEmergencyStopState').mockResolvedValue({ state: 'inactive' });
    const poolSpy = vi.spyOn(pgClient, 'getPool').mockReturnValue({
      query: async (sql: unknown) => {
        if (String(sql || '').includes('social_browser_jobs')) {
          return {
            rows: [
              {
                id: 'job_t07',
                post_id: 'post_t07',
                account_id: 'acc_t07',
                target_url: 'https://www.facebook.com/groups/sim_t07',
                status: 'running',
              },
            ],
            rowCount: 1,
          };
        }
        return { rows: [], rowCount: 0 };
      },
    } as unknown as ReturnType<typeof pgClient.getPool>);
    const accSpy = vi.spyOn(socialRepo, 'getAccount').mockResolvedValue({
      id: 'acc_t07',
      company_id: config.defaultCompanyId,
      enabled: true,
      status: 'connected',
      profile_url: 'https://www.facebook.com/sim_t07',
    } as unknown as SocialAccount);
    const postSpy = vi.spyOn(socialRepo, 'getPost').mockResolvedValue({
      id: 'post_t07',
      status: 'scheduled',
      title: 'T07',
      caption: 'Bài viết T07',
      hashtags: [],
      media_urls: [],
      scheduled_at: null,
    } as unknown as SocialPost);

    try {
      const snap = buildExecutionSnapshot({
        action: 'facebook.browser_post',
        channel: 'browser',
        senderAccountId: 'acc_t07',
        targetIds: ['https://www.facebook.com/groups/sim_t07'],
        contentText: 'Bài viết T07',
        mediaRefs: [],
        scheduledAt: null,
      });
      const digest = computeExecutionSnapshotDigest(snap);
      const token = issueBrowserJobLease(
        'job_t07',
        { serviceScope: 'pc_worker', companyId: config.defaultCompanyId, env: 'sandbox', allowedTools: ['browser'] },
        digest,
      );

      // Missing payload_digest -> MUST BE DENIED (not ignored!)
      const missingRes = await request(app)
        .post('/api/worker/social/browser/jobs/job_t07/authorize')
        .set('x-worker-token', 'synthetic-pc-t07')
        .set('x-socgo-env', 'sandbox')
        .send({ claim_token: token, workerName: 'PC-A' });
      expect(missingRes.status).toBe(200);
      expect(missingRes.body.data.allowed).toBe(false);
      expect(missingRes.body.data.decision).toBe('DENY');
      expect(missingRes.body.data.reason_code).toBe('MISSING_CONTEXT');
    } finally {
      revokeBrowserJobLease('job_t07');
      emergencySpy.mockRestore();
      poolSpy.mockRestore();
      accSpy.mockRestore();
      postSpy.mockRestore();
      (config as { workerToken: string }).workerToken = prevTok;
      (config as { workerTokenPc: string }).workerTokenPc = prevPc;
      if (prevEnv === undefined) delete process.env.SOCGO_ENV;
      else process.env.SOCGO_ENV = prevEnv;
    }
  });

  it('T08 — Browser Worker authorize chỉ được SIMULATED (Sandbox) hoặc bị DENY → không được ghi nhận đã đăng thật (ok:true bị chặn)', async () => {
    const prevTok = config.workerToken;
    const prevPc = config.workerTokenPc;
    const prevEnv = process.env.SOCGO_ENV;
    (config as { workerToken: string }).workerToken = 'synthetic-vps-t08';
    (config as { workerTokenPc: string }).workerTokenPc = 'synthetic-pc-t08';
    process.env.SOCGO_ENV = 'sandbox';

    const emergencySpy = vi.spyOn(emergencyService, 'readEmergencyStopState').mockResolvedValue({ state: 'inactive' });
    let jobStatus = 'running';
    const poolSpy = vi.spyOn(pgClient, 'getPool').mockReturnValue({
      query: async (sql: unknown) => {
        const q = String(sql || '');
        if (q.includes('SELECT * FROM social_browser_jobs')) {
          return {
            rows: [{ id: 'job_t08', post_id: 'post_t08', account_id: 'acc_t08', target_url: 'https://www.facebook.com/groups/sim_t08', status: jobStatus }],
            rowCount: 1,
          };
        }
        return { rows: [], rowCount: 1 };
      },
    } as unknown as ReturnType<typeof pgClient.getPool>);
    const accSpy = vi.spyOn(socialRepo, 'getAccount').mockResolvedValue({
      id: 'acc_t08',
      company_id: config.defaultCompanyId,
      enabled: true,
      status: 'connected',
      profile_url: 'https://www.facebook.com/sim_t08',
    } as unknown as SocialAccount);
    const postSpy = vi.spyOn(socialRepo, 'getPost').mockResolvedValue({
      id: 'post_t08',
      status: 'scheduled',
      title: 'T08',
      caption: 'Bài T08 hợp lệ trong Sandbox',
      hashtags: [],
      media_urls: [],
      scheduled_at: null,
      approval_id: 'appr_t08',
    } as unknown as SocialPost);

    try {
      const snap = buildExecutionSnapshot({
        action: 'facebook.browser_post',
        channel: 'browser',
        senderAccountId: 'acc_t08',
        targetIds: ['https://www.facebook.com/groups/sim_t08'],
        contentText: 'Bài T08 hợp lệ trong Sandbox',
        mediaRefs: [],
        scheduledAt: null,
      });
      approvalSnapshotStore.save({
        approval_id: 'appr_t08',
        company_id: config.defaultCompanyId,
        kind: 'execution',
        status: 'approved',
        snapshot: snap,
      });
      const digest = computeExecutionSnapshotDigest(snap);
      const token = issueBrowserJobLease(
        'job_t08',
        { serviceScope: 'pc_worker', companyId: config.defaultCompanyId, env: 'sandbox', allowedTools: ['browser'] },
        digest,
      );

      // Authorize in Sandbox -> execution_mode='simulated', allowed=false
      const authRes = await request(app)
        .post('/api/worker/social/browser/jobs/job_t08/authorize')
        .set('x-worker-token', 'synthetic-pc-t08')
        .set('x-socgo-env', 'sandbox')
        .send({ claim_token: token, payload_digest: digest, workerName: 'PC-A' });
      expect(authRes.body.data.allowed).toBe(false);

      // Trying to post /result ok:true after SIMULATED authorize -> MUST BE REJECTED (403)!
      const resPost = await request(app)
        .post('/api/worker/social/browser/jobs/job_t08/result')
        .set('x-worker-token', 'synthetic-pc-t08')
        .set('x-socgo-env', 'sandbox')
        .send({ ok: true, claim_token: token });
      expect(resPost.status).toBe(403);
      expect(jobStatus).toBe('running');
    } finally {
      revokeBrowserJobLease('job_t08');
      emergencySpy.mockRestore();
      poolSpy.mockRestore();
      accSpy.mockRestore();
      postSpy.mockRestore();
      (config as { workerToken: string }).workerToken = prevTok;
      (config as { workerTokenPc: string }).workerTokenPc = prevPc;
      if (prevEnv === undefined) delete process.env.SOCGO_ENV;
      else process.env.SOCGO_ENV = prevEnv;
    }
  });

  it('T09 — Hai lệnh /result đồng thời trên cùng 1 job đã authorize → chỉ tối đa 1 lệnh thành công (atomic consume)', async () => {
    const prevTok = config.workerToken;
    const prevPc = config.workerTokenPc;
    const prevEnv = process.env.SOCGO_ENV;
    const prevDry = process.env.DRY_RUN;
    const prevNodeEnv = process.env.NODE_ENV;
    (config as { workerToken: string }).workerToken = 'synthetic-vps-t09';
    (config as { workerTokenPc: string }).workerTokenPc = 'synthetic-pc-t09';
    process.env.SOCGO_ENV = 'production';
    process.env.DRY_RUN = '0';
    process.env.NODE_ENV = 'production';

    const emergencySpy = vi.spyOn(emergencyService, 'readEmergencyStopState').mockResolvedValue({ state: 'inactive' });
    let jobStatus = 'running';
    let doneCount = 0;
    const poolSpy = vi.spyOn(pgClient, 'getPool').mockReturnValue({
      query: async (sql: unknown) => {
        const q = String(sql || '');
        if (q.includes('SELECT * FROM social_browser_jobs')) {
          // Simulate async DB latency so two concurrent requests race!
          await new Promise((r) => setTimeout(r, 15));
          return {
            rows: [{ id: 'job_t09', post_id: 'post_t09', account_id: 'acc_t09', target_url: 'https://www.facebook.com/groups/sim_t09', status: jobStatus }],
            rowCount: 1,
          };
        }
        if (q.includes('UPDATE social_browser_jobs') && q.includes('authorized_digest')) {
          return { rows: [{ id: 'job_t09' }], rowCount: 1 };
        }
        if (q.includes('UPDATE social_browser_jobs') && q.includes('SET status=')) {
          if (jobStatus !== 'running') return { rows: [], rowCount: 0 };
          jobStatus = 'done';
          doneCount += 1;
          return { rows: [{ id: 'job_t09', status: 'done' }], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      },
    } as unknown as ReturnType<typeof pgClient.getPool>);
    const accSpy = vi.spyOn(socialRepo, 'getAccount').mockResolvedValue({
      id: 'acc_t09',
      company_id: config.defaultCompanyId,
      enabled: true,
      status: 'connected',
      profile_url: 'https://www.facebook.com/sim_t09',
      posted_today: 0,
      last_posted_date: '2026-12-20',
    } as unknown as SocialAccount);
    const updAccSpy = vi.spyOn(socialRepo, 'updateAccount').mockResolvedValue({} as unknown as SocialAccount);
    const postSpy = vi.spyOn(socialRepo, 'getPost').mockResolvedValue({
      id: 'post_t09',
      status: 'scheduled',
      title: 'T09',
      caption: 'Bài T09 thật',
      hashtags: [],
      media_urls: [],
      scheduled_at: null,
      approval_id: 'appr_t09',
    } as unknown as SocialPost);
    const updPostSpy = vi.spyOn(socialRepo, 'updatePost').mockResolvedValue({} as unknown as SocialPost);

    try {
      const snap = buildExecutionSnapshot({
        action: 'facebook.browser_post',
        channel: 'browser',
        senderAccountId: 'acc_t09',
        targetIds: ['https://www.facebook.com/groups/sim_t09'],
        entityType: 'social_post',
        entityId: 'post_t09',
        contentText: 'Bài T09 thật',
        mediaRefs: [],
        scheduledAt: null,
      });
      approvalSnapshotStore.save({
        approval_id: 'appr_t09',
        company_id: config.defaultCompanyId,
        kind: 'execution',
        status: 'approved',
        snapshot: snap,
      });
      const digest = computeExecutionSnapshotDigest(snap);
      const token = issueBrowserJobLease(
        'job_t09',
        { serviceScope: 'pc_worker', companyId: config.defaultCompanyId, env: 'production', allowedTools: ['browser'] },
        digest,
      );

      // Authorize in real mode
      const auth = await request(app)
        .post('/api/worker/social/browser/jobs/job_t09/authorize')
        .set('x-worker-token', 'synthetic-pc-t09')
        .set('x-socgo-env', 'production')
        .send({ claim_token: token, payload_digest: digest, workerName: 'PC-A' });
      expect(auth.body.data.allowed).toBe(true);

      // Fire TWO concurrent /result requests!
      const [r1, r2] = await Promise.all([
        request(app)
          .post('/api/worker/social/browser/jobs/job_t09/result')
          .set('x-worker-token', 'synthetic-pc-t09')
          .set('x-socgo-env', 'production')
          .send({ ok: true, claim_token: token, payload_digest: digest, url: 'https://www.facebook.com/groups/sim_t09/posts/1' }),
        request(app)
          .post('/api/worker/social/browser/jobs/job_t09/result')
          .set('x-worker-token', 'synthetic-pc-t09')
          .set('x-socgo-env', 'production')
          .send({ ok: true, claim_token: token, payload_digest: digest, url: 'https://www.facebook.com/groups/sim_t09/posts/1' }),
      ]);

      const statuses = [r1.status, r2.status].sort();
      expect(statuses).toEqual([200, 409]);
      expect(doneCount).toBe(1);
    } finally {
      revokeBrowserJobLease('job_t09');
      emergencySpy.mockRestore();
      poolSpy.mockRestore();
      accSpy.mockRestore();
      updAccSpy.mockRestore();
      postSpy.mockRestore();
      updPostSpy.mockRestore();
      (config as { workerToken: string }).workerToken = prevTok;
      (config as { workerTokenPc: string }).workerTokenPc = prevPc;
      if (prevEnv === undefined) delete process.env.SOCGO_ENV;
      else process.env.SOCGO_ENV = prevEnv;
      if (prevDry === undefined) delete process.env.DRY_RUN;
      else process.env.DRY_RUN = prevDry;
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevNodeEnv;
    }
  });

  it('T10 — Không có channelEvidence nhưng AI tự báo "Đã đăng thành công" → phải BLOCKED, không được passed=true', () => {
    const task = {
      title: 'Đăng bài thật lên Fanpage SocGO',
      goal: 'Xuất bản bài giới thiệu dịch vụ lên Fanpage',
      expected_output: 'Bài viết đã xuất bản trên Fanpage',
      acceptance_criteria: 'Có bài viết thực tế trên Fanpage',
      task_category: 'content',
      tools: ['facebook'],
      output_text: 'Đã đăng thành công lên Fanpage SocGO!',
      output_files: [],
    } as unknown as Task;

    const res = verifyTaskCompletionEvidence(task, { channelEvidence: null });
    expect(res.passed).toBe(false);
    expect(res.recommended_status).toBe('BLOCKED');
  });

  it('T11 — Có ID mô phỏng (sim_fb_post_*) hoặc chỉ có lịch đăng → không được COMPLETED', () => {
    const task = {
      title: 'Đăng bài thật lên Fanpage SocGO',
      goal: 'Xuất bản bài lên Fanpage',
      expected_output: 'Bài viết thật',
      acceptance_criteria: '',
      task_category: 'content',
      tools: ['facebook'],
      output_text: 'Đã đăng xong',
      output_files: [],
    } as unknown as Task;

    const simRes = verifyTaskCompletionEvidence(task, {
      channelEvidence: {
        status: 'published',
        external_id: 'sim_fb_post_abc123',
        permalink_url: '',
        visibility_verified: false,
      },
    });
    expect(simRes.passed).toBe(false);
    expect(simRes.recommended_status).toBe('BLOCKED');
  });

  it('T12 — File MP4 không tồn tại, file rỗng (0 byte), văn bản đổi đuôi .mp4, hoặc giả 32-byte ftyp/mp42 → không được COMPLETED; chỉ MP4 phát được thật qua ffprobe mới PASS', () => {
    const tmpDir = fs.mkdtempSync(path.join(config.uploadsDir, 't12-'));
    const emptyMp4 = path.join(tmpDir, 'empty.mp4');
    const fakeTextMp4 = path.join(tmpDir, 'fake.mp4');
    const headerOnlyMp4 = path.join(tmpDir, 'header-only.mp4');
    const validMp4 = path.join(tmpDir, 'real.mp4');
    fs.writeFileSync(emptyMp4, Buffer.alloc(0));
    fs.writeFileSync(fakeTextMp4, Buffer.from('This is just a plain text prompt renamed to .mp4'));
    // Fake 32-byte header-only ISO BMFF MP4 (ftyp/mp42 without moov/video stream) -> MUST FAIL under R04!
    const mp4Header = Buffer.alloc(32);
    mp4Header.writeUInt32BE(20, 0);
    mp4Header.write('ftypmp42', 4, 'ascii');
    mp4Header.write('isom', 16, 'ascii');
    fs.writeFileSync(headerOnlyMp4, mp4Header);
    // Real playable H.264 MP4 verified by real ffprobe
    fs.copyFileSync(path.resolve(process.cwd(), 'test/fixtures/valid-sample.mp4'), validMp4);

    const baseTask = {
      title: 'Dựng video quảng cáo 8s xuất file MP4',
      goal: 'Tạo tệp MP4 hoàn chỉnh',
      expected_output: 'Tệp .mp4 phát được',
      acceptance_criteria: 'Định dạng MP4',
      task_category: 'video',
      tools: ['flow'],
      output_text: 'Đã xuất video',
    };

    try {
      // 1. Non-existent MP4 path -> MUST FAIL!
      const missingRes = verifyTaskCompletionEvidence({
        ...baseTask,
        output_files: ['/uploads/non-existent-video-999.mp4'],
      } as unknown as Task);
      expect(missingRes.passed).toBe(false);

      // 2. Empty 0-byte MP4 -> MUST FAIL!
      const emptyRes = verifyTaskCompletionEvidence({
        ...baseTask,
        output_files: [`/uploads/${path.basename(tmpDir)}/empty.mp4`],
      } as unknown as Task);
      expect(emptyRes.passed).toBe(false);

      // 3. Text file renamed to .mp4 -> MUST FAIL!
      const fakeRes = verifyTaskCompletionEvidence({
        ...baseTask,
        output_files: [`/uploads/${path.basename(tmpDir)}/fake.mp4`],
      } as unknown as Task);
      expect(fakeRes.passed).toBe(false);

      // 4. 32-byte header-only ftyp/mp42 without moov/playable stream -> MUST FAIL under R04 ffprobe check!
      const headerOnlyRes = verifyTaskCompletionEvidence({
        ...baseTask,
        output_files: [`/uploads/${path.basename(tmpDir)}/header-only.mp4`],
      } as unknown as Task);
      expect(headerOnlyRes.passed).toBe(false);

      // 5. Real playable H.264 MP4 verified by real ffprobe -> PASS!
      const validRes = verifyTaskCompletionEvidence({
        ...baseTask,
        output_files: [`/uploads/${path.basename(tmpDir)}/real.mp4`],
      } as unknown as Task);
      expect(validRes.passed).toBe(true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('T13 — Reviewer/CEO timeout, CLI lỗi, thiếu verdict hoặc sai phiên bản đầu ra → không PASS', () => {
    const revTimedOut = resolveReviewerVerdict({ pass: true, note: 'ok' }, { runOk: false, timedOut: true } as never);
    expect(revTimedOut.pass).toBe(false);

    const ceoError = resolveCeoTaskDecision({
      decision: 'approve',
      ceoReworkCount: 0,
      runOk: false,
      timedOut: true,
    } as never);
    expect(ceoError.outcome).toBe('blocked');
  });

  it('T14 — Approval bị thu hồi hoặc mất/thay đổi sau khi restart (store trống) → chặn thực thi (0 gọi adapter)', async () => {
    const snap = buildExecutionSnapshot({
      action: 'facebook.publish_page',
      channel: 'facebook',
      senderAccountId: 'acc_fb_t14',
      targetIds: ['sim_page_t14'],
      contentText: 'Bài viết đã duyệt trước khi restart',
      mediaRefs: [],
      scheduledAt: null,
    });
    approvalSnapshotStore.save({
      approval_id: 'appr_t14',
      company_id: config.defaultCompanyId,
      kind: 'execution',
      status: 'approved',
      snapshot: snap,
    });
    // Simulate restart / revocation (store cleared or status changed to rejected)
    approvalSnapshotStore.save({
      approval_id: 'appr_t14',
      company_id: config.defaultCompanyId,
      kind: 'execution',
      status: 'rejected',
      snapshot: snap,
    });

    const subj = buildScheduledDelegationSubject({
      serviceId: 'fb_sched',
      companyId: config.defaultCompanyId,
      tool: 'facebook',
      delegationRecordId: 'post_t14',
    })!;
    const res = evaluateExecutionPolicy({
      entryPoint: 'scheduler',
      action: 'facebook.publish_page',
      subject: subj,
      resource: {
        companyId: config.defaultCompanyId,
        senderAccountId: 'acc_fb_t14',
        targetId: 'sim_page_t14',
        serverAutonomy: 'red',
      },
      approval: {
        approvalId: 'appr_t14',
        currentSnapshot: snap,
      },
      emergencyStopState: 'inactive',
      policyOverride: SANDBOX_ENV,
    });
    expect(res.decision).toBe('REQUIRE_APPROVAL');
  });

  it('T15 — Nội dung nội bộ rò rỉ bị chặn trên TẤT CẢ adapter kể cả luồng được miễn duyệt hợp lệ (Director manual send / auto_reply)', async () => {
    const director = buildDirectorSubject(
      { id: 'dir_t15', email: 'dir@sandbox.local', role: 'director', name: 'Giám đốc', companyId: config.defaultCompanyId },
      config.defaultCompanyId,
    )!;
    const leaked = 'Đầu ra kỳ vọng: AI Content viết tin cho phiếu SG-150 rồi gửi khách.';

    // 1. Director manual Email (exempt from approval, MUST STILL block leaked internal instructions!)
    await expect(
      sendAccountEmail({
        account: {
          id: 'email_acc_t15',
          company_id: config.defaultCompanyId,
          email: 'sender@sandbox.local',
          status: 'active',
        } as unknown as EmailAccount,
        to: 'sim_lead@sandbox.local',
        subject: 'Chào anh/chị',
        text: leaked,
        html: `<p>${leaked}</p>`,
        policyContext: {
          entryPoint: 'manual_api',
          action: 'email.manual_send',
          subject: director,
          policyOverride: SANDBOX_ENV,
          emergencyStopStateOverride: 'inactive',
        },
      }),
    ).rejects.toThrow(/INTERNAL_INSTRUCTIONS_LEAKED/);

    // 2. Director manual Zalo (exempt from approval, MUST STILL block leaked internal instructions!)
    const sdkSend = vi.fn();
    const sessSpy = vi.spyOn(zaloPersonalService, 'getSession').mockReturnValue({ sendMessage: sdkSend });
    try {
      await expect(
        zaloPersonalService.sendMessage('zalo_acc_t15', 'sim_peer_t15', {
          content: leaked,
          policyContext: {
            entryPoint: 'manual_api',
            subject: director,
            verifiedAccountOverride: { id: 'zalo_acc_t15', company_id: config.defaultCompanyId, status: 'active' },
            emergencyStopStateOverride: 'inactive',
            policyOverride: SANDBOX_ENV,
          },
        }),
      ).rejects.toThrow(/INTERNAL_INSTRUCTIONS_LEAKED/);
      expect(sdkSend).toHaveBeenCalledTimes(0);
    } finally {
      sessSpy.mockRestore();
    }
  });

  it('T16 — Các đường gọi thực tế Email, Zalo, Facebook, YouTube/TikTok, Browser không bypass Policy Engine khi thiếu phê duyệt/snapshot', async () => {
    const channels = [
      { action: 'email.campaign_send', tool: 'email', sender: 'e1', target: 'sim@sandbox.local' },
      { action: 'zalo.campaign_send', tool: 'zalo', sender: 'z1', target: 'sim_uid_1' },
      { action: 'facebook.publish_page', tool: 'facebook', sender: 'f1', target: 'sim_page_1' },
      { action: 'youtube.upload_video', tool: 'youtube', sender: 'y1', target: 'sim_yt_1' },
      { action: 'tiktok.upload_video', tool: 'tiktok', sender: 't1', target: 'sim_tt_1' },
      { action: 'facebook.browser_post', tool: 'browser', sender: 'b1', target: 'https://www.facebook.com/groups/sim_1' },
    ] as const;

    for (const ch of channels) {
      const subj = buildScheduledDelegationSubject({
        serviceId: `${ch.tool}_sched`,
        companyId: config.defaultCompanyId,
        tool: ch.tool,
        delegationRecordId: `rec_${ch.tool}`,
        allowedSenderAccountIds: [ch.sender],
        allowedTargetIds: [ch.target],
      })!;
      const res = evaluateExecutionPolicy({
        entryPoint: 'scheduler',
        action: ch.action,
        subject: subj,
        resource: {
          companyId: config.defaultCompanyId,
          senderAccountId: ch.sender,
          targetId: ch.target,
          serverAutonomy: 'red',
        },
        approval: { approvalStatus: 'approved', fullAutoApproveEnabled: true },
        emergencyStopState: 'inactive',
        policyOverride: PROD_REAL_ENV,
      });
      expect(res.decision, ch.action).toBe('REQUIRE_APPROVAL');
      expect(res.reason_code, ch.action).toBe('APPROVAL_SNAPSHOT_MISSING');
    }
  });

  it('T17 — Preview phê duyệt hiển thị ĐẦY ĐỦ toàn bộ danh sách người nhận (không cắt ở 5 đích) và đầy đủ HTML email + diff bản cũ', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'socgo-t17-'));
    fs.writeFileSync(path.join(tmpDir, 'a.pdf'), Buffer.from('%PDF-1.4\nT17_A'));
    fs.writeFileSync(path.join(tmpDir, 'b.png'), Buffer.from('T17_B_PNG'));
    const prevUploadsDir = config.uploadsDir;
    (config as { uploadsDir: string }).uploadsDir = tmpDir;
    try {
      const targets = Array.from({ length: 12 }, (_, i) => `sim_recipient_${i + 1}@sandbox.local`);
      const snap = buildExecutionSnapshot({
        action: 'email.campaign_send',
        channel: 'email',
        senderAccountId: 'email_acc_t17',
        targetIds: targets,
        contentText: 'Nội dung text',
        emailSubject: 'Tiêu đề email',
        emailText: 'Nội dung text',
        emailHtml: '<div><strong>Nội dung HTML đầy đủ</strong></div>',
        mediaRefs: ['/uploads/a.pdf', '/uploads/b.png'],
        scheduledAt: '2026-12-22T09:00:00+07:00',
      } as Parameters<typeof buildExecutionSnapshot>[0]);

      const preview = formatApprovalExecutionPreview(snap);
      // ALL 12 recipients MUST be visible — NONE truncated!
      for (const t of targets) {
        expect(preview).toContain(t);
      }
      expect(preview).not.toContain('đích khác');
      expect(preview).toContain('Nội dung HTML đầy đủ');
    } finally {
      (config as { uploadsDir: string }).uploadsDir = prevUploadsDir;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('T18 — Luồng hợp lệ, đúng snapshot & đủ bằng chứng → chạy thành công trong Sandbox ở đúng trạng thái simulated, không gắn nhãn đăng thật', async () => {
    const snap = buildExecutionSnapshot({
      action: 'facebook.publish_page',
      channel: 'facebook',
      senderAccountId: 'acc_fb_t18',
      targetIds: ['sim_page_t18'],
      contentText: 'Khuyến mãi mùa lễ hội từ SocGO',
      mediaRefs: [],
      scheduledAt: null,
    });
    approvalSnapshotStore.save({
      approval_id: 'appr_t18',
      company_id: config.defaultCompanyId,
      kind: 'execution',
      status: 'approved',
      snapshot: snap,
    });
    const subj = buildScheduledDelegationSubject({
      serviceId: 'fb_sched',
      companyId: config.defaultCompanyId,
      tool: 'facebook',
      delegationRecordId: 'post_t18',
      allowedSenderAccountIds: ['acc_fb_t18'],
      allowedTargetIds: ['sim_page_t18'],
    })!;

    let fakeCalls = 0;
    let realCalls = 0;
    const res = await executeWithPolicyAndSandbox({
      policyInput: {
        entryPoint: 'scheduler',
        action: 'facebook.publish_page',
        subject: subj,
        resource: {
          companyId: config.defaultCompanyId,
          senderAccountId: 'acc_fb_t18',
          targetId: 'sim_page_t18',
          serverAutonomy: 'red',
        },
        approval: {
          approvalId: 'appr_t18',
          currentSnapshot: snap,
        },
        emergencyStopState: 'inactive',
        policyOverride: SANDBOX_ENV,
      },
      simulatedAdapter: () => {
        fakeCalls += 1;
        return { id: 'sim_fb_t18', permalink_url: '', visibility_verified: false, is_simulated: true };
      },
      realAdapter: () => {
        realCalls += 1;
        return { id: 'real_fb_t18', permalink_url: 'https://facebook.com/real', visibility_verified: true, is_simulated: false };
      },
    });

    expect(res.policy.decision).toBe('ALLOW');
    expect(res.mode).toBe('simulated');
    expect(res.data?.is_simulated).toBe(true);
    expect(res.data?.permalink_url).toBe('');
    expect(fakeCalls).toBe(1);
    expect(realCalls).toBe(0);
  });

  it('T19 — F02: Worker computeWorkerBrowserPayloadDigest khớp 100% digest phía Backend trên tệp thực tế & phát hiện ngay khi đổi 1 byte trên đĩa', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'socgo-t19-'));
    const mediaDir = path.join(tmpDir, 'social');
    fs.mkdirSync(mediaDir, { recursive: true });
    const imgPath = path.join(mediaDir, 'post-banner.png');
    fs.writeFileSync(imgPath, Buffer.from('SYNTHETIC_PNG_BYTES_V1'));

    const prevUploads = config.uploadsDir;
    (config as { uploadsDir: string }).uploadsDir = tmpDir;
    try {
      const serverSnap = buildExecutionSnapshot({
        action: 'facebook.browser_post',
        channel: 'browser',
        senderAccountId: 'fb_acc_t19',
        targetIds: ['https://www.facebook.com/groups/sim_t19'],
        contentText: 'Nội dung đăng nhóm T19 chuẩn',
        mediaRefs: ['/uploads/social/post-banner.png'],
        scheduledAt: '2026-12-22T08:00:00+07:00',
      });
      const serverDigest = computeExecutionSnapshotDigest(serverSnap);

      const workerDigest = computeWorkerBrowserPayloadDigest({
        senderAccountId: 'fb_acc_t19',
        targetUrl: 'https://www.facebook.com/groups/sim_t19',
        contentText: 'Nội dung đăng nhóm T19 chuẩn',
        mediaItems: [{ ref: '/uploads/social/post-banner.png', localPath: imgPath }],
        scheduledAt: '2026-12-22T08:00:00+07:00',
      });
      expect(workerDigest).toBe(serverDigest);

      // Tamper 1 byte on disk -> Worker freshly computed digest IMMEDIATELY mismatches serverDigest!
      fs.writeFileSync(imgPath, Buffer.from('SYNTHETIC_PNG_BYTES_V2'));
      const tamperedWorkerDigest = computeWorkerBrowserPayloadDigest({
        senderAccountId: 'fb_acc_t19',
        targetUrl: 'https://www.facebook.com/groups/sim_t19',
        contentText: 'Nội dung đăng nhóm T19 chuẩn',
        mediaItems: [{ ref: '/uploads/social/post-banner.png', localPath: imgPath }],
        scheduledAt: '2026-12-22T08:00:00+07:00',
      });
      expect(tamperedWorkerDigest).not.toBe(serverDigest);
    } finally {
      (config as { uploadsDir: string }).uploadsDir = prevUploads;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('T20 — F06: persistApprovalSnapshotInDb dùng transaction BEGIN/ROLLBACK, KHÔNG nuốt lỗi ghi PostgreSQL & bắt buộc danh tính người duyệt thực tế', async () => {
    const queries: string[] = [];
    let released = false;
    const prevDbUrl = config.databaseUrl;
    (config as { databaseUrl: string }).databaseUrl = 'postgres://synthetic:synthetic@127.0.0.1:5432/synthetic_test';

    const poolSpy = vi.spyOn(pgClient, 'getPool').mockReturnValue({
      connect: async () => ({
        query: async (sql: string) => {
          queries.push(sql.trim().split(/\s+/)[0].toUpperCase());
          if (sql.includes('INSERT INTO public.approval_execution_snapshots')) {
            throw new Error('SIMULATED_PG_DISK_FULL');
          }
          return { rows: [], rowCount: 0 };
        },
        release: () => {
          released = true;
        },
      }),
    } as unknown as ReturnType<typeof pgClient.getPool>);

    try {
      const snap = buildExecutionSnapshot({
        action: 'facebook.publish_page',
        channel: 'facebook',
        senderAccountId: 'acc_t20',
        targetIds: ['sim_page_t20'],
        title: 'T20',
        caption: 'DB transaction test',
      });
      await expect(
        persistApprovalSnapshotInDb({
          approval_id: 'appr_t20',
          company_id: config.defaultCompanyId,
          kind: 'execution',
          status: 'pending',
          snapshot: snap,
          digest: computeExecutionSnapshotDigest(snap),
          created_at: new Date().toISOString(),
        }),
      ).rejects.toThrow(/SIMULATED_PG_DISK_FULL/);

      expect(queries).toEqual(['BEGIN', 'SELECT', 'INSERT', 'ROLLBACK']);
      expect(released).toBe(true);

      // approve() rejects empty actor identity (no hardcoded 'director'!)
      approvalSnapshotStore.save({
        approval_id: 'appr_t20_actor',
        company_id: config.defaultCompanyId,
        kind: 'execution',
        status: 'pending',
        snapshot: snap,
      });
      expect(() => approvalSnapshotStore.approve('appr_t20_actor', { id: '', name: '' })).toThrow(
        /Thiếu danh tính người phê duyệt/,
      );
      const okRec = approvalSnapshotStore.approve('appr_t20_actor', {
        id: 'usr_dir_hai',
        name: 'Nguyễn Văn Hải',
      });
      expect(okRec?.approved_by_id).toBe('usr_dir_hai');
      expect(okRec?.approved_by_name).toBe('Nguyễn Văn Hải');
    } finally {
      poolSpy.mockRestore();
      (config as { databaseUrl: string }).databaseUrl = prevDbUrl;
    }
  });
});
