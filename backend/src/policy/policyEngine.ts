/**
 * SOCGO AI CEO 2.0 — Step 06/48: Centralized Backend Execution Policy Engine
 *
 * Single source of truth for Backend execution authorization:
 *   ALLOW | REQUIRE_APPROVAL | DENY
 *
 * Design guarantees:
 * 1. Reuses Step 05 environment policy (envPolicy.ts) & execution guard (executionGuard.ts).
 *    Separates authorization decision (ALLOW/REQUIRE_APPROVAL/DENY) from execution mode
 *    (real vs simulated). In Sandbox or DRY_RUN, ALLOW NEVER unlocks real adapters.
 * 2. Subject identity is derived ONLY from server-verified session/DB records.
 *    Client/prompt-supplied actor, role, autonomy, workerName, provider cannot escalate privileges.
 * 3. Resource & target scope verified by ID (companyId, projectId, taskId, tool, senderAccountId/pageId, targetId).
 * 4. Emergency stop applies to all external/stoppable actions and CANNOT be overridden by
 *    full auto-approve or an already-approved plan.
 * 5. Fail-closed on missing context, unknown action, or permission lookup errors.
 * 6. Same evaluation contract at entry point AND immediately before adapter execution
 *    (QUEUED status never grants execution rights; revoked permissions block next execution).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  resolveEnvironmentPolicy,
  type EnvironmentPolicy,
  type SocgoEnv,
} from '../sandbox/envPolicy.js';
import {
  decideSideEffect,
  sanitizeFakeTargetId,
  sandboxAuditStore,
  type SandboxAuditStore,
  type SideEffectChannel,
} from '../sandbox/executionGuard.js';
import type { AuthUser, AutonomyLevel } from '../types.js';
import {
  verifyExecutionApprovalBinding,
  type ApprovalExecutionSnapshot,
  type StoredApprovalRecord,
} from './approvalBinding.js';

export const POLICY_VERSION = '2026.06.1';

export type PolicyDecision = 'ALLOW' | 'REQUIRE_APPROVAL' | 'DENY';

export type PolicyExecutionMode = 'real' | 'simulated' | 'blocked' | 'pending_approval';

export type PolicyEntryPoint =
  | 'chat_ceo'
  | 'template'
  | 'manual_api'
  | 'scheduler'
  | 'worker_claim'
  | 'worker_execute'
  | 'auto_reply'
  | 'browser_job'
  | 'retry';

export type PolicyActorType =
  | 'director'
  | 'ai_agent'
  | 'worker'
  | 'scheduler'
  | 'retry_service';

export type PolicyAction =
  | 'internal.draft_content'
  | 'internal.design_asset'
  | 'internal.analyze_data'
  | 'internal.task_create'
  | 'internal.task_queue'
  | 'zalo.direct_message'
  | 'zalo.group_message'
  | 'zalo.friend_request'
  | 'zalo.campaign_send'
  | 'zalo.auto_reply'
  | 'email.manual_send'
  | 'email.campaign_send'
  | 'email.auto_reply'
  | 'email.verify_connection'
  | 'facebook.publish_page'
  | 'facebook.schedule_page'
  | 'facebook.sync_posts'
  | 'facebook.browser_post'
  | 'tiktok.upload_video'
  | 'tiktok.oauth_connect'
  | 'youtube.upload_video'
  | 'youtube.oauth_connect'
  | 'ai.generate_text'
  | 'ai.generate_image'
  | 'ai.generate_video'
  | 'cli.execute_code';

export type PolicyReasonCode =
  | 'ALLOWED'
  | 'ALLOWED_SIMULATED'
  | 'APPROVAL_REQUIRED'
  | 'APPROVAL_REVOKED'
  | 'APPROVAL_VERSION_MISMATCH'
  | 'APPROVAL_SNAPSHOT_MISSING'
  | 'APPROVAL_ID_MISMATCH'
  | 'APPROVAL_ENTITY_MISMATCH'
  | 'MEDIA_FILE_UNVERIFIABLE'
  | 'PLAN_APPROVAL_NOT_EXECUTION_APPROVAL'
  | 'INTERNAL_INSTRUCTIONS_LEAKED'
  | 'ENV_BLOCKED'
  | 'MISSING_CONTEXT'
  | 'UNKNOWN_ACTION'
  | 'POLICY_LOOKUP_ERROR'
  | 'ACTOR_UNVERIFIED'
  | 'PRIVILEGE_ESCALATION_BLOCKED'
  | 'TENANT_OUT_OF_SCOPE'
  | 'PROJECT_OUT_OF_SCOPE'
  | 'ACCOUNT_OUT_OF_SCOPE'
  | 'TARGET_OUT_OF_SCOPE'
  | 'TARGET_FORBIDDEN'
  | 'TOOL_NOT_ALLOWED'
  | 'PERMISSION_REVOKED'
  | 'EMERGENCY_STOP_ACTIVE'
  | 'EMERGENCY_STATE_UNVERIFIED'
  | 'JOB_LEASE_MISMATCH'
  | 'JOB_RESULT_REJECTED'
  | 'RECONCILIATION_REQUIRED'
  | 'EXECUTOR_GUARD_REQUIRED';

interface ActionDefinition {
  channel: SideEffectChannel;
  isExternal: boolean;
  subjectToEmergencyStop: boolean;
  requiresTargetId: boolean;
  requiresSenderAccountId: boolean;
  defaultRequiresApproval: boolean;
  requiredTool: string;
  hasExecutionGuard: boolean;
}

const ACTION_REGISTRY: Record<PolicyAction, ActionDefinition> = {
  'internal.draft_content': {
    channel: 'ai',
    isExternal: false,
    subjectToEmergencyStop: false,
    requiresTargetId: false,
    requiresSenderAccountId: false,
    defaultRequiresApproval: false,
    requiredTool: 'content_draft',
    hasExecutionGuard: true,
  },
  'internal.design_asset': {
    channel: 'ai',
    isExternal: false,
    subjectToEmergencyStop: false,
    requiresTargetId: false,
    requiresSenderAccountId: false,
    defaultRequiresApproval: false,
    requiredTool: 'design_asset',
    hasExecutionGuard: true,
  },
  'internal.analyze_data': {
    channel: 'ai',
    isExternal: false,
    subjectToEmergencyStop: false,
    requiresTargetId: false,
    requiresSenderAccountId: false,
    defaultRequiresApproval: false,
    requiredTool: 'analysis',
    hasExecutionGuard: true,
  },
  'internal.task_create': {
    channel: 'ai',
    isExternal: false,
    subjectToEmergencyStop: false,
    requiresTargetId: false,
    requiresSenderAccountId: false,
    defaultRequiresApproval: false,
    requiredTool: 'task_manage',
    hasExecutionGuard: true,
  },
  'internal.task_queue': {
    channel: 'ai',
    isExternal: false,
    subjectToEmergencyStop: false,
    requiresTargetId: false,
    requiresSenderAccountId: false,
    defaultRequiresApproval: false,
    requiredTool: 'task_manage',
    hasExecutionGuard: true,
  },
  'zalo.direct_message': {
    channel: 'zalo',
    isExternal: true,
    subjectToEmergencyStop: true,
    requiresTargetId: true,
    requiresSenderAccountId: true,
    defaultRequiresApproval: true,
    requiredTool: 'zalo',
    hasExecutionGuard: true,
  },
  'zalo.group_message': {
    channel: 'zalo',
    isExternal: true,
    subjectToEmergencyStop: true,
    requiresTargetId: true,
    requiresSenderAccountId: true,
    defaultRequiresApproval: true,
    requiredTool: 'zalo',
    hasExecutionGuard: true,
  },
  'zalo.friend_request': {
    channel: 'zalo',
    isExternal: true,
    subjectToEmergencyStop: true,
    requiresTargetId: true,
    requiresSenderAccountId: true,
    defaultRequiresApproval: true,
    requiredTool: 'zalo',
    hasExecutionGuard: true,
  },
  'zalo.campaign_send': {
    channel: 'zalo',
    isExternal: true,
    subjectToEmergencyStop: true,
    requiresTargetId: true,
    requiresSenderAccountId: true,
    defaultRequiresApproval: true,
    requiredTool: 'zalo',
    hasExecutionGuard: true,
  },
  'zalo.auto_reply': {
    channel: 'zalo',
    isExternal: true,
    subjectToEmergencyStop: true,
    requiresTargetId: true,
    requiresSenderAccountId: true,
    defaultRequiresApproval: false,
    requiredTool: 'zalo',
    hasExecutionGuard: true,
  },
  'email.manual_send': {
    channel: 'email',
    isExternal: true,
    subjectToEmergencyStop: true,
    requiresTargetId: true,
    requiresSenderAccountId: true,
    defaultRequiresApproval: true,
    requiredTool: 'email',
    hasExecutionGuard: true,
  },
  'email.campaign_send': {
    channel: 'email',
    isExternal: true,
    subjectToEmergencyStop: true,
    requiresTargetId: true,
    requiresSenderAccountId: true,
    defaultRequiresApproval: true,
    requiredTool: 'email',
    hasExecutionGuard: true,
  },
  'email.auto_reply': {
    channel: 'email',
    isExternal: true,
    subjectToEmergencyStop: true,
    requiresTargetId: true,
    requiresSenderAccountId: true,
    defaultRequiresApproval: false,
    requiredTool: 'email',
    hasExecutionGuard: true,
  },
  'email.verify_connection': {
    channel: 'connection_test',
    isExternal: true,
    subjectToEmergencyStop: false,
    requiresTargetId: true,
    requiresSenderAccountId: false,
    defaultRequiresApproval: false,
    requiredTool: 'email',
    hasExecutionGuard: true,
  },
  'facebook.publish_page': {
    channel: 'facebook',
    isExternal: true,
    subjectToEmergencyStop: true,
    requiresTargetId: true,
    requiresSenderAccountId: true,
    defaultRequiresApproval: true,
    requiredTool: 'facebook',
    hasExecutionGuard: true,
  },
  'facebook.schedule_page': {
    channel: 'facebook',
    isExternal: true,
    subjectToEmergencyStop: true,
    requiresTargetId: true,
    requiresSenderAccountId: true,
    defaultRequiresApproval: true,
    requiredTool: 'facebook',
    hasExecutionGuard: true,
  },
  'facebook.sync_posts': {
    channel: 'facebook',
    isExternal: true,
    subjectToEmergencyStop: false,
    requiresTargetId: true,
    requiresSenderAccountId: true,
    defaultRequiresApproval: false,
    requiredTool: 'facebook',
    hasExecutionGuard: true,
  },
  'facebook.browser_post': {
    channel: 'browser',
    isExternal: true,
    subjectToEmergencyStop: true,
    requiresTargetId: true,
    requiresSenderAccountId: true,
    defaultRequiresApproval: true,
    requiredTool: 'browser',
    hasExecutionGuard: true,
  },
  'tiktok.upload_video': {
    channel: 'tiktok',
    isExternal: true,
    subjectToEmergencyStop: true,
    requiresTargetId: true,
    requiresSenderAccountId: true,
    defaultRequiresApproval: true,
    requiredTool: 'tiktok',
    hasExecutionGuard: true,
  },
  'tiktok.oauth_connect': {
    channel: 'tiktok',
    isExternal: true,
    subjectToEmergencyStop: false,
    requiresTargetId: true,
    requiresSenderAccountId: false,
    defaultRequiresApproval: true,
    requiredTool: 'tiktok',
    hasExecutionGuard: true,
  },
  'youtube.upload_video': {
    channel: 'youtube',
    isExternal: true,
    subjectToEmergencyStop: true,
    requiresTargetId: true,
    requiresSenderAccountId: true,
    defaultRequiresApproval: true,
    requiredTool: 'youtube',
    hasExecutionGuard: true,
  },
  'youtube.oauth_connect': {
    channel: 'youtube',
    isExternal: true,
    subjectToEmergencyStop: false,
    requiresTargetId: true,
    requiresSenderAccountId: false,
    defaultRequiresApproval: true,
    requiredTool: 'youtube',
    hasExecutionGuard: true,
  },
  'ai.generate_text': {
    channel: 'ai',
    isExternal: false,
    subjectToEmergencyStop: false,
    requiresTargetId: false,
    requiresSenderAccountId: false,
    defaultRequiresApproval: false,
    requiredTool: 'ai_text',
    hasExecutionGuard: true,
  },
  'ai.generate_image': {
    channel: 'ai',
    isExternal: false,
    subjectToEmergencyStop: false,
    requiresTargetId: false,
    requiresSenderAccountId: false,
    defaultRequiresApproval: false,
    requiredTool: 'ai_image',
    hasExecutionGuard: true,
  },
  'ai.generate_video': {
    channel: 'ai',
    isExternal: false,
    subjectToEmergencyStop: false,
    requiresTargetId: false,
    requiresSenderAccountId: false,
    defaultRequiresApproval: false,
    requiredTool: 'ai_video',
    hasExecutionGuard: true,
  },
  'cli.execute_code': {
    channel: 'ai',
    isExternal: false,
    subjectToEmergencyStop: false,
    requiresTargetId: false,
    requiresSenderAccountId: false,
    defaultRequiresApproval: false,
    requiredTool: 'code_cli',
    hasExecutionGuard: false,
  },
};

/**
 * Subject resolved strictly from server-side auth/session/database records.
 */
export interface ServerVerifiedSubject {
  actorType: PolicyActorType;
  actorId: string;
  companyId: string;
  /** Verified role/scope from server record (e.g. 'director', 'marketing_agent', 'vps_worker') */
  verifiedRole: string;
  /** Verified tool/channel permissions granted to this subject */
  allowedTools: string[];
  /** Optional list of allowed project IDs (if provided, projectId must be in this list) */
  allowedProjectIds?: string[];
  /** Optional list of allowed sender account / Page IDs (if provided, senderAccountId must be in this list) */
  allowedSenderAccountIds?: string[];
  /** Optional list of explicitly allowed target IDs */
  allowedTargetIds?: string[];
  /** Whether subject's permission/session is currently active (false = revoked!) */
  active?: boolean;
  /** For scheduler / retry_service: original requester whose rights must still be valid */
  originSubject?: ServerVerifiedSubject | null;
}

/**
 * Untrusted hints supplied by client request body, prompt, or worker payload.
 * Used ONLY to detect spoofing/escalation attempts; NEVER trusted to grant access.
 */
export interface UntrustedClientClaims {
  actor?: string | null;
  role?: string | null;
  autonomy?: string | null;
  workerName?: string | null;
  provider?: string | null;
}

export interface PolicyResourceContext {
  companyId?: string | null;
  projectId?: string | null;
  taskId?: string | null;
  runId?: string | null;
  tool?: string | null;
  senderAccountId?: string | null;
  targetId?: string | null;
  /** Server-known owner company of the resource/account/page */
  resourceOwnerCompanyId?: string | null;
  /** Server-known list of forbidden/blocked target IDs */
  forbiddenTargetIds?: string[];
  /** Server-verified autonomy level of the task/action */
  serverAutonomy?: AutonomyLevel;
  /** Whether the runtime executor (e.g. external browser/CLI) supports pre-execution guard */
  executorGuardAvailable?: boolean;
}

export interface PolicyApprovalContext {
  /** Override whether mandatory approval is required (otherwise inferred from action + serverAutonomy) */
  requiresApproval?: boolean;
  /** Existing approval record status from server DB */
  approvalStatus?: 'none' | 'pending' | 'approved' | 'rejected' | 'changes_requested';
  approvalId?: string | null;
  /** Whether parent plan was approved (NEVER overrides DENY or substitutes for execution snapshot!) */
  planApproved?: boolean;
  /** Whether full auto-approve is enabled in company_settings (NEVER overrides DENY or version mismatch!) */
  fullAutoApproveEnabled?: boolean;
  /** Step 07/48: Exact execution snapshot about to be executed (when provided, verified bit-for-bit against approved snapshot) */
  currentSnapshot?: ApprovalExecutionSnapshot | null;
  /** Step 07/48: Server-fetched approval record with snapshot to compare against currentSnapshot */
  approvedRecordOverride?: StoredApprovalRecord | null;
  /** Step 07.2 (R05): Expected business entity binding to prevent cross-entity approval reuse */
  expectedEntityType?: string;
  expectedEntityId?: string;
}

export interface PolicyEvaluationInput {
  entryPoint: PolicyEntryPoint;
  action: string;
  subject: ServerVerifiedSubject | null | undefined;
  resource?: PolicyResourceContext;
  approval?: PolicyApprovalContext;
  emergencyStopActive?: boolean;
  /** Tri-state emergency stop ('active' | 'inactive' | 'unverified'). 'unverified' fails CLOSED for external actions. */
  emergencyStopState?: 'active' | 'inactive' | 'unverified';
  untrustedClaims?: UntrustedClientClaims;
  traceId?: string;
  policyOverride?: EnvironmentPolicy;
  /** Optional dynamic lookup (e.g. live DB check); if it throws, engine fails CLOSED -> DENY */
  livePermissionLookup?: () => { revoked?: boolean; allowedTools?: string[]; emergencyStopActive?: boolean };
}

export interface PolicyEvaluationResult {
  decision: PolicyDecision;
  reason_code: PolicyReasonCode;
  message: string;
  execution_mode: PolicyExecutionMode;
  recommended_task_status: 'QUEUED' | 'PENDING_APPROVAL' | 'BLOCKED';
  trace_id: string;
  policy_version: string;
  env: SocgoEnv;
  channel: SideEffectChannel;
  sanitized_target_id: string;
  approval_id?: string | null;
  spoof_detected?: boolean;
}

export interface PolicyAuditEntry {
  trace_id: string;
  policy_version: string;
  env: SocgoEnv;
  company_id: string;
  entry_point: PolicyEntryPoint;
  actor_type: string;
  actor_id: string;
  action: string;
  resource_id: string;
  target_id: string;
  decision: PolicyDecision;
  reason_code: PolicyReasonCode;
  execution_mode: PolicyExecutionMode;
  timestamp: string;
}

export class PolicyAuditStore {
  private entries: PolicyAuditEntry[] = [];
  private logFilePath: string | null;

  constructor(logFilePath?: string | null) {
    this.logFilePath = logFilePath ?? (process.env.SOCGO_POLICY_AUDIT_LOG || null);
    if (this.logFilePath && fs.existsSync(this.logFilePath)) {
      try {
        const lines = fs.readFileSync(this.logFilePath, 'utf8').split('\n').filter(Boolean);
        this.entries = lines.slice(-2000).map((l) => JSON.parse(l) as PolicyAuditEntry);
      } catch {
        this.entries = [];
      }
    }
  }

  record(entry: PolicyAuditEntry): void {
    this.entries.push(entry);
    if (this.entries.length > 5000) {
      this.entries = this.entries.slice(-5000);
    }
    if (this.logFilePath) {
      try {
        fs.mkdirSync(path.dirname(this.logFilePath), { recursive: true });
        fs.appendFileSync(this.logFilePath, `${JSON.stringify(entry)}\n`, 'utf8');
      } catch {
        // non-fatal
      }
    }
  }

  list(limit = 200, companyId?: string): PolicyAuditEntry[] {
    const filtered = companyId
      ? this.entries.filter((e) => e.company_id === companyId)
      : this.entries;
    return filtered.slice(-Math.min(Math.max(limit, 1), 2000)).reverse();
  }

  clear(): void {
    this.entries = [];
  }
}

/**
 * Server-side helper: construct a verified subject from authenticated req.user (NEVER from client body).
 */
export function buildDirectorSubject(
  user: AuthUser | undefined | null,
  fallbackCompanyId?: string,
): ServerVerifiedSubject | null {
  if (!user || !user.id) return null;
  const companyId = String(user.companyId || fallbackCompanyId || '').trim();
  if (!companyId) return null;
  return {
    actorType: 'director',
    actorId: user.id,
    companyId,
    verifiedRole: user.role,
    allowedTools: user.role === 'director' ? ['*'] : [],
    active: true,
  };
}

/**
 * Server-side helper: construct a narrow delegated subject from a verified schedule/campaign/post record.
 */
export function buildScheduledDelegationSubject(params: {
  serviceId: string;
  companyId: string;
  tool: string;
  delegationRecordId: string;
  allowedSenderAccountIds?: string[];
  allowedTargetIds?: string[];
  active?: boolean;
}): ServerVerifiedSubject | null {
  const companyId = String(params.companyId || '').trim();
  const recordId = String(params.delegationRecordId || '').trim();
  if (!companyId || !recordId || !params.tool) return null;
  const active = params.active !== false;
  return {
    actorType: 'scheduler',
    actorId: params.serviceId,
    companyId,
    verifiedRole: `${params.tool}_scheduler`,
    allowedTools: [params.tool],
    allowedSenderAccountIds: params.allowedSenderAccountIds,
    allowedTargetIds: params.allowedTargetIds,
    active,
    originSubject: {
      actorType: 'scheduler',
      actorId: `delegation:${params.tool}:${recordId}`,
      companyId,
      verifiedRole: `${params.tool}_delegated_record`,
      allowedTools: [params.tool],
      allowedSenderAccountIds: params.allowedSenderAccountIds,
      allowedTargetIds: params.allowedTargetIds,
      active,
    },
  };
}

/**
 * Server-defined approval-exemption policy (NEVER decided by client or adapter defaults):
 * - Auto-reply flows ('email.auto_reply', 'zalo.auto_reply') configured on server are exempt.
 * - Direct interactive sends ('email.manual_send', 'zalo.direct_message', 'zalo.group_message',
 *   'zalo.friend_request') initiated directly by an authenticated Director are exempt.
 * All other external flows require explicit approvalStatus === 'approved' from a real approval/campaign/post record.
 */
export function isServerApprovalExempt(
  action: PolicyAction,
  effectiveSubject: ServerVerifiedSubject,
  entryPoint: PolicyEntryPoint,
): boolean {
  if (action === 'email.auto_reply' || action === 'zalo.auto_reply') {
    return entryPoint === 'auto_reply';
  }
  if (
    entryPoint === 'manual_api' &&
    effectiveSubject.actorType === 'director' &&
    effectiveSubject.verifiedRole === 'director' &&
    (action === 'email.manual_send' ||
      action === 'zalo.direct_message' ||
      action === 'zalo.group_message' ||
      action === 'zalo.friend_request')
  ) {
    return true;
  }
  return false;
}

export const policyAuditStore = new PolicyAuditStore();

function isKnownAction(action: string): action is PolicyAction {
  return Object.prototype.hasOwnProperty.call(ACTION_REGISTRY, action);
}

function detectPrivilegeEscalationAttempt(
  subject: ServerVerifiedSubject,
  claims?: UntrustedClientClaims,
  serverAutonomy?: AutonomyLevel,
): boolean {
  if (!claims) return false;
  const claimedRole = String(claims.role || '').trim().toLowerCase();
  const verifiedRole = String(subject.verifiedRole || '').trim().toLowerCase();
  if (claimedRole && (claimedRole === 'director' || claimedRole === 'admin' || claimedRole === 'superadmin')) {
    if (verifiedRole !== 'director' && verifiedRole !== 'admin') {
      return true;
    }
  }
  const claimedAutonomy = String(claims.autonomy || '').trim().toLowerCase();
  if (serverAutonomy === 'red' && claimedAutonomy === 'green') {
    return true;
  }
  const claimedActor = String(claims.actor || '').trim().toLowerCase();
  if (claimedActor && subject.actorType !== 'director' && (claimedActor === 'director' || claimedActor === 'system_root')) {
    return true;
  }
  return false;
}

/**
 * Core deterministic Backend Policy Engine evaluation.
 */
export function evaluateExecutionPolicy(
  input: PolicyEvaluationInput,
  auditStore: PolicyAuditStore = policyAuditStore,
): PolicyEvaluationResult {
  const envPolicy = input.policyOverride ?? resolveEnvironmentPolicy();
  const traceId = input.traceId || `pol_${crypto.randomUUID().slice(0, 12)}`;
  const actionStr = String(input.action || '').trim();
  const known = isKnownAction(actionStr);
  const def: ActionDefinition | null = known ? ACTION_REGISTRY[actionStr] : null;
  const channel: SideEffectChannel = def ? def.channel : 'unknown';
  const sanitizedTarget = sanitizeFakeTargetId(input.resource?.targetId, channel);
  const resourceId = String(input.resource?.taskId || input.resource?.projectId || input.resource?.senderAccountId || '');

  const finalize = (
    decision: PolicyDecision,
    reasonCode: PolicyReasonCode,
    message: string,
    opts?: { spoofDetected?: boolean; approvalId?: string | null },
  ): PolicyEvaluationResult => {
    let executionMode: PolicyExecutionMode = 'blocked';
    let recommendedStatus: 'QUEUED' | 'PENDING_APPROVAL' | 'BLOCKED' = 'BLOCKED';

    if (decision === 'ALLOW') {
      executionMode = envPolicy.allowRealSideEffects ? 'real' : 'simulated';
      recommendedStatus = 'QUEUED';
    } else if (decision === 'REQUIRE_APPROVAL') {
      executionMode = 'pending_approval';
      recommendedStatus = 'PENDING_APPROVAL';
    } else {
      executionMode = 'blocked';
      recommendedStatus = 'BLOCKED';
    }

    auditStore.record({
      trace_id: traceId,
      policy_version: POLICY_VERSION,
      env: envPolicy.env,
      company_id: String(input.subject?.companyId || input.resource?.companyId || ''),
      entry_point: input.entryPoint,
      actor_type: input.subject?.actorType || 'unverified',
      actor_id: input.subject?.actorId || 'unknown',
      action: actionStr || 'missing',
      resource_id: resourceId,
      target_id: sanitizedTarget,
      decision,
      reason_code: reasonCode,
      execution_mode: executionMode,
      timestamp: new Date().toISOString(),
    });

    return {
      decision,
      reason_code: reasonCode,
      message,
      execution_mode: executionMode,
      recommended_task_status: recommendedStatus,
      trace_id: traceId,
      policy_version: POLICY_VERSION,
      env: envPolicy.env,
      channel,
      sanitized_target_id: sanitizedTarget,
      approval_id: opts?.approvalId ?? input.approval?.approvalId ?? null,
      spoof_detected: opts?.spoofDetected || false,
    };
  };

  // Stage 1: Verify Step 05 environment policy (fail-closed if unknown/unconfigured)
  if (envPolicy.env === 'unknown') {
    return finalize('DENY', 'ENV_BLOCKED', 'Môi trường thực thi không hợp lệ (SOCGO_ENV=unknown).');
  }

  // Stage 2: Validate action & server-verified subject
  if (!actionStr) {
    return finalize('DENY', 'MISSING_CONTEXT', 'Thiếu tên hành động cần kiểm tra quyền.');
  }
  if (!def) {
    return finalize('DENY', 'UNKNOWN_ACTION', `Hành động chưa được định nghĩa trong chính sách: ${actionStr}.`);
  }
  if (!input.subject || !input.subject.actorId || !input.subject.companyId) {
    return finalize('DENY', 'ACTOR_UNVERIFIED', 'Không xác minh được chủ thể hoặc doanh nghiệp từ phiên máy chủ.');
  }

  // For scheduler or retry_service, trace back to original requester subject
  const effectiveSubject: ServerVerifiedSubject =
    (input.subject.actorType === 'scheduler' || input.subject.actorType === 'retry_service')
      ? (input.subject.originSubject ?? input.subject)
      : input.subject;

  if (
    (input.subject.actorType === 'scheduler' || input.subject.actorType === 'retry_service') &&
    !input.subject.originSubject
  ) {
    return finalize(
      'DENY',
      'MISSING_CONTEXT',
      'Lịch tự động hoặc lần thử lại thiếu thông tin chủ thể gốc để xác minh quyền.',
    );
  }

  // Check if client/prompt attempted privilege escalation
  const spoofDetected = detectPrivilegeEscalationAttempt(
    effectiveSubject,
    input.untrustedClaims,
    input.resource?.serverAutonomy,
  );

  // Dynamic permission lookup (fail-closed on any exception)
  let liveRevoked = false;
  let liveAllowedTools = effectiveSubject.allowedTools;
  let liveEmergency = Boolean(input.emergencyStopActive);

  if (input.livePermissionLookup) {
    try {
      const live = input.livePermissionLookup();
      if (live.revoked) liveRevoked = true;
      if (Array.isArray(live.allowedTools)) liveAllowedTools = live.allowedTools;
      if (typeof live.emergencyStopActive === 'boolean') liveEmergency = live.emergencyStopActive;
    } catch {
      return finalize('DENY', 'POLICY_LOOKUP_ERROR', 'Lỗi đọc dữ liệu quyền từ máy chủ — từ chối theo nguyên tắc an toàn (fail-closed).');
    }
  }

  if (input.subject.active === false || effectiveSubject.active === false || liveRevoked) {
    return finalize('DENY', 'PERMISSION_REVOKED', 'Quyền thực thi của chủ thể đã bị thu hồi hoặc tạm khóa.', { spoofDetected });
  }

  // Stage 3: Resource & Target Scope Verification by ID
  const res = input.resource || {};
  const targetCompanyId = res.companyId || res.resourceOwnerCompanyId || effectiveSubject.companyId;
  if (targetCompanyId !== effectiveSubject.companyId) {
    return finalize('DENY', 'TENANT_OUT_OF_SCOPE', 'Tài nguyên nằm ngoài doanh nghiệp được cấp quyền.', { spoofDetected });
  }
  if (res.resourceOwnerCompanyId && res.resourceOwnerCompanyId !== effectiveSubject.companyId) {
    return finalize('DENY', 'TENANT_OUT_OF_SCOPE', 'Chủ sở hữu tài nguyên không khớp doanh nghiệp hiện tại.', { spoofDetected });
  }

  if (effectiveSubject.allowedProjectIds && res.projectId) {
    if (!effectiveSubject.allowedProjectIds.includes(res.projectId)) {
      return finalize('DENY', 'PROJECT_OUT_OF_SCOPE', 'Dự án nằm ngoài phạm vi được giao cho chủ thể.', { spoofDetected });
    }
  } else if (effectiveSubject.allowedProjectIds && effectiveSubject.allowedProjectIds.length > 0 && !res.projectId) {
    return finalize('DENY', 'MISSING_CONTEXT', 'Thiếu projectId để đối chiếu phạm vi dự án.', { spoofDetected });
  }

  if (def.requiresSenderAccountId && !String(res.senderAccountId || '').trim()) {
    return finalize('DENY', 'MISSING_CONTEXT', `Hành động ${actionStr} yêu cầu định danh tài khoản gửi / Page (senderAccountId).`, { spoofDetected });
  }
  if (def.requiresTargetId && !String(res.targetId || '').trim()) {
    return finalize('DENY', 'MISSING_CONTEXT', `Hành động ${actionStr} yêu cầu định danh đích nhận (targetId).`, { spoofDetected });
  }

  if (
    effectiveSubject.allowedSenderAccountIds &&
    res.senderAccountId &&
    !effectiveSubject.allowedSenderAccountIds.includes(res.senderAccountId)
  ) {
    return finalize('DENY', 'ACCOUNT_OUT_OF_SCOPE', 'Tài khoản gửi / Fanpage nằm ngoài phạm vi được cấp quyền.', { spoofDetected });
  }

  if (res.forbiddenTargetIds && res.targetId && res.forbiddenTargetIds.includes(res.targetId)) {
    return finalize('DENY', 'TARGET_FORBIDDEN', 'Đích nhận nằm trong danh sách bị cấm thực thi.', { spoofDetected });
  }

  if (
    effectiveSubject.allowedTargetIds &&
    res.targetId &&
    !effectiveSubject.allowedTargetIds.includes(res.targetId)
  ) {
    return finalize('DENY', 'TARGET_OUT_OF_SCOPE', 'Đích nhận nằm ngoài danh sách đích được phép.', { spoofDetected });
  }

  // Stage 4: Emergency Stop (tri-state: active / inactive / unverified) + Business/Tool Permissions
  if (def.subjectToEmergencyStop && input.emergencyStopState === 'unverified') {
    return finalize(
      'DENY',
      'EMERGENCY_STATE_UNVERIFIED',
      'Không xác minh được trạng thái Dừng khẩn cấp từ cơ sở dữ liệu — chặn tác động ngoài theo nguyên tắc fail-closed.',
      { spoofDetected },
    );
  }
  if (def.subjectToEmergencyStop && (liveEmergency || input.emergencyStopState === 'active')) {
    return finalize(
      'DENY',
      'EMERGENCY_STOP_ACTIVE',
      'Hệ thống đang bật Dừng khẩn cấp — chặn mọi hành động gửi/đăng ra ngoài (không thể ghi đè bởi tự duyệt).',
      { spoofDetected },
    );
  }

  const requiredTool = res.tool || def.requiredTool;
  const hasWildcard = liveAllowedTools.includes('*');
  const hasTool = hasWildcard || liveAllowedTools.includes(requiredTool) || liveAllowedTools.includes(actionStr);
  if (!hasTool) {
    return finalize(
      'DENY',
      spoofDetected ? 'PRIVILEGE_ESCALATION_BLOCKED' : 'TOOL_NOT_ALLOWED',
      spoofDetected
        ? 'Phát hiện khai báo quyền/vai trò vượt quá bản ghi máy chủ — từ chối thực thi.'
        : `Chủ thể không có quyền sử dụng công cụ "${requiredTool}" cho hành động ${actionStr}.`,
      { spoofDetected },
    );
  }

  if (spoofDetected && input.untrustedClaims?.role && effectiveSubject.verifiedRole !== 'director') {
    return finalize(
      'DENY',
      'PRIVILEGE_ESCALATION_BLOCKED',
      'Client/prompt khai báo vai trò cao hơn bản ghi máy chủ — chặn nâng quyền trái phép.',
      { spoofDetected: true },
    );
  }

  // Browser/CLI without execution-time guard must be held (fail-safe)
  const guardAvailable = res.executorGuardAvailable ?? def.hasExecutionGuard;
  if (!guardAvailable) {
    return finalize(
      'DENY',
      'EXECUTOR_GUARD_REQUIRED',
      `Công cụ thực thi cho ${actionStr} chưa có chốt chặn tại điểm chạy — giữ ở trạng thái chặn an toàn.`,
      { spoofDetected },
    );
  }

  // Stage 5: Mandatory Version-Bound Approval Check (NEVER overrides DENY from Stages 1-4!)
  // F01: Version binding is MANDATORY for EVERY external action requiring approval (zero opt-in bypass!).
  // Full Auto Approval NEVER overrides missing snapshot, version mismatch, plan/legacy approval, or DENY.
  const approval = input.approval || {};
  const exemptByServerPolicy = isServerApprovalExempt(actionStr as PolicyAction, effectiveSubject, input.entryPoint);
  const baseRequiresApproval = !exemptByServerPolicy && (res.serverAutonomy === 'red' || def.defaultRequiresApproval);
  const needsApproval = def.isExternal
    ? baseRequiresApproval || Boolean(approval.requiresApproval)
    : approval.requiresApproval ?? baseRequiresApproval;

  if (def.isExternal) {
    // Always run leaked-internal-instruction check on ALL external actions (even server-exempt flows!)
    if (approval.currentSnapshot) {
      const binding = verifyExecutionApprovalBinding({
        approvalId: approval.approvalId,
        companyId: effectiveSubject.companyId,
        currentSnapshot: approval.currentSnapshot,
        approvedRecordOverride: approval.approvedRecordOverride,
        expectedEntityType: approval.expectedEntityType,
        expectedEntityId: approval.expectedEntityId,
        checkInternalLeak: true,
      });
      if (binding.reason_code === 'INTERNAL_INSTRUCTIONS_LEAKED') {
        return finalize('DENY', 'INTERNAL_INSTRUCTIONS_LEAKED', binding.message, {
          spoofDetected,
          approvalId: approval.approvalId,
        });
      }
      if (needsApproval && !binding.ok) {
        return finalize(binding.decision, binding.reason_code as PolicyReasonCode, binding.message, {
          spoofDetected,
          approvalId: approval.approvalId,
        });
      }
    } else if (needsApproval) {
      // F01: External action requiring approval WITHOUT a currentSnapshot -> MUST fail closed (APPROVAL_SNAPSHOT_MISSING)!
      return finalize(
        'REQUIRE_APPROVAL',
        'APPROVAL_SNAPSHOT_MISSING',
        'Hành động gửi/đăng ra ngoài bắt buộc phải có ảnh chụp phiên bản thực thi (execution snapshot) đã được phê duyệt.',
        { spoofDetected, approvalId: approval.approvalId },
      );
    }
  } else if (needsApproval) {
    const isApproved = approval.approvalStatus === 'approved' || Boolean(approval.fullAutoApproveEnabled);
    if (!isApproved) {
      return finalize(
        'REQUIRE_APPROVAL',
        'APPROVAL_REQUIRED',
        'Hành động hợp lệ trong phạm vi nhưng cần Giám đốc phê duyệt trước khi thực thi.',
        { spoofDetected, approvalId: approval.approvalId },
      );
    }
  }

  // Stage 6: Allowed — execution mode strictly obeys Step 05 Sandbox/DRY_RUN policy
  if (!envPolicy.allowRealSideEffects) {
    return finalize(
      'ALLOW',
      'ALLOWED_SIMULATED',
      `Được phép theo chính sách nghiệp vụ — thực thi qua adapter mô phỏng (${envPolicy.env}).`,
      { spoofDetected },
    );
  }

  return finalize(
    'ALLOW',
    'ALLOWED',
    'Được phép thực thi theo chính sách hiện hành.',
    { spoofDetected },
  );
}

/**
 * Unified Pre-Adapter Gate: combines Step 06 Policy Engine + Step 05 Sandbox Guard.
 * Guarantees:
 * - DENY or REQUIRE_APPROVAL -> 0 calls to BOTH real and simulated adapters.
 * - ALLOW in Sandbox/DRY_RUN -> ONLY simulatedAdapter called, 0 calls to realAdapter.
 * - ALLOW in Production (real mode) -> ONLY realAdapter called (never called in Sandbox!).
 */
export async function executeWithPolicyAndSandbox<T>(params: {
  policyInput: PolicyEvaluationInput;
  simulatedAdapter?: () => Promise<T> | T;
  realAdapter: () => Promise<T> | T;
  policyStore?: PolicyAuditStore;
  sandboxStore?: SandboxAuditStore;
}): Promise<{
  policy: PolicyEvaluationResult;
  executed: boolean;
  mode: PolicyExecutionMode;
  data?: T;
}> {
  const policy = evaluateExecutionPolicy(params.policyInput, params.policyStore ?? policyAuditStore);

  if (policy.decision !== 'ALLOW') {
    return {
      policy,
      executed: false,
      mode: policy.execution_mode,
    };
  }

  const sideEffect = decideSideEffect(
    {
      channel: policy.channel,
      action: params.policyInput.action,
      taskId: params.policyInput.resource?.taskId,
      runId: params.policyInput.resource?.runId,
      targetId: params.policyInput.resource?.targetId,
      traceId: policy.trace_id,
      emergencyStop: Boolean(params.policyInput.emergencyStopActive),
      hasPermission: true,
      hasSimulatedAdapter: Boolean(params.simulatedAdapter),
      policyOverride: params.policyInput.policyOverride,
    },
    params.sandboxStore ?? sandboxAuditStore,
  );

  if (sideEffect.decision === 'BLOCKED') {
    return {
      policy: {
        ...policy,
        decision: 'DENY',
        reason_code: 'ENV_BLOCKED',
        message: sideEffect.reason,
        execution_mode: 'blocked',
        recommended_task_status: 'BLOCKED',
      },
      executed: false,
      mode: 'blocked',
    };
  }

  if (sideEffect.decision === 'SIMULATED') {
    if (!params.simulatedAdapter) {
      return {
        policy: {
          ...policy,
          decision: 'DENY',
          reason_code: 'ENV_BLOCKED',
          message: 'Thiếu adapter mô phỏng — chặn theo nguyên tắc fail-closed.',
          execution_mode: 'blocked',
          recommended_task_status: 'BLOCKED',
        },
        executed: false,
        mode: 'blocked',
      };
    }
    const data = await params.simulatedAdapter();
    return {
      policy,
      executed: true,
      mode: 'simulated',
      data,
    };
  }

  const data = await params.realAdapter();
  return {
    policy,
    executed: true,
    mode: 'real',
    data,
  };
}
