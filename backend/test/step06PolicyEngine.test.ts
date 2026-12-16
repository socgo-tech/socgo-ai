/**
 * SOCGO AI CEO 2.0 — Step 06/48: Backend Execution Policy Engine Test Suite (P01–P11)
 *
 * Uses strictly synthetic data, fake adapters, and explicit call counters.
 * Zero real network/AI/Zalo/Email/Meta/TikTok/YouTube calls, zero real DB/secrets.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import {
  evaluateExecutionPolicy,
  executeWithPolicyAndSandbox,
  PolicyAuditStore,
  POLICY_VERSION,
  type PolicyEntryPoint,
  type ServerVerifiedSubject,
} from '../src/policy/policyEngine.js';
import { resolveEnvironmentPolicy } from '../src/sandbox/envPolicy.js';
import { SandboxAuditStore } from '../src/sandbox/executionGuard.js';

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
});
