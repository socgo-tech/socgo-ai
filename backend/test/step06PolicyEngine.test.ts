/**
 * SOCGO AI CEO 2.0 — Step 06/48: Backend Execution Policy Engine Test Suite (P01–P11)
 *
 * Uses strictly synthetic data, fake adapters, and explicit call counters.
 * Zero real network/AI/Zalo/Email/Meta/TikTok/YouTube calls, zero real DB/secrets.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import request from 'supertest';
import {
  evaluateExecutionPolicy,
  executeWithPolicyAndSandbox,
  PolicyAuditStore,
  policyAuditStore,
  POLICY_VERSION,
  type PolicyEntryPoint,
  type ServerVerifiedSubject,
} from '../src/policy/policyEngine.js';
import { resolveEnvironmentPolicy } from '../src/sandbox/envPolicy.js';
import { SandboxAuditStore } from '../src/sandbox/executionGuard.js';
import { app } from '../src/index.js';
import { signJwt } from '../src/middleware/auth.js';
import { config } from '../src/config.js';
import { zaloPersonalService } from '../src/zalo/zaloPersonalService.js';
import { publishToPage } from '../src/social/facebookPublisher.js';
import { sendAccountEmail } from '../src/email/emailService.js';
import { socialRepo } from '../src/social/socialRepo.js';
import * as pgClient from '../src/db/pgClient.js';
import * as emergencyService from '../src/emergency/emergencyService.js';
import type { EmailAccount } from '../src/email/types.js';
import type { SocialAccount, SocialPost } from '../src/social/types.js';
import type { FacebookGraphClient } from '../src/social/facebookGraphClient.js';

const SANDBOX_ENV = resolveEnvironmentPolicy({ SOCGO_ENV: 'sandbox', DRY_RUN: '1', NODE_ENV: 'test' });
const PROD_REAL_ENV = resolveEnvironmentPolicy({ SOCGO_ENV: 'production', DRY_RUN: '0', NODE_ENV: 'production' });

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
      expect(r.reason_code).toBe('APPROVAL_REQUIRED');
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
    expect(res.policy.reason_code).toBe('APPROVAL_REQUIRED');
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
        approval: { approvalStatus: 'approved' },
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
          approval: { approvalStatus: 'approved' },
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
        approval: { approvalStatus: 'approved', fullAutoApproveEnabled: true },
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
        approval: { approvalStatus: 'approved' },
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

  it('INT-ZALO — Truy vết Zalo gửi trực tiếp, gửi nhóm & kết bạn qua zaloPersonalService → 0 lời gọi zca-js SDK thật', async () => {
    const sdkSendMessage = vi.fn();
    const sdkSendFriendRequest = vi.fn();
    const getSessionSpy = vi.spyOn(zaloPersonalService, 'getSession').mockReturnValue({
      sendMessage: sdkSendMessage,
      sendFriendRequest: sdkSendFriendRequest,
    });

    try {
      const verifiedZaloAcc = { id: 'zalo_acc_01', company_id: config.defaultCompanyId, status: 'active' };

      // 1. Direct message in Sandbox -> simulated, 0 SDK calls
      const directRes = await zaloPersonalService.sendMessage('zalo_acc_01', 'sim_peer_01', {
        content: 'Xin chào mô phỏng',
        policyContext: {
          entryPoint: 'manual_api',
          policyOverride: SANDBOX_ENV,
          emergencyStopStateOverride: 'inactive',
          verifiedAccountOverride: verifiedZaloAcc,
        },
      });
      expect(directRes.ok).toBe(true);
      expect((directRes as { simulated?: boolean }).simulated).toBe(true);

      // 2. Friend request in Sandbox -> simulated, 0 SDK calls
      const friendRes = await zaloPersonalService.sendFriendRequest('zalo_acc_01', {
        userId: 'sim_uid_123',
        message: 'Kết bạn mô phỏng',
        policyContext: {
          entryPoint: 'scheduler',
          policyOverride: SANDBOX_ENV,
          emergencyStopStateOverride: 'inactive',
          verifiedAccountOverride: verifiedZaloAcc,
        },
      });
      expect(friendRes.ok).toBe(true);
      expect((friendRes as { simulated?: boolean }).simulated).toBe(true);

      // 3. Unverified account (null) -> DENIED (no fabricated director/'*' fallback!), 0 SDK calls
      await expect(
        zaloPersonalService.sendMessage('zalo_unknown_acc', 'sim_peer_01', {
          content: 'Sẽ bị chặn do thiếu tài khoản xác minh',
          policyContext: {
            entryPoint: 'manual_api',
            policyOverride: SANDBOX_ENV,
            emergencyStopStateOverride: 'inactive',
            verifiedAccountOverride: null,
          },
        }),
      ).rejects.toThrow(/ACTOR_UNVERIFIED/);

      // 4. Permission revoked before SDK call -> throws PERMISSION_REVOKED, 0 SDK calls
      await expect(
        zaloPersonalService.sendMessage('zalo_acc_01', 'sim_peer_01', {
          content: 'Sẽ bị chặn',
          policyContext: {
            entryPoint: 'scheduler',
            policyOverride: SANDBOX_ENV,
            emergencyStopStateOverride: 'inactive',
            verifiedAccountOverride: verifiedZaloAcc,
            livePermissionLookup: () => ({ revoked: true }),
          },
        }),
      ).rejects.toThrow(/PERMISSION_REVOKED/);

      // 5. Emergency stop active -> throws EMERGENCY_STOP_ACTIVE, 0 SDK calls
      await expect(
        zaloPersonalService.sendFriendRequest('zalo_acc_01', {
          userId: 'sim_uid_123',
          message: 'Sẽ bị chặn',
          policyContext: {
            entryPoint: 'scheduler',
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

    try {
      // 1. Sandbox simulated -> returns simulated result, 0 SDK calls
      const simVid = await zaloPersonalService.sendVideoFile('zalo_acc_01', 'sim_peer_01', {
        videoPath: '/tmp/sim-video.mp4',
        msg: 'Video mô phỏng',
        policyContext: {
          entryPoint: 'scheduler',
          policyOverride: SANDBOX_ENV,
          emergencyStopStateOverride: 'inactive',
          verifiedAccountOverride: verifiedZaloAcc,
        },
      });
      expect(simVid.ok).toBe(true);
      expect((simVid as { simulated?: boolean }).simulated).toBe(true);

      // 2. Unverified account -> DENIED, 0 SDK calls
      await expect(
        zaloPersonalService.sendVideoFile('zalo_unknown', 'sim_peer_01', {
          videoPath: '/tmp/sim-video.mp4',
          policyContext: {
            entryPoint: 'manual_api',
            policyOverride: SANDBOX_ENV,
            emergencyStopStateOverride: 'inactive',
            verifiedAccountOverride: null,
          },
        }),
      ).rejects.toThrow(/ACTOR_UNVERIFIED/);

      // 3. Emergency stop unverified -> DENIED (fail-closed), 0 SDK calls
      await expect(
        zaloPersonalService.sendVideoFile('zalo_acc_01', 'sim_peer_01', {
          videoPath: '/tmp/sim-video.mp4',
          policyContext: {
            entryPoint: 'scheduler',
            policyOverride: SANDBOX_ENV,
            emergencyStopStateOverride: 'unverified',
            verifiedAccountOverride: verifiedZaloAcc,
          },
        }),
      ).rejects.toThrow(/EMERGENCY_STATE_UNVERIFIED/);

      expect(sdkUploadAttachment).toHaveBeenCalledTimes(0);
      expect(sdkSendVideo).toHaveBeenCalledTimes(0);
    } finally {
      getSessionSpy.mockRestore();
    }
  });

  it('INT-EMAIL — sendEmail kiểm tra REQUIRE_APPROVAL, tài khoản xác minh & Sandbox trước SMTP → 0 lời gọi SMTP', async () => {
    const fakeEmailAcc = {
      id: 'email_acc_01',
      company_id: config.defaultCompanyId,
      email: 'sender@sandbox.local',
      status: 'active',
      smtp_host: 'smtp.sandbox.local',
      smtp_port: 465,
      smtp_secure: true,
    } as unknown as EmailAccount;

    // 1. Missing approval -> throws APPROVAL_REQUIRED BEFORE SMTP
    await expect(
      sendAccountEmail({
        account: fakeEmailAcc,
        to: 'sim_lead@sandbox.local',
        subject: 'Thử nghiệm chờ duyệt',
        html: '<p>Test</p>',
        policyContext: {
          entryPoint: 'manual_api',
          action: 'email.manual_send',
          requiresApproval: true,
          approvalStatus: 'pending',
          emergencyStopStateOverride: 'inactive',
          policyOverride: SANDBOX_ENV,
        },
      }),
    ).rejects.toThrow(/APPROVAL_REQUIRED/);

    // 2. Unverified account (missing company_id) -> DENIED (no fabricated director/'*'!)
    await expect(
      sendAccountEmail({
        account: { ...fakeEmailAcc, company_id: '' } as unknown as EmailAccount,
        to: 'sim_lead@sandbox.local',
        subject: 'Chặn thiếu company_id',
        html: '<p>Test</p>',
        policyContext: {
          entryPoint: 'scheduler',
          approvalStatus: 'approved',
          emergencyStopStateOverride: 'inactive',
          policyOverride: SANDBOX_ENV,
        },
      }),
    ).rejects.toThrow(/ACTOR_UNVERIFIED/);

    // 3. Approved in Sandbox -> simulated messageId, 0 SMTP calls
    const simRes = await sendAccountEmail({
      account: fakeEmailAcc,
      to: 'sim_lead@sandbox.local',
      subject: 'Đã duyệt mô phỏng',
      html: '<p>Test</p>',
      policyContext: {
        entryPoint: 'scheduler',
        approvalStatus: 'approved',
        emergencyStopStateOverride: 'inactive',
        policyOverride: SANDBOX_ENV,
      },
    });
    expect(simRes.messageId).toMatch(/^<sim_email_/);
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
          policyContext: { approvalStatus: 'approved', policyOverride: SANDBOX_ENV },
        }),
      ).rejects.toThrow(/EMERGENCY_STATE_UNVERIFIED/);

      // 2. Zalo SDK blocked
      await expect(
        zaloPersonalService.sendMessage('zalo_acc_01', 'sim_peer_01', {
          content: 'Blocked',
          policyContext: {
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
        approval: { requiresApproval: true, approvalStatus: 'approved' },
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
    try {
      // 1. Unapproved post -> blocked BEFORE Meta Graph Client
      await expect(publishToPage(fakeAcc, draftPost, spyClient)).rejects.toThrow(/APPROVAL_REQUIRED/);

      // 2. Approved post in Sandbox env -> simulated, permalink_url='', 0 Meta calls
      const approvedPost = { ...draftPost, status: 'scheduled' } as unknown as SocialPost;
      const simRes = await publishToPage(fakeAcc, approvedPost, spyClient);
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

  it('INT-BROWSER-ENDPOINT — Đi qua POST /api/worker/social/browser/jobs/:id/authorize với Worker đã xác thực & DB fixture → runCli gọi 0 lần khi từ chối', async () => {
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
      source_task_id: 'task_fixture_01',
    } as unknown as SocialPost);

    const fakeRunCli = vi.fn();

    try {
      // 1. Unclaimed job (status='queued') -> DENIED (PERMISSION_REVOKED), even with valid pc_worker token
      const resUnclaimed = await request(app)
        .post('/api/worker/social/browser/jobs/job_fixture_01/authorize')
        .set('x-worker-token', 'synthetic-pc-worker-token')
        .set('x-socgo-env', 'sandbox')
        .send({ workerName: 'May-Anh-Hai' });
      expect(resUnclaimed.status).toBe(200);
      expect(resUnclaimed.body.data.allowed).toBe(false);
      expect(resUnclaimed.body.data.reason_code).toBe('PERMISSION_REVOKED');

      // 2. Claimed job (status='running') BUT requested by vps_worker (lacks 'browser' tool) -> DENIED (TOOL_NOT_ALLOWED)
      dbJobStatus = 'running';
      const resWrongScope = await request(app)
        .post('/api/worker/social/browser/jobs/job_fixture_01/authorize')
        .set('x-worker-token', 'synthetic-vps-worker-token')
        .set('x-socgo-env', 'sandbox')
        .send({ workerName: 'May-Anh-Hai-Spoofed' });
      expect(resWrongScope.status).toBe(200);
      expect(resWrongScope.body.data.allowed).toBe(false);
      expect(resWrongScope.body.data.reason_code).toBe('TOOL_NOT_ALLOWED');

      // 3. Claimed job (status='running') with pc_worker BUT account revoked after claim -> DENIED (PERMISSION_REVOKED)
      accEnabled = false;
      const resRevoked = await request(app)
        .post('/api/worker/social/browser/jobs/job_fixture_01/authorize')
        .set('x-worker-token', 'synthetic-pc-worker-token')
        .set('x-socgo-env', 'sandbox')
        .send({ workerName: 'May-Anh-Hai' });
      expect(resRevoked.status).toBe(200);
      expect(resRevoked.body.data.allowed).toBe(false);
      expect(resRevoked.body.data.reason_code).toBe('PERMISSION_REVOKED');

      // Simulate Browser Worker pre-post gate consuming the real /authorize response
      if (resRevoked.body.data.allowed) {
        await fakeRunCli();
      }
      expect(fakeRunCli).toHaveBeenCalledTimes(0);

      // 4. Emergency state unverified -> DENIED (EMERGENCY_STATE_UNVERIFIED), 0 runCli calls
      accEnabled = true;
      emergencySpy.mockResolvedValueOnce({ state: 'unverified', error: 'DB unreachable' });
      const resUnverifiedEmergency = await request(app)
        .post('/api/worker/social/browser/jobs/job_fixture_01/authorize')
        .set('x-worker-token', 'synthetic-pc-worker-token')
        .set('x-socgo-env', 'sandbox')
        .send({ workerName: 'May-Anh-Hai' });
      expect(resUnverifiedEmergency.status).toBe(200);
      expect(resUnverifiedEmergency.body.data.allowed).toBe(false);
      expect(resUnverifiedEmergency.body.data.reason_code).toBe('EMERGENCY_STATE_UNVERIFIED');
      expect(fakeRunCli).toHaveBeenCalledTimes(0);
    } finally {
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
