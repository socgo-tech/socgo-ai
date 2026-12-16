/**
 * SOCGO AI CEO 2.0 — Step 05/48: Deterministic Simulated Adapters for Sandbox & Staging
 *
 * Guarantees:
 * - Zero real network/SDK/SMTP/IMAP/Meta/Zalo/YouTube/TikTok/AI calls.
 * - Synthetic IDs clearly prefixed with sim_* (never fake real permalinks or real revenue/cost).
 * - Never falls back to real adapters on error.
 */
import crypto from 'node:crypto';
import {
  decideSideEffect,
  sandboxAuditStore,
  type SandboxAuditStore,
  type SideEffectContext,
} from './executionGuard.js';
import type { EnvironmentPolicy } from './envPolicy.js';

export interface SimulatedActionResult {
  ok: boolean;
  decision: 'SIMULATED' | 'BLOCKED';
  trace_id: string;
  synthetic_id: string;
  status_label: 'Hoàn thành mô phỏng' | 'Bị chặn';
  is_simulated: true;
  reason: string;
  artifact?: Record<string, unknown>;
}

function makeSimId(prefix: string, seed: string): string {
  const hash = crypto.createHash('sha256').update(seed).digest('hex').slice(0, 12);
  return `sim_${prefix}_${hash}`;
}

export function runSimulatedZaloAction(
  params: {
    action: 'direct_message' | 'group_message' | 'friend_request' | 'campaign_send';
    targetId: string;
    taskId?: string;
    runId?: string;
    emergencyStop?: boolean;
    hasPermission?: boolean;
    policyOverride?: EnvironmentPolicy;
  },
  store: SandboxAuditStore = sandboxAuditStore,
): SimulatedActionResult {
  const d = decideSideEffect(
    {
      channel: 'zalo',
      action: params.action,
      targetId: params.targetId,
      taskId: params.taskId,
      runId: params.runId,
      emergencyStop: params.emergencyStop,
      hasPermission: params.hasPermission,
      hasSimulatedAdapter: true,
      policyOverride: params.policyOverride,
    },
    store,
  );
  if (d.decision !== 'SIMULATED') {
    return {
      ok: false,
      decision: 'BLOCKED',
      trace_id: d.trace_id,
      synthetic_id: '',
      status_label: 'Bị chặn',
      is_simulated: true,
      reason: d.reason,
    };
  }
  return {
    ok: true,
    decision: 'SIMULATED',
    trace_id: d.trace_id,
    synthetic_id: makeSimId('zalo', `${params.action}:${d.fake_target_id}:${d.trace_id}`),
    status_label: 'Hoàn thành mô phỏng',
    is_simulated: true,
    reason: d.reason,
    artifact: { fake_target_id: d.fake_target_id, real_sent: false },
  };
}

export function runSimulatedEmailAction(
  params: {
    action: 'manual_send' | 'campaign_send' | 'auto_reply' | 'verify_smtp';
    targetId: string;
    taskId?: string;
    runId?: string;
    emergencyStop?: boolean;
    hasPermission?: boolean;
    policyOverride?: EnvironmentPolicy;
  },
  store: SandboxAuditStore = sandboxAuditStore,
): SimulatedActionResult {
  const d = decideSideEffect(
    {
      channel: 'email',
      action: params.action,
      targetId: params.targetId,
      taskId: params.taskId,
      runId: params.runId,
      emergencyStop: params.emergencyStop,
      hasPermission: params.hasPermission,
      hasSimulatedAdapter: true,
      policyOverride: params.policyOverride,
    },
    store,
  );
  if (d.decision !== 'SIMULATED') {
    return {
      ok: false,
      decision: 'BLOCKED',
      trace_id: d.trace_id,
      synthetic_id: '',
      status_label: 'Bị chặn',
      is_simulated: true,
      reason: d.reason,
    };
  }
  return {
    ok: true,
    decision: 'SIMULATED',
    trace_id: d.trace_id,
    synthetic_id: makeSimId('email', `${params.action}:${d.fake_target_id}:${d.trace_id}`),
    status_label: 'Hoàn thành mô phỏng',
    is_simulated: true,
    reason: d.reason,
    artifact: { fake_target_id: d.fake_target_id, smtp_called: false, imap_called: false },
  };
}

export function runSimulatedFacebookAction(
  params: {
    action: 'publish_now' | 'scheduled_publish' | 'sync_posts';
    pageId: string;
    postId?: string;
    taskId?: string;
    emergencyStop?: boolean;
    hasPermission?: boolean;
    policyOverride?: EnvironmentPolicy;
  },
  store: SandboxAuditStore = sandboxAuditStore,
): SimulatedActionResult {
  const d = decideSideEffect(
    {
      channel: 'facebook',
      action: params.action,
      targetId: params.pageId,
      taskId: params.taskId,
      emergencyStop: params.emergencyStop,
      hasPermission: params.hasPermission,
      hasSimulatedAdapter: true,
      policyOverride: params.policyOverride,
    },
    store,
  );
  if (d.decision !== 'SIMULATED') {
    return {
      ok: false,
      decision: 'BLOCKED',
      trace_id: d.trace_id,
      synthetic_id: '',
      status_label: 'Bị chặn',
      is_simulated: true,
      reason: d.reason,
    };
  }
  // IMPORTANT: Never fabricate a real Facebook permalink_url!
  return {
    ok: true,
    decision: 'SIMULATED',
    trace_id: d.trace_id,
    synthetic_id: makeSimId('fb_post', `${params.pageId}:${params.postId || d.trace_id}`),
    status_label: 'Hoàn thành mô phỏng',
    is_simulated: true,
    reason: d.reason,
    artifact: {
      permalink_url: '',
      visibility_verified: false,
      published_on_meta: false,
      simulated_status: 'simulated_published',
    },
  };
}

export function runSimulatedSocialBrowserOrVideo(
  params: {
    channel: 'tiktok' | 'youtube' | 'browser';
    action: 'oauth_start' | 'upload_video' | 'browser_job';
    targetId?: string;
    hasSimulatedAdapter?: boolean;
    policyOverride?: EnvironmentPolicy;
  },
  store: SandboxAuditStore = sandboxAuditStore,
): SimulatedActionResult {
  const d = decideSideEffect(
    {
      channel: params.channel,
      action: params.action,
      targetId: params.targetId || `sim_${params.channel}_channel`,
      hasSimulatedAdapter: params.hasSimulatedAdapter ?? false,
      policyOverride: params.policyOverride,
    },
    store,
  );
  if (d.decision !== 'SIMULATED') {
    return {
      ok: false,
      decision: 'BLOCKED',
      trace_id: d.trace_id,
      synthetic_id: '',
      status_label: 'Bị chặn',
      is_simulated: true,
      reason: d.reason,
    };
  }
  return {
    ok: true,
    decision: 'SIMULATED',
    trace_id: d.trace_id,
    synthetic_id: makeSimId(params.channel, `${params.action}:${d.trace_id}`),
    status_label: 'Hoàn thành mô phỏng',
    is_simulated: true,
    reason: d.reason,
    artifact: { real_browser_opened: false, real_oauth_called: false },
  };
}

export function runSimulatedAiOrMediaTool(
  params: {
    provider: 'chatgpt' | 'gemini' | 'claude' | 'flow' | 'cli';
    mediaType: 'text' | 'image' | 'video_mp4';
    toolAvailable: boolean;
    taskId?: string;
    runId?: string;
    simulateAdapterError?: boolean;
    policyOverride?: EnvironmentPolicy;
  },
  store: SandboxAuditStore = sandboxAuditStore,
): SimulatedActionResult {
  const d = decideSideEffect(
    {
      channel: 'ai',
      action: `${params.provider}:${params.mediaType}`,
      taskId: params.taskId,
      runId: params.runId,
      targetId: `sim_ai_${params.provider}`,
      hasSimulatedAdapter: params.toolAvailable,
      policyOverride: params.policyOverride,
    },
    store,
  );
  if (d.decision !== 'SIMULATED') {
    return {
      ok: false,
      decision: 'BLOCKED',
      trace_id: d.trace_id,
      synthetic_id: '',
      status_label: 'Bị chặn',
      is_simulated: true,
      reason: params.toolAvailable ? d.reason : 'MEDIA_TOOL_MISSING_BLOCKED',
    };
  }
  // Cấm fallback sang adapter thật khi adapter giả lỗi!
  if (params.simulateAdapterError) {
    store.record({
      trace_id: d.trace_id,
      env: d.env,
      task_id: String(params.taskId || ''),
      run_id: String(params.runId || ''),
      channel: 'ai',
      action: `${params.provider}:${params.mediaType}:error_no_real_fallback`,
      decision: 'BLOCKED',
      reason: 'SIMULATED_ADAPTER_ERROR_NO_REAL_FALLBACK',
      timestamp: new Date().toISOString(),
      fake_target_id: d.fake_target_id,
    });
    return {
      ok: false,
      decision: 'BLOCKED',
      trace_id: d.trace_id,
      synthetic_id: '',
      status_label: 'Bị chặn',
      is_simulated: true,
      reason: 'SIMULATED_ADAPTER_ERROR_NO_REAL_FALLBACK',
    };
  }

  const ext = params.mediaType === 'video_mp4' ? 'mp4' : params.mediaType === 'image' ? 'png' : 'md';
  const simId = makeSimId(params.mediaType, `${params.provider}:${params.taskId || d.trace_id}`);
  return {
    ok: true,
    decision: 'SIMULATED',
    trace_id: d.trace_id,
    synthetic_id: simId,
    status_label: 'Hoàn thành mô phỏng',
    is_simulated: true,
    reason: d.reason,
    artifact: {
      fixture_file: `sandbox-fixtures/${simId}.${ext}`,
      fixture_label: 'MÔ PHỎNG — Fixture thử nghiệm',
      provider: params.provider,
      real_api_called: false,
    },
  };
}

export function runSimulatedInternalOp(
  ctx: Pick<SideEffectContext, 'channel' | 'action' | 'targetId' | 'taskId' | 'hasSimulatedAdapter' | 'policyOverride'>,
  store: SandboxAuditStore = sandboxAuditStore,
): SimulatedActionResult {
  const d = decideSideEffect(ctx, store);
  if (d.decision !== 'SIMULATED') {
    return {
      ok: false,
      decision: 'BLOCKED',
      trace_id: d.trace_id,
      synthetic_id: '',
      status_label: 'Bị chặn',
      is_simulated: true,
      reason: d.reason,
    };
  }
  return {
    ok: true,
    decision: 'SIMULATED',
    trace_id: d.trace_id,
    synthetic_id: makeSimId(ctx.channel, `${ctx.action}:${d.trace_id}`),
    status_label: 'Hoàn thành mô phỏng',
    is_simulated: true,
    reason: d.reason,
    artifact: { fixture_only: true, external_network_called: false },
  };
}
