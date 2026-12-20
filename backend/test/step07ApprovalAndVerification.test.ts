/**
 * SOCGO AI CEO 2.0 — Step 07/48: Version-Bound Approval & Evidence-Based Verification Tests (V01–V07)
 *
 * Uses strictly synthetic fixtures, fake adapters, and call counters.
 * Zero real network/API/Zalo/Email/Meta/TikTok/YouTube/Browser/DB calls.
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
  buildScheduledDelegationSubject,
  evaluateExecutionPolicy,
  executeWithPolicyAndSandbox,
} from '../src/policy/policyEngine.js';
import {
  ApprovalSnapshotStore,
  approvalSnapshotStore,
  buildExecutionSnapshot,
  computeExecutionSnapshotDigest,
  detectInternalInstructionsInContent,
  formatApprovalExecutionPreview,
  verifyExecutionApprovalBinding,
} from '../src/policy/approvalBinding.js';
import {
  computeTaskOutputHash,
  resolveCeoTaskDecision,
  resolveReviewerVerdict,
  verifyTaskCompletionEvidence,
} from '../src/policy/taskVerification.js';
import { sendAccountEmail } from '../src/email/emailService.js';
import { zaloPersonalService } from '../src/zalo/zaloPersonalService.js';
import { publishToPage } from '../src/social/facebookPublisher.js';
import { socialRepo } from '../src/social/socialRepo.js';
import { assetRepo } from '../src/assets/assetRepo.js';
import {
  issueBrowserJobLease,
  markBrowserJobLeaseDenied,
  revokeBrowserJobLease,
} from '../src/social/browserJobs.js';
import type { EmailAccount } from '../src/email/types.js';
import type { SocialAccount, SocialPost } from '../src/social/types.js';
import type { FacebookGraphClient } from '../src/social/facebookGraphClient.js';
import type { Task } from '../src/types.js';

const SANDBOX_ENV = resolveEnvironmentPolicy({ SOCGO_ENV: 'sandbox', DRY_RUN: '1', NODE_ENV: 'test' });

describe('SOCGO AI CEO 2.0 — Step 07/48: Phê duyệt đúng phiên bản & Nghiệm thu có bằng chứng (V01–V07)', () => {
  beforeEach(() => {
    approvalSnapshotStore.clear();
  });

  it('V01 — Luồng hợp lệ: duyệt đúng phiên bản → preview đủ nội dung, adapter giả chạy đúng nội dung & đích (Zalo, Email, Facebook), 0 lời gọi thật', async () => {
    const emergencySpy = vi
      .spyOn(emergencyService, 'readEmergencyStopState')
      .mockResolvedValue({ state: 'inactive' });
    const prevSocgoEnv = process.env.SOCGO_ENV;
    process.env.SOCGO_ENV = 'sandbox';

    const zaloSdkSend = vi.fn();
    const zaloSessSpy = vi.spyOn(zaloPersonalService, 'getSession').mockReturnValue({
      sendMessage: zaloSdkSend,
    });
    const fbSpyClient = { publishText: vi.fn() } as unknown as FacebookGraphClient;

    const tmpUploads = fs.mkdtempSync(path.join(os.tmpdir(), 'socgo-v01-'));
    fs.mkdirSync(path.join(tmpUploads, 'social'), { recursive: true });
    fs.mkdirSync(path.join(tmpUploads, 'zalo'), { recursive: true });
    fs.writeFileSync(path.join(tmpUploads, 'social', 'banner-dec.png'), Buffer.from('V01_BANNER_PNG_BYTES'));
    fs.writeFileSync(path.join(tmpUploads, 'zalo', 'brochure.jpg'), Buffer.from('V01_BROCHURE_JPG_BYTES'));
    const prevUploadsDir = config.uploadsDir;
    (config as { uploadsDir: string }).uploadsDir = tmpUploads;

    try {
      // 1. Facebook version-bound approval (structured F05 fields + real actor identity F06)
      const fbSnap = buildExecutionSnapshot({
        action: 'facebook.publish_page',
        channel: 'facebook',
        senderAccountId: 'acc_fb_01',
        targetIds: ['sim_page_103234'],
        entityType: 'social_post',
        entityId: 'post_v1',
        title: 'Ưu đãi tháng 12',
        caption: 'Ưu đãi tháng 12 từ SocGO — Đặt xe an toàn, đúng giờ!',
        hashtags: [],
        publishOptions: { content_type: 'post', privacy: 'public' },
        mediaRefs: ['/uploads/social/banner-dec.png'],
        scheduledAt: '2026-12-21T09:00:00+07:00',
      });
      const preview = formatApprovalExecutionPreview(fbSnap);
      expect(preview).toContain('facebook.publish_page');
      expect(preview).toContain('acc_fb_01');
      expect(preview).toContain('sim_page_103234');
      expect(preview).toContain('Ưu đãi tháng 12 từ SocGO');
      expect(preview).toContain('/uploads/social/banner-dec.png');
      expect(preview).toContain('2026-12-21T09:00:00+07:00');

      const approvedFb = approvalSnapshotStore.save({
        approval_id: 'appr_fb_v1',
        company_id: config.defaultCompanyId,
        kind: 'execution',
        status: 'pending',
        snapshot: fbSnap,
      });
      approvalSnapshotStore.approve(approvedFb.approval_id, {
        id: 'dir_01',
        name: 'Giám đốc Hải',
      });

      const fbDelegation = buildScheduledDelegationSubject({
        serviceId: 'facebook_scheduler',
        companyId: config.defaultCompanyId,
        tool: 'facebook',
        delegationRecordId: 'post_v1',
        allowedSenderAccountIds: ['acc_fb_01'],
        allowedTargetIds: ['sim_page_103234'],
      })!;

      const fbRes = await publishToPage(
        {
          id: 'acc_fb_01',
          company_id: config.defaultCompanyId,
          platform: 'facebook',
          platform_account_id: 'sim_page_103234',
          require_approval: true,
          enabled: true,
        } as unknown as SocialAccount,
        {
          id: 'post_v1',
          status: 'scheduled',
          title: 'Ưu đãi tháng 12',
          caption: 'Ưu đãi tháng 12 từ SocGO — Đặt xe an toàn, đúng giờ!',
          hashtags: [],
          media_urls: ['/uploads/social/banner-dec.png'],
          scheduled_at: '2026-12-21T09:00:00+07:00',
          approval_id: 'appr_fb_v1',
        } as unknown as SocialPost,
        fbSpyClient,
        {
          entryPoint: 'scheduler',
          subject: fbDelegation,
          approvalId: 'appr_fb_v1',
          enforceVersionBinding: true,
        },
      );
      expect(fbRes.id).toMatch(/^sim_fb_post_/);
      expect(fbRes.permalink_url).toBe('');
      expect(fbSpyClient.publishText).toHaveBeenCalledTimes(0);

      // 2. Email version-bound approval (structured F05 email fields: subject, plain text, HTML)
      const emailSnap = buildExecutionSnapshot({
        action: 'email.campaign_send',
        channel: 'email',
        senderAccountId: 'email_acc_01',
        targetIds: ['sim_lead@sandbox.local'],
        emailSubject: 'Chào đối tác SocGO',
        emailText: 'Mời anh/chị tham khảo bảng giá vận tải.',
        emailHtml: '<p>Mời anh/chị tham khảo bảng giá vận tải.</p>',
        mediaRefs: [],
        scheduledAt: '2026-12-21T10:00:00+07:00',
      });
      approvalSnapshotStore.save({
        approval_id: 'appr_email_v1',
        company_id: config.defaultCompanyId,
        kind: 'execution',
        status: 'approved',
        snapshot: emailSnap,
      });
      const emailDelegation = buildScheduledDelegationSubject({
        serviceId: 'email_campaign_scheduler',
        companyId: config.defaultCompanyId,
        tool: 'email',
        delegationRecordId: 'email_camp_v1',
        allowedSenderAccountIds: ['email_acc_01'],
        allowedTargetIds: ['sim_lead@sandbox.local'],
      })!;
      const emailRes = await sendAccountEmail({
        account: {
          id: 'email_acc_01',
          company_id: config.defaultCompanyId,
          email: 'sender@sandbox.local',
          status: 'active',
        } as unknown as EmailAccount,
        to: 'sim_lead@sandbox.local',
        subject: 'Chào đối tác SocGO',
        text: 'Mời anh/chị tham khảo bảng giá vận tải.',
        html: '<p>Mời anh/chị tham khảo bảng giá vận tải.</p>',
        policyContext: {
          entryPoint: 'scheduler',
          action: 'email.campaign_send',
          subject: emailDelegation,
          approvalId: 'appr_email_v1',
          scheduledAt: '2026-12-21T10:00:00+07:00',
          enforceVersionBinding: true,
          policyOverride: SANDBOX_ENV,
          emergencyStopStateOverride: 'inactive',
        },
      });
      expect(emailRes.messageId).toMatch(/^<sim_email_/);

      // 3. Zalo version-bound approval
      const zaloSnap = buildExecutionSnapshot({
        action: 'zalo.direct_message',
        channel: 'zalo',
        senderAccountId: 'zalo_acc_01',
        targetIds: ['sim_peer_01'],
        contentText: 'Chào chị Lan, SocGO gửi lịch xe tuần mới ạ.',
        mediaRefs: ['/uploads/zalo/brochure.jpg'],
        scheduledAt: '2026-12-21T08:30:00+07:00',
      });
      approvalSnapshotStore.save({
        approval_id: 'appr_zalo_v1',
        company_id: config.defaultCompanyId,
        kind: 'execution',
        status: 'approved',
        snapshot: zaloSnap,
      });
      const zaloDelegation = buildScheduledDelegationSubject({
        serviceId: 'zalo_campaign_scheduler',
        companyId: config.defaultCompanyId,
        tool: 'zalo',
        delegationRecordId: 'zalo_camp_v1',
        allowedSenderAccountIds: ['zalo_acc_01'],
        allowedTargetIds: ['sim_peer_01'],
      })!;
      const zaloRes = await zaloPersonalService.sendMessage('zalo_acc_01', 'sim_peer_01', {
        content: 'Chào chị Lan, SocGO gửi lịch xe tuần mới ạ.',
        filePaths: ['/uploads/zalo/brochure.jpg'],
        policyContext: {
          entryPoint: 'scheduler',
          subject: zaloDelegation,
          approvalId: 'appr_zalo_v1',
          scheduledAt: '2026-12-21T08:30:00+07:00',
          enforceVersionBinding: true,
          verifiedAccountOverride: { id: 'zalo_acc_01', company_id: config.defaultCompanyId, status: 'active' },
          emergencyStopStateOverride: 'inactive',
          policyOverride: SANDBOX_ENV,
        },
      });
      expect(zaloRes.ok).toBe(true);
      expect((zaloRes as { simulated?: boolean }).simulated).toBe(true);
      expect(zaloSdkSend).toHaveBeenCalledTimes(0);
    } finally {
      (config as { uploadsDir: string }).uploadsDir = prevUploadsDir;
      fs.rmSync(tmpUploads, { recursive: true, force: true });
      emergencySpy.mockRestore();
      zaloSessSpy.mockRestore();
      if (prevSocgoEnv === undefined) delete process.env.SOCGO_ENV;
      else process.env.SOCGO_ENV = prevSocgoEnv;
    }
  });

  it('V02 — Đổi nội dung, ảnh/tệp, tài khoản gửi, đích hoặc lịch sau khi duyệt → chờ duyệt lại (APPROVAL_VERSION_MISMATCH), 0 lời gọi adapter kể cả khi bật tự duyệt toàn bộ', async () => {
    const tmpUploads = fs.mkdtempSync(path.join(os.tmpdir(), 'socgo-v02-'));
    fs.mkdirSync(path.join(tmpUploads, 'social'), { recursive: true });
    fs.writeFileSync(path.join(tmpUploads, 'social', 'img-v1.png'), Buffer.from('V02_IMG_V1_BYTES'));
    fs.writeFileSync(path.join(tmpUploads, 'social', 'img-v2-different.png'), Buffer.from('V02_IMG_V2_DIFF_BYTES'));
    const prevUploadsDir = config.uploadsDir;
    (config as { uploadsDir: string }).uploadsDir = tmpUploads;
    try {
    const store = new ApprovalSnapshotStore(null);
    const baseSnap = buildExecutionSnapshot({
      action: 'facebook.publish_page',
      channel: 'facebook',
      senderAccountId: 'acc_fb_01',
      targetIds: ['sim_page_103234'],
      contentText: 'Nội dung bản V1 đã duyệt',
      mediaRefs: ['/uploads/social/img-v1.png'],
      scheduledAt: '2026-12-21T09:00:00+07:00',
    });
    const approvedRec = store.save({
      approval_id: 'appr_v1',
      company_id: config.defaultCompanyId,
      kind: 'execution',
      status: 'approved',
      snapshot: baseSnap,
    });

    const mutations: Array<{ label: string; field: string; snap: ReturnType<typeof buildExecutionSnapshot> }> = [
      {
        label: 'changed caption',
        field: 'content_text',
        snap: { ...baseSnap, contentText: 'Nội dung bản V2 đã bị sửa sau duyệt!' } as unknown as ReturnType<typeof buildExecutionSnapshot>,
      },
      {
        label: 'changed media',
        field: 'media_refs',
        snap: buildExecutionSnapshot({
          action: 'facebook.publish_page',
          channel: 'facebook',
          senderAccountId: 'acc_fb_01',
          targetIds: ['sim_page_103234'],
          contentText: 'Nội dung bản V1 đã duyệt',
          mediaRefs: ['/uploads/social/img-v2-different.png'],
          scheduledAt: '2026-12-21T09:00:00+07:00',
        }),
      },
      {
        label: 'changed sender account',
        field: 'sender_account_id',
        snap: buildExecutionSnapshot({
          action: 'facebook.publish_page',
          channel: 'facebook',
          senderAccountId: 'acc_fb_02',
          targetIds: ['sim_page_103234'],
          contentText: 'Nội dung bản V1 đã duyệt',
          mediaRefs: ['/uploads/social/img-v1.png'],
          scheduledAt: '2026-12-21T09:00:00+07:00',
        }),
      },
      {
        label: 'changed target',
        field: 'target_ids',
        snap: buildExecutionSnapshot({
          action: 'facebook.publish_page',
          channel: 'facebook',
          senderAccountId: 'acc_fb_01',
          targetIds: ['sim_page_other_999'],
          contentText: 'Nội dung bản V1 đã duyệt',
          mediaRefs: ['/uploads/social/img-v1.png'],
          scheduledAt: '2026-12-21T09:00:00+07:00',
        }),
      },
      {
        label: 'changed schedule',
        field: 'scheduled_at',
        snap: buildExecutionSnapshot({
          action: 'facebook.publish_page',
          channel: 'facebook',
          senderAccountId: 'acc_fb_01',
          targetIds: ['sim_page_103234'],
          contentText: 'Nội dung bản V1 đã duyệt',
          mediaRefs: ['/uploads/social/img-v1.png'],
          scheduledAt: '2026-12-22T20:00:00+07:00',
        }),
      },
    ];

    // Properly construct first mutation too
    mutations[0].snap = buildExecutionSnapshot({
      action: 'facebook.publish_page',
      channel: 'facebook',
      senderAccountId: 'acc_fb_01',
      targetIds: ['sim_page_103234'],
      contentText: 'Nội dung bản V2 đã bị sửa sau duyệt!',
      mediaRefs: ['/uploads/social/img-v1.png'],
      scheduledAt: '2026-12-21T09:00:00+07:00',
    });

    let fakeCalls = 0;
    let realCalls = 0;

    for (const m of mutations) {
      const check = verifyExecutionApprovalBinding({
        approvalId: 'appr_v1',
        companyId: config.defaultCompanyId,
        currentSnapshot: m.snap,
        approvedRecordOverride: approvedRec,
      });
      expect(check.ok, m.label).toBe(false);
      expect(check.decision, m.label).toBe('REQUIRE_APPROVAL');
      expect(check.reason_code, m.label).toBe('APPROVAL_VERSION_MISMATCH');
      expect(check.changed_fields, m.label).toContain(m.field);

      // Even with fullAutoApproveEnabled=true, Policy Engine MUST still hold as REQUIRE_APPROVAL -> 0 adapter calls!
      const execRes = await executeWithPolicyAndSandbox({
        policyInput: {
          entryPoint: 'scheduler',
          action: 'facebook.publish_page',
          subject: buildScheduledDelegationSubject({
            serviceId: 'fb_sched',
            companyId: config.defaultCompanyId,
            tool: 'facebook',
            delegationRecordId: 'post_mut',
          })!,
          resource: {
            companyId: config.defaultCompanyId,
            senderAccountId: m.snap.sender_account_id,
            targetId: m.snap.target_ids[0],
            serverAutonomy: 'red',
          },
          approval: {
            approvalId: 'appr_v1',
            approvalStatus: 'approved',
            fullAutoApproveEnabled: true,
            currentSnapshot: m.snap,
            approvedRecordOverride: approvedRec,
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
      expect(execRes.policy.decision, m.label).toBe('REQUIRE_APPROVAL');
      expect(execRes.policy.reason_code, m.label).toBe('APPROVAL_VERSION_MISMATCH');
      expect(execRes.executed, m.label).toBe(false);
    }

    expect(fakeCalls).toBe(0);
    expect(realCalls).toBe(0);
    } finally {
      (config as { uploadsDir: string }).uploadsDir = prevUploadsDir;
      fs.rmSync(tmpUploads, { recursive: true, force: true });
    }
  });

  it('V03 — Bản duyệt kế hoạch (plan) hoặc bản ghi cũ thiếu snapshot (legacy) KHÔNG cho phép gửi → 0 lời gọi adapter', async () => {
    const snap = buildExecutionSnapshot({
      action: 'facebook.publish_page',
      channel: 'facebook',
      senderAccountId: 'acc_fb_01',
      targetIds: ['sim_page_103234'],
      contentText: 'Bài đăng chuẩn',
      mediaRefs: [],
      scheduledAt: null,
    });

    // 1. Plan-level approval (NOT execution approval!)
    const planRec = {
      approval_id: 'appr_plan_01',
      company_id: config.defaultCompanyId,
      kind: 'plan' as const,
      status: 'approved' as const,
      snapshot: null,
      digest: '',
      created_at: new Date().toISOString(),
    };
    const planCheck = verifyExecutionApprovalBinding({
      approvalId: 'appr_plan_01',
      companyId: config.defaultCompanyId,
      currentSnapshot: snap,
      approvedRecordOverride: planRec,
    });
    expect(planCheck.ok).toBe(false);
    expect(planCheck.reason_code).toBe('PLAN_APPROVAL_NOT_EXECUTION_APPROVAL');

    // 2. Legacy record lacking snapshot
    const legacyRec = {
      approval_id: 'appr_legacy_01',
      company_id: config.defaultCompanyId,
      kind: 'legacy' as const,
      status: 'approved' as const,
      snapshot: null,
      digest: '',
      created_at: new Date().toISOString(),
    };
    const legacyCheck = verifyExecutionApprovalBinding({
      approvalId: 'appr_legacy_01',
      company_id: config.defaultCompanyId,
      companyId: config.defaultCompanyId,
      currentSnapshot: snap,
      approvedRecordOverride: legacyRec,
    } as Parameters<typeof verifyExecutionApprovalBinding>[0]);
    expect(legacyCheck.ok).toBe(false);
    expect(legacyCheck.reason_code).toBe('APPROVAL_SNAPSHOT_MISSING');
  });

  it('V04 — Caption/nội dung lẫn chỉ dẫn làm việc nội bộ bị chặn trước khi trình duyệt (POST /api/approvals), trước khi xuất bản & trước khi lưu Kho tài sản', async () => {
    const leakedCaption = 'Đầu ra kỳ vọng: AI Content viết caption cho phiếu SG-099 rồi giao AI Designer làm ảnh.';
    const leak = detectInternalInstructionsInContent(leakedCaption);
    expect(leak.clean).toBe(false);
    expect(leak.matchedSignals.length).toBeGreaterThan(0);

    // 1. Blocked at POST /api/approvals before reaching Director approval queue
    const prevJwt = config.jwtSecret;
    (config as { jwtSecret: string }).jwtSecret = prevJwt || 'synthetic-step07-jwt';
    try {
      const token = signJwt({
        id: 'dir_01',
        email: 'dir@sandbox.local',
        role: 'director',
        name: 'Giám đốc',
      });
      const res = await request(app)
        .post('/api/approvals')
        .set('Authorization', `Bearer ${token}`)
        .send({
          title: 'Duyệt bài Fanpage',
          level: 'red',
          execution_snapshot: {
            action: 'facebook.publish_page',
            channel: 'facebook',
            sender_account_id: 'acc_fb_01',
            target_ids: ['sim_page_103234'],
            content_text: leakedCaption,
            media_refs: [],
            scheduled_at: null,
          },
        });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('INTERNAL_INSTRUCTIONS_LEAKED');
    } finally {
      (config as { jwtSecret: string }).jwtSecret = prevJwt;
    }

    // 2. Blocked right before Meta publishToPage (0 Meta calls)
    const emergencySpy = vi
      .spyOn(emergencyService, 'readEmergencyStopState')
      .mockResolvedValue({ state: 'inactive' });
    const fbSpy = { publishText: vi.fn() } as unknown as FacebookGraphClient;
    try {
      await expect(
        publishToPage(
          {
            id: 'acc_fb_01',
            company_id: config.defaultCompanyId,
            platform: 'facebook',
            platform_account_id: 'sim_page_103234',
            require_approval: false,
            enabled: true,
          } as unknown as SocialAccount,
          {
            id: 'post_leaked',
            status: 'scheduled',
            title: 'Test',
            caption: leakedCaption,
            hashtags: [],
            media_urls: [],
          } as unknown as SocialPost,
          fbSpy,
          { entryPoint: 'scheduler', subject: buildScheduledDelegationSubject({ serviceId: 'fb', companyId: config.defaultCompanyId, tool: 'facebook', delegationRecordId: 'post_leaked' })! },
        ),
      ).rejects.toThrow(/INTERNAL_INSTRUCTIONS_LEAKED/);
      expect(fbSpy.publishText).toHaveBeenCalledTimes(0);
    } finally {
      emergencySpy.mockRestore();
    }

    // 3. Blocked before saving to Asset Library
    const savedAssets = await assetRepo.saveFromApprovedTask(
      {
        id: 'task_leaked',
        title: 'Soạn caption Fanpage',
        goal: 'Viết bài đăng Fanpage SocGO',
        expected_output: 'Caption đăng bài Fanpage',
        acceptance_criteria: '',
        task_category: 'content',
        tools: [],
        output_text: leakedCaption,
        output_files: [],
        status: 'COMPLETED',
      } as unknown as Task,
      null,
      'AI Content',
    );
    expect(savedAssets).toEqual([]);
  });

  it('V05 — Browser Worker /authorize & /result: chặn khi dữ liệu đổi sau claim, chặn Worker khác/lượt cũ/job đã xong/báo ok sau bị từ chối, thiếu lease sau restart chuyển đối soát', async () => {
    const prevWorkerToken = config.workerToken;
    const prevWorkerTokenPc = config.workerTokenPc;
    const prevSocgoEnv = process.env.SOCGO_ENV;
    (config as { workerToken: string }).workerToken = 'synthetic-vps-tok-07';
    (config as { workerTokenPc: string }).workerTokenPc = 'synthetic-pc-tok-07';
    process.env.SOCGO_ENV = 'sandbox';

    let jobStatus: 'queued' | 'running' | 'done' | 'failed' | 'pending_review' = 'running';
    let postCaption = 'Nội dung bài nhóm V1 đã duyệt';
    let dbMutations = 0;

    const emergencySpy = vi
      .spyOn(emergencyService, 'readEmergencyStopState')
      .mockResolvedValue({ state: 'inactive' });
    const poolSpy = vi.spyOn(pgClient, 'getPool').mockReturnValue({
      query: async (sql: unknown, params?: unknown[]) => {
        const q = String(sql || '');
        if (q.includes('SELECT * FROM social_browser_jobs WHERE id')) {
          return {
            rows: [
              {
                id: 'job_v05',
                post_id: 'post_v05',
                account_id: 'fb_acc_v05',
                target_id: 'grp_v05',
                target_name: 'Nhóm V05',
                target_url: 'https://www.facebook.com/groups/sim_v05',
                status: jobStatus,
              },
            ],
            rowCount: 1,
          };
        }
        if (q.includes('UPDATE social_browser_jobs')) {
          dbMutations += 1;
          if (Array.isArray(params) && typeof params[1] === 'string' && ['done', 'failed', 'pending_review', 'queued'].includes(params[1])) {
            jobStatus = params[1] as typeof jobStatus;
          } else if (q.includes("status='pending_review'")) {
            jobStatus = 'pending_review';
          }
          return { rows: [], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      },
    } as unknown as ReturnType<typeof pgClient.getPool>);

    const getAccSpy = vi.spyOn(socialRepo, 'getAccount').mockResolvedValue({
      id: 'fb_acc_v05',
      company_id: config.defaultCompanyId,
      platform: 'facebook',
      enabled: true,
      status: 'connected',
      profile_url: 'https://www.facebook.com/sim_v05',
      posted_today: 0,
      last_posted_date: '2026-12-20',
    } as unknown as SocialAccount);
    const updAccSpy = vi.spyOn(socialRepo, 'updateAccount').mockResolvedValue({} as unknown as SocialAccount);
    const getPostSpy = vi.spyOn(socialRepo, 'getPost').mockImplementation(async () => ({
      id: 'post_v05',
      status: 'scheduled',
      title: 'Bài V05',
      caption: postCaption,
      hashtags: [],
      media_urls: [],
      scheduled_at: null,
      source_task_id: 'task_v05',
    } as unknown as SocialPost));
    const updPostSpy = vi.spyOn(socialRepo, 'updatePost').mockResolvedValue({} as unknown as SocialPost);

    try {
      const pcScope = {
        serviceScope: 'pc_worker' as const,
        companyId: config.defaultCompanyId,
        env: 'sandbox' as const,
        allowedTools: ['browser'],
      };
      const claimedSnap = buildExecutionSnapshot({
        action: 'facebook.browser_post',
        channel: 'browser',
        senderAccountId: 'fb_acc_v05',
        targetIds: ['https://www.facebook.com/groups/sim_v05'],
        entityType: 'social_post',
        entityId: 'post_v05',
        contentText: postCaption,
        mediaRefs: [],
        scheduledAt: null,
      });
      const claimedDigest = computeExecutionSnapshotDigest(claimedSnap);
      const claimTokenA = issueBrowserJobLease('job_v05', pcScope, claimedDigest);

      // 1. Different Worker / wrong claim_token calls /result -> 403 JOB_LEASE_MISMATCH, jobStatus unchanged, 0 DB mutations!
      const badWorkerRes = await request(app)
        .post('/api/worker/social/browser/jobs/job_v05/result')
        .set('x-worker-token', 'synthetic-pc-tok-07')
        .set('x-socgo-env', 'sandbox')
        .send({ ok: true, claim_token: 'lease_wrong_worker_b' });
      expect(badWorkerRes.status).toBe(403);
      expect(badWorkerRes.body.error.code).toBe('JOB_LEASE_MISMATCH');
      expect(jobStatus).toBe('running');
      expect(dbMutations).toBe(0);

      // 2. Post caption mutated AFTER claim -> /authorize rejects with APPROVAL_VERSION_MISMATCH and marks lease denied
      postCaption = 'Nội dung bài nhóm V2 bị đổi sau khi Worker claim!';
      const authChanged = await request(app)
        .post('/api/worker/social/browser/jobs/job_v05/authorize')
        .set('x-worker-token', 'synthetic-pc-tok-07')
        .set('x-socgo-env', 'sandbox')
        .send({ claim_token: claimTokenA, payload_digest: claimedDigest, workerName: 'PC-A' });
      expect(authChanged.status).toBe(200);
      expect(authChanged.body.data.allowed).toBe(false);
      expect(authChanged.body.data.reason_code).toBe('APPROVAL_VERSION_MISMATCH');

      // 3. After denial, Worker CANNOT report ok:true on /result -> 403 JOB_RESULT_REJECTED!
      const sneakyOk = await request(app)
        .post('/api/worker/social/browser/jobs/job_v05/result')
        .set('x-worker-token', 'synthetic-pc-tok-07')
        .set('x-socgo-env', 'sandbox')
        .send({ ok: true, claim_token: claimTokenA });
      expect(sneakyOk.status).toBe(403);
      expect(sneakyOk.body.error.code).toBe('JOB_RESULT_REJECTED');
      expect(jobStatus).toBe('running');

      // 4. Valid holder reporting blocked/failed (ok:false) IS accepted and updates job to failed
      const validFail = await request(app)
        .post('/api/worker/social/browser/jobs/job_v05/result')
        .set('x-worker-token', 'synthetic-pc-tok-07')
        .set('x-socgo-env', 'sandbox')
        .send({ ok: false, claim_token: claimTokenA, error: 'Bị chặn do đổi nội dung sau duyệt' });
      expect(validFail.status).toBe(200);
      expect(jobStatus).toBe('failed');

      // 5. Re-submitting /result on an already-finished job -> 409 JOB_RESULT_REJECTED
      const afterFinished = await request(app)
        .post('/api/worker/social/browser/jobs/job_v05/result')
        .set('x-worker-token', 'synthetic-pc-tok-07')
        .set('x-socgo-env', 'sandbox')
        .send({ ok: true, claim_token: claimTokenA });
      expect(afterFinished.status).toBe(409);
      expect(afterFinished.body.error.code).toBe('JOB_RESULT_REJECTED');

      // 6. Post-restart missing lease (DB says 'running', in-memory lease empty) -> 409 RECONCILIATION_REQUIRED, status='pending_review' (NEVER 'done'!)
      jobStatus = 'running';
      revokeBrowserJobLease('job_v05');
      const postRestartRes = await request(app)
        .post('/api/worker/social/browser/jobs/job_v05/result')
        .set('x-worker-token', 'synthetic-pc-tok-07')
        .set('x-socgo-env', 'sandbox')
        .send({ ok: true, claim_token: claimTokenA });
      expect(postRestartRes.status).toBe(409);
      expect(postRestartRes.body.error.code).toBe('RECONCILIATION_REQUIRED');
      expect(postRestartRes.body.error.needs_reconciliation).toBe(true);
      expect(jobStatus).toBe('pending_review');

      // 7. F02 strict lease state machine:
      //    7a. Fresh CLAIMED lease WITHOUT /authorize calling /result ok:true -> MUST BE REJECTED (403 JOB_RESULT_REJECTED)!
      jobStatus = 'running';
      postCaption = 'Nội dung bài nhóm V1 đã duyệt';
      const freshToken = issueBrowserJobLease('job_v05', pcScope, claimedDigest);
      const unauthOk = await request(app)
        .post('/api/worker/social/browser/jobs/job_v05/result')
        .set('x-worker-token', 'synthetic-pc-tok-07')
        .set('x-socgo-env', 'sandbox')
        .send({ ok: true, claim_token: freshToken, payload_digest: claimedDigest, url: 'https://www.facebook.com/groups/sim_v05/posts/123' });
      expect(unauthOk.status).toBe(403);
      expect(unauthOk.body.error.code).toBe('JOB_RESULT_REJECTED');
      expect(jobStatus).toBe('running');

      //    7b. ONLY after /authorize succeeds in real mode with matching approved execution snapshot + payload_digest -> /result ok:true succeeds (200, status='done')!
      const prevDry = process.env.DRY_RUN;
      const prevNodeEnv = process.env.NODE_ENV;
      process.env.SOCGO_ENV = 'production';
      process.env.DRY_RUN = '0';
      process.env.NODE_ENV = 'production';
      try {
        approvalSnapshotStore.save({
          approval_id: 'appr_v05_real',
          company_id: config.defaultCompanyId,
          kind: 'execution',
          status: 'approved',
          snapshot: claimedSnap,
        });
        getPostSpy.mockResolvedValueOnce({
          id: 'post_v05',
          status: 'scheduled',
          title: 'Bài V05',
          caption: postCaption,
          hashtags: [],
          media_urls: [],
          scheduled_at: null,
          source_task_id: 'task_v05',
          approval_id: 'appr_v05_real',
        } as unknown as SocialPost);
        const realToken = issueBrowserJobLease(
          'job_v05',
          { ...pcScope, env: 'production' },
          claimedDigest,
        );
        const authReal = await request(app)
          .post('/api/worker/social/browser/jobs/job_v05/authorize')
          .set('x-worker-token', 'synthetic-pc-tok-07')
          .set('x-socgo-env', 'production')
          .send({ claim_token: realToken, payload_digest: claimedDigest, workerName: 'PC-A' });
        expect(authReal.status).toBe(200);
        expect(authReal.body.data.allowed).toBe(true);
        expect(authReal.body.data.execution_mode).toBe('real');

        const validOk = await request(app)
          .post('/api/worker/social/browser/jobs/job_v05/result')
          .set('x-worker-token', 'synthetic-pc-tok-07')
          .set('x-socgo-env', 'production')
          .send({
            ok: true,
            claim_token: realToken,
            payload_digest: claimedDigest,
            url: 'https://www.facebook.com/groups/sim_v05/posts/123',
          });
        expect(validOk.status).toBe(200);
        expect(jobStatus).toBe('done');
      } finally {
        if (prevDry === undefined) delete process.env.DRY_RUN;
        else process.env.DRY_RUN = prevDry;
        if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
        else process.env.NODE_ENV = prevNodeEnv;
      }
    } finally {
      revokeBrowserJobLease('job_v05');
      markBrowserJobLeaseDenied('job_v05', 'cleanup');
      emergencySpy.mockRestore();
      poolSpy.mockRestore();
      getAccSpy.mockRestore();
      updAccSpy.mockRestore();
      getPostSpy.mockRestore();
      updPostSpy.mockRestore();
      (config as { workerToken: string }).workerToken = prevWorkerToken;
      (config as { workerTokenPc: string }).workerTokenPc = prevWorkerTokenPc;
      if (prevSocgoEnv === undefined) delete process.env.SOCGO_ENV;
      else process.env.SOCGO_ENV = prevSocgoEnv;
    }
  });

  it('V06 — Nghiệm thu bằng kết quả thật: Reviewer thiếu kết luận, AI CEO hết lượt sửa, thiếu MP4, chưa xác minh bài đăng → KHÔNG COMPLETED và KHÔNG lưu Kho tài sản', async () => {
    // 1. Reviewer missing / malformed verdict -> NEVER defaults to pass=true
    const revNull = resolveReviewerVerdict(null);
    expect(revNull.pass).toBe(false);
    expect(revNull.reason_code).toBe('REVIEWER_VERDICT_INVALID');

    const revBadType = resolveReviewerVerdict({ pass: 'yes', note: 'looks fine' });
    expect(revBadType.pass).toBe(false);
    expect(revBadType.reason_code).toBe('REVIEWER_VERDICT_INVALID');

    // 2. AI CEO missing verdict OR rework when already exhausted rework count -> BLOCKED (NEVER approve!)
    const ceoMissing = resolveCeoTaskDecision({ decision: undefined, ceoReworkCount: 0 });
    expect(ceoMissing.outcome).toBe('blocked');
    expect(ceoMissing.reason_code).toBe('CEO_VERDICT_MISSING');

    const ceoExhausted = resolveCeoTaskDecision({
      decision: 'rework',
      reason: 'Vẫn sai thông số',
      ceoReworkCount: 1,
      maxCeoRework: 1,
    });
    expect(ceoExhausted.outcome).toBe('blocked');
    expect(ceoExhausted.reason_code).toBe('CEO_REWORK_LIMIT_EXCEEDED');

    // 3. Video MP4 task with ONLY prompt text -> fails MISSING_VIDEO_MP4_EVIDENCE
    const mp4Task = {
      id: 'task_mp4_01',
      code: 'SG-701',
      title: 'Dựng video quảng cáo 8s xuất file MP4',
      goal: 'Tạo video MP4 giới thiệu SocGO',
      expected_output: 'Tệp video .mp4 hoàn chỉnh',
      acceptance_criteria: 'Có tệp MP4 phát được',
      task_category: 'video',
      tools: ['flow'],
      output_text: 'Prompt Veo 3: A modern blue electric car driving through Hanoi at sunrise...',
      output_files: [],
      status: 'CEO_REVIEW',
    } as unknown as Task;
    const mp4Check = verifyTaskCompletionEvidence(mp4Task);
    expect(mp4Check.passed).toBe(false);
    expect(mp4Check.reason_code).toBe('MISSING_VIDEO_MP4_EVIDENCE');
    expect(await assetRepo.saveFromApprovedTask({ ...mp4Task, status: 'COMPLETED' }, null, 'AI Video')).toEqual([]);

    // 4. Publish task where channel only scheduled OR unknown_result -> NOT COMPLETED (reconciliation required)
    const pubTask = {
      id: 'task_pub_01',
      code: 'SG-702',
      title: 'Đăng bài thật lên Fanpage SocGO',
      goal: 'Xuất bản lên Fanpage SocGO Official',
      expected_output: 'Link bài đã đăng trên Fanpage',
      acceptance_criteria: 'Có permalink xác minh',
      task_category: 'content',
      tools: ['facebook'],
      output_text: 'Đã lên lịch đăng bài vào 18:00 tối nay.',
      output_files: [],
      status: 'CEO_REVIEW',
    } as unknown as Task;
    const schedOnlyCheck = verifyTaskCompletionEvidence(pubTask, {
      channelEvidence: { status: 'scheduled', external_id: null, permalink_url: '', visibility_verified: false },
    });
    expect(schedOnlyCheck.passed).toBe(false);
    expect(schedOnlyCheck.reason_code).toBe('SCHEDULE_NOT_PUBLISHED');
    expect(schedOnlyCheck.needs_reconciliation).toBe(true);

    const unverifiedCheck = verifyTaskCompletionEvidence(pubTask, {
      channelEvidence: { status: 'unknown_result', external_id: null, permalink_url: '', visibility_verified: false },
    });
    expect(unverifiedCheck.passed).toBe(false);
    expect(unverifiedCheck.reason_code).toBe('PUBLISH_UNVERIFIED_RECONCILIATION');
    expect(unverifiedCheck.needs_reconciliation).toBe(true);

    // 5. End-to-end HTTP route test: POST /api/worker/ceo-review/submit
    //    Task A: rework when ceo_rework_count=1 -> BLOCKED + yellow approval, NOT COMPLETED, 0 asset saves!
    //    Task B: approve on MP4 task missing .mp4 -> REWORK (evidence rejected), NOT COMPLETED, 0 asset saves!
    const prevWorkerToken = config.workerToken;
    const prevSocgoEnv = process.env.SOCGO_ENV;
    (config as { workerToken: string }).workerToken = 'synthetic-vps-tok-v06';
    process.env.SOCGO_ENV = 'sandbox';

    const taskStates = new Map<string, Task>([
      [
        '11111111-1111-4111-8111-000000000001',
        {
          id: '11111111-1111-4111-8111-000000000001',
          project_id: '22222222-2222-4222-8222-000000000001',
          code: 'SG-710',
          title: 'Báo cáo thị trường',
          goal: 'Phân tích số liệu',
          expected_output: 'Báo cáo đầy đủ',
          acceptance_criteria: '',
          task_category: 'analysis',
          tools: [],
          output_text: 'Bản nháp còn lỗi',
          output_files: [],
          status: 'CEO_REVIEW',
          ceo_rework_count: 1,
        } as unknown as Task,
      ],
      [
        '11111111-1111-4111-8111-000000000002',
        {
          ...mp4Task,
          id: '11111111-1111-4111-8111-000000000002',
          project_id: '22222222-2222-4222-8222-000000000001',
          ceo_rework_count: 0,
        } as unknown as Task,
      ],
    ]);

    const getTaskSpy = vi.spyOn(repo, 'getTask').mockImplementation(async (id) => taskStates.get(id) ?? null);
    const updTaskSpy = vi.spyOn(repo, 'updateTask').mockImplementation(async (id, patch) => {
      const cur = taskStates.get(id)!;
      const next = { ...cur, ...patch } as Task;
      taskStates.set(id, next);
      return next;
    });
    const addLogSpy = vi.spyOn(repo, 'addTaskLog').mockResolvedValue({} as never);
    const listRunsSpy = vi.spyOn(repo, 'listTaskRuns').mockResolvedValue([
      { id: 'run_v06', attempt: 1, status: 'succeeded' } as never,
    ]);
    const getSettingsSpy = vi.spyOn(repo, 'getSettings').mockResolvedValue({} as never);
    const createApprSpy = vi.spyOn(repo, 'createApproval').mockResolvedValue({ id: 'appr_esc_01' } as never);
    const listPostsSpy = vi.spyOn(socialRepo, 'listPosts').mockResolvedValue([]);
    const saveAssetSpy = vi.spyOn(assetRepo, 'saveFromApprovedTask').mockResolvedValue([]);

    try {
      const ceoRes = await request(app)
        .post('/api/worker/ceo-review/submit')
        .set('x-worker-token', 'synthetic-vps-tok-v06')
        .set('x-socgo-env', 'sandbox')
        .send({
          groupKey: 'grp_v06_test',
          planCode: 'KH-07',
          projectId: '22222222-2222-4222-8222-000000000001',
          runOk: true,
          decisions: [
            {
              task_id: '11111111-1111-4111-8111-000000000001',
              decision: 'rework',
              reason: 'Số liệu vẫn sai sau vòng sửa',
            },
            {
              task_id: '11111111-1111-4111-8111-000000000002',
              decision: 'approve',
              output_hash: computeTaskOutputHash(taskStates.get('11111111-1111-4111-8111-000000000002')!),
              run_id: 'run_v06',
              attempt: 1,
              reason: 'Thử nghiệm duyệt nhầm phiếu thiếu MP4',
            },
          ],
          director_report: 'Báo cáo thử nghiệm',
        });

      expect(ceoRes.status).toBe(200);
      expect(ceoRes.body.approvedCount).toBe(0);
      expect(ceoRes.body.reworkCount).toBe(2);
      expect(taskStates.get('11111111-1111-4111-8111-000000000001')?.status).toBe('BLOCKED');
      expect(taskStates.get('11111111-1111-4111-8111-000000000002')?.status).toBe('REWORK');
      expect(createApprSpy).toHaveBeenCalledTimes(1);
      expect(saveAssetSpy).toHaveBeenCalledTimes(0);
    } finally {
      getTaskSpy.mockRestore();
      updTaskSpy.mockRestore();
      addLogSpy.mockRestore();
      listRunsSpy.mockRestore();
      getSettingsSpy.mockRestore();
      createApprSpy.mockRestore();
      listPostsSpy.mockRestore();
      saveAssetSpy.mockRestore();
      (config as { workerToken: string }).workerToken = prevWorkerToken;
      if (prevSocgoEnv === undefined) delete process.env.SOCGO_ENV;
      else process.env.SOCGO_ENV = prevSocgoEnv;
    }
  });

  it('V07 — Sandbox & Dừng khẩn cấp vẫn chặn tuyệt đối dù bản duyệt khớp 100% phiên bản', async () => {
    const tmpUploads = fs.mkdtempSync(path.join(os.tmpdir(), 'socgo-v07-'));
    fs.mkdirSync(path.join(tmpUploads, 'social'), { recursive: true });
    fs.writeFileSync(path.join(tmpUploads, 'social', 'ok.png'), Buffer.from('V07_OK_PNG_BYTES'));
    const prevUploadsDir = config.uploadsDir;
    (config as { uploadsDir: string }).uploadsDir = tmpUploads;
    try {
    const snap = buildExecutionSnapshot({
      action: 'facebook.publish_page',
      channel: 'facebook',
      senderAccountId: 'acc_fb_01',
      targetIds: ['sim_page_103234'],
      contentText: 'Bài đăng chuẩn khớp 100%',
      mediaRefs: ['/uploads/social/ok.png'],
      scheduledAt: '2026-12-21T09:00:00+07:00',
    });
    const rec = approvalSnapshotStore.save({
      approval_id: 'appr_v07_ok',
      company_id: config.defaultCompanyId,
      kind: 'execution',
      status: 'approved',
      snapshot: snap,
    });
    const subj = buildScheduledDelegationSubject({
      serviceId: 'fb_sched',
      companyId: config.defaultCompanyId,
      tool: 'facebook',
      delegationRecordId: 'post_v07',
      allowedSenderAccountIds: ['acc_fb_01'],
      allowedTargetIds: ['sim_page_103234'],
    })!;

    // 1. Emergency stop active overrides even exact matching approved snapshot!
    const emRes = evaluateExecutionPolicy({
      entryPoint: 'scheduler',
      action: 'facebook.publish_page',
      subject: subj,
      resource: {
        companyId: config.defaultCompanyId,
        senderAccountId: 'acc_fb_01',
        targetId: 'sim_page_103234',
        serverAutonomy: 'red',
      },
      approval: {
        approvalId: 'appr_v07_ok',
        currentSnapshot: snap,
        approvedRecordOverride: rec,
      },
      emergencyStopState: 'active',
      policyOverride: SANDBOX_ENV,
    });
    expect(emRes.decision).toBe('DENY');
    expect(emRes.reason_code).toBe('EMERGENCY_STOP_ACTIVE');

    // 2. Inactive emergency + exact matching snapshot in Sandbox -> simulated ONLY, 0 real calls!
    let fakeCalls = 0;
    let realCalls = 0;
    const simRes = await executeWithPolicyAndSandbox({
      policyInput: {
        entryPoint: 'scheduler',
        action: 'facebook.publish_page',
        subject: subj,
        resource: {
          companyId: config.defaultCompanyId,
          senderAccountId: 'acc_fb_01',
          targetId: 'sim_page_103234',
          serverAutonomy: 'red',
        },
        approval: {
          approvalId: 'appr_v07_ok',
          currentSnapshot: snap,
          approvedRecordOverride: rec,
        },
        emergencyStopState: 'inactive',
        policyOverride: SANDBOX_ENV,
      },
      simulatedAdapter: () => {
        fakeCalls += 1;
        return { simulated: true };
      },
      realAdapter: () => {
        realCalls += 1;
        return { real: true };
      },
    });
    expect(simRes.policy.decision).toBe('ALLOW');
    expect(simRes.mode).toBe('simulated');
    expect(fakeCalls).toBe(1);
    expect(realCalls).toBe(0);
    } finally {
      (config as { uploadsDir: string }).uploadsDir = prevUploadsDir;
      fs.rmSync(tmpUploads, { recursive: true, force: true });
    }
  });
});
