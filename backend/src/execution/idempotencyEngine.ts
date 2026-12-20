/**
 * SOCGO AI CEO 2.0 — Step 08/48 (B08.1, B08.2, B08.3):
 * PostgreSQL Idempotency Engine, Atomic Quota/Cooldown/Budget Guard & Execution Lifecycle Control
 *
 * Pure PostgreSQL implementation (NO Redis/BullMQ):
 * - Server-generated deterministic Idempotency Key bound to:
 *   (company_id, action, channel, sender_account_id, target_id, approval_id, approval_digest, business_run_key).
 *   NEVER changes on retry or when a different Worker picks up the work!
 * - Concurrent Worker protection: UNIQUE(company_id, idempotency_key) + SELECT ... FOR UPDATE guarantees
 *   AT MOST ONE Worker executes the adapter; duplicate calls return cached result or in-flight/reconciliation status.
 * - Stale Worker fencing: every active execution receives a unique `execution_token`; `completeExecutionSlot`
 *   updates strictly `WHERE execution_token = $token AND status = 'executing'` so an old Worker waking up late
 *   CANNOT overwrite a newer Worker's state or result!
 * - Atomic Quota, Cooldown & Budget reservation inside the SAME PostgreSQL transaction (`SELECT ... FOR UPDATE`),
 *   preventing over-quota races across concurrent Workers and preventing double-charging on duplicate requests!
 * - Six canonical lifecycle states:
 *   `not_executed` | `executing` | `succeeded` | `failed_no_side_effect` | `unknown_result` | `pending_reconciliation`.
 * - Uncertain failures (timeout/network disconnect/worker crash) -> `unknown_result` + automatic Incident record,
 *   NEVER auto-retried until explicitly reconciled as `confirmed_not_sent` AND retry-authorized!
 * - Fail-closed on ANY database error when `config.databaseUrl` is configured (ZERO RAM fallback!).
 */
import crypto from 'node:crypto';
import type { PoolClient } from 'pg';
import { config } from '../config.js';
import { getPool } from '../db/pgClient.js';
import { AppError } from '../utils/errors.js';
import { readEmergencyStopState, type EmergencyStopState } from '../emergency/emergencyService.js';
import { isUuidString } from '../policy/approvalBinding.js';

export type ExecutionChannel = 'email' | 'zalo' | 'facebook' | 'youtube' | 'tiktok' | 'browser';

export type ExecutionLifecycleState =
  | 'not_executed'
  | 'executing'
  | 'succeeded'
  | 'failed_no_side_effect'
  | 'unknown_result'
  | 'pending_reconciliation';

export type ReconciliationDecision = '' | 'confirmed_sent' | 'confirmed_not_sent' | 'cancelled';

export interface ExecutionIdempotencyRecord {
  id: string;
  company_id: string;
  idempotency_key: string;
  action: string;
  channel: ExecutionChannel;
  sender_account_id: string;
  target_id: string;
  task_id: string | null;
  approval_id: string | null;
  approval_digest: string;
  entity_type: string;
  entity_id: string;
  business_run_key: string;
  status: ExecutionLifecycleState;
  execution_token: string;
  worker_id: string;
  attempt_no: number;
  quota_charged: boolean;
  quota_window_key: string;
  quota_cost_vnd: number;
  external_id: string;
  result_url: string;
  result_payload: Record<string, unknown>;
  evidence_json: Record<string, unknown>;
  error_code: string;
  error_message: string;
  started_at: string | null;
  finished_at: string | null;
  lease_expires_at: string | null;
  reconciled_status: ReconciliationDecision;
  reconciled_by_id: string;
  reconciled_by_name: string;
  reconciled_at: string | null;
  reconciled_note: string;
  retry_authorized_by_id: string;
  retry_authorized_by_name: string;
  retry_authorized_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface ExecutionQuotaRules {
  /** Daily max executions for this sender account (e.g. account.daily_limit / daily_post_limit) */
  accountDailyLimit?: number;
  /** Daily max executions across the entire channel for this company */
  channelDailyLimit?: number;
  /** Minimum cooldown in seconds between two executions on the same sender account */
  accountCooldownSec?: number;
  /** Monthly company budget ceiling in VND (0 or undefined = unchecked) */
  monthlyBudgetVnd?: number;
  /** Estimated cost in VND for this single execution */
  estimatedCostVnd?: number;
  /** Override date/time for deterministic local tests */
  nowMs?: number;
}

export interface ServerIdempotencyKeyInput {
  companyId: string;
  action: string;
  channel: ExecutionChannel;
  senderAccountId: string;
  targetId: string;
  approvalId?: string | null;
  approvalDigest?: string | null;
  businessRunKey: string;
}

/**
 * B08.1: Deterministic server-generated idempotency key.
 * Intentionally excludes workerId, attemptNo, and wall-clock timestamps so retries or
 * different Workers competing for the same logical execution ALWAYS map to the exact same key!
 */
export function buildServerIdempotencyKey(input: ServerIdempotencyKeyInput): string {
  const canonical = JSON.stringify({
    v: '2026.08.1',
    company_id: String(input.companyId || '').trim(),
    action: String(input.action || '').trim(),
    channel: String(input.channel || '').trim().toLowerCase(),
    sender_account_id: String(input.senderAccountId || '').trim(),
    target_id: String(input.targetId || '').trim(),
    approval_id: String(input.approvalId || '').trim(),
    approval_digest: String(input.approvalDigest || '').trim(),
    business_run_key: String(input.businessRunKey || '').trim(),
  });
  return `idem_${crypto.createHash('sha256').update(canonical, 'utf8').digest('hex')}`;
}

export function vnDayWindowKey(nowMs: number = Date.now()): string {
  return new Date(nowMs + 7 * 3600_000).toISOString().slice(0, 10);
}

export function vnMonthWindowKey(nowMs: number = Date.now()): string {
  return new Date(nowMs + 7 * 3600_000).toISOString().slice(0, 7);
}

/**
 * B08.3: Classifies an execution failure into definite pre-send failure (`failed_no_side_effect`)
 * vs uncertain post-request failure (`unknown_result`). Defaults CONSERVATIVELY to `unknown_result`
 * whenever there is ANY doubt that an external API call may have succeeded!
 */
export function classifyTransportFailure(err: unknown): {
  state: 'failed_no_side_effect' | 'unknown_result';
  reasonCode: string;
  message: string;
} {
  const msg = err instanceof Error ? err.message : String(err || 'Lỗi thực thi không xác định');
  const code =
    err && typeof err === 'object' && 'code' in err && typeof (err as { code?: unknown }).code === 'string'
      ? String((err as { code: string }).code)
      : '';
  const isTimeoutFlag =
    Boolean(err && typeof err === 'object' && 'isTimeout' in err && (err as { isTimeout?: unknown }).isTimeout === true);

  // Explicit network / timeout / gateway uncertainty -> ALWAYS unknown_result (NEVER auto-retry!)
  if (
    isTimeoutFlag ||
    /\b(ETIMEDOUT|ECONNRESET|ECONNABORTED|EPIPE|ENOTFOUND|EAI_AGAIN|UND_ERR_HEADERS_TIMEOUT|UND_ERR_BODY_TIMEOUT|AbortError)\b/i.test(
      `${code} ${msg}`,
    ) ||
    /quá thời gian|timeout|timed out|không kết nối được|socket hang up|network|502|503|504|gateway/i.test(msg)
  ) {
    return {
      state: 'unknown_result',
      reasonCode: 'NETWORK_OR_TIMEOUT_UNCERTAIN',
      message: msg,
    };
  }

  // Definite local/policy/validation/auth rejections BEFORE external side-effect occurred -> failed_no_side_effect
  if (
    [
      'VALIDATION_ERROR',
      'APPROVAL_REQUIRED',
      'APPROVAL_VERSION_MISMATCH',
      'INTERNAL_INSTRUCTIONS_LEAKED',
      'PERMISSION_REVOKED',
      'ACCOUNT_OUT_OF_SCOPE',
      'EMERGENCY_STOP_ACTIVE',
      'EMERGENCY_STATE_UNVERIFIED',
      'MEDIA_FILE_UNVERIFIABLE',
      'QUOTA_EXCEEDED',
      'COOLDOWN_ACTIVE',
      'BUDGET_EXCEEDED',
      'FB_TOKEN_INVALID',
      'INVALID_STATE',
    ].includes(code) ||
    /chặn |đang chờ phê duyệt|không tìm thấy tệp|chưa cấu hình|token không hợp lệ|quyền đăng nhập.*hết hạn|HTTP 400|HTTP 401|HTTP 403/i.test(
      msg,
    )
  ) {
    return {
      state: 'failed_no_side_effect',
      reasonCode: code || 'PRE_SEND_REJECTED',
      message: msg,
    };
  }

  // Conservative default: if error occurred during/after external API call and is not clearly pre-send -> unknown_result!
  return {
    state: 'unknown_result',
    reasonCode: code || 'UNCERTAIN_EXECUTION_ERROR',
    message: msg,
  };
}

export interface AcquireSlotParams extends ServerIdempotencyKeyInput {
  taskId?: string | null;
  entityType?: string;
  entityId?: string;
  workerId: string;
  leaseTtlMs?: number;
  quota?: ExecutionQuotaRules;
  /** Must ONLY be true when explicitly re-executing after Director confirmed_not_sent & authorized retry */
  allowAuthorizedRetry?: boolean;
}

export type AcquireSlotResult =
  | {
      acquired: true;
      outcome: 'ACQUIRED';
      record: ExecutionIdempotencyRecord;
      executionToken: string;
    }
  | {
      acquired: false;
      outcome:
        | 'DUPLICATE_SUCCEEDED'
        | 'IN_FLIGHT_DUPLICATE'
        | 'RECONCILIATION_REQUIRED'
        | 'QUOTA_EXCEEDED'
        | 'COOLDOWN_ACTIVE'
        | 'BUDGET_EXCEEDED';
      record?: ExecutionIdempotencyRecord;
      cachedResult?: Record<string, unknown>;
      reason_code: string;
      message: string;
    };

export interface CompleteSlotParams {
  companyId: string;
  idempotencyKey: string;
  executionToken: string;
  status: 'succeeded' | 'failed_no_side_effect' | 'unknown_result' | 'pending_reconciliation';
  externalId?: string;
  resultUrl?: string;
  resultPayload?: Record<string, unknown>;
  evidence?: Record<string, unknown>;
  errorCode?: string;
  errorMessage?: string;
  incidentSeverity?: 'low' | 'medium' | 'high' | 'critical';
  nowMs?: number;
}

export interface CompleteSlotResult {
  applied: boolean;
  staleWorkerRejected?: boolean;
  record?: ExecutionIdempotencyRecord;
  incidentId?: string;
}

function normalizeDbRow(r: Record<string, unknown>): ExecutionIdempotencyRecord {
  const toIso = (v: unknown): string | null => {
    if (!v) return null;
    if (v instanceof Date) return v.toISOString();
    return String(v);
  };
  return {
    id: String(r.id),
    company_id: String(r.company_id),
    idempotency_key: String(r.idempotency_key),
    action: String(r.action),
    channel: r.channel as ExecutionChannel,
    sender_account_id: String(r.sender_account_id || ''),
    target_id: String(r.target_id || ''),
    task_id: r.task_id ? String(r.task_id) : null,
    approval_id: r.approval_id ? String(r.approval_id) : null,
    approval_digest: String(r.approval_digest || ''),
    entity_type: String(r.entity_type || ''),
    entity_id: String(r.entity_id || ''),
    business_run_key: String(r.business_run_key || ''),
    status: r.status as ExecutionLifecycleState,
    execution_token: String(r.execution_token || ''),
    worker_id: String(r.worker_id || ''),
    attempt_no: Number(r.attempt_no || 1),
    quota_charged: Boolean(r.quota_charged),
    quota_window_key: String(r.quota_window_key || ''),
    quota_cost_vnd: Number(r.quota_cost_vnd || 0),
    external_id: String(r.external_id || ''),
    result_url: String(r.result_url || ''),
    result_payload:
      r.result_payload && typeof r.result_payload === 'object'
        ? (r.result_payload as Record<string, unknown>)
        : {},
    evidence_json:
      r.evidence_json && typeof r.evidence_json === 'object'
        ? (r.evidence_json as Record<string, unknown>)
        : {},
    error_code: String(r.error_code || ''),
    error_message: String(r.error_message || ''),
    started_at: toIso(r.started_at),
    finished_at: toIso(r.finished_at),
    lease_expires_at: toIso(r.lease_expires_at),
    reconciled_status: (String(r.reconciled_status || '') as ReconciliationDecision) || '',
    reconciled_by_id: String(r.reconciled_by_id || ''),
    reconciled_by_name: String(r.reconciled_by_name || ''),
    reconciled_at: toIso(r.reconciled_at),
    reconciled_note: String(r.reconciled_note || ''),
    retry_authorized_by_id: String(r.retry_authorized_by_id || ''),
    retry_authorized_by_name: String(r.retry_authorized_by_name || ''),
    retry_authorized_at: toIso(r.retry_authorized_at),
    created_at: toIso(r.created_at) || new Date().toISOString(),
    updated_at: toIso(r.updated_at) || new Date().toISOString(),
  };
}

// =============================================================================
// IN-MEMORY STORE (ONLY used when !config.databaseUrl in isolated unit tests;
// NEVER used as fallback when config.databaseUrl IS configured!)
// =============================================================================
interface MemoryQuotaEntry {
  used_count: number;
  used_budget_vnd: number;
  last_executed_at: number | null;
}

export interface MemoryIncidentEntry {
  id: string;
  company_id: string;
  idempotency_id: string | null;
  idempotency_key: string;
  channel: ExecutionChannel;
  action: string;
  task_id: string | null;
  approval_id: string | null;
  entity_type: string;
  entity_id: string;
  sender_account_id: string;
  target_id: string;
  attempt_no: number;
  execution_state: ExecutionLifecycleState;
  incident_status: 'open' | 'reconciled_sent' | 'reconciled_not_sent' | 'retry_approved' | 'resolved' | 'cancelled';
  severity: 'low' | 'medium' | 'high' | 'critical';
  reason_code: string;
  summary: string;
  evidence_json: Record<string, unknown>;
  reconciled_by_id: string;
  reconciled_by_name: string;
  reconciled_at: string | null;
  reconciled_note: string;
  retry_authorized_by_id: string;
  retry_authorized_by_name: string;
  retry_authorized_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface MemoryIncidentAuditEntry {
  id: string;
  company_id: string;
  incident_id: string;
  actor_id: string;
  actor_name: string;
  actor_role: string;
  action: string;
  previous_status: string;
  next_status: string;
  note: string;
  metadata: Record<string, unknown>;
  created_at: string;
}

class MemoryExecutionControlStore {
  records = new Map<string, ExecutionIdempotencyRecord>();
  quotas = new Map<string, MemoryQuotaEntry>();
  incidents = new Map<string, MemoryIncidentEntry>();
  auditLogs: MemoryIncidentAuditEntry[] = [];

  recordKey(companyId: string, idemKey: string): string {
    return `${companyId}::${idemKey}`;
  }

  quotaKey(companyId: string, scopeType: string, scopeKey: string, windowKey: string): string {
    return `${companyId}::${scopeType}::${scopeKey}::${windowKey}`;
  }

  clear(): void {
    this.records.clear();
    this.quotas.clear();
    this.incidents.clear();
    this.auditLogs = [];
  }
}

export const memoryExecutionControlStore = new MemoryExecutionControlStore();

// =============================================================================
// ATOMIC QUOTA / COOLDOWN / BUDGET RESERVATION (PostgreSQL TX + Memory)
// =============================================================================

async function reserveQuotaInPgTx(
  client: PoolClient,
  args: {
    companyId: string;
    channel: ExecutionChannel;
    senderAccountId: string;
    quota?: ExecutionQuotaRules;
  },
): Promise<{
  ok: true;
  charged: boolean;
  dayWindow: string;
  costVnd: number;
} | {
  ok: false;
  outcome: 'QUOTA_EXCEEDED' | 'COOLDOWN_ACTIVE' | 'BUDGET_EXCEEDED';
  reason_code: string;
  message: string;
}> {
  const q = args.quota;
  if (!q) return { ok: true, charged: false, dayWindow: '', costVnd: 0 };
  const nowMs = q.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const dayWindow = vnDayWindowKey(nowMs);
  const monthWindow = vnMonthWindowKey(nowMs);
  const accScopeKey = `${args.channel}:${args.senderAccountId}`;
  const chScopeKey = args.channel;
  const costVnd = Math.max(0, Math.round(q.estimatedCostVnd || 0));

  const hasAccountCheck =
    (typeof q.accountDailyLimit === 'number' && q.accountDailyLimit > 0) ||
    (typeof q.accountCooldownSec === 'number' && q.accountCooldownSec > 0);
  const hasChannelCheck = typeof q.channelDailyLimit === 'number' && q.channelDailyLimit > 0;
  const hasBudgetCheck = typeof q.monthlyBudgetVnd === 'number' && q.monthlyBudgetVnd > 0 && costVnd > 0;

  if (!hasAccountCheck && !hasChannelCheck && !hasBudgetCheck) {
    return { ok: true, charged: false, dayWindow: '', costVnd: 0 };
  }

  // 1. Account daily limit + cooldown check with row-level FOR UPDATE lock
  if (hasAccountCheck) {
    await client.query(
      `INSERT INTO public.execution_quota_counters (company_id, scope_type, scope_key, window_key, used_count, used_budget_vnd)
       VALUES ($1, 'account', $2, $3, 0, 0)
       ON CONFLICT (company_id, scope_type, scope_key, window_key) DO NOTHING`,
      [args.companyId, accScopeKey, dayWindow],
    );
    const accRes = await client.query<{ used_count: number; last_executed_at: string | Date | null }>(
      `SELECT used_count, last_executed_at
         FROM public.execution_quota_counters
        WHERE company_id=$1 AND scope_type='account' AND scope_key=$2 AND window_key=$3
        FOR UPDATE`,
      [args.companyId, accScopeKey, dayWindow],
    );
    const row = accRes.rows[0];
    if (typeof q.accountDailyLimit === 'number' && q.accountDailyLimit > 0 && Number(row.used_count) >= q.accountDailyLimit) {
      return {
        ok: false,
        outcome: 'QUOTA_EXCEEDED',
        reason_code: 'ACCOUNT_DAILY_QUOTA_EXCEEDED',
        message: `Tài khoản ${accScopeKey} đã chạm hạn mức ngày (${row.used_count}/${q.accountDailyLimit}).`,
      };
    }
    if (typeof q.accountCooldownSec === 'number' && q.accountCooldownSec > 0 && row.last_executed_at) {
      const lastMs =
        row.last_executed_at instanceof Date
          ? row.last_executed_at.getTime()
          : new Date(String(row.last_executed_at)).getTime();
      const elapsedSec = (nowMs - lastMs) / 1000;
      if (elapsedSec < q.accountCooldownSec) {
        return {
          ok: false,
          outcome: 'COOLDOWN_ACTIVE',
          reason_code: 'ACCOUNT_COOLDOWN_ACTIVE',
          message: `Tài khoản ${accScopeKey} đang trong thời gian giãn cách (${Math.ceil(q.accountCooldownSec - elapsedSec)}s còn lại).`,
        };
      }
    }
  }

  // 2. Channel daily limit with FOR UPDATE lock
  if (hasChannelCheck) {
    await client.query(
      `INSERT INTO public.execution_quota_counters (company_id, scope_type, scope_key, window_key, used_count, used_budget_vnd)
       VALUES ($1, 'channel', $2, $3, 0, 0)
       ON CONFLICT (company_id, scope_type, scope_key, window_key) DO NOTHING`,
      [args.companyId, chScopeKey, dayWindow],
    );
    const chRes = await client.query<{ used_count: number }>(
      `SELECT used_count
         FROM public.execution_quota_counters
        WHERE company_id=$1 AND scope_type='channel' AND scope_key=$2 AND window_key=$3
        FOR UPDATE`,
      [args.companyId, chScopeKey, dayWindow],
    );
    const used = Number(chRes.rows[0].used_count);
    if (used >= q.channelDailyLimit!) {
      return {
        ok: false,
        outcome: 'QUOTA_EXCEEDED',
        reason_code: 'CHANNEL_DAILY_QUOTA_EXCEEDED',
        message: `Kênh ${args.channel} đã chạm hạn mức ngày (${used}/${q.channelDailyLimit}).`,
      };
    }
  }

  // 3. Monthly company budget check with FOR UPDATE lock
  if (hasBudgetCheck) {
    await client.query(
      `INSERT INTO public.execution_quota_counters (company_id, scope_type, scope_key, window_key, used_count, used_budget_vnd)
       VALUES ($1, 'budget', 'company', $2, 0, 0)
       ON CONFLICT (company_id, scope_type, scope_key, window_key) DO NOTHING`,
      [args.companyId, monthWindow],
    );
    const bRes = await client.query<{ used_budget_vnd: string | number }>(
      `SELECT used_budget_vnd
         FROM public.execution_quota_counters
        WHERE company_id=$1 AND scope_type='budget' AND scope_key='company' AND window_key=$2
        FOR UPDATE`,
      [args.companyId, monthWindow],
    );
    const usedVnd = Number(bRes.rows[0].used_budget_vnd || 0);
    if (usedVnd + costVnd > q.monthlyBudgetVnd!) {
      return {
        ok: false,
        outcome: 'BUDGET_EXCEEDED',
        reason_code: 'MONTHLY_BUDGET_EXCEEDED',
        message: `Vượt ngân sách tháng đã cấu hình (${usedVnd + costVnd} / ${q.monthlyBudgetVnd} VND).`,
      };
    }
  }

  // All checks passed inside TX -> increment counters atomically!
  if (hasAccountCheck) {
    await client.query(
      `UPDATE public.execution_quota_counters
          SET used_count = used_count + 1, last_executed_at = $4, updated_at = NOW()
        WHERE company_id=$1 AND scope_type='account' AND scope_key=$2 AND window_key=$3`,
      [args.companyId, accScopeKey, dayWindow, nowIso],
    );
  }
  if (hasChannelCheck) {
    await client.query(
      `UPDATE public.execution_quota_counters
          SET used_count = used_count + 1, last_executed_at = $4, updated_at = NOW()
        WHERE company_id=$1 AND scope_type='channel' AND scope_key=$2 AND window_key=$3`,
      [args.companyId, chScopeKey, dayWindow, nowIso],
    );
  }
  if (hasBudgetCheck) {
    await client.query(
      `UPDATE public.execution_quota_counters
          SET used_count = used_count + 1, used_budget_vnd = used_budget_vnd + $3, last_executed_at = $4, updated_at = NOW()
        WHERE company_id=$1 AND scope_type='budget' AND scope_key='company' AND window_key=$2`,
      [args.companyId, monthWindow, costVnd, nowIso],
    );
  }

  return { ok: true, charged: true, dayWindow, costVnd };
}

async function refundQuotaInPgTx(
  client: PoolClient,
  rec: ExecutionIdempotencyRecord,
): Promise<void> {
  if (!rec.quota_charged || !rec.quota_window_key) return;
  const dayWindow = rec.quota_window_key;
  const monthWindow = dayWindow.slice(0, 7);
  const accScopeKey = `${rec.channel}:${rec.sender_account_id}`;

  await client.query(
    `UPDATE public.execution_quota_counters
        SET used_count = GREATEST(0, used_count - 1), updated_at = NOW()
      WHERE company_id=$1 AND scope_type='account' AND scope_key=$2 AND window_key=$3`,
    [rec.company_id, accScopeKey, dayWindow],
  );
  await client.query(
    `UPDATE public.execution_quota_counters
        SET used_count = GREATEST(0, used_count - 1), updated_at = NOW()
      WHERE company_id=$1 AND scope_type='channel' AND scope_key=$2 AND window_key=$3`,
    [rec.company_id, rec.channel, dayWindow],
  );
  if (rec.quota_cost_vnd > 0) {
    await client.query(
      `UPDATE public.execution_quota_counters
          SET used_count = GREATEST(0, used_count - 1),
              used_budget_vnd = GREATEST(0, used_budget_vnd - $3),
              updated_at = NOW()
        WHERE company_id=$1 AND scope_type='budget' AND scope_key='company' AND window_key=$2`,
      [rec.company_id, monthWindow, rec.quota_cost_vnd],
    );
  }
}

function reserveQuotaInMemory(args: {
  companyId: string;
  channel: ExecutionChannel;
  senderAccountId: string;
  quota?: ExecutionQuotaRules;
}): {
  ok: true;
  charged: boolean;
  dayWindow: string;
  costVnd: number;
} | {
  ok: false;
  outcome: 'QUOTA_EXCEEDED' | 'COOLDOWN_ACTIVE' | 'BUDGET_EXCEEDED';
  reason_code: string;
  message: string;
} {
  const q = args.quota;
  if (!q) return { ok: true, charged: false, dayWindow: '', costVnd: 0 };
  const nowMs = q.nowMs ?? Date.now();
  const dayWindow = vnDayWindowKey(nowMs);
  const monthWindow = vnMonthWindowKey(nowMs);
  const accScopeKey = `${args.channel}:${args.senderAccountId}`;
  const costVnd = Math.max(0, Math.round(q.estimatedCostVnd || 0));

  const hasAccountCheck =
    (typeof q.accountDailyLimit === 'number' && q.accountDailyLimit > 0) ||
    (typeof q.accountCooldownSec === 'number' && q.accountCooldownSec > 0);
  const hasChannelCheck = typeof q.channelDailyLimit === 'number' && q.channelDailyLimit > 0;
  const hasBudgetCheck = typeof q.monthlyBudgetVnd === 'number' && q.monthlyBudgetVnd > 0 && costVnd > 0;
  if (!hasAccountCheck && !hasChannelCheck && !hasBudgetCheck) {
    return { ok: true, charged: false, dayWindow: '', costVnd: 0 };
  }

  const accKey = memoryExecutionControlStore.quotaKey(args.companyId, 'account', accScopeKey, dayWindow);
  const accCur = memoryExecutionControlStore.quotas.get(accKey) || { used_count: 0, used_budget_vnd: 0, last_executed_at: null };
  if (typeof q.accountDailyLimit === 'number' && q.accountDailyLimit > 0 && accCur.used_count >= q.accountDailyLimit) {
    return {
      ok: false,
      outcome: 'QUOTA_EXCEEDED',
      reason_code: 'ACCOUNT_DAILY_QUOTA_EXCEEDED',
      message: `Tài khoản ${accScopeKey} đã chạm hạn mức ngày (${accCur.used_count}/${q.accountDailyLimit}).`,
    };
  }
  if (typeof q.accountCooldownSec === 'number' && q.accountCooldownSec > 0 && accCur.last_executed_at !== null) {
    const elapsedSec = (nowMs - accCur.last_executed_at) / 1000;
    if (elapsedSec < q.accountCooldownSec) {
      return {
        ok: false,
        outcome: 'COOLDOWN_ACTIVE',
        reason_code: 'ACCOUNT_COOLDOWN_ACTIVE',
        message: `Tài khoản ${accScopeKey} đang trong thời gian giãn cách (${Math.ceil(q.accountCooldownSec - elapsedSec)}s còn lại).`,
      };
    }
  }

  const chKey = memoryExecutionControlStore.quotaKey(args.companyId, 'channel', args.channel, dayWindow);
  const chCur = memoryExecutionControlStore.quotas.get(chKey) || { used_count: 0, used_budget_vnd: 0, last_executed_at: null };
  if (hasChannelCheck && chCur.used_count >= q.channelDailyLimit!) {
    return {
      ok: false,
      outcome: 'QUOTA_EXCEEDED',
      reason_code: 'CHANNEL_DAILY_QUOTA_EXCEEDED',
      message: `Kênh ${args.channel} đã chạm hạn mức ngày (${chCur.used_count}/${q.channelDailyLimit}).`,
    };
  }

  const bKey = memoryExecutionControlStore.quotaKey(args.companyId, 'budget', 'company', monthWindow);
  const bCur = memoryExecutionControlStore.quotas.get(bKey) || { used_count: 0, used_budget_vnd: 0, last_executed_at: null };
  if (hasBudgetCheck && bCur.used_budget_vnd + costVnd > q.monthlyBudgetVnd!) {
    return {
      ok: false,
      outcome: 'BUDGET_EXCEEDED',
      reason_code: 'MONTHLY_BUDGET_EXCEEDED',
      message: `Vượt ngân sách tháng đã cấu hình (${bCur.used_budget_vnd + costVnd} / ${q.monthlyBudgetVnd} VND).`,
    };
  }

  if (hasAccountCheck) {
    memoryExecutionControlStore.quotas.set(accKey, {
      used_count: accCur.used_count + 1,
      used_budget_vnd: accCur.used_budget_vnd,
      last_executed_at: nowMs,
    });
  }
  if (hasChannelCheck) {
    memoryExecutionControlStore.quotas.set(chKey, {
      used_count: chCur.used_count + 1,
      used_budget_vnd: chCur.used_budget_vnd,
      last_executed_at: nowMs,
    });
  }
  if (hasBudgetCheck) {
    memoryExecutionControlStore.quotas.set(bKey, {
      used_count: bCur.used_count + 1,
      used_budget_vnd: bCur.used_budget_vnd + costVnd,
      last_executed_at: nowMs,
    });
  }

  return { ok: true, charged: true, dayWindow, costVnd };
}

function refundQuotaInMemory(rec: ExecutionIdempotencyRecord): void {
  if (!rec.quota_charged || !rec.quota_window_key) return;
  const dayWindow = rec.quota_window_key;
  const monthWindow = dayWindow.slice(0, 7);
  const accScopeKey = `${rec.channel}:${rec.sender_account_id}`;
  const accKey = memoryExecutionControlStore.quotaKey(rec.company_id, 'account', accScopeKey, dayWindow);
  const accCur = memoryExecutionControlStore.quotas.get(accKey);
  if (accCur) accCur.used_count = Math.max(0, accCur.used_count - 1);

  const chKey = memoryExecutionControlStore.quotaKey(rec.company_id, 'channel', rec.channel, dayWindow);
  const chCur = memoryExecutionControlStore.quotas.get(chKey);
  if (chCur) chCur.used_count = Math.max(0, chCur.used_count - 1);

  if (rec.quota_cost_vnd > 0) {
    const bKey = memoryExecutionControlStore.quotaKey(rec.company_id, 'budget', 'company', monthWindow);
    const bCur = memoryExecutionControlStore.quotas.get(bKey);
    if (bCur) {
      bCur.used_count = Math.max(0, bCur.used_count - 1);
      bCur.used_budget_vnd = Math.max(0, bCur.used_budget_vnd - rec.quota_cost_vnd);
    }
  }
}

async function openIncidentInPgTx(
  client: PoolClient,
  args: {
    rec: ExecutionIdempotencyRecord;
    reasonCode: string;
    summary: string;
    severity?: 'low' | 'medium' | 'high' | 'critical';
    evidence?: Record<string, unknown>;
  },
): Promise<string> {
  const existing = await client.query<{ id: string }>(
    `SELECT id FROM public.execution_incidents
      WHERE company_id=$1 AND idempotency_key=$2 AND incident_status='open'
      ORDER BY created_at DESC LIMIT 1`,
    [args.rec.company_id, args.rec.idempotency_key],
  );
  if (existing.rows[0]) {
    const id = existing.rows[0].id;
    await client.query(
      `UPDATE public.execution_incidents
          SET execution_state=$2, attempt_no=$3, reason_code=$4, summary=$5,
              evidence_json=$6::jsonb, updated_at=NOW()
        WHERE id=$1`,
      [
        id,
        args.rec.status,
        args.rec.attempt_no,
        args.reasonCode,
        args.summary.slice(0, 1000),
        JSON.stringify(args.evidence || args.rec.evidence_json || {}),
      ],
    );
    return id;
  }

  const ins = await client.query<{ id: string }>(
    `INSERT INTO public.execution_incidents
      (company_id, idempotency_id, idempotency_key, channel, action, task_id, approval_id,
       entity_type, entity_id, sender_account_id, target_id, attempt_no, execution_state,
       incident_status, severity, reason_code, summary, evidence_json)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'open',$14,$15,$16,$17::jsonb)
     RETURNING id`,
    [
      args.rec.company_id,
      isUuidString(args.rec.id) ? args.rec.id : null,
      args.rec.idempotency_key,
      args.rec.channel,
      args.rec.action,
      isUuidString(args.rec.task_id) ? args.rec.task_id : null,
      isUuidString(args.rec.approval_id) ? args.rec.approval_id : null,
      args.rec.entity_type,
      args.rec.entity_id,
      args.rec.sender_account_id,
      args.rec.target_id,
      args.rec.attempt_no,
      args.rec.status,
      args.severity || 'high',
      args.reasonCode,
      args.summary.slice(0, 1000),
      JSON.stringify(args.evidence || args.rec.evidence_json || {}),
    ],
  );
  const incidentId = ins.rows[0].id;
  await client.query(
    `INSERT INTO public.execution_incident_audit_logs
      (company_id, incident_id, actor_id, actor_name, actor_role, action, previous_status, next_status, note, metadata)
     VALUES ($1,$2,'system','Execution Control Engine','system','incident_created','',$3,$4,$5::jsonb)`,
    [
      args.rec.company_id,
      incidentId,
      'open',
      args.summary.slice(0, 1000),
      JSON.stringify({
        reason_code: args.reasonCode,
        execution_state: args.rec.status,
        attempt_no: args.rec.attempt_no,
        idempotency_key: args.rec.idempotency_key,
      }),
    ],
  );
  return incidentId;
}

function openIncidentInMemory(args: {
  rec: ExecutionIdempotencyRecord;
  reasonCode: string;
  summary: string;
  severity?: 'low' | 'medium' | 'high' | 'critical';
  evidence?: Record<string, unknown>;
}): string {
  for (const inc of memoryExecutionControlStore.incidents.values()) {
    if (
      inc.company_id === args.rec.company_id &&
      inc.idempotency_key === args.rec.idempotency_key &&
      inc.incident_status === 'open'
    ) {
      inc.execution_state = args.rec.status;
      inc.attempt_no = args.rec.attempt_no;
      inc.reason_code = args.reasonCode;
      inc.summary = args.summary.slice(0, 1000);
      inc.evidence_json = args.evidence || args.rec.evidence_json || {};
      inc.updated_at = new Date().toISOString();
      return inc.id;
    }
  }
  const id = crypto.randomUUID();
  const nowIso = new Date().toISOString();
  memoryExecutionControlStore.incidents.set(id, {
    id,
    company_id: args.rec.company_id,
    idempotency_id: args.rec.id,
    idempotency_key: args.rec.idempotency_key,
    channel: args.rec.channel,
    action: args.rec.action,
    task_id: args.rec.task_id,
    approval_id: args.rec.approval_id,
    entity_type: args.rec.entity_type,
    entity_id: args.rec.entity_id,
    sender_account_id: args.rec.sender_account_id,
    target_id: args.rec.target_id,
    attempt_no: args.rec.attempt_no,
    execution_state: args.rec.status,
    incident_status: 'open',
    severity: args.severity || 'high',
    reason_code: args.reasonCode,
    summary: args.summary.slice(0, 1000),
    evidence_json: args.evidence || args.rec.evidence_json || {},
    reconciled_by_id: '',
    reconciled_by_name: '',
    reconciled_at: null,
    reconciled_note: '',
    retry_authorized_by_id: '',
    retry_authorized_by_name: '',
    retry_authorized_at: null,
    created_at: nowIso,
    updated_at: nowIso,
  });
  memoryExecutionControlStore.auditLogs.push({
    id: crypto.randomUUID(),
    company_id: args.rec.company_id,
    incident_id: id,
    actor_id: 'system',
    actor_name: 'Execution Control Engine',
    actor_role: 'system',
    action: 'incident_created',
    previous_status: '',
    next_status: 'open',
    note: args.summary.slice(0, 1000),
    metadata: {
      reason_code: args.reasonCode,
      execution_state: args.rec.status,
      attempt_no: args.rec.attempt_no,
      idempotency_key: args.rec.idempotency_key,
    },
    created_at: nowIso,
  });
  return id;
}

// =============================================================================
// PUBLIC API: acquireExecutionSlot / completeExecutionSlot / recoverStale
// =============================================================================

/**
 * B08.1 + B08.2 + B08.3: Atomically acquires an execution slot + reserves quota/cooldown/budget.
 * - Uses PostgreSQL transaction (`BEGIN ... COMMIT`) whenever `config.databaseUrl` is set.
 * - Fails CLOSED on ANY DB error (throws `EXECUTION_DB_ERROR`, ZERO RAM fallback!).
 */
export async function acquireExecutionSlot(params: AcquireSlotParams): Promise<AcquireSlotResult> {
  const idempotencyKey = buildServerIdempotencyKey(params);
  const nowMs = params.quota?.nowMs ?? Date.now();
  const leaseTtlMs = Math.max(5_000, params.leaseTtlMs ?? 120_000);
  const nowIso = new Date(nowMs).toISOString();
  const leaseExpIso = new Date(nowMs + leaseTtlMs).toISOString();
  const executionToken = `exec_${crypto.randomBytes(20).toString('hex')}`;

  if (config.databaseUrl) {
    let client: PoolClient;
    try {
      client = await getPool().connect();
    } catch (err) {
      throw new AppError(
        `Chặn thực thi (EXECUTION_DB_ERROR): Không kết nối được PostgreSQL để kiểm soát chống trùng & hạn mức (${err instanceof Error ? err.message : String(err)}).`,
        503,
        'EXECUTION_DB_ERROR',
      );
    }

    try {
      await client.query('BEGIN');
      // Attempt atomic first-claim insert
      const ins = await client.query<Record<string, unknown>>(
        `INSERT INTO public.execution_idempotency_records
          (company_id, idempotency_key, action, channel, sender_account_id, target_id,
           task_id, approval_id, approval_digest, entity_type, entity_id, business_run_key,
           status, execution_token, worker_id, attempt_no, started_at, lease_expires_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'executing',$13,$14,1,$15,$16)
         ON CONFLICT (company_id, idempotency_key) DO NOTHING
         RETURNING *`,
        [
          params.companyId,
          idempotencyKey,
          params.action,
          params.channel,
          params.senderAccountId,
          params.targetId,
          isUuidString(params.taskId) ? params.taskId : null,
          isUuidString(params.approvalId) ? params.approvalId : null,
          String(params.approvalDigest || ''),
          String(params.entityType || ''),
          String(params.entityId || ''),
          params.businessRunKey,
          executionToken,
          params.workerId,
          nowIso,
          leaseExpIso,
        ],
      );

      if (ins.rows.length === 1) {
        // We won the first-time slot -> reserve quota/cooldown/budget inside SAME transaction!
        const qRes = await reserveQuotaInPgTx(client, {
          companyId: params.companyId,
          channel: params.channel,
          senderAccountId: params.senderAccountId,
          quota: params.quota,
        });
        if (!qRes.ok) {
          await client.query('ROLLBACK');
          return {
            acquired: false,
            outcome: qRes.outcome,
            reason_code: qRes.reason_code,
            message: qRes.message,
          };
        }
        let rec = normalizeDbRow(ins.rows[0]);
        if (qRes.charged) {
          const updQ = await client.query<Record<string, unknown>>(
            `UPDATE public.execution_idempotency_records
                SET quota_charged=TRUE, quota_window_key=$2, quota_cost_vnd=$3, updated_at=NOW()
              WHERE id=$1 RETURNING *`,
            [rec.id, qRes.dayWindow, qRes.costVnd],
          );
          rec = normalizeDbRow(updQ.rows[0]);
        }
        await client.query('COMMIT');
        return { acquired: true, outcome: 'ACQUIRED', record: rec, executionToken };
      }

      // Conflict: row already exists -> lock it FOR UPDATE to inspect exact authoritative state!
      const sel = await client.query<Record<string, unknown>>(
        `SELECT * FROM public.execution_idempotency_records
          WHERE company_id=$1 AND idempotency_key=$2
          FOR UPDATE`,
        [params.companyId, idempotencyKey],
      );
      if (sel.rows.length === 0) {
        await client.query('ROLLBACK');
        throw new AppError('Không đọc được bản ghi chống trùng sau khi phát hiện xung đột.', 503, 'EXECUTION_DB_ERROR');
      }
      const existing = normalizeDbRow(sel.rows[0]);

      if (existing.status === 'succeeded') {
        await client.query('COMMIT');
        return {
          acquired: false,
          outcome: 'DUPLICATE_SUCCEEDED',
          record: existing,
          cachedResult: existing.result_payload,
          reason_code: 'IDEMPOTENT_ALREADY_SUCCEEDED',
          message: 'Yêu cầu đã thực thi thành công trước đó — trả lại kết quả đã ghi nhận, không gửi/đăng lại.',
        };
      }

      if (existing.status === 'executing') {
        const expMs = existing.lease_expires_at ? new Date(existing.lease_expires_at).getTime() : Infinity;
        if (Number.isFinite(expMs) && expMs <= nowMs) {
          // Lease expired mid-flight -> NEVER auto-retry! Transition to unknown_result + open incident!
          const staleMsg = `Worker "${existing.worker_id}" quá hạn lease khi đang thực thi (lượt #${existing.attempt_no}) — chuyển unknown_result chờ đối soát, cấm tự gửi lại.`;
          const upd = await client.query<Record<string, unknown>>(
            `UPDATE public.execution_idempotency_records
                SET status='unknown_result', error_code='WORKER_LEASE_EXPIRED_UNCERTAIN', error_message=$2,
                    finished_at=$3, updated_at=NOW()
              WHERE id=$1 RETURNING *`,
            [existing.id, staleMsg, nowIso],
          );
          const updated = normalizeDbRow(upd.rows[0]);
          await openIncidentInPgTx(client, {
            rec: updated,
            reasonCode: 'WORKER_LEASE_EXPIRED_UNCERTAIN',
            summary: staleMsg,
            severity: 'high',
          });
          await client.query('COMMIT');
          return {
            acquired: false,
            outcome: 'RECONCILIATION_REQUIRED',
            record: updated,
            reason_code: 'RECONCILIATION_REQUIRED',
            message: staleMsg,
          };
        }
        await client.query('COMMIT');
        return {
          acquired: false,
          outcome: 'IN_FLIGHT_DUPLICATE',
          record: existing,
          reason_code: 'IDEMPOTENT_IN_FLIGHT',
          message: `Một Worker khác (${existing.worker_id}) đang thực thi yêu cầu này — chặn gọi trùng.`,
        };
      }

      if (existing.status === 'unknown_result' || existing.status === 'pending_reconciliation') {
        const authorizedToRetry =
          Boolean(params.allowAuthorizedRetry) &&
          existing.reconciled_status === 'confirmed_not_sent' &&
          Boolean(existing.retry_authorized_by_id);

        if (!authorizedToRetry) {
          await client.query('COMMIT');
          return {
            acquired: false,
            outcome: 'RECONCILIATION_REQUIRED',
            record: existing,
            reason_code: 'RECONCILIATION_REQUIRED',
            message: `Yêu cầu đang ở trạng thái "${existing.status}" — bắt buộc Giám đốc đối soát xác nhận chưa gửi và cho phép chạy lại mới được thực thi.`,
          };
        }
      }

      // Allowed to transition into a fresh executing attempt (`failed_no_side_effect`, `not_executed`, or explicitly reconciled & authorized retry!)
      let charged = existing.quota_charged;
      let dayWindow = existing.quota_window_key;
      let costVnd = existing.quota_cost_vnd;
      if (!charged) {
        const qRes = await reserveQuotaInPgTx(client, {
          companyId: params.companyId,
          channel: params.channel,
          senderAccountId: params.senderAccountId,
          quota: params.quota,
        });
        if (!qRes.ok) {
          await client.query('ROLLBACK');
          return {
            acquired: false,
            outcome: qRes.outcome,
            record: existing,
            reason_code: qRes.reason_code,
            message: qRes.message,
          };
        }
        charged = qRes.charged;
        dayWindow = qRes.dayWindow;
        costVnd = qRes.costVnd;
      }

      const upd = await client.query<Record<string, unknown>>(
        `UPDATE public.execution_idempotency_records
            SET status='executing',
                execution_token=$2,
                worker_id=$3,
                attempt_no=attempt_no + 1,
                quota_charged=$4,
                quota_window_key=$5,
                quota_cost_vnd=$6,
                error_code='',
                error_message='',
                started_at=$7,
                finished_at=NULL,
                lease_expires_at=$8,
                updated_at=NOW()
          WHERE id=$1
          RETURNING *`,
        [existing.id, executionToken, params.workerId, charged, dayWindow, costVnd, nowIso, leaseExpIso],
      );
      const nextRec = normalizeDbRow(upd.rows[0]);
      await client.query('COMMIT');
      return { acquired: true, outcome: 'ACQUIRED', record: nextRec, executionToken };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      if (err instanceof AppError) throw err;
      throw new AppError(
        `Chặn thực thi (EXECUTION_DB_ERROR): Lỗi PostgreSQL khi kiểm soát chống trùng/hạn mức (${err instanceof Error ? err.message : String(err)}).`,
        503,
        'EXECUTION_DB_ERROR',
      );
    } finally {
      client.release();
    }
  }

  // In-memory path ONLY when !config.databaseUrl
  const k = memoryExecutionControlStore.recordKey(params.companyId, idempotencyKey);
  const existing = memoryExecutionControlStore.records.get(k);
  if (!existing) {
    const qRes = reserveQuotaInMemory({
      companyId: params.companyId,
      channel: params.channel,
      senderAccountId: params.senderAccountId,
      quota: params.quota,
    });
    if (!qRes.ok) {
      return {
        acquired: false,
        outcome: qRes.outcome,
        reason_code: qRes.reason_code,
        message: qRes.message,
      };
    }
    const rec: ExecutionIdempotencyRecord = {
      id: crypto.randomUUID(),
      company_id: params.companyId,
      idempotency_key: idempotencyKey,
      action: params.action,
      channel: params.channel,
      sender_account_id: params.senderAccountId,
      target_id: params.targetId,
      task_id: params.taskId ?? null,
      approval_id: params.approvalId ?? null,
      approval_digest: String(params.approvalDigest || ''),
      entity_type: String(params.entityType || ''),
      entity_id: String(params.entityId || ''),
      business_run_key: params.businessRunKey,
      status: 'executing',
      execution_token: executionToken,
      worker_id: params.workerId,
      attempt_no: 1,
      quota_charged: qRes.charged,
      quota_window_key: qRes.dayWindow,
      quota_cost_vnd: qRes.costVnd,
      external_id: '',
      result_url: '',
      result_payload: {},
      evidence_json: {},
      error_code: '',
      error_message: '',
      started_at: nowIso,
      finished_at: null,
      lease_expires_at: leaseExpIso,
      reconciled_status: '',
      reconciled_by_id: '',
      reconciled_by_name: '',
      reconciled_at: null,
      reconciled_note: '',
      retry_authorized_by_id: '',
      retry_authorized_by_name: '',
      retry_authorized_at: null,
      created_at: nowIso,
      updated_at: nowIso,
    };
    memoryExecutionControlStore.records.set(k, rec);
    return { acquired: true, outcome: 'ACQUIRED', record: { ...rec }, executionToken };
  }

  if (existing.status === 'succeeded') {
    return {
      acquired: false,
      outcome: 'DUPLICATE_SUCCEEDED',
      record: { ...existing },
      cachedResult: existing.result_payload,
      reason_code: 'IDEMPOTENT_ALREADY_SUCCEEDED',
      message: 'Yêu cầu đã thực thi thành công trước đó — trả lại kết quả đã ghi nhận, không gửi/đăng lại.',
    };
  }
  if (existing.status === 'executing') {
    const expMs = existing.lease_expires_at ? new Date(existing.lease_expires_at).getTime() : Infinity;
    if (Number.isFinite(expMs) && expMs <= nowMs) {
      const staleMsg = `Worker "${existing.worker_id}" quá hạn lease khi đang thực thi (lượt #${existing.attempt_no}) — chuyển unknown_result chờ đối soát.`;
      existing.status = 'unknown_result';
      existing.error_code = 'WORKER_LEASE_EXPIRED_UNCERTAIN';
      existing.error_message = staleMsg;
      existing.finished_at = nowIso;
      existing.updated_at = nowIso;
      openIncidentInMemory({
        rec: existing,
        reasonCode: 'WORKER_LEASE_EXPIRED_UNCERTAIN',
        summary: staleMsg,
      });
      return {
        acquired: false,
        outcome: 'RECONCILIATION_REQUIRED',
        record: { ...existing },
        reason_code: 'RECONCILIATION_REQUIRED',
        message: staleMsg,
      };
    }
    return {
      acquired: false,
      outcome: 'IN_FLIGHT_DUPLICATE',
      record: { ...existing },
      reason_code: 'IDEMPOTENT_IN_FLIGHT',
      message: `Một Worker khác (${existing.worker_id}) đang thực thi yêu cầu này — chặn gọi trùng.`,
    };
  }
  if (existing.status === 'unknown_result' || existing.status === 'pending_reconciliation') {
    const authorizedToRetry =
      Boolean(params.allowAuthorizedRetry) &&
      existing.reconciled_status === 'confirmed_not_sent' &&
      Boolean(existing.retry_authorized_by_id);
    if (!authorizedToRetry) {
      return {
        acquired: false,
        outcome: 'RECONCILIATION_REQUIRED',
        record: { ...existing },
        reason_code: 'RECONCILIATION_REQUIRED',
        message: `Yêu cầu đang ở trạng thái "${existing.status}" — chưa đối soát/chưa được Giám đốc cho phép chạy lại.`,
      };
    }
  }

  if (!existing.quota_charged) {
    const qRes = reserveQuotaInMemory({
      companyId: params.companyId,
      channel: params.channel,
      senderAccountId: params.senderAccountId,
      quota: params.quota,
    });
    if (!qRes.ok) {
      return {
        acquired: false,
        outcome: qRes.outcome,
        record: { ...existing },
        reason_code: qRes.reason_code,
        message: qRes.message,
      };
    }
    existing.quota_charged = qRes.charged;
    existing.quota_window_key = qRes.dayWindow;
    existing.quota_cost_vnd = qRes.costVnd;
  }

  existing.status = 'executing';
  existing.execution_token = executionToken;
  existing.worker_id = params.workerId;
  existing.attempt_no += 1;
  existing.error_code = '';
  existing.error_message = '';
  existing.started_at = nowIso;
  existing.finished_at = null;
  existing.lease_expires_at = leaseExpIso;
  existing.updated_at = nowIso;
  return { acquired: true, outcome: 'ACQUIRED', record: { ...existing }, executionToken };
}

/**
 * B08.1 + B08.3: Completes an execution slot ONLY if `execution_token` still matches the active
 * `executing` record (stale Worker fencing!). Auto-opens an Incident on `unknown_result` / `pending_reconciliation`,
 * and refunds quota ONLY on definite `failed_no_side_effect`.
 */
export async function completeExecutionSlot(params: CompleteSlotParams): Promise<CompleteSlotResult> {
  const nowIso = new Date(params.nowMs ?? Date.now()).toISOString();

  if (config.databaseUrl) {
    let client: PoolClient;
    try {
      client = await getPool().connect();
    } catch (err) {
      throw new AppError(
        `Lỗi PostgreSQL khi chốt trạng thái thực thi (${err instanceof Error ? err.message : String(err)}).`,
        503,
        'EXECUTION_DB_ERROR',
      );
    }

    try {
      await client.query('BEGIN');
      const sel = await client.query<Record<string, unknown>>(
        `SELECT * FROM public.execution_idempotency_records
          WHERE company_id=$1 AND idempotency_key=$2
          FOR UPDATE`,
        [params.companyId, params.idempotencyKey],
      );
      if (sel.rows.length === 0) {
        await client.query('ROLLBACK');
        return { applied: false, staleWorkerRejected: true };
      }
      const cur = normalizeDbRow(sel.rows[0]);
      // Stale Worker fencing: MUST match exact execution_token AND still be executing!
      if (cur.status !== 'executing' || cur.execution_token !== params.executionToken) {
        await client.query('ROLLBACK');
        return { applied: false, staleWorkerRejected: true, record: cur };
      }

      let nextQuotaCharged = cur.quota_charged;
      if (params.status === 'failed_no_side_effect' && cur.quota_charged) {
        await refundQuotaInPgTx(client, cur);
        nextQuotaCharged = false;
      }

      const upd = await client.query<Record<string, unknown>>(
        `UPDATE public.execution_idempotency_records
            SET status=$2,
                quota_charged=$3,
                external_id=COALESCE(NULLIF($4, ''), external_id),
                result_url=COALESCE(NULLIF($5, ''), result_url),
                result_payload=$6::jsonb,
                evidence_json=$7::jsonb,
                error_code=$8,
                error_message=$9,
                finished_at=$10,
                updated_at=NOW()
          WHERE id=$1 AND execution_token=$11 AND status='executing'
          RETURNING *`,
        [
          cur.id,
          params.status,
          nextQuotaCharged,
          String(params.externalId || ''),
          String(params.resultUrl || ''),
          JSON.stringify(params.resultPayload || {}),
          JSON.stringify(params.evidence || {}),
          String(params.errorCode || ''),
          String(params.errorMessage || '').slice(0, 1000),
          nowIso,
          params.executionToken,
        ],
      );
      if (upd.rows.length === 0) {
        await client.query('ROLLBACK');
        return { applied: false, staleWorkerRejected: true };
      }
      const updated = normalizeDbRow(upd.rows[0]);
      let incidentId: string | undefined;
      if (params.status === 'unknown_result' || params.status === 'pending_reconciliation') {
        incidentId = await openIncidentInPgTx(client, {
          rec: updated,
          reasonCode: params.errorCode || 'UNCERTAIN_EXECUTION_RESULT',
          summary:
            params.errorMessage ||
            `Kết quả thực thi ${updated.channel}/${updated.action} chưa xác định — cần Giám đốc đối soát trước khi thử lại.`,
          severity: params.incidentSeverity || 'high',
          evidence: params.evidence || params.resultPayload,
        });
      }
      await client.query('COMMIT');
      return { applied: true, record: updated, incidentId };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw new AppError(
        `Lỗi PostgreSQL khi lưu kết quả thực thi (${err instanceof Error ? err.message : String(err)}).`,
        503,
        'EXECUTION_DB_ERROR',
      );
    } finally {
      client.release();
    }
  }

  // In-memory path ONLY when !config.databaseUrl
  const k = memoryExecutionControlStore.recordKey(params.companyId, params.idempotencyKey);
  const cur = memoryExecutionControlStore.records.get(k);
  if (!cur || cur.status !== 'executing' || cur.execution_token !== params.executionToken) {
    return { applied: false, staleWorkerRejected: true, record: cur ? { ...cur } : undefined };
  }
  if (params.status === 'failed_no_side_effect' && cur.quota_charged) {
    refundQuotaInMemory(cur);
    cur.quota_charged = false;
  }
  cur.status = params.status;
  if (params.externalId) cur.external_id = params.externalId;
  if (params.resultUrl) cur.result_url = params.resultUrl;
  cur.result_payload = params.resultPayload || {};
  cur.evidence_json = params.evidence || {};
  cur.error_code = params.errorCode || '';
  cur.error_message = (params.errorMessage || '').slice(0, 1000);
  cur.finished_at = nowIso;
  cur.updated_at = nowIso;

  let incidentId: string | undefined;
  if (params.status === 'unknown_result' || params.status === 'pending_reconciliation') {
    incidentId = openIncidentInMemory({
      rec: cur,
      reasonCode: params.errorCode || 'UNCERTAIN_EXECUTION_RESULT',
      summary:
        params.errorMessage ||
        `Kết quả thực thi ${cur.channel}/${cur.action} chưa xác định — cần Giám đốc đối soát.`,
      severity: params.incidentSeverity || 'high',
      evidence: params.evidence || params.resultPayload,
    });
  }
  return { applied: true, record: { ...cur }, incidentId };
}

/**
 * B08.3: Recovers any expired `executing` records (e.g. after server/Worker crash or restart)
 * into `unknown_result` + opens an incident. NEVER loses history and NEVER auto-retries!
 */
export async function recoverStaleExecutingSlots(
  companyId: string = config.defaultCompanyId,
  nowMs: number = Date.now(),
): Promise<{ recoveredCount: number; incidentIds: string[] }> {
  const nowIso = new Date(nowMs).toISOString();
  const incidentIds: string[] = [];

  if (config.databaseUrl) {
    const client = await getPool().connect();
    try {
      await client.query('BEGIN');
      const staleRes = await client.query<Record<string, unknown>>(
        `UPDATE public.execution_idempotency_records
            SET status='unknown_result',
                error_code='SERVER_RESTART_OR_LEASE_EXPIRED',
                error_message='Phiên thực thi đang chạy bị gián đoạn hoặc quá hạn sau khi khởi động lại — chuyển unknown_result chờ đối soát, không tự gửi lại.',
                finished_at=$2,
                updated_at=NOW()
          WHERE company_id=$1 AND status='executing' AND lease_expires_at <= $2
          RETURNING *`,
        [companyId, nowIso],
      );
      for (const row of staleRes.rows) {
        const rec = normalizeDbRow(row);
        const incId = await openIncidentInPgTx(client, {
          rec,
          reasonCode: 'SERVER_RESTART_OR_LEASE_EXPIRED',
          summary: rec.error_message,
          severity: 'high',
        });
        incidentIds.push(incId);
      }
      await client.query('COMMIT');
      return { recoveredCount: staleRes.rows.length, incidentIds };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  let count = 0;
  for (const rec of memoryExecutionControlStore.records.values()) {
    if (rec.company_id !== companyId || rec.status !== 'executing') continue;
    const expMs = rec.lease_expires_at ? new Date(rec.lease_expires_at).getTime() : Infinity;
    if (expMs <= nowMs) {
      rec.status = 'unknown_result';
      rec.error_code = 'SERVER_RESTART_OR_LEASE_EXPIRED';
      rec.error_message =
        'Phiên thực thi đang chạy bị gián đoạn hoặc quá hạn sau khi khởi động lại — chuyển unknown_result chờ đối soát.';
      rec.finished_at = nowIso;
      rec.updated_at = nowIso;
      incidentIds.push(
        openIncidentInMemory({
          rec,
          reasonCode: 'SERVER_RESTART_OR_LEASE_EXPIRED',
          summary: rec.error_message,
        }),
      );
      count += 1;
    }
  }
  return { recoveredCount: count, incidentIds };
}

export async function getExecutionIdempotencyRecord(
  companyId: string,
  idempotencyKey: string,
): Promise<ExecutionIdempotencyRecord | null> {
  if (config.databaseUrl) {
    const res = await getPool().query<Record<string, unknown>>(
      `SELECT * FROM public.execution_idempotency_records
        WHERE company_id=$1 AND idempotency_key=$2 LIMIT 1`,
      [companyId, idempotencyKey],
    );
    return res.rows[0] ? normalizeDbRow(res.rows[0]) : null;
  }
  const rec = memoryExecutionControlStore.records.get(
    memoryExecutionControlStore.recordKey(companyId, idempotencyKey),
  );
  return rec ? { ...rec } : null;
}

export async function getQuotaCounterSnapshot(args: {
  companyId: string;
  scopeType: 'account' | 'channel' | 'budget';
  scopeKey: string;
  windowKey?: string;
}): Promise<{ used_count: number; used_budget_vnd: number; last_executed_at: string | null }> {
  const effectiveWindowKey =
    args.windowKey || (args.scopeType === 'budget' ? vnMonthWindowKey(Date.now()) : vnDayWindowKey(Date.now()));
  if (config.databaseUrl) {
    const res = await getPool().query<{
      used_count: number;
      used_budget_vnd: string | number;
      last_executed_at: string | Date | null;
    }>(
      `SELECT used_count, used_budget_vnd, last_executed_at
         FROM public.execution_quota_counters
        WHERE company_id=$1 AND scope_type=$2 AND scope_key=$3 AND window_key=$4
        LIMIT 1`,
      [args.companyId, args.scopeType, args.scopeKey, effectiveWindowKey],
    );
    const row = res.rows[0];
    if (!row) return { used_count: 0, used_budget_vnd: 0, last_executed_at: null };
    return {
      used_count: Number(row.used_count || 0),
      used_budget_vnd: Number(row.used_budget_vnd || 0),
      last_executed_at:
        row.last_executed_at instanceof Date
          ? row.last_executed_at.toISOString()
          : row.last_executed_at
            ? String(row.last_executed_at)
            : null,
    };
  }
  const cur = memoryExecutionControlStore.quotas.get(
    memoryExecutionControlStore.quotaKey(args.companyId, args.scopeType, args.scopeKey, effectiveWindowKey),
  );
  if (!cur) return { used_count: 0, used_budget_vnd: 0, last_executed_at: null };
  return {
    used_count: cur.used_count,
    used_budget_vnd: cur.used_budget_vnd,
    last_executed_at: cur.last_executed_at ? new Date(cur.last_executed_at).toISOString() : null,
  };
}

export interface ControlledExecutionOptions<T> {
  companyId: string;
  action: string;
  channel: ExecutionChannel;
  senderAccountId: string;
  targetId: string;
  taskId?: string | null;
  approvalId?: string | null;
  approvalDigest?: string | null;
  entityType?: string;
  entityId?: string;
  businessRunKey: string;
  workerId?: string;
  leaseTtlMs?: number;
  quota?: ExecutionQuotaRules;
  allowAuthorizedRetry?: boolean;
  emergencyStopStateOverride?: EmergencyStopState;
  fromCachedResult: (cached: Record<string, unknown>, record: ExecutionIdempotencyRecord) => T;
  toSuccessMeta: (res: T) => {
    externalId?: string;
    resultUrl?: string;
    payload: Record<string, unknown>;
    evidence?: Record<string, unknown>;
  };
  execute: (slot: { executionToken: string; record: ExecutionIdempotencyRecord }) => Promise<T>;
}

/**
 * B08.1 + B08.2 + B08.3: Unified execution control runner shared by ALL 6 outbound channels
 * (Email, Zalo, Facebook, YouTube, TikTok, Browser).
 * 1) Re-verifies Emergency Stop right at the point of execution (fail-closed if active or unverified).
 * 2) Atomically acquires PostgreSQL idempotency lock + reserves quota/cooldown/budget.
 * 3) Returns cached result on duplicate success (0 adapter calls, 0 double quota charge).
 * 4) Blocks concurrent in-flight duplicates & unreconciled unknown_result/pending_reconciliation.
 * 5) Fences completion with `execution_token` so stale Workers can NEVER overwrite newer state.
 * 6) Classifies errors into `failed_no_side_effect` (refunds quota) vs `unknown_result` (opens incident, NO auto-retry).
 */
export async function runControlledExternalExecution<T>(
  opts: ControlledExecutionOptions<T>,
): Promise<T> {
  // 1. Live Emergency Stop check right at send boundary
  const emergencyState: EmergencyStopState =
    opts.emergencyStopStateOverride ?? (await readEmergencyStopState()).state;
  if (emergencyState === 'active') {
    throw new AppError(
      `Chặn thực thi ${opts.channel}/${opts.action} (EMERGENCY_STOP_ACTIVE): Hệ thống đang bật Dừng khẩn cấp.`,
      409,
      'EMERGENCY_STOP_ACTIVE',
    );
  }
  if (emergencyState === 'unverified') {
    throw new AppError(
      `Chặn thực thi ${opts.channel}/${opts.action} (EMERGENCY_STATE_UNVERIFIED): Không xác minh được trạng thái Dừng khẩn cấp.`,
      503,
      'EMERGENCY_STATE_UNVERIFIED',
    );
  }

  // 2. Atomic Idempotency + Quota/Cooldown/Budget acquisition
  const slot = await acquireExecutionSlot({
    companyId: opts.companyId,
    action: opts.action,
    channel: opts.channel,
    senderAccountId: opts.senderAccountId,
    targetId: opts.targetId,
    taskId: opts.taskId,
    approvalId: opts.approvalId,
    approvalDigest: opts.approvalDigest,
    entityType: opts.entityType,
    entityId: opts.entityId,
    businessRunKey: opts.businessRunKey,
    workerId: opts.workerId || 'backend-worker',
    leaseTtlMs: opts.leaseTtlMs,
    quota: opts.quota,
    allowAuthorizedRetry: opts.allowAuthorizedRetry,
  });

  if (!slot.acquired) {
    if (slot.outcome === 'DUPLICATE_SUCCEEDED' && slot.record) {
      return opts.fromCachedResult(slot.cachedResult || slot.record.result_payload || {}, slot.record);
    }
    const statusCode =
      slot.outcome === 'QUOTA_EXCEEDED' || slot.outcome === 'COOLDOWN_ACTIVE' || slot.outcome === 'BUDGET_EXCEEDED'
        ? 429
        : 409;
    throw new AppError(slot.message, statusCode, slot.reason_code);
  }

  // 3. Execute adapter with strict completion fencing & failure classification
  try {
    const res = await opts.execute({
      executionToken: slot.executionToken,
      record: slot.record,
    });
    const meta = opts.toSuccessMeta(res);
    await completeExecutionSlot({
      companyId: opts.companyId,
      idempotencyKey: slot.record.idempotency_key,
      executionToken: slot.executionToken,
      status: 'succeeded',
      externalId: meta.externalId,
      resultUrl: meta.resultUrl,
      resultPayload: meta.payload,
      evidence: meta.evidence || meta.payload,
      nowMs: opts.quota?.nowMs,
    });
    return res;
  } catch (err) {
    const classified = classifyTransportFailure(err);
    await completeExecutionSlot({
      companyId: opts.companyId,
      idempotencyKey: slot.record.idempotency_key,
      executionToken: slot.executionToken,
      status: classified.state,
      errorCode: classified.reasonCode,
      errorMessage: classified.message,
      evidence: {
        error_code: classified.reasonCode,
        error_message: classified.message,
        worker_id: opts.workerId || 'backend-worker',
      },
      nowMs: opts.quota?.nowMs,
    }).catch(() => undefined);
    if (err && typeof err === 'object') {
      (err as { executionState?: string }).executionState = classified.state;
    }
    throw err;
  }
}
