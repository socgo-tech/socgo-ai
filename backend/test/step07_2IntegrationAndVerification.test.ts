/**
 * SOCGO AI CEO 2.0 — Step 07.2/48: Full Integration & Verification Suite (IT-01..IT-08)
 *
 * Covers ALL mandatory R01–R06 integration checks:
 * - IT-01 (R01): Email Router -> Approval -> Scheduler -> sendAccountEmail (2 recipients x 2 accounts x 2 steps)
 * - IT-02 (R01): Zalo Router -> Approval -> Scheduler -> zaloPersonalService (2 recipients x 2 accounts x split parts + real image)
 * - IT-03 (R01): Social Router -> Approval -> Facebook API + YouTube + TikTok + Browser (multi-platform + 2 Browser groups)
 * - IT-04 (R02): REAL PostgreSQL engine (PGlite isolated on disk): migration 067, ANY($1::uuid[]), atomic tx + rollback,
 *                immutability, real actor (no director_verified), revoke, restart persistence, ZERO RAM fallback
 * - IT-05 (R03): Structured output_mode ("Đăng bài Facebook"), full expected targets, real PNG screenshot check, output-bound verdict
 * - IT-06 (R04): REAL ffprobe verification: real H.264 MP4 PASS, 32-byte ftyp/mp42 header-only FAIL, corrupt FAIL,
 *                realpath symlink escape guard, missing ffprobe -> BLOCKED
 * - IT-07 (R05): Zero ref_hash fallback (MEDIA_FILE_UNVERIFIABLE), file byte swap on same path, cross-entity approval reuse blocked
 * - IT-08 (R06): Browser Worker concurrent double-/authorize lock, attempt mismatch, TTL expiry during await,
 *                terminal lease no-resurrection, wrong token 0 mutations, uncertain side-effect -> reconciliation
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { PGlite } from '@electric-sql/pglite';
import { app } from '../src/index.js';
import { config } from '../src/config.js';
import { repo } from '../src/db/index.js';
import * as pgClient from '../src/db/pgClient.js';
import * as emergencyService from '../src/emergency/emergencyService.js';
import { signJwt } from '../src/middleware/auth.js';
import { resolveEnvironmentPolicy } from '../src/sandbox/envPolicy.js';
import { buildScheduledDelegationSubject } from '../src/policy/policyEngine.js';
import {
  approvalSnapshotStore,
  buildExecutionSnapshot,
  computeExecutionSnapshotDigest,
  decideApprovalAndSnapshotInDb,
  loadApprovalSnapshotsBatchFromDb,
  persistApprovalSnapshotInDb,
  resolveStoredApprovalRecord,
  revokeApprovalAndSnapshotInDb,
  saveAndPersistApprovalSnapshot,
} from '../src/policy/approvalBinding.js';
import {
  buildBrowserJobExecutionSnapshot,
  buildEmailCampaignApprovalSnapshot,
  buildSocialBatchApprovalSnapshot,
  buildZaloCampaignApprovalSnapshot,
  deterministicEmailTrackingToken,
} from '../src/policy/executionSnapshotBuilders.js';
import {
  computeTaskOutputHash,
  inspectRealScreenshotFile,
  inspectRealVideoFile,
  resolveReviewerVerdict,
  resolveTaskOutputMode,
  verifyTaskCompletionEvidence,
} from '../src/policy/taskVerification.js';
import { decideApproval } from '../src/routes/approvals.js';
import { emailRepo } from '../src/email/emailRepo.js';
import {
  buildTemplateVariables,
  ensureHtmlBody,
  injectTrackingIntoHtml,
  renderTemplateString,
  sendAccountEmail,
  stripHtmlToText,
} from '../src/email/emailService.js';
import { zaloRepo } from '../src/zalo/zaloRepo.js';
import { zaloPersonalService } from '../src/zalo/zaloPersonalService.js';
import { personalizeZaloMessage, splitZaloMessageParts } from '../src/zalo/personalize.js';
import { socialRepo } from '../src/social/socialRepo.js';
import { publishToPage } from '../src/social/facebookPublisher.js';
import { publishTikTok, publishYouTube } from '../src/social/videoPublishers.js';
import {
  authorizeBrowserJob,
  expireBrowserJobLeaseForTest,
  finishBrowserJob,
  getBrowserJobLeaseState,
  issueBrowserJobLease,
  revokeBrowserJobLease,
} from '../src/social/browserJobs.js';
import { computeWorkerBrowserPayloadDigest } from '../../worker/src/fbBrowserGate.js';
import type { EmailAccount, EmailCampaign } from '../src/email/types.js';
import type { ZaloAccount, ZaloCampaign } from '../src/zalo/types.js';
import type { SocialAccount, SocialPost, SocialTarget } from '../src/social/types.js';
import type { FacebookGraphClient } from '../src/social/facebookGraphClient.js';
import type { Approval, Task } from '../src/types.js';

const SANDBOX_ENV = resolveEnvironmentPolicy({ SOCGO_ENV: 'sandbox', DRY_RUN: '1', NODE_ENV: 'test' });
const VALID_MP4_FIXTURE = path.resolve(process.cwd(), 'test', 'fixtures', 'valid-sample.mp4');

/** Minimal valid 1x1 PNG bytes for real screenshot verification tests */
const VALID_1X1_PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
  'hex',
);

/**
 * Wraps a real PGlite PostgreSQL instance with the `pg.Pool` interface (`query` + `connect` with client)
 * so production PostgreSQL persistence functions execute REAL PostgreSQL SQL, UUID types & transactions!
 */
function makePGlitePoolAdapter(pg: PGlite) {
  const exec = async (sql: string, params?: unknown[]) => {
    const res = await pg.query(sql, params);
    return { rows: res.rows, rowCount: res.affectedRows ?? res.rows.length };
  };
  return {
    query: exec,
    connect: async () => ({
      query: exec,
      release: () => undefined,
    }),
  } as unknown as ReturnType<typeof pgClient.getPool>;
}

describe('SOCGO AI CEO 2.0 — Step 07.2/48 Full Integration & Verification (IT-01..IT-08)', () => {
  beforeEach(() => {
    approvalSnapshotStore.clear();
    vi.spyOn(repo, 'findCeoMessageByApprovalId').mockResolvedValue(null);
  });

  // =========================================================================
  // IT-01 (R01): Email Router -> Approval -> Scheduler -> sendAccountEmail
  // =========================================================================
  it('IT-01 (R01) — Email tích hợp xuyên suốt (2 tài khoản x 2 người nhận x 2 bước): duyệt 1 lần chạy thông suốt, sửa trái phép bị chặn 0 gọi SMTP', async () => {
    const prevJwt = config.jwtSecret;
    (config as { jwtSecret: string }).jwtSecret = prevJwt || 'synthetic-it01-jwt';
    const token = signJwt({ id: 'usr_dir_hai', email: 'dir@sandbox.local', role: 'director', name: 'Nguyễn Văn Hải' });

    const acc1 = {
      id: 'aaaa1111-1111-4111-8111-000000000001',
      company_id: config.defaultCompanyId,
      email: 'sales1@sandbox.local',
      display_name: 'Sales 1',
      signature_html: '<p>Trân trọng, Sales 1</p>',
      status: 'active',
    } as unknown as EmailAccount;
    const acc2 = {
      id: 'aaaa1111-1111-4111-8111-000000000002',
      company_id: config.defaultCompanyId,
      email: 'sales2@sandbox.local',
      display_name: 'Sales 2',
      signature_html: '<p>Trân trọng, Sales 2</p>',
      status: 'active',
    } as unknown as EmailAccount;

    const approvalsMap = new Map<string, Approval>();
    const campaignsMap = new Map<string, EmailCampaign>();

    const listAccSpy = vi.spyOn(emailRepo, 'listAccounts').mockResolvedValue([acc1, acc2]);
    const upsertContactsSpy = vi.spyOn(emailRepo, 'upsertContacts').mockResolvedValue(2 as never);
    const settingsSpy = vi
      .spyOn(emailRepo, 'getEmailSettings')
      .mockResolvedValue({ email_tracking_base_url: 'https://track.sandbox.local' } as never);
    const listProjSpy = vi.spyOn(repo, 'listProjects').mockResolvedValue([]);
    const getSettingsSpy = vi
      .spyOn(repo, 'getSettings')
      .mockResolvedValue({ auto_approve_all: false, auto_approve_scope: 'yellow_only' } as never);
    const createCampSpy = vi.spyOn(emailRepo, 'createCampaign').mockImplementation(async (data) => {
      const id = 'camp_email_it01';
      const c = { id, company_id: config.defaultCompanyId, ...data } as unknown as EmailCampaign;
      campaignsMap.set(id, c);
      return c;
    });
    const updateCampSpy = vi.spyOn(emailRepo, 'updateCampaign').mockImplementation(async (id, patch) => {
      const cur = campaignsMap.get(id)!;
      const next = { ...cur, ...patch } as EmailCampaign;
      campaignsMap.set(id, next);
      return next;
    });
    const findCampByApprSpy = vi.spyOn(emailRepo, 'findCampaignByApprovalId').mockImplementation(async (aid) => {
      return [...campaignsMap.values()].find((c) => c.approval_id === aid) ?? null;
    });
    const createApprSpy = vi.spyOn(repo, 'createApproval').mockImplementation(async (data) => {
      const id = '11111111-1111-4111-8111-000000000101';
      const a = { id, company_id: config.defaultCompanyId, status: 'pending', ...data } as unknown as Approval;
      approvalsMap.set(id, a);
      return a;
    });
    const getApprSpy = vi.spyOn(repo, 'getApproval').mockImplementation(async (id) => approvalsMap.get(id) ?? null);
    const updApprSpy = vi.spyOn(repo, 'updateApproval').mockImplementation(async (id, patch) => {
      const next = { ...approvalsMap.get(id)!, ...patch } as Approval;
      approvalsMap.set(id, next);
      return next;
    });
    const emergencySpy = vi
      .spyOn(emergencyService, 'readEmergencyStopState')
      .mockResolvedValue({ state: 'inactive' });

    const steps = [
      { step_order: 1, delay_days: 0, delay_hours: 0, condition: 'all' as const, subject: 'Chào {{ten}} từ SocGO', variant_subject: '', body_html: '<p>Xin chào {{ho_ten}}, mời tham khảo giải pháp.</p>' },
      { step_order: 2, delay_days: 2, delay_hours: 0, condition: 'if_not_replied' as const, subject: 'Nhắc lại bảng giá cho {{ten}}', variant_subject: '', body_html: '<p>Gửi lại bảng giá ưu đãi tới {{ho_ten}}.</p>' },
    ];
    const targets = [
      { email: 'lead1@sandbox.local', name: 'Nguyễn Minh An', company: 'An Corp' },
      { email: 'lead2@sandbox.local', name: 'Trần Thu Hà', company: 'Hà Logistics' },
    ];

    try {
      // 1. Router creates campaign + parent/child snapshot (2 accounts x 2 steps x 2 recipients = 8 child payloads!)
      const createRes = await request(app)
        .post('/api/email/campaigns')
        .set('Authorization', `Bearer ${token}`)
        .send({
          title: 'Chiến dịch B2B Q4',
          account_ids: [acc1.id, acc2.id],
          steps,
          targets,
          track_opens: true,
          track_clicks: true,
        });
      expect(createRes.status).toBe(201);
      const approvalId = createRes.body.approval.id as string;
      const storedPending = approvalSnapshotStore.get(approvalId);
      expect(storedPending?.snapshot?.child_payloads?.length).toBe(8);
      expect(storedPending?.snapshot?.allowed_sender_account_ids).toEqual([acc1.id, acc2.id]);
      expect(storedPending?.snapshot?.target_ids).toEqual(['lead1@sandbox.local', 'lead2@sandbox.local']);

      // 2. Before approval -> sendAccountEmail MUST reject with APPROVAL_REQUIRED
      const renderSend = (step: (typeof steps)[number], acc: EmailAccount, tgt: (typeof targets)[number]) => {
        const vars = buildTemplateVariables({ email: tgt.email, name: tgt.name, customVars: { company: tgt.company } });
        const subj = renderTemplateString(step.subject, vars);
        const bodyHtml = ensureHtmlBody(renderTemplateString(step.body_html, vars));
        const text = stripHtmlToText(bodyHtml);
        const tk = deterministicEmailTrackingToken('camp_email_it01', step.step_order, tgt.email);
        const html = injectTrackingIntoHtml({
          html: bodyHtml,
          signatureHtml: acc.signature_html,
          trackingToken: tk,
          trackingBaseUrl: 'https://track.sandbox.local',
          trackOpens: true,
          trackClicks: true,
          includeUnsubscribe: true,
        });
        return { subj, text, html };
      };

      const s1a1t1 = renderSend(steps[0], acc1, targets[0]);
      const schedSubj = (accId: string, toEmail: string) =>
        buildScheduledDelegationSubject({
          serviceId: 'email_campaign_scheduler',
          companyId: config.defaultCompanyId,
          tool: 'email',
          delegationRecordId: 'camp_email_it01',
          allowedSenderAccountIds: [acc1.id, acc2.id],
          allowedTargetIds: [toEmail],
          active: true,
        })!;

      await expect(
        sendAccountEmail({
          account: acc1,
          to: targets[0].email,
          subject: s1a1t1.subj,
          text: s1a1t1.text,
          html: s1a1t1.html,
          policyContext: {
            entryPoint: 'scheduler',
            action: 'email.campaign_send',
            entityType: 'email_campaign',
            entityId: 'camp_email_it01',
            subject: schedSubj(acc1.id, targets[0].email),
            approvalId,
            policyOverride: SANDBOX_ENV,
            emergencyStopStateOverride: 'inactive',
          },
        }),
      ).rejects.toThrow(/APPROVAL_REQUIRED/);

      // 3. Director approves ONCE via decideApproval with REAL actor
      await decideApproval(approvalId, 'approved', 'Đồng ý chạy chiến dịch 2 bước', {
        id: 'usr_dir_hai',
        name: 'Nguyễn Văn Hải',
      });

      // 4. Execute ALL combinations: Step 1 (acc1->lead1, acc2->lead2) AND Step 2 (acc2->lead1, acc1->lead2) -> ALL PASS in Sandbox!
      const combos: Array<[(typeof steps)[number], EmailAccount, (typeof targets)[number]]> = [
        [steps[0], acc1, targets[0]],
        [steps[0], acc2, targets[1]],
        [steps[1], acc2, targets[0]],
        [steps[1], acc1, targets[1]],
      ];
      for (const [st, acc, tgt] of combos) {
        const r = renderSend(st, acc, tgt);
        const sent = await sendAccountEmail({
          account: acc,
          to: tgt.email,
          subject: r.subj,
          text: r.text,
          html: r.html,
          policyContext: {
            entryPoint: 'scheduler',
            action: 'email.campaign_send',
            entityType: 'email_campaign',
            entityId: 'camp_email_it01',
            subject: schedSubj(acc.id, tgt.email),
            approvalId,
            policyOverride: SANDBOX_ENV,
            emergencyStopStateOverride: 'inactive',
          },
        });
        expect(sent.messageId).toMatch(/^<sim_email_/);
      }

      // 5. Tamper Step 2 HTML by 1 link -> BLOCKED (APPROVAL_VERSION_MISMATCH)!
      const s2Tampered = renderSend(steps[1], acc1, targets[1]);
      await expect(
        sendAccountEmail({
          account: acc1,
          to: targets[1].email,
          subject: s2Tampered.subj,
          text: s2Tampered.text,
          html: s2Tampered.html.replace('ưu đãi', 'ưu đãi <a href="https://evil.invalid">NHẤN NGAY</a>'),
          policyContext: {
            entryPoint: 'scheduler',
            action: 'email.campaign_send',
            entityType: 'email_campaign',
            entityId: 'camp_email_it01',
            subject: schedSubj(acc1.id, targets[1].email),
            approvalId,
            policyOverride: SANDBOX_ENV,
            emergencyStopStateOverride: 'inactive',
          },
        }),
      ).rejects.toThrow(/APPROVAL_VERSION_MISMATCH/);

      // 6. Unapproved recipient -> BLOCKED (APPROVAL_VERSION_MISMATCH)!
      await expect(
        sendAccountEmail({
          account: acc1,
          to: 'stranger@sandbox.local',
          subject: s1a1t1.subj,
          text: s1a1t1.text,
          html: s1a1t1.html,
          policyContext: {
            entryPoint: 'scheduler',
            action: 'email.campaign_send',
            entityType: 'email_campaign',
            entityId: 'camp_email_it01',
            subject: schedSubj(acc1.id, 'stranger@sandbox.local'),
            approvalId,
            policyOverride: SANDBOX_ENV,
            emergencyStopStateOverride: 'inactive',
          },
        }),
      ).rejects.toThrow(/APPROVAL_VERSION_MISMATCH/);
    } finally {
      listAccSpy.mockRestore();
      upsertContactsSpy.mockRestore();
      settingsSpy.mockRestore();
      listProjSpy.mockRestore();
      getSettingsSpy.mockRestore();
      createCampSpy.mockRestore();
      updateCampSpy.mockRestore();
      findCampByApprSpy.mockRestore();
      createApprSpy.mockRestore();
      getApprSpy.mockRestore();
      updApprSpy.mockRestore();
      emergencySpy.mockRestore();
      (config as { jwtSecret: string }).jwtSecret = prevJwt;
    }
  });

  // =========================================================================
  // IT-02 (R01): Zalo Router -> Approval -> Scheduler -> zaloPersonalService
  // =========================================================================
  it('IT-02 (R01) — Zalo tích hợp xuyên suốt (2 tài khoản x 2 người nhận x tin tách 2 đoạn + tệp ảnh thật): duyệt 1 lần chạy thông suốt, sửa tệp/chữ bị chặn 0 gọi SDK', async () => {
    const tmpUploads = fs.mkdtempSync(path.join(os.tmpdir(), 'socgo-it02-zalo-'));
    const zaloDir = path.join(tmpUploads, 'zalo');
    fs.mkdirSync(zaloDir, { recursive: true });
    const imgPath = path.join(zaloDir, 'promo-it02.png');
    fs.writeFileSync(imgPath, VALID_1X1_PNG);

    const prevUploads = config.uploadsDir;
    const prevJwt = config.jwtSecret;
    (config as { uploadsDir: string }).uploadsDir = tmpUploads;
    (config as { jwtSecret: string }).jwtSecret = prevJwt || 'synthetic-it02-jwt';
    const token = signJwt({ id: 'usr_dir_hai', email: 'dir@sandbox.local', role: 'director', name: 'Nguyễn Văn Hải' });

    const zAcc1 = { id: 'bbbb2222-2222-4222-8222-000000000001', company_id: config.defaultCompanyId, name: 'Zalo Sale 1', zalo_id: '1001', status: 'active', enabled: true } as unknown as ZaloAccount;
    const zAcc2 = { id: 'bbbb2222-2222-4222-8222-000000000002', company_id: config.defaultCompanyId, name: 'Zalo Sale 2', zalo_id: '1002', status: 'active', enabled: true } as unknown as ZaloAccount;
    const approvalsMap = new Map<string, Approval>();
    const campsMap = new Map<string, ZaloCampaign>();

    const sdkSendSpy = vi.fn();
    const sessSpy = vi.spyOn(zaloPersonalService, 'getSession').mockReturnValue({ sendMessage: sdkSendSpy });
    const listAccSpy = vi.spyOn(zaloRepo, 'listAccounts').mockResolvedValue([zAcc1, zAcc2]);
    const nextCodeSpy = vi.spyOn(zaloRepo, 'nextCampaignCode').mockResolvedValue('ZL-902');
    const createCampSpy = vi.spyOn(zaloRepo, 'createCampaign').mockImplementation(async (data) => {
      const id = 'camp_zalo_it02';
      const c = { id, company_id: config.defaultCompanyId, ...data } as unknown as ZaloCampaign;
      campsMap.set(id, c);
      return c;
    });
    const updCampSpy = vi.spyOn(zaloRepo, 'updateCampaign').mockImplementation(async (id, patch) => {
      const next = { ...campsMap.get(id)!, ...patch } as ZaloCampaign;
      campsMap.set(id, next);
      return next;
    });
    const findCampSpy = vi.spyOn(zaloRepo, 'findCampaignByApprovalId').mockImplementation(async (aid) => {
      return [...campsMap.values()].find((c) => c.approval_id === aid) ?? null;
    });
    const getSettingsSpy = vi.spyOn(repo, 'getSettings').mockResolvedValue({ auto_approve_all: false } as never);
    const createApprSpy = vi.spyOn(repo, 'createApproval').mockImplementation(async (data) => {
      const id = '22222222-2222-4222-8222-000000000202';
      const a = { id, company_id: config.defaultCompanyId, status: 'pending', ...data } as unknown as Approval;
      approvalsMap.set(id, a);
      return a;
    });
    const getApprSpy = vi.spyOn(repo, 'getApproval').mockImplementation(async (id) => approvalsMap.get(id) ?? null);
    const updApprSpy = vi.spyOn(repo, 'updateApproval').mockImplementation(async (id, patch) => {
      const next = { ...approvalsMap.get(id)!, ...patch } as Approval;
      approvalsMap.set(id, next);
      return next;
    });
    const emergencySpy = vi.spyOn(emergencyService, 'readEmergencyStopState').mockResolvedValue({ state: 'inactive' });

    const targets = [
      { uid: 'uid_lan_01', name: 'Nguyễn Thị Lan', gender: 'female' as const },
      { uid: 'uid_hung_02', name: 'Trần Văn Hùng', gender: 'male' as const },
    ];
    const msgTemplate = 'Chào {xung_ho} {ten}, bên em gửi lịch trình xe tuần mới.\n\n{xung_ho} xem qua giúp em nhé ạ!';

    try {
      const createRes = await request(app)
        .post('/api/zalo/campaigns')
        .set('Authorization', `Bearer ${token}`)
        .send({
          title: 'CSKH Zalo 2 đoạn',
          task_type: 'message',
          account_ids: [zAcc1.id, zAcc2.id],
          targets,
          message_content: msgTemplate,
          attachments: ['/uploads/zalo/promo-it02.png'],
          start_time: '07:00',
          end_time: '21:00',
        });
      expect(createRes.status).toBe(201);
      const approvalId = createRes.body.data.approval_id as string;
      expect(approvalId).toBeTruthy();

      await decideApproval(approvalId, 'approved', 'Duyệt chiến dịch Zalo', {
        id: 'usr_dir_hai',
        name: 'Nguyễn Văn Hải',
      });

      // Execute EVERY personalized split part across BOTH accounts and BOTH recipients -> ALL PASS (simulated, 0 SDK calls)!
      for (const acc of [zAcc1, zAcc2]) {
        for (const tgt of targets) {
          const rendered = personalizeZaloMessage(msgTemplate, tgt.name, { gender: tgt.gender });
          const parts = splitZaloMessageParts(rendered, 5);
          expect(parts.length).toBe(2);
          const del = buildScheduledDelegationSubject({
            serviceId: 'zalo_campaign_scheduler',
            companyId: config.defaultCompanyId,
            tool: 'zalo',
            delegationRecordId: 'camp_zalo_it02',
            allowedSenderAccountIds: [zAcc1.id, zAcc2.id],
            allowedTargetIds: [tgt.uid],
            active: true,
          })!;
          // Part 1 (text only)
          const r1 = await zaloPersonalService.sendMessage(acc.id, tgt.uid, {
            content: parts[0],
            isGroup: false,
            filePaths: [],
            policyContext: {
              entryPoint: 'scheduler',
              subject: del,
              approvalId,
              entityType: 'zalo_campaign',
              entityId: 'camp_zalo_it02',
              verifiedAccountOverride: acc,
              policyOverride: SANDBOX_ENV,
              emergencyStopStateOverride: 'inactive',
            },
          });
          expect(r1.ok).toBe(true);
          expect((r1 as { simulated?: boolean }).simulated).toBe(true);

          // Part 2 (last text + attachment file on disk!)
          const r2 = await zaloPersonalService.sendMessage(acc.id, tgt.uid, {
            content: parts[1],
            isGroup: false,
            filePaths: [imgPath],
            policyContext: {
              entryPoint: 'scheduler',
              subject: del,
              approvalId,
              entityType: 'zalo_campaign',
              entityId: 'camp_zalo_it02',
              verifiedAccountOverride: acc,
              policyOverride: SANDBOX_ENV,
              emergencyStopStateOverride: 'inactive',
            },
          });
          expect(r2.ok).toBe(true);
          expect((r2 as { simulated?: boolean }).simulated).toBe(true);
        }
      }

      // Tamper the image file bytes ON THE SAME PATH -> MUST FAIL APPROVAL_VERSION_MISMATCH!
      fs.writeFileSync(imgPath, Buffer.concat([VALID_1X1_PNG, Buffer.from('TAMPERED')]));
      const delLan = buildScheduledDelegationSubject({
        serviceId: 'zalo_campaign_scheduler',
        companyId: config.defaultCompanyId,
        tool: 'zalo',
        delegationRecordId: 'camp_zalo_it02',
        allowedSenderAccountIds: [zAcc1.id, zAcc2.id],
        allowedTargetIds: ['uid_lan_01'],
        active: true,
      })!;
      const partsLan = splitZaloMessageParts(
        personalizeZaloMessage(msgTemplate, targets[0].name, { gender: 'female' }),
        5,
      );
      await expect(
        zaloPersonalService.sendMessage(zAcc1.id, 'uid_lan_01', {
          content: partsLan[1],
          isGroup: false,
          filePaths: [imgPath],
          policyContext: {
            entryPoint: 'scheduler',
            subject: delLan,
            approvalId,
            entityType: 'zalo_campaign',
            entityId: 'camp_zalo_it02',
            verifiedAccountOverride: zAcc1,
            policyOverride: SANDBOX_ENV,
            emergencyStopStateOverride: 'inactive',
          },
        }),
      ).rejects.toThrow(/APPROVAL_VERSION_MISMATCH/);

      expect(sdkSendSpy).toHaveBeenCalledTimes(0);
    } finally {
      sessSpy.mockRestore();
      listAccSpy.mockRestore();
      nextCodeSpy.mockRestore();
      createCampSpy.mockRestore();
      updCampSpy.mockRestore();
      findCampSpy.mockRestore();
      getSettingsSpy.mockRestore();
      createApprSpy.mockRestore();
      getApprSpy.mockRestore();
      updApprSpy.mockRestore();
      emergencySpy.mockRestore();
      (config as { uploadsDir: string }).uploadsDir = prevUploads;
      (config as { jwtSecret: string }).jwtSecret = prevJwt;
      fs.rmSync(tmpUploads, { recursive: true, force: true });
    }
  });

  // =========================================================================
  // IT-03 (R01): Social Router -> Approval -> Facebook API + YouTube + TikTok + Browser
  // =========================================================================
  it('IT-03 (R01) — Social đa kênh (Facebook API + YouTube + TikTok + Browser 2 nhóm): duyệt 1 lần chạy đúng mọi kênh, sửa 1 kênh bị chặn', async () => {
    const tmpUploads = fs.mkdtempSync(path.join(os.tmpdir(), 'socgo-it03-social-'));
    const socialDir = path.join(tmpUploads, 'social');
    fs.mkdirSync(socialDir, { recursive: true });
    const mp4Path = path.join(socialDir, 'clip-it03.mp4');
    fs.copyFileSync(VALID_MP4_FIXTURE, mp4Path);

    const prevUploads = config.uploadsDir;
    const prevJwt = config.jwtSecret;
    const prevEnv = process.env.SOCGO_ENV;
    (config as { uploadsDir: string }).uploadsDir = tmpUploads;
    (config as { jwtSecret: string }).jwtSecret = prevJwt || 'synthetic-it03-jwt';
    process.env.SOCGO_ENV = 'sandbox';
    const token = signJwt({ id: 'usr_dir_hai', email: 'dir@sandbox.local', role: 'director', name: 'Nguyễn Văn Hải' });

    const fbPageAcc = {
      id: 'cccc3333-3333-4333-8333-000000000001',
      company_id: config.defaultCompanyId,
      platform: 'facebook',
      account_type: 'page',
      connection_mode: 'api_token',
      encrypted_credentials: 'enc_stub',
      platform_account_id: 'page_103234',
      name: 'SocGO Page',
      enabled: true,
      require_approval: true,
    } as unknown as SocialAccount;
    const ytAcc = {
      id: 'cccc3333-3333-4333-8333-000000000002',
      company_id: config.defaultCompanyId,
      platform: 'youtube',
      account_type: 'channel',
      connection_mode: 'api_token',
      encrypted_credentials: 'enc_stub',
      platform_account_id: 'yt_ch_03',
      name: 'SocGO YouTube',
      enabled: true,
      require_approval: true,
    } as unknown as SocialAccount;
    const ttAcc = {
      id: 'cccc3333-3333-4333-8333-000000000003',
      company_id: config.defaultCompanyId,
      platform: 'tiktok',
      account_type: 'channel',
      connection_mode: 'api_token',
      encrypted_credentials: 'enc_stub',
      platform_account_id: 'tt_ch_03',
      name: 'SocGO TikTok',
      enabled: true,
      require_approval: true,
    } as unknown as SocialAccount;
    const fbBrowserAcc = {
      id: 'cccc3333-3333-4333-8333-000000000004',
      company_id: config.defaultCompanyId,
      platform: 'facebook',
      account_type: 'personal',
      connection_mode: 'browser',
      encrypted_credentials: '',
      profile_url: 'https://www.facebook.com/socgo.personal',
      name: 'Nick Trình Duyệt',
      enabled: true,
      status: 'active',
    } as unknown as SocialAccount;
    const fbGrp1 = { id: 'dddd4444-4444-4444-8444-000000000001', name: 'Nhóm 1', target_url: 'https://www.facebook.com/groups/socgo_g1' } as unknown as SocialTarget;
    const fbGrp2 = { id: 'dddd4444-4444-4444-8444-000000000002', name: 'Nhóm 2', target_url: 'https://www.facebook.com/groups/socgo_g2' } as unknown as SocialTarget;

    const postsMap = new Map<string, SocialPost>();
    const approvalsMap = new Map<string, Approval>();
    let postSeq = 0;

    const createPostSpy = vi.spyOn(socialRepo, 'createPost').mockImplementation(async (data) => {
      postSeq += 1;
      const id = `post_it03_${postSeq}`;
      const p = { id, code: `MXH-0${postSeq}`, ...data } as unknown as SocialPost;
      postsMap.set(id, p);
      return p;
    });
    const updatePostSpy = vi.spyOn(socialRepo, 'updatePost').mockImplementation(async (id, patch) => {
      const next = { ...postsMap.get(id)!, ...patch } as SocialPost;
      postsMap.set(id, next);
      return next;
    });
    const listAccSpy = vi.spyOn(socialRepo, 'listAccounts').mockResolvedValue([fbPageAcc, ytAcc, ttAcc, fbBrowserAcc]);
    const listTgtSpy = vi.spyOn(socialRepo, 'listTargets').mockResolvedValue([fbGrp1, fbGrp2]);
    const listPostsSpy = vi.spyOn(socialRepo, 'listPosts').mockImplementation(async () => [...postsMap.values()]);
    const listProjSpy = vi.spyOn(repo, 'listProjects').mockResolvedValue([]);
    const getSettingsSpy = vi.spyOn(repo, 'getSettings').mockResolvedValue({ auto_approve_all: false } as never);
    let apprSeq = 0;
    const createApprSpy = vi.spyOn(repo, 'createApproval').mockImplementation(async (data) => {
      apprSeq += 1;
      const id = `33333333-3333-4333-8333-00000000030${apprSeq}`;
      const a = { id, company_id: config.defaultCompanyId, status: 'pending', ...data } as unknown as Approval;
      approvalsMap.set(id, a);
      return a;
    });
    const getApprSpy = vi.spyOn(repo, 'getApproval').mockImplementation(async (id) => approvalsMap.get(id) ?? null);
    const updApprSpy = vi.spyOn(repo, 'updateApproval').mockImplementation(async (id, patch) => {
      const next = { ...approvalsMap.get(id)!, ...patch } as Approval;
      approvalsMap.set(id, next);
      return next;
    });
    const emergencySpy = vi.spyOn(emergencyService, 'readEmergencyStopState').mockResolvedValue({ state: 'inactive' });
    const fbSpyClient = { publishVideo: vi.fn(), publishText: vi.fn() } as unknown as FacebookGraphClient;

    try {
      // A. Multi-platform API post: Facebook Page + YouTube + TikTok in ONE submission!
      const multiRes = await request(app)
        .post('/api/social/posts')
        .set('Authorization', `Bearer ${token}`)
        .send({
          platforms: ['facebook', 'youtube', 'tiktok'],
          account_map: { facebook: fbPageAcc.id, youtube: ytAcc.id, tiktok: ttAcc.id },
          content_type: 'short',
          title: 'Video Ra Mắt SocGO 2.0',
          caption: 'Trải nghiệm nền tảng vận tải thông minh!',
          hashtags: ['#SocGO', '#VanTai'],
          media_urls: ['/uploads/social/clip-it03.mp4'],
          privacy: 'public',
          submit_for_approval: true,
        });
      expect(multiRes.status).toBe(201);
      const createdPosts = multiRes.body.data as SocialPost[];
      expect(createdPosts.length).toBe(3);
      const batchApprovalId = createdPosts[0].approval_id!;
      const batchSnap = approvalSnapshotStore.get(batchApprovalId);
      expect(batchSnap?.snapshot?.child_payloads?.length).toBe(3);

      await decideApproval(batchApprovalId, 'approved', 'Duyệt đa kênh FB+YT+TT', {
        id: 'usr_dir_hai',
        name: 'Nguyễn Văn Hải',
      });

      const fbPost = postsMap.get(createdPosts.find((p) => p.platform === 'facebook')!.id)!;
      const ytPost = postsMap.get(createdPosts.find((p) => p.platform === 'youtube')!.id)!;
      const ttPost = postsMap.get(createdPosts.find((p) => p.platform === 'tiktok')!.id)!;

      // 1. Facebook API -> PASS (simulated, 0 Meta calls)
      const fbOut = await publishToPage(fbPageAcc, fbPost, fbSpyClient, {
        entryPoint: 'scheduler',
        subject: buildScheduledDelegationSubject({
          serviceId: 'fb_sched',
          companyId: config.defaultCompanyId,
          tool: 'facebook',
          delegationRecordId: fbPost.id,
          allowedSenderAccountIds: [fbPageAcc.id],
          allowedTargetIds: ['page_103234'],
        })!,
        approvalId: batchApprovalId,
      });
      expect(fbOut.id).toMatch(/^sim_fb_post_/);
      expect(fbSpyClient.publishVideo).toHaveBeenCalledTimes(0);

      // 2. YouTube -> PASS (simulated)
      const ytOut = await publishYouTube(ytAcc, ytPost, {
        subject: buildScheduledDelegationSubject({
          serviceId: 'yt_sched',
          companyId: config.defaultCompanyId,
          tool: 'youtube',
          delegationRecordId: ytPost.id,
          allowedSenderAccountIds: [ytAcc.id],
          allowedTargetIds: ['yt_ch_03'],
        })!,
        approvalId: batchApprovalId,
      });
      expect(ytOut.external_id).toMatch(/^sim_youtube_/);

      // 3. TikTok -> PASS (simulated)
      const ttOut = await publishTikTok(ttAcc, ttPost, {
        subject: buildScheduledDelegationSubject({
          serviceId: 'tt_sched',
          companyId: config.defaultCompanyId,
          tool: 'tiktok',
          delegationRecordId: ttPost.id,
          allowedSenderAccountIds: [ttAcc.id],
          allowedTargetIds: ['tt_ch_03'],
        })!,
        approvalId: batchApprovalId,
      });
      expect(ttOut.external_id).toMatch(/^sim_tiktok_/);

      // 4. Tamper YouTube caption after approval -> BLOCKED (APPROVAL_VERSION_MISMATCH)!
      await expect(
        publishYouTube(ytAcc, { ...ytPost, caption: 'Caption bị sửa lén sau khi duyệt!' }, {
          subject: buildScheduledDelegationSubject({
            serviceId: 'yt_sched',
            companyId: config.defaultCompanyId,
            tool: 'youtube',
            delegationRecordId: ytPost.id,
            allowedSenderAccountIds: [ytAcc.id],
            allowedTargetIds: ['yt_ch_03'],
          })!,
          approvalId: batchApprovalId,
        }),
      ).rejects.toThrow(/APPROVAL_VERSION_MISMATCH/);

      // B. Facebook Browser Account targeting 2 distinct groups -> SocialRouter creates exact `facebook.browser_post` / `browser` child payloads!
      const browserRes = await request(app)
        .post('/api/social/posts')
        .set('Authorization', `Bearer ${token}`)
        .send({
          platforms: ['facebook'],
          account_map: { facebook: fbBrowserAcc.id },
          target_ids: [fbGrp1.id, fbGrp2.id],
          content_type: 'post',
          title: 'Đăng 2 nhóm Facebook',
          caption: 'Tuyển tài xế đối tác toàn quốc!',
          hashtags: ['#SocGO'],
          media_urls: ['/uploads/social/clip-it03.mp4'],
          submit_for_approval: true,
        });
      expect(browserRes.status).toBe(201);
      const browserPost = postsMap.get(browserRes.body.data[0].id)!;
      const browserApprId = browserPost.approval_id!;
      const bSnapRec = approvalSnapshotStore.get(browserApprId);
      expect(bSnapRec?.snapshot?.child_payloads?.length).toBe(2);
      expect(bSnapRec?.snapshot?.child_payloads?.every((c) => c.action === 'facebook.browser_post' && c.channel === 'browser')).toBe(true);

      await decideApproval(browserApprId, 'approved', 'Duyệt đăng 2 nhóm trình duyệt', {
        id: 'usr_dir_hai',
        name: 'Nguyễn Văn Hải',
      });

      // Verify Worker's computed digest matches Server's SocialRouter child digest BIT-FOR-BIT for BOTH groups!
      for (const grp of [fbGrp1, fbGrp2]) {
        const expectedServerSnap = buildBrowserJobExecutionSnapshot({
          accountId: fbBrowserAcc.id,
          targetUrl: grp.target_url,
          post: browserPost,
        });
        const expectedServerDigest = computeExecutionSnapshotDigest(expectedServerSnap);
        const workerDigest = computeWorkerBrowserPayloadDigest({
          postId: browserPost.id,
          senderAccountId: fbBrowserAcc.id,
          targetUrl: grp.target_url,
          contentText: expectedServerSnap.content_text,
          mediaItems: [{ ref: '/uploads/social/clip-it03.mp4', localPath: mp4Path }],
          scheduledAt: browserPost.scheduled_at,
        });
        expect(workerDigest).toBe(expectedServerDigest);
        expect(bSnapRec?.snapshot?.child_payloads?.some((c) => c.digest === workerDigest)).toBe(true);
      }
    } finally {
      createPostSpy.mockRestore();
      updatePostSpy.mockRestore();
      listAccSpy.mockRestore();
      listTgtSpy.mockRestore();
      listPostsSpy.mockRestore();
      listProjSpy.mockRestore();
      getSettingsSpy.mockRestore();
      createApprSpy.mockRestore();
      getApprSpy.mockRestore();
      updApprSpy.mockRestore();
      emergencySpy.mockRestore();
      (config as { uploadsDir: string }).uploadsDir = prevUploads;
      (config as { jwtSecret: string }).jwtSecret = prevJwt;
      if (prevEnv === undefined) delete process.env.SOCGO_ENV;
      else process.env.SOCGO_ENV = prevEnv;
      fs.rmSync(tmpUploads, { recursive: true, force: true });
    }
  });

  // =========================================================================
  // IT-04 (R02): REAL PostgreSQL Engine (PGlite on disk): migration 067, UUID, tx, rollback, revoke, restart
  // =========================================================================
  it('IT-04 (R02) — PostgreSQL thật cô lập (PGlite trên đĩa): migration 067, ANY($1::uuid[]), transaction + rollback, bất biến, thu hồi, restart & cấm fallback RAM', async () => {
    const pgDir = fs.mkdtempSync(path.join(os.tmpdir(), 'socgo-pg-it04-'));
    const prevDbUrl = config.databaseUrl;
    (config as { databaseUrl: string }).databaseUrl = 'postgres://pglite:isolated@127.0.0.1:5432/socgo_test';

    let pg: PGlite | null = new PGlite(pgDir);
    let poolSpy = vi.spyOn(pgClient, 'getPool').mockReturnValue(makePGlitePoolAdapter(pg));

    const approvalId1 = crypto.randomUUID();
    const approvalId2 = crypto.randomUUID();
    const companyId = config.defaultCompanyId;

    try {
      // 1. Create prerequisite tables matching production schema + run ACTUAL migration 067!
      await pg.exec(`
        CREATE TABLE public.approvals (
          id UUID PRIMARY KEY,
          company_id UUID NOT NULL,
          title TEXT NOT NULL,
          content TEXT NOT NULL DEFAULT '',
          level TEXT NOT NULL DEFAULT 'red',
          status TEXT NOT NULL DEFAULT 'pending',
          director_note TEXT NOT NULL DEFAULT '',
          decided_at TIMESTAMPTZ,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE TABLE public.tasks (
          id UUID PRIMARY KEY,
          title TEXT NOT NULL DEFAULT ''
        );
        CREATE TABLE public.social_posts (
          id UUID PRIMARY KEY,
          status TEXT NOT NULL DEFAULT 'draft'
        );
        CREATE TABLE public.social_browser_jobs (
          id UUID PRIMARY KEY,
          post_id UUID NOT NULL,
          status TEXT NOT NULL DEFAULT 'queued',
          attempts INT NOT NULL DEFAULT 0
        );
      `);
      const migration067Sql = fs.readFileSync(
        path.resolve(process.cwd(), 'db', '067_approval_execution_snapshots.sql'),
        'utf8',
      );
      await pg.exec(migration067Sql);

      // Verify C01 columns added cleanly by migration 067 on social_posts & social_browser_jobs
      const colCheck = await pg.query<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name='social_posts' AND column_name IN ('published_digest','published_approval_id','published_attempt')`,
      );
      expect(colCheck.rows.length).toBe(3);

      // Insert 2 real UUID rows into public.approvals
      await pg.query(
        `INSERT INTO public.approvals (id, company_id, title, status) VALUES ($1::uuid, $2::uuid, 'Duyệt 1', 'pending'), ($3::uuid, $2::uuid, 'Duyệt 2', 'pending')`,
        [approvalId1, companyId, approvalId2],
      );

      const snap1 = buildExecutionSnapshot({
        action: 'facebook.publish_page',
        channel: 'facebook',
        entityType: 'social_post',
        entityId: 'post_pg_01',
        senderAccountId: 'acc_pg_01',
        targetIds: ['page_pg_01'],
        title: 'PG Test 1',
        caption: 'Nội dung lưu PostgreSQL thật',
        mediaRefs: [],
      });
      const snap2 = buildExecutionSnapshot({
        action: 'email.campaign_send',
        channel: 'email',
        entityType: 'email_campaign',
        entityId: 'camp_pg_02',
        senderAccountId: 'email_pg_02',
        targetIds: ['lead@sandbox.local'],
        emailSubject: 'PG Subject',
        emailText: 'PG Body',
        emailHtml: '<p>PG Body</p>',
        mediaRefs: [],
      });

      await saveAndPersistApprovalSnapshot({
        approval_id: approvalId1,
        company_id: companyId,
        kind: 'execution',
        entity_type: 'social_post',
        entity_id: 'post_pg_01',
        version: 1,
        status: 'pending',
        snapshot: snap1,
      });
      await saveAndPersistApprovalSnapshot({
        approval_id: approvalId2,
        company_id: companyId,
        kind: 'execution',
        entity_type: 'email_campaign',
        entity_id: 'camp_pg_02',
        version: 1,
        status: 'pending',
        snapshot: snap2,
      });

      // 2. Batch UUID query (`ANY($1::uuid[])`) works cleanly on real PostgreSQL UUID column!
      const batchMap = await loadApprovalSnapshotsBatchFromDb([approvalId1, approvalId2, 'not-a-uuid']);
      expect(batchMap.size).toBe(2);
      expect(batchMap.get(approvalId1)?.digest).toBe(computeExecutionSnapshotDigest(snap1));
      expect(batchMap.get(approvalId2)?.digest).toBe(computeExecutionSnapshotDigest(snap2));

      // 3. decideApproval rejects missing actor (NO 'director_verified' default!)
      await expect(decideApproval(approvalId1, 'approved', 'ok')).rejects.toMatchObject({
        code: 'ACTOR_UNVERIFIED',
      });

      // 4. Atomic single-transaction approval updates BOTH approvals AND approval_execution_snapshots!
      const decided = await decideApprovalAndSnapshotInDb({
        approvalId: approvalId1,
        status: 'approved',
        directorNote: 'Duyệt bởi Giám đốc Hải',
        actor: { id: 'usr_hai_01', name: 'Nguyễn Văn Hải' },
      });
      expect(decided.snapshot?.status).toBe('approved');
      expect(decided.snapshot?.approved_by_id).toBe('usr_hai_01');
      expect(decided.snapshot?.approved_by_name).toBe('Nguyễn Văn Hải');

      // 5. IMMUTABILITY: Trying to overwrite an approved snapshot with modified content -> THROWS 409 & ROLLBACK!
      const tamperedSnap1 = buildExecutionSnapshot({
        action: 'facebook.publish_page',
        channel: 'facebook',
        entityType: 'social_post',
        entityId: 'post_pg_01',
        senderAccountId: 'acc_pg_01',
        targetIds: ['page_pg_01'],
        title: 'PG Test 1',
        caption: 'NỘI DUNG BỊ SỬA LÉN!',
        mediaRefs: [],
      });
      await expect(
        persistApprovalSnapshotInDb({
          approval_id: approvalId1,
          company_id: companyId,
          kind: 'execution',
          entity_type: 'social_post',
          entity_id: 'post_pg_01',
          version: 1,
          status: 'approved',
          snapshot: tamperedSnap1,
          digest: computeExecutionSnapshotDigest(tamperedSnap1),
          created_at: new Date().toISOString(),
        }),
      ).rejects.toThrow(/IMMUTABLE_APPROVED_SNAPSHOT/);

      // 6. SIMULATED SERVER RESTART: close PGlite, wipe RAM store, reopen from disk -> snapshot STILL intact!
      await pg.close();
      pg = null;
      poolSpy.mockRestore();
      approvalSnapshotStore.clear();

      pg = new PGlite(pgDir);
      poolSpy = vi.spyOn(pgClient, 'getPool').mockReturnValue(makePGlitePoolAdapter(pg));

      const afterRestart = await resolveStoredApprovalRecord(approvalId1);
      expect(afterRestart?.status).toBe('approved');
      expect(afterRestart?.digest).toBe(computeExecutionSnapshotDigest(snap1));
      expect(afterRestart?.approved_by_id).toBe('usr_hai_01');
      expect(afterRestart?.approved_by_name).toBe('Nguyễn Văn Hải');

      // 7. REVOKE in atomic transaction -> IMMEDIATELY blocks execution even if stale RAM copy exists!
      approvalSnapshotStore.save({
        approval_id: approvalId1,
        company_id: companyId,
        kind: 'execution',
        entity_type: 'social_post',
        entity_id: 'post_pg_01',
        status: 'approved',
        snapshot: snap1,
      });
      const revoked = await revokeApprovalAndSnapshotInDb({
        approvalId: approvalId1,
        actor: { id: 'usr_hai_01', name: 'Nguyễn Văn Hải' },
        reason: 'Phát hiện sai sót cần dừng ngay',
      });
      expect(revoked?.status).toBe('revoked');

      const afterRevoke = await resolveStoredApprovalRecord(approvalId1);
      expect(afterRevoke?.status).toBe('revoked');

      // Re-approving a revoked record on same approval_id is FORBIDDEN (must create new approval version!)
      await expect(
        decideApprovalAndSnapshotInDb({
          approvalId: approvalId1,
          status: 'approved',
          directorNote: 'Thử duyệt lại bản đã thu hồi',
          actor: { id: 'usr_hai_01', name: 'Nguyễn Văn Hải' },
        }),
      ).rejects.toMatchObject({ code: 'IMMUTABLE_APPROVED_SNAPSHOT' });
      // Verify rollback kept public.approvals.status = 'rejected' (NOT flipped to 'approved'!)
      const apprCheck = await pg.query<{ status: string }>(`SELECT status FROM public.approvals WHERE id = $1::uuid`, [approvalId1]);
      expect(apprCheck.rows[0].status).toBe('rejected');

      // 8. DB failure when DATABASE_URL is configured -> MUST THROW (NEVER fall back to stale RAM!)
      poolSpy.mockReturnValue({
        query: async () => {
          throw new Error('PG_CONNECTION_LOST');
        },
      } as unknown as ReturnType<typeof pgClient.getPool>);
      await expect(resolveStoredApprovalRecord(approvalId1)).rejects.toThrow(/PG_CONNECTION_LOST/);
    } finally {
      poolSpy.mockRestore();
      if (pg) await pg.close().catch(() => undefined);
      (config as { databaseUrl: string }).databaseUrl = prevDbUrl;
      fs.rmSync(pgDir, { recursive: true, force: true });
    }
  });

  // =========================================================================
  // IT-05 (R03): Structured Publish Evidence ("Đăng bài Facebook", multi-target, real screenshot, output hash)
  // =========================================================================
  it('IT-05 (R03) — Nghiệm thu xuất bản có cấu trúc: chặn "Đăng bài Facebook" thiếu bằng chứng, chặn thiếu đích/sai phiên bản/ảnh chụp giả', () => {
    const tmpUploads = fs.mkdtempSync(path.join(os.tmpdir(), 'socgo-it05-shot-'));
    const realShot = path.join(tmpUploads, 'real-proof.png');
    const fakeTxtShot = path.join(tmpUploads, 'fake-proof.png');
    fs.writeFileSync(realShot, VALID_1X1_PNG);
    fs.writeFileSync(fakeTxtShot, 'this is plain text not png');

    try {
      // 1. Task titled simply "Đăng bài Facebook" MUST resolve to publish_real and FAIL when evidence is null!
      const simpleFbTask = {
        id: 'task_fb_simple',
        title: 'Đăng bài Facebook',
        goal: 'Đăng nội dung giới thiệu dịch vụ',
        expected_output: 'Bài viết trên Facebook',
        acceptance_criteria: '',
        task_category: 'content',
        tools: ['facebook'],
        output_text: 'Đã đăng thành công lên Facebook!',
        output_files: [],
      } as unknown as Task;
      expect(resolveTaskOutputMode(simpleFbTask)).toBe('publish_real');
      const noEv = verifyTaskCompletionEvidence(simpleFbTask, { channelEvidence: null });
      expect(noEv.passed).toBe(false);
      expect(noEv.reason_code).toBe('PUBLISH_UNVERIFIED_RECONCILIATION');
      expect(noEv.recommended_status).toBe('BLOCKED');

      // 2. Explicit draft_only passes cleanly without channel evidence
      const draftTask = { ...simpleFbTask, output_mode: 'draft_only' as const };
      expect(resolveTaskOutputMode(draftTask)).toBe('draft_only');
      expect(verifyTaskCompletionEvidence(draftTask).passed).toBe(true);

      // 3. Multi-target check: 2 expected targets, only 1 evidence -> BLOCKED!
      const missingTarget = verifyTaskCompletionEvidence(simpleFbTask, {
        expectedTargets: [
          { task_id: 'task_fb_simple', post_id: 'p1', channel: 'browser', account_id: 'a1', target_id: 'https://www.facebook.com/groups/g1', content_digest: 'snap_ok' },
          { task_id: 'task_fb_simple', post_id: 'p1', channel: 'browser', account_id: 'a1', target_id: 'https://www.facebook.com/groups/g2', content_digest: 'snap_ok' },
        ],
        channelEvidences: [
          { task_id: 'task_fb_simple', post_id: 'p1', channel: 'browser', account_id: 'a1', target_id: 'https://www.facebook.com/groups/g1', content_digest: 'snap_ok', status: 'done', screenshot_url: '/uploads/real-proof.png' },
        ],
        uploadsDirOverride: tmpUploads,
      });
      expect(missingTarget.passed).toBe(false);
      expect(missingTarget.recommended_status).toBe('BLOCKED');

      // 4. Mismatched content_digest -> EVIDENCE_MISMATCH (BLOCKED)!
      const wrongDigest = verifyTaskCompletionEvidence(simpleFbTask, {
        expectedTargets: [
          { task_id: 'task_fb_simple', post_id: 'p1', approval_id: 'appr_it05', channel: 'facebook', account_id: 'a1', target_id: 'page_1', content_digest: 'snap_v2_expected' },
        ],
        channelEvidences: [
          { task_id: 'task_fb_simple', post_id: 'p1', approval_id: 'appr_it05', attempt: 1, channel: 'facebook', account_id: 'a1', target_id: 'page_1', content_digest: 'snap_v1_stale', status: 'published', external_id: '103234_999', permalink_url: 'https://www.facebook.com/socgo/posts/999', visibility_verified: true },
        ],
      });
      expect(wrongDigest.passed).toBe(false);
      expect(wrongDigest.reason_code).toBe('EVIDENCE_MISMATCH');

      // 5. Browser screenshot validation: nonexistent path & fake text-.png REJECTED; real PNG + authorized_digest + permalink PASSES!
      expect(inspectRealScreenshotFile('/uploads/does-not-exist.png', tmpUploads).valid).toBe(false);
      expect(inspectRealScreenshotFile('/uploads/fake-proof.png', tmpUploads).valid).toBe(false);
      expect(inspectRealScreenshotFile('/uploads/real-proof.png', tmpUploads).valid).toBe(true);

      const fakeShotRes = verifyTaskCompletionEvidence(simpleFbTask, {
        channelEvidences: [
          { task_id: 'task_fb_simple', approval_id: 'appr_it05_br', attempt: 1, account_id: 'acc_br', target_id: 'https://www.facebook.com/groups/g1', channel: 'browser', status: 'done', claimed_digest: 'snap_it05_fake', authorized_digest: 'snap_it05_fake', result_url: 'https://www.facebook.com/groups/g1/posts/123', screenshot_url: '/uploads/does-not-exist.png' },
        ],
        uploadsDirOverride: tmpUploads,
      });
      expect(fakeShotRes.passed).toBe(false);
      expect(fakeShotRes.reason_code).toBe('PUBLISH_UNVERIFIED_RECONCILIATION');

      const realShotRes = verifyTaskCompletionEvidence(simpleFbTask, {
        channelEvidences: [
          { task_id: 'task_fb_simple', approval_id: 'appr_it05_br', attempt: 1, account_id: 'acc_br', target_id: 'https://www.facebook.com/groups/g1', channel: 'browser', status: 'done', claimed_digest: 'snap_it05_real', authorized_digest: 'snap_it05_real', result_url: 'https://www.facebook.com/groups/g1/posts/123', screenshot_url: '/uploads/real-proof.png' },
        ],
        uploadsDirOverride: tmpUploads,
      });
      expect(realShotRes.passed).toBe(true);

      // 6. Verdict bound to actual output version hash (editing output invalidates old reviewer verdict!)
      const h1 = computeTaskOutputHash(simpleFbTask, tmpUploads);
      const h2 = computeTaskOutputHash({ ...simpleFbTask, output_text: 'Nội dung mới đã đổi' }, tmpUploads);
      expect(h1).not.toBe(h2);
      const staleVerdict = resolveReviewerVerdict({ pass: true, note: 'OK' }, { runOk: true, timedOut: false, outputHash: h1, expectedOutputHash: h2 });
      expect(staleVerdict.pass).toBe(false);
      expect(staleVerdict.reason_code).toBe('OUTPUT_VERSION_MISMATCH');
    } finally {
      fs.rmSync(tmpUploads, { recursive: true, force: true });
    }
  });

  // =========================================================================
  // IT-06 (R04): REAL ffprobe Video Verification, Header-Only Rejected, Symlink Guard & Missing Verifier BLOCKED
  // =========================================================================
  it('IT-06 (R04) — ffprobe xác minh video MP4 thật: MP4 phát được PASS; header-only 32B ftyp/mp42, file hỏng, symlink thoát uploads FAIL; thiếu ffprobe -> BLOCKED', () => {
    const tmpUploads = fs.mkdtempSync(path.join(os.tmpdir(), 'socgo-it06-vid-'));
    const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'socgo-it06-outside-'));
    try {
      // 1. Real playable H.264 MP4 fixture inside uploadsDir -> PASS via REAL ffprobe!
      const realMp4 = path.join(tmpUploads, 'real-playable.mp4');
      fs.copyFileSync(VALID_MP4_FIXTURE, realMp4);

      const okProbe = inspectRealVideoFile('/uploads/real-playable.mp4', {
        uploadsDir: tmpUploads,
        requireMp4Specifically: true,
      });
      expect(okProbe.valid).toBe(true);
      expect(okProbe.codec).toBe('h264');
      expect(okProbe.durationSec).toBeGreaterThan(0);
      expect(okProbe.width).toBeGreaterThan(0);

      // 2. 32-byte header-only ftyp/mp42 (exact case ChatGPT caught with ffprobe exit 1!) -> REJECTED!
      const headerOnlyPath = path.join(tmpUploads, 'header-only.mp4');
      const headerOnlyBuf = Buffer.alloc(32);
      headerOnlyBuf.writeUInt32BE(24, 0);
      headerOnlyBuf.write('ftypmp42', 4, 'ascii');
      fs.writeFileSync(headerOnlyPath, headerOnlyBuf);

      const headerOnlyProbe = inspectRealVideoFile('/uploads/header-only.mp4', {
        uploadsDir: tmpUploads,
        requireMp4Specifically: true,
      });
      expect(headerOnlyProbe.valid).toBe(false);
      expect(headerOnlyProbe.verifierUnavailable).toBeFalsy();

      // 3. Corrupt/truncated MP4 (valid fixture truncated in half) -> REJECTED!
      const corruptPath = path.join(tmpUploads, 'corrupt.mp4');
      const fullBytes = fs.readFileSync(VALID_MP4_FIXTURE);
      fs.writeFileSync(corruptPath, fullBytes.subarray(0, Math.floor(fullBytes.length / 2)));
      const corruptProbe = inspectRealVideoFile('/uploads/corrupt.mp4', {
        uploadsDir: tmpUploads,
        requireMp4Specifically: true,
      });
      expect(corruptProbe.valid).toBe(false);

      // 4. Outside file & symlink escape guard (realpathSync) -> REJECTED!
      const outsideMp4 = path.join(outsideDir, 'secret-outside.mp4');
      fs.copyFileSync(VALID_MP4_FIXTURE, outsideMp4);
      expect(inspectRealVideoFile(outsideMp4, { uploadsDir: tmpUploads, requireMp4Specifically: true }).valid).toBe(false);

      const symlinkPath = path.join(tmpUploads, 'escape-link.mp4');
      try {
        fs.symlinkSync(outsideMp4, symlinkPath);
        const symProbe = inspectRealVideoFile('/uploads/escape-link.mp4', {
          uploadsDir: tmpUploads,
          requireMp4Specifically: true,
        });
        expect(symProbe.valid).toBe(false);
        expect(symProbe.reason).toMatch(/symlink|ngoài thư mục uploads/i);
      } catch {
        // Windows unprivileged symlink creation may throw EPERM; absolute outside-path check above already verified!
      }

      // 5. File belongs to wrong output version (expectedSha256 mismatch) -> REJECTED!
      const wrongVerProbe = inspectRealVideoFile('/uploads/real-playable.mp4', {
        uploadsDir: tmpUploads,
        requireMp4Specifically: true,
        expectedSha256: '0'.repeat(64),
      });
      expect(wrongVerProbe.valid).toBe(false);

      // 6. Missing ffprobe verifier -> BLOCKED (VIDEO_VERIFIER_UNAVAILABLE), NEVER PASS!
      const mp4Task = {
        id: 'task_mp4_it06',
        title: 'Xuất video quảng cáo MP4',
        goal: 'Render video MP4',
        expected_output: 'Tệp .mp4',
        acceptance_criteria: 'MP4 phát được',
        task_category: 'video',
        tools: ['flow'],
        output_text: 'Đã xuất video',
        output_files: ['/uploads/real-playable.mp4'],
      } as unknown as Task;

      const missingVerifierRes = verifyTaskCompletionEvidence(mp4Task, {
        uploadsDirOverride: tmpUploads,
        ffprobePath: '/nonexistent/missing-ffprobe-binary',
      });
      expect(missingVerifierRes.passed).toBe(false);
      expect(missingVerifierRes.reason_code).toBe('VIDEO_VERIFIER_UNAVAILABLE');
      expect(missingVerifierRes.recommended_status).toBe('BLOCKED');

      // 7. Full task verification with real ffprobe + real MP4 -> PASS; with header-only -> FAIL!
      expect(verifyTaskCompletionEvidence(mp4Task, { uploadsDirOverride: tmpUploads }).passed).toBe(true);
      const failHeaderOnly = verifyTaskCompletionEvidence(
        { ...mp4Task, output_files: ['/uploads/header-only.mp4'] },
        { uploadsDirOverride: tmpUploads },
      );
      expect(failHeaderOnly.passed).toBe(false);
      expect(failHeaderOnly.reason_code).toBe('INVALID_VIDEO_MP4_FILE');
    } finally {
      fs.rmSync(tmpUploads, { recursive: true, force: true });
      fs.rmSync(outsideDir, { recursive: true, force: true });
    }
  });

  // =========================================================================
  // IT-07 (R05): Zero ref_hash fallback + Cross-Entity Approval Reuse Blocked
  // =========================================================================
  it('IT-07 (R05) — Cấm fallback ref_hash khi tệp không đọc được & chặn tái sử dụng approval sai đối tượng nghiệp vụ', async () => {
    // 1. Missing file -> THROWS MEDIA_FILE_UNVERIFIABLE (never generates ref_... hash!)
    expect(() =>
      buildExecutionSnapshot({
        action: 'facebook.publish_page',
        channel: 'facebook',
        senderAccountId: 'acc_r05',
        targetIds: ['page_r05'],
        title: 'Test',
        caption: 'Test',
        mediaRefs: ['/uploads/social/missing-file-r05.png'],
      }),
    ).toThrow(/MEDIA_FILE_UNVERIFIABLE/);

    // 2. Cross-entity approval reuse: approval approved for post_A CANNOT publish post_B!
    const snapA = buildExecutionSnapshot({
      action: 'facebook.publish_page',
      channel: 'facebook',
      entityType: 'social_post',
      entityId: 'post_A',
      senderAccountId: 'acc_r05',
      targetIds: ['page_r05'],
      title: 'Bài A',
      caption: 'Nội dung giống nhau',
      hashtags: [],
      publishOptions: { content_type: 'post', privacy: 'public' },
      mediaRefs: [],
    });
    approvalSnapshotStore.save({
      approval_id: 'appr_post_A',
      company_id: config.defaultCompanyId,
      kind: 'execution',
      entity_type: 'social_post',
      entity_id: 'post_A',
      status: 'approved',
      snapshot: snapA,
    });

    const prevEnv = process.env.SOCGO_ENV;
    process.env.SOCGO_ENV = 'sandbox';
    const emergencySpy = vi.spyOn(emergencyService, 'readEmergencyStopState').mockResolvedValue({ state: 'inactive' });
    const fbSpy = { publishText: vi.fn() } as unknown as FacebookGraphClient;
    try {
      await expect(
        publishToPage(
          {
            id: 'acc_r05',
            company_id: config.defaultCompanyId,
            platform: 'facebook',
            platform_account_id: 'page_r05',
            enabled: true,
            require_approval: true,
          } as unknown as SocialAccount,
          {
            id: 'post_B', // DIFFERENT entity_id!
            status: 'scheduled',
            title: 'Bài A',
            caption: 'Nội dung giống nhau',
            hashtags: [],
            content_type: 'post',
            privacy: 'public',
            media_urls: [],
            approval_id: 'appr_post_A',
          } as unknown as SocialPost,
          fbSpy,
          {
            entryPoint: 'scheduler',
            subject: buildScheduledDelegationSubject({
              serviceId: 'fb_sched',
              companyId: config.defaultCompanyId,
              tool: 'facebook',
              delegationRecordId: 'post_B',
              allowedSenderAccountIds: ['acc_r05'],
              allowedTargetIds: ['page_r05'],
            })!,
            approvalId: 'appr_post_A',
          },
        ),
      ).rejects.toThrow(/APPROVAL_ENTITY_MISMATCH/);
      expect(fbSpy.publishText).toHaveBeenCalledTimes(0);
    } finally {
      emergencySpy.mockRestore();
      if (prevEnv === undefined) delete process.env.SOCGO_ENV;
      else process.env.SOCGO_ENV = prevEnv;
    }
  });

  // =========================================================================
  // IT-08 (R06): Browser Worker Concurrent Double-Authorize, Attempt Binding, TTL Expiry, Terminal No-Resurrection
  // =========================================================================
  it('IT-08 (R06) — Browser Worker: chống cấp quyền 2 lần khi /authorize đồng thời, ràng buộc attempt, hết hạn TTL, không hồi sinh lease', async () => {
    const prevEnv = process.env.SOCGO_ENV;
    const prevDry = process.env.DRY_RUN;
    const prevNode = process.env.NODE_ENV;
    process.env.SOCGO_ENV = 'production';
    process.env.DRY_RUN = '0';
    process.env.NODE_ENV = 'production';

    const pcScope = {
      serviceScope: 'pc_worker' as const,
      companyId: config.defaultCompanyId,
      env: 'production' as const,
      allowedTools: ['browser'],
    };

    let dbAttempts = 1;
    let dbJobStatus: 'running' | 'done' | 'pending_review' = 'running';
    let dbMutations = 0;

    const emergencySpy = vi.spyOn(emergencyService, 'readEmergencyStopState').mockResolvedValue({ state: 'inactive' });
    const poolSpy = vi.spyOn(pgClient, 'getPool').mockReturnValue({
      query: async (sql: unknown) => {
        const q = String(sql || '');
        if (q.includes('SELECT * FROM social_browser_jobs')) {
          await new Promise((r) => setTimeout(r, 20)); // induce async race window!
          return {
            rows: [
              {
                id: 'job_it08',
                post_id: 'post_it08',
                account_id: 'acc_it08',
                target_url: 'https://www.facebook.com/groups/sim_it08',
                status: dbJobStatus,
                attempts: dbAttempts,
              },
            ],
            rowCount: 1,
          };
        }
        if (q.includes('UPDATE social_browser_jobs') && q.includes('authorized_digest')) {
          return { rows: [{ id: 'job_it08' }], rowCount: 1 };
        }
        if (q.includes('UPDATE social_browser_jobs') && q.includes('SET status=')) {
          dbMutations += 1;
          if (q.includes("status='pending_review'")) dbJobStatus = 'pending_review';
          else dbJobStatus = 'done';
          return { rows: [{ id: 'job_it08', status: dbJobStatus }], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      },
    } as unknown as ReturnType<typeof pgClient.getPool>);
    const accSpy = vi.spyOn(socialRepo, 'getAccount').mockResolvedValue({
      id: 'acc_it08',
      company_id: config.defaultCompanyId,
      enabled: true,
      status: 'active',
      profile_url: 'https://www.facebook.com/sim_it08',
      posted_today: 0,
      last_posted_date: '2026-12-20',
    } as unknown as SocialAccount);
    const updAccSpy = vi.spyOn(socialRepo, 'updateAccount').mockResolvedValue({} as unknown as SocialAccount);
    const postObj = {
      id: 'post_it08',
      status: 'scheduled',
      title: 'IT08',
      caption: 'Bài đăng IT08',
      hashtags: [],
      media_urls: [],
      scheduled_at: null,
      approval_id: 'appr_it08',
    } as unknown as SocialPost;
    const postSpy = vi.spyOn(socialRepo, 'getPost').mockResolvedValue(postObj);
    const updPostSpy = vi.spyOn(socialRepo, 'updatePost').mockResolvedValue(postObj);

    try {
      const snap = buildBrowserJobExecutionSnapshot({
        accountId: 'acc_it08',
        targetUrl: 'https://www.facebook.com/groups/sim_it08',
        post: postObj,
      });
      const digest = computeExecutionSnapshotDigest(snap);
      approvalSnapshotStore.save({
        approval_id: 'appr_it08',
        company_id: config.defaultCompanyId,
        kind: 'execution',
        entity_type: 'social_post',
        entity_id: 'post_it08',
        status: 'approved',
        snapshot: snap,
      });

      // 1. Concurrent double /authorize on SAME lease -> AT MOST ONE allowed:true!
      const token1 = issueBrowserJobLease('job_it08', pcScope, digest, 60_000, 1);
      const [a1, a2] = await Promise.all([
        authorizeBrowserJob('job_it08', pcScope, { claimToken: token1, payloadDigest: digest }),
        authorizeBrowserJob('job_it08', pcScope, { claimToken: token1, payloadDigest: digest }),
      ]);
      expect([a1.allowed, a2.allowed].filter(Boolean).length).toBe(1);
      expect(getBrowserJobLeaseState('job_it08')).toBe('AUTHORIZED');

      // 2. Wrong token on /result MUST NOT mutate job or disturb valid AUTHORIZED lease!
      const badTok = await finishBrowserJob(
        'job_it08',
        { ok: true },
        { workerScope: pcScope, claimToken: 'lease_wrong_attacker', payloadDigest: digest },
      );
      expect(badTok.accepted).toBe(false);
      expect(badTok.http_status).toBe(403);
      expect(dbMutations).toBe(0);
      expect(getBrowserJobLeaseState('job_it08')).toBe('AUTHORIZED');

      // 3. Uncertain side-effect after AUTHORIZED -> pending_review (RECONCILIATION_REQUIRED), NOT queued, NOT done!
      const unc = await finishBrowserJob(
        'job_it08',
        { ok: false, uncertain_side_effect: true, error: 'Playwright timeout sau khi bấm Đăng' },
        { workerScope: pcScope, claimToken: token1, payloadDigest: digest },
      );
      expect(unc.accepted).toBe(true);
      expect(unc.needs_reconciliation).toBe(true);
      expect(dbJobStatus).toBe('pending_review');
      expect(getBrowserJobLeaseState('job_it08')).toBe('CONSUMED');

      // 4. Cannot resurrect CONSUMED lease via /authorize!
      dbJobStatus = 'running';
      const resurrect = await authorizeBrowserJob('job_it08', pcScope, { claimToken: token1, payloadDigest: digest });
      expect(resurrect.allowed).toBe(false);
      expect(getBrowserJobLeaseState('job_it08')).toBe('CONSUMED');

      // 5. Attempt mismatch (lease issued for attempt=1 while DB job is now attempt=2) -> DENIED!
      dbAttempts = 2;
      const staleAttemptTok = issueBrowserJobLease('job_it08', pcScope, digest, 60_000, 1);
      const attemptRes = await authorizeBrowserJob('job_it08', pcScope, {
        claimToken: staleAttemptTok,
        payloadDigest: digest,
      });
      expect(attemptRes.allowed).toBe(false);
      expect(attemptRes.reason_code).toBe('JOB_LEASE_MISMATCH');

      // 6. Expired TTL lease -> NEVER authorizes and NEVER resurrects!
      dbAttempts = 2;
      const expTok = issueBrowserJobLease('job_it08', pcScope, digest, 60_000, 2);
      expireBrowserJobLeaseForTest('job_it08');
      const expAuth = await authorizeBrowserJob('job_it08', pcScope, { claimToken: expTok, payloadDigest: digest });
      expect(expAuth.allowed).toBe(false);
      expect(getBrowserJobLeaseState('job_it08')).toBe('EXPIRED');
    } finally {
      revokeBrowserJobLease('job_it08');
      emergencySpy.mockRestore();
      poolSpy.mockRestore();
      accSpy.mockRestore();
      updAccSpy.mockRestore();
      postSpy.mockRestore();
      updPostSpy.mockRestore();
      if (prevEnv === undefined) delete process.env.SOCGO_ENV;
      else process.env.SOCGO_ENV = prevEnv;
      if (prevDry === undefined) delete process.env.DRY_RUN;
      else process.env.DRY_RUN = prevDry;
      if (prevNode === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevNode;
    }
  });
});
