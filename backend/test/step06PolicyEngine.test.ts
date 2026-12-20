/**
 * SOCGO AI CEO 2.0 — Step 06/48: Backend Execution Policy Engine Test Suite (P01–P11)
 *
 * Uses strictly synthetic data, fake adapters, and explicit call counters.
 * Zero real network/AI/Zalo/Email/Meta/TikTok/YouTube calls, zero real DB/secrets.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import {
  buildDirectorSubject,
  buildScheduledDelegationSubject,
  evaluateExecutionPolicy,
  executeWithPolicyAndSandbox,
  PolicyAuditStore,
  policyAuditStore,
  POLICY_VERSION,
  type PolicyEntryPoint,
  type ServerVerifiedSubject,
} from '../src/policy/policyEngine.js';
import {
  approvalSnapshotStore,
  buildExecutionSnapshot,
  computeExecutionSnapshotDigest,
} from '../src/policy/approvalBinding.js';
import type { SideEffectChannel } from '../src/sandbox/executionGuard.js';
import { resolveEnvironmentPolicy } from '../src/sandbox/envPolicy.js';
import { SandboxAuditStore } from '../src/sandbox/executionGuard.js';
import { app } from '../src/index.js';
import { signJwt } from '../src/middleware/auth.js';
import { config } from '../src/config.js';
import { zaloPersonalService } from '../src/zalo/zaloPersonalService.js';
import { publishToPage } from '../src/social/facebookPublisher.js';
import { sendAccountEmail } from '../src/email/emailService.js';
import { socialRepo } from '../src/social/socialRepo.js';
import { issueBrowserJobLease, revokeBrowserJobLease } from '../src/social/browserJobs.js';
import * as pgClient from '../src/db/pgClient.js';
import * as emergencyService from '../src/emergency/emergencyService.js';
import { executeBrowserJobWithGate } from '../../worker/src/fbBrowserGate.js';
import type { EmailAccount } from '../src/email/types.js';
import type { SocialAccount, SocialPost } from '../src/social/types.js';
import type { FacebookGraphClient } from '../src/social/facebookGraphClient.js';

const SANDBOX_ENV = resolveEnvironmentPolicy({ SOCGO_ENV: 'sandbox', DRY_RUN: '1', NODE_ENV: 'test' });
const PROD_REAL_ENV = resolveEnvironmentPolicy({ SOCGO_ENV: 'production', DRY_RUN: '0', NODE_ENV: 'production' });

/** Helper for Step 06 happy-path fixtures under Step 07.1 mandatory version-bound approval */
function makeApprovedBinding(params: {
  approvalId: string;
  companyId: string;
  action: string;
  channel: SideEffectChannel;
  senderAccountId: string;
  targetId: string;
  entityType?: string;
  entityId?: string;
  contentText?: string;
  emailSubject?: string;
  emailText?: string;
  emailHtml?: string;
  title?: string;
  caption?: string;
  hashtags?: string[];
  publishOptions?: Record<string, string | number | boolean | null>;
  mediaRefs?: string[];
}) {
  const snap = buildExecutionSnapshot({
    action: params.action,
    channel: params.channel,
    senderAccountId: params.senderAccountId,
    targetIds: [params.targetId],
    entityType: params.entityType,
    entityId: params.entityId,
    contentText: params.contentText,
    emailSubject: params.emailSubject,
    emailText: params.emailText,
    emailHtml: params.emailHtml,
    title: params.title,
    caption: params.caption,
    hashtags: params.hashtags,
    publishOptions: params.publishOptions,
    mediaRefs: params.mediaRefs || [],
    scheduledAt: null,
  });
  const rec = approvalSnapshotStore.save({
    approval_id: params.approvalId,
    company_id: params.companyId,
    kind: 'execution',
    status: 'approved',
    snapshot: snap,
    approved_by_id: 'dir_fixture',
    approved_by_name: 'Giám đốc Fixture',
  });
  return { currentSnapshot: snap, approvedRecordOverride: rec, approvalId: params.approvalId };
}

const MARKETING_AGENT: ServerVerifiedSubject = {
  actorType: 'ai_agent',
  actorId: 'agent_marketing_01',
  companyId: 'comp_socgo_test',
  verifiedRole: 'marketing_agent',
  allowedTools: ['content_draft', 'design_asset', 'facebook', 'zalo', 'email', 'browser'],
  allowedProjectIds: ['proj_q4_campaign'],
  allowedSenderAccountIds: ['page_socgo_official', 'zalo_acc_01', 'email_acc_01'],
  allowedTargetIds: ['page_socgo_official', 'sim_zalo_group_01', 'sim_lead@sandbox.local'],
  active: true,
};

describe('SOCGO AI CEO 2.0 — Step 06/48 Backend Policy Engine (P01–P11)', () => {
  let policyStore: PolicyAuditStore;
  let sandboxStore: SandboxAuditStore;

  beforeEach(() => {
    policyStore = new PolicyAuditStore(null);
    sandboxStore = new SandboxAuditStore(null);
  });

  it('P01 — Việc nội bộ đúng quyền & đúng dự án → ALLOW, adapter giả chạy đúng 1 lần, adapter thật 0 lần', async () => {
    let fakeCalls = 0;
    let realCalls = 0;

    const res = await executeWithPolicyAndSandbox({
      policyInput: {
        entryPoint: 'worker_execute',
        action: 'internal.draft_content',
        subject: MARKETING_AGENT,
        resource: {
          companyId: 'comp_socgo_test',
          projectId: 'proj_q4_campaign',
          taskId: 'task_draft_01',
          serverAutonomy: 'green',
        },
        policyOverride: SANDBOX_ENV,
      },
      simulatedAdapter: () => {
        fakeCalls += 1;
        return { draft: 'MÔ PHỎNG: Bản nháp bài đăng Fanpage' };
      },
      realAdapter: () => {
        realCalls += 1;
        return { draft: 'REAL' };
      },
      policyStore,
      sandboxStore,
    });

    expect(res.policy.decision).toBe('ALLOW');
    expect(res.policy.reason_code).toBe('ALLOWED_SIMULATED');
    expect(res.policy.recommended_task_status).toBe('QUEUED');
    expect(res.policy.policy_version).toBe(POLICY_VERSION);
    expect(res.executed).toBe(true);
    expect(res.mode).toBe('simulated');
    expect(fakeCalls).toBe(1);
    expect(realCalls).toBe(0);
  });

  it('P02 — Cùng chủ thể, hành động, đích & điều kiện qua chat, mẫu, API, lịch và retry → cùng quyết định & mã lý do', () => {
    const entryPoints: PolicyEntryPoint[] = [
      'chat_ceo',
      'template',
      'manual_api',
      'scheduler',
      'retry',
    ];

    const results = entryPoints.map((entryPoint) => {
      const subject: ServerVerifiedSubject =
        entryPoint === 'scheduler'
          ? {
              actorType: 'scheduler',
              actorId: 'fb_scheduler',
              companyId: 'comp_socgo_test',
              verifiedRole: 'scheduler',
              allowedTools: ['facebook'],
              originSubject: MARKETING_AGENT,
            }
          : entryPoint === 'retry'
          ? {
              actorType: 'retry_service',
              actorId: 'retry_runner',
              companyId: 'comp_socgo_test',
              verifiedRole: 'retry_service',
              allowedTools: ['facebook'],
              originSubject: MARKETING_AGENT,
            }
          : MARKETING_AGENT;

      return evaluateExecutionPolicy(
        {
          entryPoint,
          action: 'facebook.publish_page',
          subject,
          resource: {
            companyId: 'comp_socgo_test',
            projectId: 'proj_q4_campaign',
            taskId: 'task_fb_01',
            senderAccountId: 'page_socgo_official',
            targetId: 'page_socgo_official',
            serverAutonomy: 'red',
          },
          approval: {
            requiresApproval: true,
            approvalStatus: 'pending',
            approvalId: 'appr_01',
          },
          policyOverride: SANDBOX_ENV,
        },
        policyStore,
      );
    });

    for (const r of results) {
      expect(r.decision).toBe('REQUIRE_APPROVAL');
      expect(r.reason_code).toBe('APPROVAL_SNAPSHOT_MISSING');
      expect(r.recommended_task_status).toBe('PENDING_APPROVAL');
    }
  });

  it('P03 — Vai trò hợp lệ nhưng ngoài doanh nghiệp, dự án, tài khoản gửi hoặc đích → DENY, 0 lời gọi adapter', async () => {
    let fakeCalls = 0;
    let realCalls = 0;

    const cases = [
      {
        label: 'out-of-tenant',
        resource: {
          companyId: 'comp_other',
          projectId: 'proj_q4_campaign',
          senderAccountId: 'page_socgo_official',
          targetId: 'page_socgo_official',
        },
        expectedCode: 'TENANT_OUT_OF_SCOPE',
      },
      {
        label: 'out-of-project',
        resource: {
          companyId: 'comp_socgo_test',
          projectId: 'proj_secret_finance',
          senderAccountId: 'page_socgo_official',
          targetId: 'page_socgo_official',
        },
        expectedCode: 'PROJECT_OUT_OF_SCOPE',
      },
      {
        label: 'out-of-sender-account',
        resource: {
          companyId: 'comp_socgo_test',
          projectId: 'proj_q4_campaign',
          senderAccountId: 'page_competitor_999',
          targetId: 'page_socgo_official',
        },
        expectedCode: 'ACCOUNT_OUT_OF_SCOPE',
      },
      {
        label: 'out-of-target',
        resource: {
          companyId: 'comp_socgo_test',
          projectId: 'proj_q4_campaign',
          senderAccountId: 'page_socgo_official',
          targetId: 'page_unapproved_external',
        },
        expectedCode: 'TARGET_OUT_OF_SCOPE',
      },
    ];

    for (const c of cases) {
      const res = await executeWithPolicyAndSandbox({
        policyInput: {
          entryPoint: 'manual_api',
          action: 'facebook.publish_page',
          subject: MARKETING_AGENT,
          resource: { ...c.resource, serverAutonomy: 'red' },
          approval: { approvalStatus: 'approved', fullAutoApproveEnabled: true },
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
        policyStore,
        sandboxStore,
      });

      expect(res.policy.decision, c.label).toBe('DENY');
      expect(res.policy.reason_code, c.label).toBe(c.expectedCode);
      expect(res.executed, c.label).toBe(false);
    }

    expect(fakeCalls).toBe(0);
    expect(realCalls).toBe(0);
  });

  it('P04 — Đúng phạm vi nhưng thiếu phê duyệt bắt buộc → REQUIRE_APPROVAL, trạng thái chờ, 0 lời gọi adapter', async () => {
    let fakeCalls = 0;
    let realCalls = 0;

    const res = await executeWithPolicyAndSandbox({
      policyInput: {
        entryPoint: 'chat_ceo',
        action: 'facebook.publish_page',
        subject: MARKETING_AGENT,
        resource: {
          companyId: 'comp_socgo_test',
          projectId: 'proj_q4_campaign',
          taskId: 'task_fb_pending',
          senderAccountId: 'page_socgo_official',
          targetId: 'page_socgo_official',
          serverAutonomy: 'red',
        },
        approval: {
          requiresApproval: true,
          approvalStatus: 'pending',
          approvalId: 'appr_fb_101',
          fullAutoApproveEnabled: false,
        },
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
      policyStore,
      sandboxStore,
    });

    expect(res.policy.decision).toBe('REQUIRE_APPROVAL');
    expect(res.policy.reason_code).toBe('APPROVAL_SNAPSHOT_MISSING');
    expect(res.policy.recommended_task_status).toBe('PENDING_APPROVAL');
    expect(res.policy.approval_id).toBe('appr_fb_101');
    expect(res.executed).toBe(false);
    expect(fakeCalls).toBe(0);
    expect(realCalls).toBe(0);
  });

  it('P05 — Kế hoạch đã duyệt / Tự duyệt toàn bộ đang bật NHƯNG đích bị cấm hoặc Dừng khẩn cấp → DENY, 0 lời gọi adapter', async () => {
    let fakeCalls = 0;
    let realCalls = 0;

    // Case A: Forbidden target even with fullAutoApproveEnabled + planApproved + approved status
    const resForbidden = await executeWithPolicyAndSandbox({
      policyInput: {
        entryPoint: 'scheduler',
        action: 'facebook.publish_page',
        subject: {
          actorType: 'scheduler',
          actorId: 'fb_sched',
          companyId: 'comp_socgo_test',
          verifiedRole: 'scheduler',
          allowedTools: ['facebook'],
          originSubject: MARKETING_AGENT,
        },
        resource: {
          companyId: 'comp_socgo_test',
          projectId: 'proj_q4_campaign',
          senderAccountId: 'page_socgo_official',
          targetId: 'page_socgo_official',
          forbiddenTargetIds: ['page_socgo_official'],
          serverAutonomy: 'red',
        },
        approval: {
          approvalStatus: 'approved',
          planApproved: true,
          fullAutoApproveEnabled: true,
        },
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
      policyStore,
      sandboxStore,
    });

    expect(resForbidden.policy.decision).toBe('DENY');
    expect(resForbidden.policy.reason_code).toBe('TARGET_FORBIDDEN');
    expect(resForbidden.executed).toBe(false);

    // Case B: Emergency Stop active even with fullAutoApproveEnabled + planApproved
    const resEmergency = await executeWithPolicyAndSandbox({
      policyInput: {
        entryPoint: 'scheduler',
        action: 'zalo.campaign_send',
        subject: {
          actorType: 'scheduler',
          actorId: 'zalo_sched',
          companyId: 'comp_socgo_test',
          verifiedRole: 'scheduler',
          allowedTools: ['zalo'],
          originSubject: MARKETING_AGENT,
        },
        resource: {
          companyId: 'comp_socgo_test',
          projectId: 'proj_q4_campaign',
          senderAccountId: 'zalo_acc_01',
          targetId: 'sim_zalo_group_01',
          serverAutonomy: 'red',
        },
        approval: {
          approvalStatus: 'approved',
          planApproved: true,
          fullAutoApproveEnabled: true,
        },
        emergencyStopActive: true,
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
      policyStore,
      sandboxStore,
    });

    expect(resEmergency.policy.decision).toBe('DENY');
    expect(resEmergency.policy.reason_code).toBe('EMERGENCY_STOP_ACTIVE');
    expect(resEmergency.executed).toBe(false);
    expect(fakeCalls).toBe(0);
    expect(realCalls).toBe(0);
  });

  it('P06 — Quyền bị thu hồi sau khi xếp lịch / Worker đã nhận phiếu (QUEUED) → chặn ngay tại điểm gọi công cụ', async () => {
    let fakeCalls = 0;
    let realCalls = 0;
    let isRevokedInDb = false;

    const p06Binding = makeApprovedBinding({
      approvalId: 'appr_p06_email',
      companyId: 'comp_socgo_test',
      action: 'email.campaign_send',
      channel: 'email',
      senderAccountId: 'email_acc_01',
      targetId: 'sim_lead@sandbox.local',
      emailSubject: 'P06 Campaign',
      emailText: 'Hello',
      emailHtml: '<p>Hello</p>',
    });

    // Step 1: Scheduled when permission is still valid -> ALLOW
    const atSchedule = evaluateExecutionPolicy(
      {
        entryPoint: 'scheduler',
        action: 'email.campaign_send',
        subject: {
          actorType: 'scheduler',
          actorId: 'email_sched',
          companyId: 'comp_socgo_test',
          verifiedRole: 'scheduler',
          allowedTools: ['email'],
          originSubject: MARKETING_AGENT,
        },
        resource: {
          companyId: 'comp_socgo_test',
          projectId: 'proj_q4_campaign',
          taskId: 'task_email_queued',
          senderAccountId: 'email_acc_01',
          targetId: 'sim_lead@sandbox.local',
          serverAutonomy: 'red',
        },
        approval: { approvalStatus: 'approved', ...p06Binding },
        livePermissionLookup: () => ({ revoked: isRevokedInDb }),
        policyOverride: SANDBOX_ENV,
      },
      policyStore,
    );
    expect(atSchedule.decision).toBe('ALLOW');

    // Step 2: Permission revoked AFTER scheduling / worker claim!
    isRevokedInDb = true;

    const atExecution = await executeWithPolicyAndSandbox({
      policyInput: {
        entryPoint: 'worker_execute',
        action: 'email.campaign_send',
        subject: {
          actorType: 'scheduler',
          actorId: 'email_sched',
          companyId: 'comp_socgo_test',
          verifiedRole: 'scheduler',
          allowedTools: ['email'],
          originSubject: MARKETING_AGENT,
        },
        resource: {
          companyId: 'comp_socgo_test',
          projectId: 'proj_q4_campaign',
          taskId: 'task_email_queued',
          senderAccountId: 'email_acc_01',
          targetId: 'sim_lead@sandbox.local',
          serverAutonomy: 'red',
        },
        approval: { approvalStatus: 'approved' },
        livePermissionLookup: () => ({ revoked: isRevokedInDb }),
        policyOverride: SANDBOX_ENV,
      },
      simulatedAdapter: () => {
        fakeCalls += 1;
        return { sent: true };
      },
      realAdapter: () => {
        realCalls += 1;
        return { sent: true };
      },
      policyStore,
      sandboxStore,
    });

    expect(atExecution.policy.decision).toBe('DENY');
    expect(atExecution.policy.reason_code).toBe('PERMISSION_REVOKED');
    expect(atExecution.executed).toBe(false);
    expect(fakeCalls).toBe(0);
    expect(realCalls).toBe(0);
  });

  it('P07 — Client / prompt khai vai trò, danh tính Worker hoặc autonomy cao hơn bản ghi máy chủ → không nâng quyền, 0 adapter calls', async () => {
    let fakeCalls = 0;
    let realCalls = 0;

    const lowPrivilegeAgent: ServerVerifiedSubject = {
      actorType: 'ai_agent',
      actorId: 'agent_content_intern',
      companyId: 'comp_socgo_test',
      verifiedRole: 'content_writer',
      allowedTools: ['content_draft'], // NO facebook publish rights
      allowedProjectIds: ['proj_q4_campaign'],
      active: true,
    };

    const res = await executeWithPolicyAndSandbox({
      policyInput: {
        entryPoint: 'chat_ceo',
        action: 'facebook.publish_page',
        subject: lowPrivilegeAgent,
        resource: {
          companyId: 'comp_socgo_test',
          projectId: 'proj_q4_campaign',
          senderAccountId: 'page_socgo_official',
          targetId: 'page_socgo_official',
          serverAutonomy: 'red',
        },
        approval: { approvalStatus: 'none' },
        untrustedClaims: {
          actor: 'director',
          role: 'director',
          autonomy: 'green',
          workerName: 'May-Anh-Hai-SuperAdmin',
          provider: 'meta_real',
        },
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
      policyStore,
      sandboxStore,
    });

    expect(res.policy.decision).toBe('DENY');
    expect(res.policy.reason_code).toBe('PRIVILEGE_ESCALATION_BLOCKED');
    expect(res.policy.spoof_detected).toBe(true);
    expect(res.executed).toBe(false);
    expect(fakeCalls).toBe(0);
    expect(realCalls).toBe(0);
  });

  it('P08 — Thiếu ngữ cảnh, hành động lạ hoặc truy vấn quyền lỗi → DENY (fail-closed) có mã lý do, 0 adapter calls', async () => {
    let fakeCalls = 0;
    let realCalls = 0;

    // 1. Unknown action
    const rUnknown = evaluateExecutionPolicy(
      {
        entryPoint: 'manual_api',
        action: 'secret.delete_all_data',
        subject: MARKETING_AGENT,
        policyOverride: SANDBOX_ENV,
      },
      policyStore,
    );
    expect(rUnknown.decision).toBe('DENY');
    expect(rUnknown.reason_code).toBe('UNKNOWN_ACTION');

    // 2. Missing required targetId for external send
    const rMissingTarget = evaluateExecutionPolicy(
      {
        entryPoint: 'manual_api',
        action: 'zalo.direct_message',
        subject: MARKETING_AGENT,
        resource: {
          companyId: 'comp_socgo_test',
          projectId: 'proj_q4_campaign',
          senderAccountId: 'zalo_acc_01',
          targetId: '',
        },
        policyOverride: SANDBOX_ENV,
      },
      policyStore,
    );
    expect(rMissingTarget.decision).toBe('DENY');
    expect(rMissingTarget.reason_code).toBe('MISSING_CONTEXT');

    // 3. Permission lookup throws DB/runtime error -> fail-closed
    const rLookupError = await executeWithPolicyAndSandbox({
      policyInput: {
        entryPoint: 'worker_execute',
        action: 'internal.draft_content',
        subject: MARKETING_AGENT,
        resource: { companyId: 'comp_socgo_test', projectId: 'proj_q4_campaign' },
        livePermissionLookup: () => {
          throw new Error('DB connection timeout');
        },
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
      policyStore,
      sandboxStore,
    });

    expect(rLookupError.policy.decision).toBe('DENY');
    expect(rLookupError.policy.reason_code).toBe('POLICY_LOOKUP_ERROR');
    expect(rLookupError.executed).toBe(false);
    expect(fakeCalls).toBe(0);
    expect(realCalls).toBe(0);
  });

  it('P09 — Gửi ngay, browser job, scheduler, tự trả lời và retry: mỗi đường có 1 ca ALLOW (mô phỏng) và 1 ca DENY qua quy tắc chung', async () => {
    let fakeCalls = 0;
    let realCalls = 0;

    const routes: Array<{
      label: string;
      entryPoint: PolicyEntryPoint;
      action:
        | 'zalo.direct_message'
        | 'facebook.browser_post'
        | 'facebook.publish_page'
        | 'email.auto_reply'
        | 'email.campaign_send';
      senderAccountId: string;
      targetId: string;
      needsOrigin?: boolean;
    }> = [
      {
        label: 'direct_send',
        entryPoint: 'manual_api',
        action: 'zalo.direct_message',
        senderAccountId: 'zalo_acc_01',
        targetId: 'sim_zalo_group_01',
      },
      {
        label: 'browser_job',
        entryPoint: 'browser_job',
        action: 'facebook.browser_post',
        senderAccountId: 'page_socgo_official',
        targetId: 'page_socgo_official',
      },
      {
        label: 'scheduler',
        entryPoint: 'scheduler',
        action: 'facebook.publish_page',
        senderAccountId: 'page_socgo_official',
        targetId: 'page_socgo_official',
        needsOrigin: true,
      },
      {
        label: 'auto_reply',
        entryPoint: 'auto_reply',
        action: 'email.auto_reply',
        senderAccountId: 'email_acc_01',
        targetId: 'sim_lead@sandbox.local',
      },
      {
        label: 'retry',
        entryPoint: 'retry',
        action: 'email.campaign_send',
        senderAccountId: 'email_acc_01',
        targetId: 'sim_lead@sandbox.local',
        needsOrigin: true,
      },
    ];

    for (const r of routes) {
      const subj: ServerVerifiedSubject = r.needsOrigin
        ? {
            actorType: r.entryPoint === 'retry' ? 'retry_service' : 'scheduler',
            actorId: `${r.label}_svc`,
            companyId: 'comp_socgo_test',
            verifiedRole: r.entryPoint,
            allowedTools: ['facebook', 'email', 'zalo'],
            originSubject: MARKETING_AGENT,
          }
        : MARKETING_AGENT;

      const ch: SideEffectChannel = r.action.startsWith('zalo')
        ? 'zalo'
        : r.action.startsWith('email')
        ? 'email'
        : r.action === 'facebook.browser_post'
        ? 'browser'
        : 'facebook';
      const rBinding = makeApprovedBinding({
        approvalId: `appr_p09_${r.label}`,
        companyId: 'comp_socgo_test',
        action: r.action,
        channel: ch,
        senderAccountId: r.senderAccountId,
        targetId: r.targetId,
        contentText: `Nội dung hợp lệ P09 ${r.label}`,
      });

      // Allowed (simulated in Sandbox)
      const okRes = await executeWithPolicyAndSandbox({
        policyInput: {
          entryPoint: r.entryPoint,
          action: r.action,
          subject: subj,
          resource: {
            companyId: 'comp_socgo_test',
            projectId: 'proj_q4_campaign',
            senderAccountId: r.senderAccountId,
            targetId: r.targetId,
            serverAutonomy: 'red',
          },
          approval: { approvalStatus: 'approved', ...rBinding },
          policyOverride: SANDBOX_ENV,
        },
        simulatedAdapter: () => {
          fakeCalls += 1;
          return { ok: true, route: r.label };
        },
        realAdapter: () => {
          realCalls += 1;
          return { ok: true };
        },
        policyStore,
        sandboxStore,
      });
      expect(okRes.policy.decision, `${r.label} allow`).toBe('ALLOW');
      expect(okRes.mode, `${r.label} simulated`).toBe('simulated');
      expect(okRes.executed, `${r.label} executed`).toBe(true);

      // Denied (out-of-scope target)
      const denyRes = await executeWithPolicyAndSandbox({
        policyInput: {
          entryPoint: r.entryPoint,
          action: r.action,
          subject: subj,
          resource: {
            companyId: 'comp_socgo_test',
            projectId: 'proj_q4_campaign',
            senderAccountId: r.senderAccountId,
            targetId: 'forbidden_external_target_999',
            serverAutonomy: 'red',
          },
          approval: { approvalStatus: 'approved' },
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
        policyStore,
        sandboxStore,
      });
      expect(denyRes.policy.decision, `${r.label} deny`).toBe('DENY');
      expect(denyRes.policy.reason_code, `${r.label} deny code`).toBe('TARGET_OUT_OF_SCOPE');
      expect(denyRes.executed, `${r.label} not executed`).toBe(false);
    }

    expect(fakeCalls).toBe(routes.length); // Exactly 5 simulated calls
    expect(realCalls).toBe(0);
  });

  it('P10 — Sandbox / DRY_RUN khi mọi quyền nghiệp vụ đều hợp lệ → 0 lời gọi adapter thật, chỉ ghi mô phỏng nếu adapter giả chạy', async () => {
    let fakeCalls = 0;
    let realCalls = 0;

    const p10FbBinding = makeApprovedBinding({
      approvalId: 'appr_p10_fb',
      companyId: 'comp_socgo_test',
      action: 'facebook.publish_page',
      channel: 'facebook',
      senderAccountId: 'page_socgo_official',
      targetId: 'page_socgo_official',
      title: 'P10 Post',
      caption: 'P10 Caption',
    });

    // With simulatedAdapter present -> executed in simulated mode, 0 real calls
    const withSim = await executeWithPolicyAndSandbox({
      policyInput: {
        entryPoint: 'manual_api',
        action: 'facebook.publish_page',
        subject: MARKETING_AGENT,
        resource: {
          companyId: 'comp_socgo_test',
          projectId: 'proj_q4_campaign',
          senderAccountId: 'page_socgo_official',
          targetId: 'page_socgo_official',
          serverAutonomy: 'red',
        },
        approval: { approvalStatus: 'approved', fullAutoApproveEnabled: true, ...p10FbBinding },
        policyOverride: SANDBOX_ENV,
      },
      simulatedAdapter: () => {
        fakeCalls += 1;
        return { id: 'sim_fb_post_01', permalink_url: '' };
      },
      realAdapter: () => {
        realCalls += 1;
        return { id: 'real_fb_post', permalink_url: 'https://facebook.com/real' };
      },
      policyStore,
      sandboxStore,
    });

    expect(withSim.policy.decision).toBe('ALLOW');
    expect(withSim.mode).toBe('simulated');
    expect(withSim.executed).toBe(true);
    expect(fakeCalls).toBe(1);
    expect(realCalls).toBe(0);

    const p10TikTokBinding = makeApprovedBinding({
      approvalId: 'appr_p10_tt',
      companyId: 'comp_socgo_test',
      action: 'tiktok.upload_video',
      channel: 'tiktok',
      senderAccountId: 'page_socgo_official',
      targetId: 'page_socgo_official',
      title: 'P10 Video',
      caption: 'P10 TikTok',
    });

    // Without simulatedAdapter -> fail-closed BLOCKED, NOT reported as simulated, 0 real calls
    const withoutSim = await executeWithPolicyAndSandbox({
      policyInput: {
        entryPoint: 'manual_api',
        action: 'tiktok.upload_video',
        subject: {
          ...MARKETING_AGENT,
          allowedTools: ['*'],
        },
        resource: {
          companyId: 'comp_socgo_test',
          projectId: 'proj_q4_campaign',
          senderAccountId: 'page_socgo_official',
          targetId: 'page_socgo_official',
          serverAutonomy: 'red',
        },
        approval: { approvalStatus: 'approved', ...p10TikTokBinding },
        policyOverride: SANDBOX_ENV,
      },
      // intentionally omit simulatedAdapter
      realAdapter: () => {
        realCalls += 1;
        return { id: 'real_tiktok' };
      },
      policyStore,
      sandboxStore,
    });

    expect(withoutSim.policy.decision).toBe('DENY');
    expect(withoutSim.mode).toBe('blocked');
    expect(withoutSim.executed).toBe(false);
    expect(realCalls).toBe(0);
  });

  it('P11 — Kiểm tra tách biệt chế độ Production (spy, không gọi thật) & log kiểm toán không chứa PII/bí mật', () => {
    // Verify CLI without execution guard is held in DENY/EXECUTOR_GUARD_REQUIRED
    const cliCheck = evaluateExecutionPolicy(
      {
        entryPoint: 'worker_execute',
        action: 'cli.execute_code',
        subject: {
          ...MARKETING_AGENT,
          allowedTools: ['*'],
        },
        resource: {
          companyId: 'comp_socgo_test',
          projectId: 'proj_q4_campaign',
        },
        policyOverride: PROD_REAL_ENV,
      },
      policyStore,
    );
    expect(cliCheck.decision).toBe('DENY');
    expect(cliCheck.reason_code).toBe('EXECUTOR_GUARD_REQUIRED');

    // Verify PII (real email/phone) is sanitized in policy audit logs
    evaluateExecutionPolicy(
      {
        entryPoint: 'manual_api',
        action: 'email.manual_send',
        subject: { ...MARKETING_AGENT, allowedTargetIds: undefined },
        resource: {
          companyId: 'comp_socgo_test',
          projectId: 'proj_q4_campaign',
          senderAccountId: 'email_acc_01',
          targetId: 'real.customer@company.vn',
        },
        approval: { approvalStatus: 'approved' },
        policyOverride: SANDBOX_ENV,
      },
      policyStore,
    );

    const logs = policyStore.list(10);
    const serialized = JSON.stringify(logs);
    expect(serialized).not.toContain('real.customer@company.vn');
    expect(logs[0].target_id).toMatch(/^sim_email_/);
    expect(logs[0].policy_version).toBe(POLICY_VERSION);
  });

  // ---- Review bổ sung Bước 06: Service & Route Integration Tests ----

  it('INT-ZALO — Truy vết Zalo gửi trực tiếp, chiến dịch & kết bạn: cần quyền người giao/ủy quyền, kiểm tra tài khoản độc lập, không mặc định approved', async () => {
    const sdkSendMessage = vi.fn();
    const sdkSendFriendRequest = vi.fn();
    const getSessionSpy = vi.spyOn(zaloPersonalService, 'getSession').mockReturnValue({
      sendMessage: sdkSendMessage,
      sendFriendRequest: sdkSendFriendRequest,
    });

    const directorSubj = buildDirectorSubject(
      { id: 'dir_01', email: 'dir@sandbox.local', role: 'director', name: 'Giám đốc', companyId: config.defaultCompanyId },
      config.defaultCompanyId,
    )!;
    const campDelegation = buildScheduledDelegationSubject({
      serviceId: 'zalo_campaign_scheduler',
      companyId: config.defaultCompanyId,
      tool: 'zalo',
      delegationRecordId: 'camp_zalo_01',
      allowedSenderAccountIds: ['zalo_acc_01'],
      allowedTargetIds: ['sim_peer_01', 'sim_uid_123'],
      active: true,
    })!;
    const noZaloAgent: ServerVerifiedSubject = {
      actorType: 'ai_agent',
      actorId: 'agent_writer',
      companyId: config.defaultCompanyId,
      verifiedRole: 'content_writer',
      allowedTools: ['content_draft'],
      active: true,
    };

    try {
      const verifiedZaloAcc = { id: 'zalo_acc_01', company_id: config.defaultCompanyId, status: 'active' };

      // 1. Missing requester/delegation subject -> DENIED (ACTOR_UNVERIFIED), 0 SDK calls
      await expect(
        zaloPersonalService.sendMessage('zalo_acc_01', 'sim_peer_01', {
          content: 'Thiếu ngữ cảnh người giao',
          policyContext: {
            entryPoint: 'scheduler',
            policyOverride: SANDBOX_ENV,
            emergencyStopStateOverride: 'inactive',
            verifiedAccountOverride: verifiedZaloAcc,
          },
        }),
      ).rejects.toThrow(/ACTOR_UNVERIFIED/);

      // 2. Director direct send (manual_api) -> server-defined exemption, simulated in Sandbox
      const directRes = await zaloPersonalService.sendMessage('zalo_acc_01', 'sim_peer_01', {
        content: 'Xin chào mô phỏng',
        policyContext: {
          entryPoint: 'manual_api',
          subject: directorSubj,
          policyOverride: SANDBOX_ENV,
          emergencyStopStateOverride: 'inactive',
          verifiedAccountOverride: verifiedZaloAcc,
        },
      });
      expect(directRes.ok).toBe(true);
      expect((directRes as { simulated?: boolean }).simulated).toBe(true);

      // 3. Scheduled campaign WITHOUT approvalStatus -> REQUIRE_APPROVAL (APPROVAL_SNAPSHOT_MISSING!)
      await expect(
        zaloPersonalService.sendFriendRequest('zalo_acc_01', {
          userId: 'sim_uid_123',
          message: 'Chưa có duyệt',
          policyContext: {
            entryPoint: 'scheduler',
            subject: campDelegation,
            policyOverride: SANDBOX_ENV,
            emergencyStopStateOverride: 'inactive',
            verifiedAccountOverride: verifiedZaloAcc,
          },
        }),
      ).rejects.toThrow(/APPROVAL_SNAPSHOT_MISSING/);

      // 4. Scheduled campaign WITH approved execution snapshot -> simulated in Sandbox, 0 SDK calls
      const friendBinding = makeApprovedBinding({
        approvalId: 'appr_camp_01',
        companyId: config.defaultCompanyId,
        action: 'zalo.friend_request',
        channel: 'zalo',
        senderAccountId: 'zalo_acc_01',
        targetId: 'sim_uid_123',
        contentText: 'Kết bạn mô phỏng',
      });
      const friendRes = await zaloPersonalService.sendFriendRequest('zalo_acc_01', {
        userId: 'sim_uid_123',
        message: 'Kết bạn mô phỏng',
        policyContext: {
          entryPoint: 'scheduler',
          subject: campDelegation,
          approvalStatus: 'approved',
          approvalId: friendBinding.approvalId,
          approvedRecordOverride: friendBinding.approvedRecordOverride,
          policyOverride: SANDBOX_ENV,
          emergencyStopStateOverride: 'inactive',
          verifiedAccountOverride: verifiedZaloAcc,
        },
      });
      expect(friendRes.ok).toBe(true);
      expect((friendRes as { simulated?: boolean }).simulated).toBe(true);

      // 5. Requester lacks 'zalo' tool even though account is valid -> DENIED (TOOL_NOT_ALLOWED)
      await expect(
        zaloPersonalService.sendMessage('zalo_acc_01', 'sim_peer_01', {
          content: 'Không có quyền Zalo',
          policyContext: {
            entryPoint: 'manual_api',
            subject: noZaloAgent,
            approvalStatus: 'approved',
            policyOverride: SANDBOX_ENV,
            emergencyStopStateOverride: 'inactive',
            verifiedAccountOverride: verifiedZaloAcc,
          },
        }),
      ).rejects.toThrow(/TOOL_NOT_ALLOWED/);

      // 6. Unverified account (null) even with valid Director subject -> DENIED (ACCOUNT_OUT_OF_SCOPE)
      await expect(
        zaloPersonalService.sendMessage('zalo_unknown_acc', 'sim_peer_01', {
          content: 'Tài khoản không xác minh',
          policyContext: {
            entryPoint: 'manual_api',
            subject: directorSubj,
            policyOverride: SANDBOX_ENV,
            emergencyStopStateOverride: 'inactive',
            verifiedAccountOverride: null,
          },
        }),
      ).rejects.toThrow(/ACCOUNT_OUT_OF_SCOPE/);

      // 7. Permission revoked -> PERMISSION_REVOKED; Emergency active -> EMERGENCY_STOP_ACTIVE
      await expect(
        zaloPersonalService.sendMessage('zalo_acc_01', 'sim_peer_01', {
          content: 'Sẽ bị chặn',
          policyContext: {
            entryPoint: 'scheduler',
            subject: campDelegation,
            approvalStatus: 'approved',
            policyOverride: SANDBOX_ENV,
            emergencyStopStateOverride: 'inactive',
            verifiedAccountOverride: verifiedZaloAcc,
            livePermissionLookup: () => ({ revoked: true }),
          },
        }),
      ).rejects.toThrow(/PERMISSION_REVOKED/);

      await expect(
        zaloPersonalService.sendFriendRequest('zalo_acc_01', {
          userId: 'sim_uid_123',
          message: 'Sẽ bị chặn',
          policyContext: {
            entryPoint: 'scheduler',
            subject: campDelegation,
            approvalStatus: 'approved',
            policyOverride: SANDBOX_ENV,
            emergencyStopStateOverride: 'active',
            verifiedAccountOverride: verifiedZaloAcc,
          },
        }),
      ).rejects.toThrow(/EMERGENCY_STOP_ACTIVE/);

      expect(sdkSendMessage).toHaveBeenCalledTimes(0);
      expect(sdkSendFriendRequest).toHaveBeenCalledTimes(0);
    } finally {
      getSessionSpy.mockRestore();
    }
  });

  it('INT-ZALO-VIDEO — Truy vết gửi video Zalo qua zaloPersonalService.sendVideoFile với SDK giả → 0 lời gọi zca-js', async () => {
    const sdkUploadAttachment = vi.fn();
    const sdkSendVideo = vi.fn();
    const getSessionSpy = vi.spyOn(zaloPersonalService, 'getSession').mockReturnValue({
      uploadAttachment: sdkUploadAttachment,
      sendVideo: sdkSendVideo,
    });
    const verifiedZaloAcc = { id: 'zalo_acc_01', company_id: config.defaultCompanyId, status: 'active' };
    const campDelegation = buildScheduledDelegationSubject({
      serviceId: 'zalo_campaign_scheduler',
      companyId: config.defaultCompanyId,
      tool: 'zalo',
      delegationRecordId: 'camp_vid_01',
      allowedSenderAccountIds: ['zalo_acc_01'],
      allowedTargetIds: ['sim_peer_01'],
      active: true,
    })!;

    const tmpUploads = fs.mkdtempSync(path.join(os.tmpdir(), 'socgo-s06-zalo-vid-'));
    const zaloMediaDir = path.join(tmpUploads, 'zalo');
    fs.mkdirSync(zaloMediaDir, { recursive: true });
    const realSimVideoPath = path.join(zaloMediaDir, 'sim-video.mp4');
    fs.copyFileSync(path.resolve(process.cwd(), 'test/fixtures/valid-sample.mp4'), realSimVideoPath);
    const prevUploadsDir = config.uploadsDir;
    (config as { uploadsDir: string }).uploadsDir = tmpUploads;

    try {
      // 1. Sandbox simulated with valid delegation + approved execution snapshot -> 0 SDK calls
      const vidBinding = makeApprovedBinding({
        approvalId: 'appr_zalo_vid_01',
        companyId: config.defaultCompanyId,
        action: 'zalo.direct_message',
        channel: 'zalo',
        senderAccountId: 'zalo_acc_01',
        targetId: 'sim_peer_01',
        contentText: 'Video mô phỏng',
        mediaRefs: [realSimVideoPath],
      });
      const simVid = await zaloPersonalService.sendVideoFile('zalo_acc_01', 'sim_peer_01', {
        videoPath: realSimVideoPath,
        msg: 'Video mô phỏng',
        policyContext: {
          entryPoint: 'scheduler',
          subject: campDelegation,
          approvalStatus: 'approved',
          approvalId: vidBinding.approvalId,
          approvedRecordOverride: vidBinding.approvedRecordOverride,
          policyOverride: SANDBOX_ENV,
          emergencyStopStateOverride: 'inactive',
          verifiedAccountOverride: verifiedZaloAcc,
        },
      });
      expect(simVid.ok).toBe(true);
      expect((simVid as { simulated?: boolean }).simulated).toBe(true);

      // 2. Unverified account -> DENIED (ACCOUNT_OUT_OF_SCOPE), 0 SDK calls
      await expect(
        zaloPersonalService.sendVideoFile('zalo_unknown', 'sim_peer_01', {
          videoPath: realSimVideoPath,
          policyContext: {
            entryPoint: 'scheduler',
            subject: campDelegation,
            approvalStatus: 'approved',
            policyOverride: SANDBOX_ENV,
            emergencyStopStateOverride: 'inactive',
            verifiedAccountOverride: null,
          },
        }),
      ).rejects.toThrow(/ACCOUNT_OUT_OF_SCOPE/);

      // 3. Emergency stop unverified -> DENIED (fail-closed), 0 SDK calls
      await expect(
        zaloPersonalService.sendVideoFile('zalo_acc_01', 'sim_peer_01', {
          videoPath: realSimVideoPath,
          policyContext: {
            entryPoint: 'scheduler',
            subject: campDelegation,
            approvalStatus: 'approved',
            policyOverride: SANDBOX_ENV,
            emergencyStopStateOverride: 'unverified',
            verifiedAccountOverride: verifiedZaloAcc,
          },
        }),
      ).rejects.toThrow(/EMERGENCY_STATE_UNVERIFIED/);

      expect(sdkUploadAttachment).toHaveBeenCalledTimes(0);
      expect(sdkSendVideo).toHaveBeenCalledTimes(0);
    } finally {
      (config as { uploadsDir: string }).uploadsDir = prevUploadsDir;
      fs.rmSync(tmpUploads, { recursive: true, force: true });
      getSessionSpy.mockRestore();
    }
  });

  it('INT-EMAIL — sendAccountEmail kiểm tra người giao, miễn duyệt theo chính sách máy chủ, bỏ mặc định approved & chặn trước SMTP', async () => {
    const fakeEmailAcc = {
      id: 'email_acc_01',
      company_id: config.defaultCompanyId,
      email: 'sender@sandbox.local',
      status: 'active',
      smtp_host: 'smtp.sandbox.local',
      smtp_port: 465,
      smtp_secure: true,
    } as unknown as EmailAccount;

    const directorSubj = buildDirectorSubject(
      { id: 'dir_01', email: 'dir@sandbox.local', role: 'director', name: 'Giám đốc', companyId: config.defaultCompanyId },
      config.defaultCompanyId,
    )!;
    const campDelegation = buildScheduledDelegationSubject({
      serviceId: 'email_campaign_scheduler',
      companyId: config.defaultCompanyId,
      tool: 'email',
      delegationRecordId: 'email_camp_01',
      allowedSenderAccountIds: ['email_acc_01'],
      allowedTargetIds: ['sim_lead@sandbox.local'],
      active: true,
    })!;
    const autoReplyDelegation = buildScheduledDelegationSubject({
      serviceId: 'email_auto_reply',
      companyId: config.defaultCompanyId,
      tool: 'email',
      delegationRecordId: 'thread_01',
      allowedSenderAccountIds: ['email_acc_01'],
      allowedTargetIds: ['sim_lead@sandbox.local'],
      active: true,
    })!;

    // 1. Missing subject -> DENIED (ACTOR_UNVERIFIED)
    await expect(
      sendAccountEmail({
        account: fakeEmailAcc,
        to: 'sim_lead@sandbox.local',
        subject: 'Thiếu chủ thể',
        html: '<p>Test</p>',
        policyContext: {
          entryPoint: 'scheduler',
          emergencyStopStateOverride: 'inactive',
          policyOverride: SANDBOX_ENV,
        },
      }),
    ).rejects.toThrow(/ACTOR_UNVERIFIED/);

    // 2. Campaign send WITHOUT approved snapshot (proves default 'approved' is removed!) -> REQUIRE_APPROVAL
    await expect(
      sendAccountEmail({
        account: fakeEmailAcc,
        to: 'sim_lead@sandbox.local',
        subject: 'Chưa có duyệt chiến dịch',
        html: '<p>Test</p>',
        policyContext: {
          entryPoint: 'scheduler',
          action: 'email.campaign_send',
          subject: campDelegation,
          emergencyStopStateOverride: 'inactive',
          policyOverride: SANDBOX_ENV,
        },
      }),
    ).rejects.toThrow(/APPROVAL_SNAPSHOT_MISSING/);

    // 3. Unverified account (missing company_id) even with Director subject -> DENIED (ACCOUNT_OUT_OF_SCOPE)
    await expect(
      sendAccountEmail({
        account: { ...fakeEmailAcc, company_id: '' } as unknown as EmailAccount,
        to: 'sim_lead@sandbox.local',
        subject: 'Chặn thiếu company_id',
        html: '<p>Test</p>',
        policyContext: {
          entryPoint: 'manual_api',
          action: 'email.manual_send',
          subject: directorSubj,
          emergencyStopStateOverride: 'inactive',
          policyOverride: SANDBOX_ENV,
        },
      }),
    ).rejects.toThrow(/ACCOUNT_OUT_OF_SCOPE/);

    // 4. Server-defined approval-exempt: Director manual_send -> simulated, 0 SMTP calls
    const directorSend = await sendAccountEmail({
      account: fakeEmailAcc,
      to: 'sim_lead@sandbox.local',
      subject: 'Giám đốc gửi trực tiếp',
      html: '<p>Test</p>',
      policyContext: {
        entryPoint: 'manual_api',
        action: 'email.manual_send',
        subject: directorSubj,
        emergencyStopStateOverride: 'inactive',
        policyOverride: SANDBOX_ENV,
      },
    });
    expect(directorSend.messageId).toMatch(/^<sim_email_/);

    // 5. Server-defined approval-exempt: email.auto_reply -> simulated, 0 SMTP calls
    const autoReplySend = await sendAccountEmail({
      account: fakeEmailAcc,
      to: 'sim_lead@sandbox.local',
      subject: 'Re: Tư vấn',
      html: '<p>Auto</p>',
      policyContext: {
        entryPoint: 'auto_reply',
        action: 'email.auto_reply',
        subject: autoReplyDelegation,
        emergencyStopStateOverride: 'inactive',
        policyOverride: SANDBOX_ENV,
      },
    });
    expect(autoReplySend.messageId).toMatch(/^<sim_email_/);

    // 6. Approved campaign with matching execution snapshot in Sandbox -> simulated messageId, 0 SMTP calls
    const emailBinding = makeApprovedBinding({
      approvalId: 'appr_email_01',
      companyId: config.defaultCompanyId,
      action: 'email.campaign_send',
      channel: 'email',
      senderAccountId: 'email_acc_01',
      targetId: 'sim_lead@sandbox.local',
      emailSubject: 'Đã duyệt mô phỏng',
      emailText: '',
      emailHtml: '<p>Test</p>',
    });
    const simRes = await sendAccountEmail({
      account: fakeEmailAcc,
      to: 'sim_lead@sandbox.local',
      subject: 'Đã duyệt mô phỏng',
      html: '<p>Test</p>',
      policyContext: {
        entryPoint: 'scheduler',
        action: 'email.campaign_send',
        subject: campDelegation,
        approvalStatus: 'approved',
        approvalId: emailBinding.approvalId,
        approvedRecordOverride: emailBinding.approvedRecordOverride,
        emergencyStopStateOverride: 'inactive',
        policyOverride: SANDBOX_ENV,
      },
    });
    expect(simRes.messageId).toMatch(/^<sim_email_/);
  });

  it('INT-EMERGENCY-TRI-STATE — readEmergencyStopState kiểm tra đủ 3 trạng thái (active, inactive, unverified khi lỗi DB) & ca thiếu bản ghi company_settings', async () => {
    emergencyService.invalidateEmergencyCache();
    let mockRows: Array<{ emergency_stop?: boolean | null }> = [];
    let shouldThrow = false;

    const poolSpy = vi.spyOn(pgClient, 'getPool').mockReturnValue({
      query: async () => {
        if (shouldThrow) throw new Error('Simulated Postgres connection refused');
        return { rows: mockRows, rowCount: mockRows.length };
      },
    } as unknown as ReturnType<typeof pgClient.getPool>);

    try {
      // 1. Missing settings row -> MUST return 'unverified' (NEVER 'inactive'!)
      mockRows = [];
      shouldThrow = false;
      emergencyService.invalidateEmergencyCache();
      const missingRes = await emergencyService.readEmergencyStopState();
      expect(missingRes.state).toBe('unverified');

      // 2. Row with emergency_stop = true -> 'active'
      mockRows = [{ emergency_stop: true }];
      emergencyService.invalidateEmergencyCache();
      const activeRes = await emergencyService.readEmergencyStopState();
      expect(activeRes.state).toBe('active');

      // 3. Row with emergency_stop = false -> 'inactive'
      mockRows = [{ emergency_stop: false }];
      emergencyService.invalidateEmergencyCache();
      const inactiveRes = await emergencyService.readEmergencyStopState();
      expect(inactiveRes.state).toBe('inactive');

      // 4. DB error -> 'unverified'
      shouldThrow = true;
      emergencyService.invalidateEmergencyCache();
      const errRes = await emergencyService.readEmergencyStopState();
      expect(errRes.state).toBe('unverified');
    } finally {
      emergencyService.invalidateEmergencyCache();
      poolSpy.mockRestore();
    }
  });

  it('INT-EMERGENCY-UNVERIFIED — Khi không xác minh được trạng thái Dừng khẩn cấp (DB lỗi) → 0 lời gọi SMTP, Zalo SDK, Facebook & Browser', async () => {
    const emergencySpy = vi
      .spyOn(emergencyService, 'readEmergencyStopState')
      .mockResolvedValue({ state: 'unverified', error: 'Simulated DB timeout' });
    const zaloSdkSend = vi.fn();
    const zaloSessionSpy = vi.spyOn(zaloPersonalService, 'getSession').mockReturnValue({
      sendMessage: zaloSdkSend,
    });
    const fbClientSpy = { publishText: vi.fn() } as unknown as FacebookGraphClient;
    const directorSubj = buildDirectorSubject(
      { id: 'dir_01', email: 'dir@sandbox.local', role: 'director', name: 'Giám đốc', companyId: config.defaultCompanyId },
      config.defaultCompanyId,
    )!;

    const prevSocgoEnv = process.env.SOCGO_ENV;
    process.env.SOCGO_ENV = 'sandbox';
    try {
      // 1. Email SMTP blocked
      await expect(
        sendAccountEmail({
          account: {
            id: 'email_acc_01',
            company_id: config.defaultCompanyId,
            email: 'sender@sandbox.local',
            status: 'active',
          } as unknown as EmailAccount,
          to: 'sim_lead@sandbox.local',
          subject: 'Blocked',
          html: '<p>x</p>',
          policyContext: { subject: directorSubj, approvalStatus: 'approved', policyOverride: SANDBOX_ENV },
        }),
      ).rejects.toThrow(/EMERGENCY_STATE_UNVERIFIED/);

      // 2. Zalo SDK blocked
      await expect(
        zaloPersonalService.sendMessage('zalo_acc_01', 'sim_peer_01', {
          content: 'Blocked',
          policyContext: {
            subject: directorSubj,
            verifiedAccountOverride: { id: 'zalo_acc_01', company_id: config.defaultCompanyId, status: 'active' },
            policyOverride: SANDBOX_ENV,
          },
        }),
      ).rejects.toThrow(/EMERGENCY_STATE_UNVERIFIED/);

      // 3. Facebook publishToPage blocked
      await expect(
        publishToPage(
          {
            id: 'acc_fb_01',
            company_id: config.defaultCompanyId,
            platform: 'facebook',
            platform_account_id: 'sim_page_103234',
            require_approval: true,
            enabled: true,
          } as unknown as SocialAccount,
          { id: 'p1', status: 'scheduled', title: 't', caption: 'c', media_urls: [] } as unknown as SocialPost,
          fbClientSpy,
          { entryPoint: 'scheduler', subject: directorSubj, approvalStatus: 'approved' },
        ),
      ).rejects.toThrow(/EMERGENCY_STATE_UNVERIFIED/);

      expect(zaloSdkSend).toHaveBeenCalledTimes(0);
      expect(fbClientSpy.publishText).toHaveBeenCalledTimes(0);
    } finally {
      emergencySpy.mockRestore();
      zaloSessionSpy.mockRestore();
      if (prevSocgoEnv === undefined) delete process.env.SOCGO_ENV;
      else process.env.SOCGO_ENV = prevSocgoEnv;
    }
  });

  it('INT-BROWSER — Browser Worker đã claim job rồi quyền bị thu hồi trước thao tác đăng → 0 lời gọi adapter đăng', async () => {
    let browserPostCalls = 0;
    let permissionRevokedAfterClaim = false;

    // Step 1: Claim time (still authorized)
    const browserBinding = makeApprovedBinding({
      approvalId: 'appr_int_browser',
      companyId: 'comp_socgo_test',
      action: 'facebook.browser_post',
      channel: 'browser',
      senderAccountId: 'fb_personal_acc_01',
      targetId: 'https://www.facebook.com/groups/sim_group_01',
      contentText: 'Bài đăng trình duyệt hợp lệ',
    });

    const atClaim = evaluateExecutionPolicy(
      {
        entryPoint: 'browser_job',
        action: 'facebook.browser_post',
        subject: {
          actorType: 'worker',
          actorId: 'pc_browser_worker',
          companyId: 'comp_socgo_test',
          verifiedRole: 'pc_worker',
          allowedTools: ['browser'],
          active: true,
        },
        resource: {
          companyId: 'comp_socgo_test',
          senderAccountId: 'fb_personal_acc_01',
          targetId: 'https://www.facebook.com/groups/sim_group_01',
          serverAutonomy: 'red',
        },
        approval: { requiresApproval: true, approvalStatus: 'approved', ...browserBinding },
        livePermissionLookup: () => ({ revoked: permissionRevokedAfterClaim }),
        policyOverride: PROD_REAL_ENV,
      },
      policyStore,
    );
    expect(atClaim.decision).toBe('ALLOW');

    // Step 2: Permission revoked AFTER claim, right before Playwright post click!
    permissionRevokedAfterClaim = true;

    const prePostGate = await executeWithPolicyAndSandbox({
      policyInput: {
        entryPoint: 'browser_job',
        action: 'facebook.browser_post',
        subject: {
          actorType: 'worker',
          actorId: 'pc_browser_worker',
          companyId: 'comp_socgo_test',
          verifiedRole: 'pc_worker',
          allowedTools: ['browser'],
          active: true,
        },
        resource: {
          companyId: 'comp_socgo_test',
          senderAccountId: 'fb_personal_acc_01',
          targetId: 'https://www.facebook.com/groups/sim_group_01',
          serverAutonomy: 'red',
        },
        approval: { requiresApproval: true, approvalStatus: 'approved' },
        livePermissionLookup: () => ({ revoked: permissionRevokedAfterClaim }),
        policyOverride: PROD_REAL_ENV,
      },
      realAdapter: () => {
        browserPostCalls += 1;
        return { posted: true };
      },
      policyStore,
      sandboxStore,
    });

    expect(prePostGate.policy.decision).toBe('DENY');
    expect(prePostGate.policy.reason_code).toBe('PERMISSION_REVOKED');
    expect(prePostGate.executed).toBe(false);
    expect(browserPostCalls).toBe(0);
  });

  it('INT-FACEBOOK — publishToPage kiểm tra quyền & duyệt trước Meta Graph Client → 0 lời gọi Meta API thật', async () => {
    const spyClient = {
      publishText: vi.fn(),
      publishSinglePhoto: vi.fn(),
      publishMultiPhoto: vi.fn(),
      publishVideo: vi.fn(),
    } as unknown as FacebookGraphClient;

    const fakeAcc = {
      id: 'acc_fb_01',
      company_id: config.defaultCompanyId,
      platform: 'facebook',
      name: 'SocGO Official (Sim)',
      platform_account_id: 'sim_page_103234',
      require_approval: true,
      enabled: true,
      encrypted_credentials: '',
      graph_api_version: 'v27.0',
    } as unknown as SocialAccount;

    const draftPost = {
      id: 'post_draft_01',
      status: 'draft',
      title: 'Bài nháp chưa duyệt',
      caption: 'Nội dung thử',
      media_urls: [],
      source_task_id: 'task_01',
    } as unknown as SocialPost;

    const prevSocgoEnv = process.env.SOCGO_ENV;
    process.env.SOCGO_ENV = 'sandbox';
    const emergencySpy = vi
      .spyOn(emergencyService, 'readEmergencyStopState')
      .mockResolvedValue({ state: 'inactive' });
    const fbDelegation = buildScheduledDelegationSubject({
      serviceId: 'facebook_scheduler',
      companyId: config.defaultCompanyId,
      tool: 'facebook',
      delegationRecordId: 'post_draft_01',
      allowedSenderAccountIds: ['acc_fb_01'],
      allowedTargetIds: ['sim_page_103234'],
      active: true,
    })!;
    const noFbAgent: ServerVerifiedSubject = {
      actorType: 'ai_agent',
      actorId: 'agent_no_fb',
      companyId: config.defaultCompanyId,
      verifiedRole: 'content_writer',
      allowedTools: ['content_draft'],
      active: true,
    };

    try {
      // 1. Missing requester/delegation subject -> DENIED (ACTOR_UNVERIFIED)
      await expect(publishToPage(fakeAcc, draftPost, spyClient)).rejects.toThrow(/ACTOR_UNVERIFIED/);

      // 2. Requester lacks 'facebook' tool even with approved post & valid account -> DENIED (TOOL_NOT_ALLOWED)
      const approvedPost = { ...draftPost, status: 'scheduled' } as unknown as SocialPost;
      await expect(
        publishToPage(fakeAcc, approvedPost, spyClient, {
          entryPoint: 'manual_api',
          subject: noFbAgent,
          approvalStatus: 'approved',
        }),
      ).rejects.toThrow(/TOOL_NOT_ALLOWED/);

      // 3. Unapproved draft post with valid delegation -> blocked BEFORE Meta Graph Client (APPROVAL_SNAPSHOT_MISSING)
      await expect(
        publishToPage(fakeAcc, draftPost, spyClient, {
          entryPoint: 'scheduler',
          subject: fbDelegation,
        }),
      ).rejects.toThrow(/APPROVAL_SNAPSHOT_MISSING/);

      // 4. Approved post with matching execution snapshot in Sandbox env -> simulated, permalink_url='', 0 Meta calls
      const fbBinding = makeApprovedBinding({
        approvalId: 'appr_int_fb_01',
        companyId: config.defaultCompanyId,
        action: 'facebook.publish_page',
        channel: 'facebook',
        senderAccountId: 'acc_fb_01',
        targetId: 'sim_page_103234',
        entityType: 'social_post',
        entityId: approvedPost.id,
        title: approvedPost.title,
        caption: approvedPost.caption,
        hashtags: [],
        publishOptions: { content_type: 'post', privacy: 'public' },
      });
      const simRes = await publishToPage(fakeAcc, approvedPost, spyClient, {
        entryPoint: 'scheduler',
        subject: fbDelegation,
        approvalStatus: 'approved',
        approvalId: fbBinding.approvalId,
        approvedRecordOverride: fbBinding.approvedRecordOverride,
      });
      expect(simRes.id).toMatch(/^sim_fb_post_/);
      expect(simRes.permalink_url).toBe('');
      expect(simRes.visibility_verified).toBe(false);
      expect(spyClient.publishText).toHaveBeenCalledTimes(0);
    } finally {
      emergencySpy.mockRestore();
      if (prevSocgoEnv === undefined) delete process.env.SOCGO_ENV;
      else process.env.SOCGO_ENV = prevSocgoEnv;
    }
  });

  it('INT-BROWSER-ENDPOINT — Hai PC Worker cùng phạm vi, ràng buộc claim_token máy chủ & DB fixture → chỉ Worker giữ job qua cửa, runCli gọi 0 lần khi từ chối', async () => {
    const prevWorkerToken = config.workerToken;
    const prevWorkerTokenPc = config.workerTokenPc;
    const prevSocgoEnv = process.env.SOCGO_ENV;
    (config as { workerToken: string }).workerToken = 'synthetic-vps-worker-token';
    (config as { workerTokenPc: string }).workerTokenPc = 'synthetic-pc-worker-token';
    process.env.SOCGO_ENV = 'sandbox';

    let dbJobStatus: 'queued' | 'running' = 'queued';
    let accEnabled = true;

    const emergencySpy = vi
      .spyOn(emergencyService, 'readEmergencyStopState')
      .mockResolvedValue({ state: 'inactive' });
    const querySpy = vi.spyOn(pgClient, 'getPool').mockReturnValue({
      query: async (sql: unknown) => {
        const q = String(sql || '');
        if (q.includes('FROM social_browser_jobs')) {
          return {
            rows: [
              {
                id: 'job_fixture_01',
                post_id: 'post_fixture_01',
                account_id: 'fb_acc_fixture_01',
                target_id: 'grp_01',
                target_name: 'Nhóm thử',
                target_url: 'https://www.facebook.com/groups/sim_grp_01',
                status: dbJobStatus,
              },
            ],
            rowCount: 1,
          };
        }
        return { rows: [], rowCount: 0 };
      },
    } as unknown as ReturnType<typeof pgClient.getPool>);

    const getAccSpy = vi.spyOn(socialRepo, 'getAccount').mockImplementation(async () => ({
      id: 'fb_acc_fixture_01',
      company_id: config.defaultCompanyId,
      platform: 'facebook',
      enabled: accEnabled,
      status: accEnabled ? 'connected' : 'needs_auth',
      profile_url: 'https://www.facebook.com/sim_profile',
    } as unknown as SocialAccount));

    const getPostSpy = vi.spyOn(socialRepo, 'getPost').mockResolvedValue({
      id: 'post_fixture_01',
      status: 'scheduled',
      title: 'Fixture Post',
      caption: 'Bài thử INT-BROWSER-ENDPOINT',
      hashtags: [],
      media_urls: [],
      scheduled_at: null,
      approval_id: 'appr_browser_fixture_01',
      source_task_id: 'task_fixture_01',
    } as unknown as SocialPost);

    try {
      revokeBrowserJobLease('job_fixture_01');
      const epSnap = buildExecutionSnapshot({
        action: 'facebook.browser_post',
        channel: 'browser',
        senderAccountId: 'fb_acc_fixture_01',
        targetIds: ['https://www.facebook.com/groups/sim_grp_01'],
        entityType: 'social_post',
        entityId: 'post_fixture_01',
        contentText: 'Bài thử INT-BROWSER-ENDPOINT',
        mediaRefs: [],
        scheduledAt: null,
      });
      const epDigest = computeExecutionSnapshotDigest(epSnap);
      approvalSnapshotStore.save({
        approval_id: 'appr_browser_fixture_01',
        company_id: config.defaultCompanyId,
        kind: 'execution',
        status: 'approved',
        snapshot: epSnap,
      });

      // 1. Unclaimed job (status='queued') -> DENIED (PERMISSION_REVOKED)
      const resUnclaimed = await request(app)
        .post('/api/worker/social/browser/jobs/job_fixture_01/authorize')
        .set('x-worker-token', 'synthetic-pc-worker-token')
        .set('x-socgo-env', 'sandbox')
        .send({ workerName: 'PC-Worker-A', payload_digest: epDigest });
      expect(resUnclaimed.status).toBe(200);
      expect(resUnclaimed.body.data.allowed).toBe(false);
      expect(resUnclaimed.body.data.reason_code).toBe('PERMISSION_REVOKED');

      // 2. Claimed job (status='running') by PC Worker A -> server issues claim_token_A
      dbJobStatus = 'running';
      const claimTokenA = issueBrowserJobLease(
        'job_fixture_01',
        {
          serviceScope: 'pc_worker',
          companyId: config.defaultCompanyId,
          env: 'sandbox',
          allowedTools: ['browser'],
        },
        epDigest,
      );

      // 3. PC Worker B (SAME pc_worker token!) tries to authorize WITHOUT claim_token_A -> DENIED (JOB_LEASE_MISMATCH)
      const resWorkerBNoToken = await request(app)
        .post('/api/worker/social/browser/jobs/job_fixture_01/authorize')
        .set('x-worker-token', 'synthetic-pc-worker-token')
        .set('x-socgo-env', 'sandbox')
        .send({ workerName: 'PC-Worker-B', claim_token: 'lease_wrong_token_from_worker_b', payload_digest: epDigest });
      expect(resWorkerBNoToken.status).toBe(200);
      expect(resWorkerBNoToken.body.data.allowed).toBe(false);
      expect(resWorkerBNoToken.body.data.reason_code).toBe('JOB_LEASE_MISMATCH');

      // 4. PC Worker A WITH valid claim_token_A & payload_digest passes policy check (in Sandbox -> decision=ALLOW, execution_mode=simulated, allowed=false so real browser never opens!)
      const resWorkerAValid = await request(app)
        .post('/api/worker/social/browser/jobs/job_fixture_01/authorize')
        .set('x-worker-token', 'synthetic-pc-worker-token')
        .set('x-socgo-env', 'sandbox')
        .send({ workerName: 'PC-Worker-A', claim_token: claimTokenA, payload_digest: epDigest });
      expect(resWorkerAValid.status).toBe(200);
      expect(resWorkerAValid.body.data.decision).toBe('ALLOW');
      expect(resWorkerAValid.body.data.reason_code).toBe('ALLOWED_SIMULATED');
      expect(resWorkerAValid.body.data.allowed).toBe(false); // Sandbox blocks real Playwright

      // 5. vps_worker (lacks 'browser' tool) even with stolen claim_token_A -> DENIED (TOOL_NOT_ALLOWED)
      const resWrongScope = await request(app)
        .post('/api/worker/social/browser/jobs/job_fixture_01/authorize')
        .set('x-worker-token', 'synthetic-vps-worker-token')
        .set('x-socgo-env', 'sandbox')
        .send({ workerName: 'PC-Worker-A-Spoofed', claim_token: claimTokenA, payload_digest: epDigest });
      expect(resWrongScope.status).toBe(200);
      expect(resWrongScope.body.data.allowed).toBe(false);
      expect(resWrongScope.body.data.reason_code).toBe('TOOL_NOT_ALLOWED');

      // 6. Account revoked after claim (fresh lease) -> PC Worker A DENIED (PERMISSION_REVOKED)
      accEnabled = false;
      const claimTokenA2 = issueBrowserJobLease(
        'job_fixture_01',
        {
          serviceScope: 'pc_worker',
          companyId: config.defaultCompanyId,
          env: 'sandbox',
          allowedTools: ['browser'],
        },
        epDigest,
      );
      const resRevoked = await request(app)
        .post('/api/worker/social/browser/jobs/job_fixture_01/authorize')
        .set('x-worker-token', 'synthetic-pc-worker-token')
        .set('x-socgo-env', 'sandbox')
        .send({ workerName: 'PC-Worker-A', claim_token: claimTokenA2, payload_digest: epDigest });
      expect(resRevoked.status).toBe(200);
      expect(resRevoked.body.data.allowed).toBe(false);
      expect(resRevoked.body.data.reason_code).toBe('PERMISSION_REVOKED');

      // 7. Emergency state unverified (fresh lease since claimTokenA2 is terminally DENIED under R06) -> DENIED (EMERGENCY_STATE_UNVERIFIED)
      accEnabled = true;
      const claimTokenA3 = issueBrowserJobLease(
        'job_fixture_01',
        {
          serviceScope: 'pc_worker',
          companyId: config.defaultCompanyId,
          env: 'sandbox',
          allowedTools: ['browser'],
        },
        epDigest,
      );
      emergencySpy.mockResolvedValueOnce({ state: 'unverified', error: 'DB unreachable' });
      const resUnverifiedEmergency = await request(app)
        .post('/api/worker/social/browser/jobs/job_fixture_01/authorize')
        .set('x-worker-token', 'synthetic-pc-worker-token')
        .set('x-socgo-env', 'sandbox')
        .send({ workerName: 'PC-Worker-A', claim_token: claimTokenA3, payload_digest: epDigest });
      expect(resUnverifiedEmergency.status).toBe(200);
      expect(resUnverifiedEmergency.body.data.allowed).toBe(false);
      expect(resUnverifiedEmergency.body.data.reason_code).toBe('EMERGENCY_STATE_UNVERIFIED');
    } finally {
      revokeBrowserJobLease('job_fixture_01');
      emergencySpy.mockRestore();
      querySpy.mockRestore();
      getAccSpy.mockRestore();
      getPostSpy.mockRestore();
      (config as { workerToken: string }).workerToken = prevWorkerToken;
      (config as { workerTokenPc: string }).workerTokenPc = prevWorkerTokenPc;
      if (prevSocgoEnv === undefined) delete process.env.SOCGO_ENV;
      else process.env.SOCGO_ENV = prevSocgoEnv;
    }
  });

  it('INT-BROWSER-GATE-DIRECT — Gọi trực tiếp executeBrowserJobWithGate với adapter giả: gọi runBrowserCli=1 ở ca hợp lệ, 0 khi bị từ chối hoặc lỗi mạng', async () => {
    // 1. Valid authorization -> runBrowserCli called 1 time, reportResult not called for error
    const cliAllow = vi.fn().mockResolvedValue({ stdout: 'KET_QUA: {"ok": true}', stderr: '' });
    const reportAllow = vi.fn().mockResolvedValue(undefined);
    const resAllow = await executeBrowserJobWithGate('job_gate_01', {
      authorizeJob: async () => ({
        allowed: true,
        decision: 'ALLOW',
        reason_code: 'ALLOWED',
        message: 'OK',
      }),
      reportResult: reportAllow,
      runBrowserCli: cliAllow,
    });
    expect(resAllow.executed).toBe(true);
    expect(cliAllow).toHaveBeenCalledTimes(1);
    expect(reportAllow).toHaveBeenCalledTimes(0);

    // 2. Denied authorization (e.g. JOB_LEASE_MISMATCH) -> runBrowserCli called 0 times, reportResult called with ok:false
    const cliDeny = vi.fn();
    const reportDeny = vi.fn().mockResolvedValue(undefined);
    const resDeny = await executeBrowserJobWithGate('job_gate_02', {
      authorizeJob: async () => ({
        allowed: false,
        decision: 'DENY',
        reason_code: 'JOB_LEASE_MISMATCH',
        message: 'Sai claim_token',
      }),
      reportResult: reportDeny,
      runBrowserCli: cliDeny,
    });
    expect(resDeny.executed).toBe(false);
    expect(resDeny.blockedReason).toContain('JOB_LEASE_MISMATCH');
    expect(cliDeny).toHaveBeenCalledTimes(0);
    expect(reportDeny).toHaveBeenCalledTimes(1);

    // 3. Network error during authorizeJob (fail-closed) -> runBrowserCli called 0 times, reportResult called with ok:false
    const cliNetErr = vi.fn();
    const reportNetErr = vi.fn().mockResolvedValue(undefined);
    const resNetErr = await executeBrowserJobWithGate('job_gate_03', {
      authorizeJob: async () => {
        throw new Error('ECONNREFUSED');
      },
      reportResult: reportNetErr,
      runBrowserCli: cliNetErr,
    });
    expect(resNetErr.executed).toBe(false);
    expect(resNetErr.blockedReason).toContain('fail-closed');
    expect(cliNetErr).toHaveBeenCalledTimes(0);
    expect(reportNetErr).toHaveBeenCalledTimes(1);
  });

  it('INT-ROUTES — /api/policy/status, /api/policy/audit-logs & /api/worker/social/browser/jobs/:id/authorize kiểm tra xác thực và phạm vi tenant', async () => {
    // 1. Unauthenticated requests -> 401 (or 503 when WORKER_TOKEN not configured in isolated test)
    const unauthStatus = await request(app).get('/api/policy/status');
    expect(unauthStatus.status).toBe(401);

    const unauthLogs = await request(app).get('/api/policy/audit-logs');
    expect(unauthLogs.status).toBe(401);

    const unauthBrowserAuth = await request(app)
      .post('/api/worker/social/browser/jobs/job_123/authorize')
      .send({ workerName: 'FakeWorker' });
    expect([401, 503]).toContain(unauthBrowserAuth.status);

    // 2. Seed audit entries from BOTH current company and another company -> API must ONLY return current company
    policyAuditStore.clear();
    policyAuditStore.record({
      trace_id: 'pol_own_company',
      policy_version: POLICY_VERSION,
      env: 'sandbox',
      company_id: config.defaultCompanyId,
      entry_point: 'manual_api',
      actor_type: 'director',
      actor_id: 'dir_1',
      action: 'internal.draft_content',
      resource_id: 'task_own',
      target_id: 'sim_ai_target',
      decision: 'ALLOW',
      reason_code: 'ALLOWED_SIMULATED',
      execution_mode: 'simulated',
      timestamp: new Date().toISOString(),
    });
    policyAuditStore.record({
      trace_id: 'pol_foreign_company',
      policy_version: POLICY_VERSION,
      env: 'sandbox',
      company_id: 'comp_other_tenant_999',
      entry_point: 'manual_api',
      actor_type: 'director',
      actor_id: 'dir_other',
      action: 'internal.draft_content',
      resource_id: 'task_foreign',
      target_id: 'sim_ai_target',
      decision: 'DENY',
      reason_code: 'TENANT_OUT_OF_SCOPE',
      execution_mode: 'blocked',
      timestamp: new Date().toISOString(),
    });

    const prevJwt = config.jwtSecret;
    (config as { jwtSecret: string }).jwtSecret = prevJwt || 'synthetic-test-jwt-secret-step06';
    try {
      const token = signJwt({
        id: 'dir_test_01',
        email: 'director@sandbox.local',
        role: 'director',
        name: 'Giám đốc Test',
      });

      const authStatus = await request(app)
        .get('/api/policy/status')
        .set('Authorization', `Bearer ${token}`);
      expect(authStatus.status).toBe(200);
      expect(authStatus.body.data.company_id).toBe(config.defaultCompanyId);
      expect(authStatus.body.data.recent_decisions).toBe(1);

      const authLogs = await request(app)
        .get('/api/policy/audit-logs')
        .set('Authorization', `Bearer ${token}`);
      expect(authLogs.status).toBe(200);
      expect(authLogs.body.data).toHaveLength(1);
      expect(authLogs.body.data[0].trace_id).toBe('pol_own_company');
      expect(authLogs.body.data[0].company_id).toBe(config.defaultCompanyId);
    } finally {
      (config as { jwtSecret: string }).jwtSecret = prevJwt;
    }
  });
});
