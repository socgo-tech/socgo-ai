/**
 * SOCGO AI CEO 2.0 — Step 08 & 08.1/48 Hardening:
 * PostgreSQL Idempotency Engine, Exact Scoped Quota Reservations, Cross-Midnight Cooldown,
 * Single-Use Server Retry Grants, Stale Worker Fencing & Multi-Tenant Periodic Recovery.
 *
 * Pure PostgreSQL implementation (NO Redis/BullMQ):
 * - Server-generated deterministic Idempotency Key bound to:
 *   (company_id, channel, action, normalized_target_id, approval_id, approval_digest, business_run_key).
 *   Intentionally excludes sender_account_id, workerId, attemptNo, and wall-clock timestamps so
 *   retries, Worker swaps, or sender-account swaps on the same logical occurrence NEVER bypass ledger!
 * - Single-use retry grants (`public.execution_retry_grants`): consumed atomically inside the SAME
 *   PostgreSQL transaction as `acquireExecutionSlot`; Attempt 2 returning UNKNOWN NEVER permits Attempt 3
 *   without fresh provider-verified reconciliation + fresh Director authorization.
 * - Exact per-scope/per-window/per-attempt quota reservations (`public.execution_quota_reservations`):
 *   refunds ONLY the exact scopes reserved by that specific attempt, atomically and at most once.
 * - Cross-midnight cooldown (`scope_type='cooldown', window_key='global'`): NEVER resets at 00:00 VN.
 * - Strict transport classification: NEVER defaults generic HTTP 400/401/403 or regex error text to
 *   `failed_no_side_effect`; requires explicit `preSendNoSideEffect` or `providerConfirmedNoSideEffect`.
 * - Post-acquire live re-check (Emergency Stop, active DB lease, pause, live approval/snapshot) before
 *   calling adapter; NEVER returns success if `completeExecutionSlot.applied === false` or DB write fails.
 * - Zero RAM fallback in production or whenever `config.databaseUrl` is configured.
 * - Note: Does NOT claim provider-side exactly-once where external APIs lack idempotency keys; instead
 *   prevents duplicate client dispatches and forces reconciliation on uncertain outcomes.
 */
import crypto from 'node:crypto';
import type { PoolClient } from 'pg';
import { config } from '../config.js';
import { getPool } from '../db/pgClient.js';
import { AppError } from '../utils/errors.js';
import { logWarn } from '../utils/logger.js';
import { readEmergencyStopState, type EmergencyStopState } from '../emergency/emergencyService.js';
import { isUuidString } from '../policy/approvalBinding.js';
import { resolveEnvironmentPolicy } from '../sandbox/envPolicy.js';
import { redactRecord, redactSensitiveString } from './redaction.js';

export type ExecutionChannel = 'email' | 'zalo' | 'facebook' | 'youtube' | 'tiktok' | 'browser';

export type ExecutionMode = 'real' | 'simulated';
export type LedgerExecutionMode = ExecutionMode | 'legacy_unknown';

export const ENGINE_SCHEMA_COMPAT_VERSION = 7;

export interface ExecutionSlotLeaseBinding {
  idempotencyId: string;
  idempotencyKey: string;
  attemptNo: number;
  executionGeneration: number;
  executionToken: string;
  workerId: string;
  executionMode: ExecutionMode;
  channel: ExecutionChannel;
  senderAccountId: string;
  startedAtIso?: string;
  quotaWindowKey?: string;
}

export type ExecutionLifecycleState =
  | 'not_executed'
  | 'executing'
  | 'succeeded'
  | 'failed_no_side_effect'
  | 'unknown_result'
  | 'pending_reconciliation';

export type ReconciliationDecision = '' | 'confirmed_sent' | 'confirmed_not_sent' | 'cancelled';

export type QuotaScopeType =
  | 'company'
  | 'channel'
  | 'account'
  | 'account_action'
  | 'campaign'
  | 'budget'
  | 'cooldown';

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
  logical_occurrence_key: string;
  canonical_occurrence_key: string;
  legacy_quarantine_reason: string;
  schema_compat_version: number;
  status: ExecutionLifecycleState;
  execution_mode: LedgerExecutionMode;
  execution_token: string;
  execution_token_hash: string;
  execution_generation: number;
  is_cancelled: boolean;
  worker_id: string;
  attempt_no: number;
  quota_charged: boolean;
  quota_window_key: string;
  quota_cost_vnd: number;
  external_id: string;
  result_url: string;
  result_payload: Record<string, unknown>;
  evidence_json: Record<string, unknown>;
  retry_context_json: Record<string, unknown>;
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

export interface ExecutionRetryGrantRecord {
  id: string;
  company_id: string;
  incident_id: string;
  idempotency_id: string;
  idempotency_key: string;
  source_attempt_no: number;
  source_execution_generation: number;
  execution_mode: ExecutionMode;
  canonical_occurrence_key: string;
  channel: string;
  action: string;
  target_id: string;
  sender_account_id: string;
  approval_id: string | null;
  approval_digest: string;
  grant_token_hash: string;
  status: 'active' | 'consumed' | 'revoked' | 'expired';
  authorized_by_id: string;
  authorized_by_name: string;
  consumed_at: string | null;
  consumed_attempt_no: number | null;
  consumed_generation: number | null;
  consumed_by_worker: string;
  expires_at: string;
  created_at: string;
}

export interface ExecutionAttemptHistoryRecord {
  id: string;
  company_id: string;
  idempotency_id: string;
  idempotency_key: string;
  canonical_occurrence_key: string;
  execution_mode: LedgerExecutionMode;
  attempt_no: number;
  execution_generation: number;
  channel: ExecutionChannel;
  action: string;
  sender_account_id: string;
  target_id: string;
  approval_id: string | null;
  approval_digest: string;
  worker_id: string;
  status: ExecutionLifecycleState;
  external_id: string;
  result_url: string;
  error_code: string;
  error_message: string;
  retry_grant_id: string | null;
  started_at: string;
  finished_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface ExecutionQuotaReservationRow {
  id: string;
  company_id: string;
  idempotency_id: string;
  idempotency_key: string;
  attempt_no: number;
  scope_type: Exclude<QuotaScopeType, 'cooldown'>;
  scope_key: string;
  window_key: string;
  amount_count: number;
  amount_budget_vnd: number;
  status: 'reserved' | 'refunded';
  refunded_at: string | null;
  refund_reason: string;
  created_at: string;
}

export interface ExecutionQuotaRules {
  /** Daily max executions across the entire company (0 = block all!) */
  companyDailyLimit?: number;
  /** Daily max executions across this channel for the company (0 = block all!) */
  channelDailyLimit?: number;
  /** Daily max executions for this sender account (0 = block all!) */
  accountDailyLimit?: number;
  /** Optional per-action sub-scope on the account (e.g. Zalo 'stranger' | 'friend' | 'group') */
  accountActionKey?: string;
  /** Daily max executions for the specific account action sub-scope (0 = block all!) */
  accountActionDailyLimit?: number;
  /** Campaign ID when enforcing campaign-level daily quota */
  campaignId?: string;
  /** Daily max executions for this campaign (0 = block all!) */
  campaignDailyLimit?: number;
  /** Minimum cooldown in seconds between two executions on the same sender account (cross-midnight!) */
  accountCooldownSec?: number;
  /** Monthly company budget ceiling in VND (0 = block any positive-cost execution!) */
  monthlyBudgetVnd?: number;
  /** Estimated cost in VND for this single execution */
  estimatedCostVnd?: number;
  /** Override date/time ONLY for deterministic local unit tests */
  nowMs?: number;
}

/**
 * B08.2 (F08): Validates quota configuration fail-closed — rejects NaN, Infinity, or negative numbers.
 */
export function validateQuotaRules(q?: ExecutionQuotaRules): void {
  if (!q) return;
  const nonNegFields: Array<[keyof ExecutionQuotaRules, string]> = [
    ['companyDailyLimit', 'companyDailyLimit'],
    ['channelDailyLimit', 'channelDailyLimit'],
    ['accountDailyLimit', 'accountDailyLimit'],
    ['accountActionDailyLimit', 'accountActionDailyLimit'],
    ['campaignDailyLimit', 'campaignDailyLimit'],
    ['accountCooldownSec', 'accountCooldownSec'],
    ['monthlyBudgetVnd', 'monthlyBudgetVnd'],
    ['estimatedCostVnd', 'estimatedCostVnd'],
  ];
  for (const [k, label] of nonNegFields) {
    const val = q[k];
    if (val === undefined) continue;
    if (typeof val !== 'number' || !Number.isFinite(val) || val < 0) {
      throw createVerifiedPreSendError(
        `Cấu hình hạn mức "${label}" không hợp lệ (${String(val)}) — chặn thực thi (fail-closed).`,
        'INVALID_QUOTA_CONFIG',
        400,
      );
    }
  }
}

/**
 * B08.2 (F08): Merges server-authoritative quota with optional caller quota.
 * Callers may ONLY tighten a limit (Math.min) or lengthen cooldown (Math.max);
 * callers can NEVER raise or bypass a server-configured limit (especially limit = 0!).
 */
export function mergeStrictQuotaRules(
  serverRules?: ExecutionQuotaRules,
  callerRules?: ExecutionQuotaRules,
): ExecutionQuotaRules | undefined {
  validateQuotaRules(serverRules);
  validateQuotaRules(callerRules);
  if (!serverRules && !callerRules) return undefined;
  const s = serverRules || {};
  const c = callerRules || {};

  const minLimit = (a?: number, b?: number): number | undefined => {
    if (typeof a === 'number' && typeof b === 'number') return Math.min(a, b);
    return a !== undefined ? a : b;
  };
  const maxVal = (a?: number, b?: number): number | undefined => {
    if (typeof a === 'number' && typeof b === 'number') return Math.max(a, b);
    return a !== undefined ? a : b;
  };

  return {
    companyDailyLimit: minLimit(s.companyDailyLimit, c.companyDailyLimit),
    channelDailyLimit: minLimit(s.channelDailyLimit, c.channelDailyLimit),
    accountDailyLimit: minLimit(s.accountDailyLimit, c.accountDailyLimit),
    accountActionKey: s.accountActionKey || c.accountActionKey,
    accountActionDailyLimit: minLimit(s.accountActionDailyLimit, c.accountActionDailyLimit),
    campaignId: s.campaignId || c.campaignId,
    campaignDailyLimit: minLimit(s.campaignDailyLimit, c.campaignDailyLimit),
    accountCooldownSec: maxVal(s.accountCooldownSec, c.accountCooldownSec),
    monthlyBudgetVnd: minLimit(s.monthlyBudgetVnd, c.monthlyBudgetVnd),
    estimatedCostVnd: maxVal(s.estimatedCostVnd, c.estimatedCostVnd),
    nowMs: c.nowMs ?? s.nowMs,
  };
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
  executionMode?: ExecutionMode;
}

const TRACKING_QUERY_PARAMS = new Set([
  'fbclid',
  'gclid',
  'igshid',
  'mibextid',
  'ref',
  'ref_src',
  'ref_url',
  'si',
  'feature',
  'pp',
  's',
  't',
]);

/**
 * B08.4 (H01): Strict RFC3986 percent-encoding (100% identical to SQL `socgo_url_encode_component`).
 * Unreserved characters: A-Z a-z 0-9 - . _ ~
 */
function rfc3986EncodeComponent(val: string): string {
  const bytes = Buffer.from(String(val ?? ''), 'utf8');
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    const b = bytes[i];
    if (
      (b >= 65 && b <= 90) ||
      (b >= 97 && b <= 122) ||
      (b >= 48 && b <= 57) ||
      b === 45 ||
      b === 46 ||
      b === 95 ||
      b === 126
    ) {
      out += String.fromCharCode(b);
    } else {
      out += `%${b.toString(16).toUpperCase().padStart(2, '0')}`;
    }
  }
  return out;
}

const STRICT_UTF8_DECODER = new TextDecoder('utf-8', { fatal: true });

/**
 * B08.5 (I01): Strict Unicode code-point URL query component decoder (100% byte-for-byte parity
 * with SQL `public.socgo_url_decode_component` in Migration 072/073).
 * - Iterates Unicode code points (NEVER splits UTF-16 surrogate pairs like U+1F680 `🚀`!).
 * - Rejects raw NUL (`\u0000`), lone UTF-16 surrogates, truncated/malformed `%` escapes, `%00`,
 *   and invalid UTF-8 byte sequences (`%FF`, `%FE`, overlong/truncated sequences) fail-closed with
 *   `INVALID_EXECUTION_IDENTITY` (ZERO silent replacement-char key collapse!).
 */
function urlDecodeComponentExact(raw: string): string {
  const src = String(raw ?? '').replace(/\+/g, ' ');
  if (src.includes('\u0000')) {
    throw createVerifiedPreSendError(
      'Định danh thực thi chứa byte NUL không hợp lệ (INVALID_EXECUTION_IDENTITY).',
      'INVALID_EXECUTION_IDENTITY',
      400,
    );
  }
  const chunks: number[] = [];
  for (let i = 0; i < src.length; ) {
    const ch = src[i];
    if (ch === '%') {
      if (i + 2 >= src.length) {
        throw createVerifiedPreSendError(
          'Chuỗi truy vấn URL chứa mã hóa phần trăm bị cắt cụt (INVALID_EXECUTION_IDENTITY).',
          'INVALID_EXECUTION_IDENTITY',
          400,
        );
      }
      const hex = src.slice(i + 1, i + 3);
      if (!/^[0-9A-Fa-f]{2}$/.test(hex)) {
        throw createVerifiedPreSendError(
          `Chuỗi truy vấn URL chứa mã hóa phần trăm không hợp lệ (%${hex}) (INVALID_EXECUTION_IDENTITY).`,
          'INVALID_EXECUTION_IDENTITY',
          400,
        );
      }
      const byteVal = parseInt(hex, 16);
      if (byteVal === 0) {
        throw createVerifiedPreSendError(
          'Chuỗi truy vấn URL chứa byte NUL (%00) không hợp lệ (INVALID_EXECUTION_IDENTITY).',
          'INVALID_EXECUTION_IDENTITY',
          400,
        );
      }
      chunks.push(byteVal);
      i += 3;
      continue;
    }
    const cp = src.codePointAt(i)!;
    if (cp >= 0xd800 && cp <= 0xdfff) {
      throw createVerifiedPreSendError(
        'Định danh thực thi chứa ký tự UTF-16 surrogate đơn lẻ không hợp lệ (INVALID_EXECUTION_IDENTITY).',
        'INVALID_EXECUTION_IDENTITY',
        400,
      );
    }
    const charBytes = Buffer.from(String.fromCodePoint(cp), 'utf8');
    for (let j = 0; j < charBytes.length; j += 1) chunks.push(charBytes[j]);
    i += cp > 0xffff ? 2 : 1;
  }
  try {
    return STRICT_UTF8_DECODER.decode(Uint8Array.from(chunks));
  } catch {
    throw createVerifiedPreSendError(
      'Chuỗi truy vấn URL chứa dãy byte UTF-8 không hợp lệ (INVALID_EXECUTION_IDENTITY).',
      'INVALID_EXECUTION_IDENTITY',
      400,
    );
  }
}

function assertValidIdentitySegment(val: string, fieldName: string): void {
  if (val.includes('\u0000')) {
    throw createVerifiedPreSendError(
      `Trường "${fieldName}" chứa byte NUL không hợp lệ (INVALID_EXECUTION_IDENTITY).`,
      'INVALID_EXECUTION_IDENTITY',
      400,
    );
  }
  for (let i = 0; i < val.length; ) {
    const cp = val.codePointAt(i)!;
    if (cp >= 0xd800 && cp <= 0xdfff) {
      throw createVerifiedPreSendError(
        `Trường "${fieldName}" chứa ký tự surrogate đơn lẻ không hợp lệ (INVALID_EXECUTION_IDENTITY).`,
        'INVALID_EXECUTION_IDENTITY',
        400,
      );
    }
    i += cp > 0xffff ? 2 : 1;
  }
}

function escapeCanonSegment(val: string): string {
  return String(val ?? '').replace(/%/g, '%25').replace(/:/g, '%3A');
}

/**
 * B08.4 (H01): Single versioned target normalizer with 100% byte-for-byte parity to SQL
 * `public.socgo_normalize_target_v4(...)` in Migration 072:
 * - Email: strip leading `mailto:`, trim, lowercase.
 * - Zalo: preserve `group:` vs `user:` namespaces cleanly.
 * - HTTP/HTTPS URL: strip `#fragment`, lowercase scheme/host, strip default `:80`/`:443`,
 *   normalize `m.facebook.com`/`web.facebook.com`/`mbasic.facebook.com`/`facebook.com` -> `www.facebook.com`,
 *   strip trailing `/`, decode query components (`+` & `%HH`), lowercase keys, strip ONLY tracking params
 *   (`utm_*`, `fbclid`, `gclid`, `igshid`, `mibextid`, `ref`, `ref_src`, `ref_url`, `si`, `feature`, `pp`, `s`, `t`),
 *   re-encode via RFC3986, and sort lexicographically by raw UTF-8 codepoint (`COLLATE "C"`).
 */
export function normalizeTargetIdForKey(
  channel: ExecutionChannel,
  rawTarget: string,
  action?: string,
): string {
  const ch = String(channel || '').trim().toLowerCase();
  const act = String(action || '').trim().toLowerCase();
  const trimmed = String(rawTarget || '').trim();
  if (!trimmed) return '';
  if (ch === 'email') return trimmed.replace(/^mailto:/i, '').trim().toLowerCase();
  if (ch === 'zalo') {
    if (/^group[:_]/i.test(trimmed)) {
      return `group:${trimmed.replace(/^group[:_]/i, '').trim()}`;
    }
    if (/^(friend|peer|user)[:_]/i.test(trimmed)) {
      return `user:${trimmed.replace(/^(friend|peer|user)[:_]/i, '').trim()}`;
    }
    const isGroupAction = act.includes('group');
    return `${isGroupAction ? 'group' : 'user'}:${trimmed}`;
  }
  if (/^https?:\/\//i.test(trimmed)) {
    const noFrag = trimmed.split('#')[0];
    const schemeIdx = noFrag.indexOf('://');
    const scheme = noFrag.slice(0, schemeIdx).toLowerCase();
    const rest = noFrag.slice(schemeIdx + 3);
    const slashPos = rest.indexOf('/');
    const qPos = rest.indexOf('?');

    let auth = '';
    let pathPart = '';
    let queryPart = '';
    if (slashPos === -1 && qPos === -1) {
      auth = rest;
    } else if (slashPos !== -1 && (qPos === -1 || slashPos < qPos)) {
      auth = rest.slice(0, slashPos);
      const pathAndQ = rest.slice(slashPos);
      const pqIdx = pathAndQ.indexOf('?');
      if (pqIdx !== -1) {
        pathPart = pathAndQ.slice(0, pqIdx);
        queryPart = pathAndQ.slice(pqIdx + 1);
      } else {
        pathPart = pathAndQ;
      }
    } else {
      auth = rest.slice(0, qPos);
      queryPart = rest.slice(qPos + 1);
    }

    let host = auth.trim().toLowerCase();
    if (scheme === 'http' && host.endsWith(':80')) host = host.slice(0, -3);
    else if (scheme === 'https' && host.endsWith(':443')) host = host.slice(0, -4);
    if (host === 'm.facebook.com' || host === 'web.facebook.com' || host === 'mbasic.facebook.com' || host === 'facebook.com') {
      host = 'www.facebook.com';
    }
    const cleanPath = pathPart.replace(/\/+$/, '');

    const keptParams: Array<[string, string]> = [];
    if (queryPart) {
      for (const part of queryPart.split('&')) {
        if (!part) continue;
        const eqIdx = part.indexOf('=');
        const rawK = eqIdx !== -1 ? part.slice(0, eqIdx) : part;
        const rawV = eqIdx !== -1 ? part.slice(eqIdx + 1) : '';
        const decK = urlDecodeComponentExact(rawK).toLowerCase();
        if (!decK || decK.startsWith('utm_') || TRACKING_QUERY_PARAMS.has(decK)) continue;
        const decV = urlDecodeComponentExact(rawV);
        keptParams.push([rfc3986EncodeComponent(decK), rfc3986EncodeComponent(decV)]);
      }
      keptParams.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));
    }
    const qs = keptParams.length > 0 ? `?${keptParams.map(([k, v]) => `${k}=${v}`).join('&')}` : '';
    return `${scheme}://${host}${cleanPath}${qs}`;
  }
  return trimmed;
}

/**
 * B08.4 (H01): Single versioned unambiguous canonical occurrence identity (`canon:v4:`) —
 * 100% byte-for-byte identical to SQL `public.socgo_compute_canonical_occurrence_key_v4(...)` in Migration 072.
 * Uses injective `%`/`%3A` segment framing so embedded `:` inside action/run/target NEVER collides.
 */
export function buildCanonicalOccurrenceKey(input: ServerIdempotencyKeyInput): string {
  const rawChannel = String(input.channel ?? '');
  const rawAction = String(input.action ?? '');
  const rawRunKey = String(input.businessRunKey ?? '');
  const rawTarget = String(input.targetId ?? '');
  assertValidIdentitySegment(rawChannel, 'channel');
  assertValidIdentitySegment(rawAction, 'action');
  assertValidIdentitySegment(rawRunKey, 'businessRunKey');
  assertValidIdentitySegment(rawTarget, 'targetId');

  const channel = rawChannel.trim().toLowerCase() as ExecutionChannel;
  const action = rawAction.trim().toLowerCase();
  const normalizedTarget = normalizeTargetIdForKey(channel, rawTarget, action);
  const occurrence = rawRunKey.trim().toLowerCase();
  if (!channel || !action || !occurrence || !normalizedTarget) {
    throw createVerifiedPreSendError(
      'Thiếu định danh bắt buộc (channel, action, businessRunKey hoặc targetId rỗng) — chặn thực thi (INVALID_EXECUTION_IDENTITY).',
      'INVALID_EXECUTION_IDENTITY',
      400,
    );
  }
  return `canon:v4:${escapeCanonSegment(channel)}:${escapeCanonSegment(action)}:${escapeCanonSegment(occurrence)}:${escapeCanonSegment(normalizedTarget)}`;
}

/** Legacy v3 canonical key helper (retained strictly for fail-closed lookup against pre-072 rows). */
export function buildLegacyV3CanonicalOccurrenceKey(input: ServerIdempotencyKeyInput): string {
  const channel = String(input.channel || '').trim().toLowerCase() as ExecutionChannel;
  const action = String(input.action || '').trim().toLowerCase();
  const normalizedTarget = normalizeTargetIdForKey(channel, input.targetId, action);
  const occurrence = String(input.businessRunKey || '').trim().toLowerCase();
  return `canon:v3:${channel}:${action}:${occurrence}:${normalizedTarget}`;
}

/**
 * B08.4 (H01): Detects legacy B08.1 query-stripped URL rows (e.g. stored `https://youtube.com/watch`
 * without `?v=...`) so we NEVER double-send or return wrong-target cached success!
 */
function buildQueryStrippedUrlCanonicalKey(input: ServerIdempotencyKeyInput): string {
  const channel = String(input.channel || '').trim().toLowerCase() as ExecutionChannel;
  const action = String(input.action || '').trim().toLowerCase();
  const normalizedTarget = normalizeTargetIdForKey(channel, input.targetId, action);
  if (!/^https?:\/\//i.test(normalizedTarget) || !normalizedTarget.includes('?')) return '';
  const strippedTarget = normalizedTarget.split('?')[0];
  return buildCanonicalOccurrenceKey({ ...input, targetId: strippedTarget });
}

/**
 * B08.2 (F04): Legacy v2 logical occurrence key (retained for dual-lookup against B08.2 rows).
 */
export function buildLogicalOccurrenceKey(input: ServerIdempotencyKeyInput): string {
  const channel = String(input.channel || '').trim().toLowerCase() as ExecutionChannel;
  const action = String(input.action || '').trim().toLowerCase();
  const normalizedTarget = normalizeTargetIdForKey(channel, input.targetId, action);
  const occurrence = String(input.businessRunKey || '').trim().toLowerCase();
  return `occ:v2:${channel}:${action}:${occurrence}:${normalizedTarget}`;
}

/** Matches the deterministic SQL backfill in Migration 070 for pre-existing B08.0 rows. */
export function buildLegacySqlLogicalOccurrenceKey(input: ServerIdempotencyKeyInput): string {
  const channel = String(input.channel || '').trim().toLowerCase();
  const action = String(input.action || '').trim().toLowerCase();
  const rawTarget = String(input.targetId || '').trim();
  const sqlTarget = channel === 'email' ? rawTarget.toLowerCase() : rawTarget;
  const occurrence = String(input.businessRunKey || '').trim().toLowerCase();
  return `occ:v1:${channel}:${action}:${occurrence}:${sqlTarget}`;
}

/** Exact B08.0 (`v: '2026.08.1'`) key formula for seamless upgrade dual-lookup. */
export function buildLegacyB080IdempotencyKey(input: ServerIdempotencyKeyInput): string {
  const canonical = JSON.stringify({
    v: '2026.08.1',
    company_id: String(input.companyId || '').trim(),
    action: String(input.action || '').trim(),
    channel: String(input.channel || '').trim(),
    sender_account_id: String(input.senderAccountId || '').trim(),
    target_id: String(input.targetId || '').trim(),
    approval_id: String(input.approvalId || '').trim(),
    approval_digest: String(input.approvalDigest || '').trim(),
    business_run_key: String(input.businessRunKey || '').trim(),
  });
  return `idem_${crypto.createHash('sha256').update(canonical, 'utf8').digest('hex')}`;
}

/** Exact B08.1 (`v: '2026.08.2'`) key formula for seamless upgrade dual-lookup. */
export function buildLegacyB081IdempotencyKey(input: ServerIdempotencyKeyInput): string {
  const channel = String(input.channel || '').trim().toLowerCase() as ExecutionChannel;
  const rawTarget = String(input.targetId || '').trim();
  let b081Target = rawTarget;
  if (channel === 'email') b081Target = rawTarget.toLowerCase();
  else if (channel === 'zalo') b081Target = rawTarget.replace(/^(group_|friend_|peer_)/i, '').trim();
  else if (/^https?:\/\//i.test(rawTarget)) {
    try {
      const u = new URL(rawTarget);
      b081Target = `${u.protocol.toLowerCase()}//${u.host.toLowerCase()}${u.pathname.replace(/\/+$/, '')}`;
    } catch {
      b081Target = rawTarget.replace(/\/+$/, '').toLowerCase();
    }
  }
  const canonical = JSON.stringify({
    v: '2026.08.2',
    company_id: String(input.companyId || '').trim(),
    action: String(input.action || '').trim(),
    channel,
    target_id: b081Target,
    approval_id: String(input.approvalId || '').trim(),
    approval_digest: String(input.approvalDigest || '').trim(),
    business_run_key: String(input.businessRunKey || '').trim(),
  });
  return `idem_${crypto.createHash('sha256').update(canonical, 'utf8').digest('hex')}`;
}

/** Exact B08.2 (`v: '2026.08.3'`) key formula for seamless upgrade dual-lookup. */
export function buildLegacyB082IdempotencyKey(input: ServerIdempotencyKeyInput): string {
  const channel = String(input.channel || '').trim().toLowerCase() as ExecutionChannel;
  const action = String(input.action || '').trim();
  const canonical = JSON.stringify({
    v: '2026.08.3',
    company_id: String(input.companyId || '').trim(),
    action,
    channel,
    target_id: normalizeTargetIdForKey(channel, input.targetId, action),
    business_run_key: String(input.businessRunKey || '').trim(),
  });
  return `idem_${crypto.createHash('sha256').update(canonical, 'utf8').digest('hex')}`;
}

/**
 * B08.3 (G01, G02): Deterministic mode-scoped & case-normalized server idempotency key (`v: '2026.08.4'`).
 * - Strictly separates `'real'` and `'simulated'` namespaces so simulation results NEVER satisfy or collide
 *   with real executions.
 * - Normalizes `action` and `business_run_key` casing so casing drift NEVER bypasses deduplication.
 * - Excludes `sender_account_id`, `approval_id`, `approval_digest`, `workerId`, `attemptNo`, and wall-clock time.
 */
export function buildServerIdempotencyKey(
  input: ServerIdempotencyKeyInput,
  modeOverride?: ExecutionMode,
): string {
  const channel = String(input.channel || '').trim().toLowerCase() as ExecutionChannel;
  const action = String(input.action || '').trim().toLowerCase();
  const execMode = resolveCurrentExecutionMode(modeOverride ?? input.executionMode);
  const canonical = JSON.stringify({
    v: '2026.08.4',
    company_id: String(input.companyId || '').trim(),
    execution_mode: execMode,
    action,
    channel,
    target_id: normalizeTargetIdForKey(channel, input.targetId, action),
    business_run_key: String(input.businessRunKey || '').trim().toLowerCase(),
  });
  return `idem_${crypto.createHash('sha256').update(canonical, 'utf8').digest('hex')}`;
}

export function hashExecutionToken(rawToken: string): string {
  return crypto.createHash('sha256').update(String(rawToken || ''), 'utf8').digest('hex');
}

export function resolveCurrentExecutionMode(override?: ExecutionMode): ExecutionMode {
  const isTestEnv = Boolean(process.env.VITEST) || process.env.NODE_ENV === 'test';
  // G02: Mode authority comes strictly from server environment policy — overrides allowed ONLY in isolated tests!
  if (isTestEnv && (override === 'real' || override === 'simulated')) return override;
  const rawEnv = String(process.env.SOCGO_ENV || '').trim().toLowerCase();
  const isDry =
    String(process.env.DRY_RUN || '').trim().toLowerCase() === 'true' ||
    String(process.env.DRY_RUN || '').trim().toLowerCase() === '1' ||
    String(process.env.SOCGO_DRY_RUN || '').trim().toLowerCase() === 'true' ||
    String(process.env.SOCGO_DRY_RUN || '').trim().toLowerCase() === '1';
  if (isDry || rawEnv === 'sandbox') return 'simulated';
  if (rawEnv === 'production' || rawEnv === 'staging') return 'real';
  const envPolicy = resolveEnvironmentPolicy();
  return envPolicy.allowRealSideEffects ? 'real' : 'simulated';
}

export function hashGrantToken(rawToken: string): string {
  return crypto.createHash('sha256').update(String(rawToken || ''), 'utf8').digest('hex');
}

export function vnDayWindowKey(nowMs: number = Date.now()): string {
  return new Date(nowMs + 7 * 3600_000).toISOString().slice(0, 10);
}

export function vnMonthWindowKey(nowMs: number = Date.now()): string {
  return new Date(nowMs + 7 * 3600_000).toISOString().slice(0, 7);
}

/**
 * Creates a verified local pre-send error (guaranteed thrown BEFORE any network/provider call
 * left this process). ONLY errors created with this helper (or explicitly marked
 * `preSendNoSideEffect: true` / `providerConfirmedNoSideEffect: true`) classify as `failed_no_side_effect`.
 */
export function createVerifiedPreSendError(
  message: string,
  code: string,
  statusCode = 400,
): AppError & { preSendNoSideEffect: true } {
  const err = new AppError(redactSensitiveString(message), statusCode, code) as AppError & {
    preSendNoSideEffect: true;
  };
  err.preSendNoSideEffect = true;
  return err;
}

/**
 * B08.1 Hardening (Section 5): Strict transport failure classification.
 * NEVER assumes generic HTTP 400/401/403 or free-text error strings mean "no side effect".
 * ONLY returns `failed_no_side_effect` when:
 * 1) Request is proven never to have left this process (`preSendNoSideEffect === true`), OR
 * 2) Provider explicitly confirmed no external side effect occurred (`providerConfirmedNoSideEffect === true`).
 * ALL other errors default conservatively to `unknown_result` (opening an incident, holding quota, NO auto-retry).
 */
export function classifyTransportFailure(err: unknown): {
  state: 'failed_no_side_effect' | 'unknown_result';
  reasonCode: string;
  message: string;
} {
  const rawMsg = err instanceof Error ? err.message : String(err || 'Lỗi thực thi không xác định');
  const msg = redactSensitiveString(rawMsg);
  const code =
    err && typeof err === 'object' && 'code' in err && typeof (err as { code?: unknown }).code === 'string'
      ? String((err as { code: string }).code)
      : '';
  const preSendVerified = Boolean(
    err &&
      typeof err === 'object' &&
      'preSendNoSideEffect' in err &&
      (err as { preSendNoSideEffect?: unknown }).preSendNoSideEffect === true,
  );
  const providerNoOpVerified = Boolean(
    err &&
      typeof err === 'object' &&
      'providerConfirmedNoSideEffect' in err &&
      (err as { providerConfirmedNoSideEffect?: unknown }).providerConfirmedNoSideEffect === true,
  );

  if (preSendVerified || providerNoOpVerified) {
    return {
      state: 'failed_no_side_effect',
      reasonCode: code || (preSendVerified ? 'PRE_SEND_VERIFIED_NO_OP' : 'PROVIDER_CONFIRMED_NO_OP'),
      message: msg,
    };
  }

  const isTimeoutFlag = Boolean(
    err && typeof err === 'object' && 'isTimeout' in err && (err as { isTimeout?: unknown }).isTimeout === true,
  );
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

  return {
    state: 'unknown_result',
    reasonCode: code || 'UNCERTAIN_EXECUTION_ERROR',
    message: msg,
  };
}

/**
 * B08.1 Hardening (Section 7): Forbid in-memory fallback in production or non-test environments!
 */
export function assertStorageAvailable(): 'postgres' | 'memory_test_only' {
  if (config.databaseUrl) return 'postgres';
  const envPolicy = resolveEnvironmentPolicy();
  const isIsolatedTest = Boolean(process.env.VITEST) || process.env.NODE_ENV === 'test';
  if (envPolicy.env === 'production' || !isIsolatedTest) {
    throw new AppError(
      'Chặn thực thi (EXECUTION_DB_ERROR): Thiếu kết nối PostgreSQL (DATABASE_URL) — tuyệt đối không fallback bộ nhớ RAM ở môi trường vận hành.',
      503,
      'EXECUTION_DB_ERROR',
    );
  }
  return 'memory_test_only';
}

export interface AcquireSlotParams extends ServerIdempotencyKeyInput {
  taskId?: string | null;
  entityType?: string;
  entityId?: string;
  workerId: string;
  leaseTtlMs?: number;
  quota?: ExecutionQuotaRules;
  /** Optional server-issued single-use retry grant ID (preferred over boolean!) */
  retryGrantId?: string;
  /** Optional raw single-use retry grant token (verified via SHA-256 against DB) */
  retryGrantToken?: string;
  /** Internal server flag (NEVER accepted from client HTTP): STILL requires active DB grant & existing ledger! */
  allowAuthorizedRetry?: boolean;
  /** Optional pinned ledger ID / key / source attempt for server-side retry verification (F03) */
  expectedIdempotencyId?: string;
  expectedIdempotencyKey?: string;
  expectedSourceAttemptNo?: number;
  /** Explicit execution mode override ('real' | 'simulated'); defaults to environment policy */
  executionModeOverride?: ExecutionMode;
  /** Redacted context stored for server-side controlled retry dispatch */
  retryContext?: Record<string, unknown>;
}

export type AcquireSlotResult =
  | {
      acquired: true;
      outcome: 'ACQUIRED';
      record: ExecutionIdempotencyRecord;
      executionToken: string;
      consumedGrantId?: string;
      consumedIncidentId?: string;
    }
  | {
      acquired: false;
      outcome:
        | 'DUPLICATE_SUCCEEDED'
        | 'IN_FLIGHT_DUPLICATE'
        | 'RECONCILIATION_REQUIRED'
        | 'CANCELLED'
        | 'QUOTA_EXCEEDED'
        | 'COOLDOWN_ACTIVE'
        | 'BUDGET_EXCEEDED';
      record?: ExecutionIdempotencyRecord;
      cachedResult?: Record<string, unknown>;
      reason_code: string;
      message: string;
      /** Internal PG TX signal: true ONLY when an intentional state transition (expired lease/grant) was persisted on denial */
      _persistedStateTransition?: boolean;
    };

export interface CompleteSlotParams {
  companyId: string;
  idempotencyKey: string;
  executionToken: string;
  /** Optional pre-hashed token (used by Browser single-TX atomic completion without raw tokens) */
  executionTokenHash?: string;
  executionGeneration?: number;
  workerId?: string;
  /** Optional execution mode pin — prevents cross-mode completion */
  executionMode?: ExecutionMode;
  status: 'succeeded' | 'failed_no_side_effect' | 'unknown_result' | 'pending_reconciliation';
  externalId?: string;
  resultUrl?: string;
  resultPayload?: Record<string, unknown>;
  evidence?: Record<string, unknown>;
  errorCode?: string;
  errorMessage?: string;
  incidentSeverity?: 'low' | 'medium' | 'high' | 'critical';
  /** B08.4 (H05): Optional consumed retry incident/grant linkage for atomic SAME-TX resolution on success! */
  consumedIncidentId?: string;
  consumedGrantId?: string;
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
    logical_occurrence_key: String(r.logical_occurrence_key || r.business_run_key || ''),
    canonical_occurrence_key: String(r.canonical_occurrence_key || ''),
    legacy_quarantine_reason: String(r.legacy_quarantine_reason || ''),
    schema_compat_version: Number(r.schema_compat_version ?? ENGINE_SCHEMA_COMPAT_VERSION),
    status: r.status as ExecutionLifecycleState,
    execution_mode: (
      String(r.execution_mode || 'real') === 'simulated'
        ? 'simulated'
        : String(r.execution_mode || 'real') === 'legacy_unknown'
          ? 'legacy_unknown'
          : 'real'
    ) as LedgerExecutionMode,
    execution_token: String(r.execution_token || ''),
    execution_token_hash: String(r.execution_token_hash || ''),
    execution_generation: Number(r.execution_generation || 1),
    is_cancelled: Boolean(r.is_cancelled),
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
    retry_context_json:
      r.retry_context_json && typeof r.retry_context_json === 'object'
        ? (r.retry_context_json as Record<string, unknown>)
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

export function normalizeRetryGrantRow(r: Record<string, unknown>): ExecutionRetryGrantRecord {
  const toIso = (v: unknown): string | null => {
    if (!v) return null;
    if (v instanceof Date) return v.toISOString();
    return String(v);
  };
  return {
    id: String(r.id),
    company_id: String(r.company_id),
    incident_id: String(r.incident_id),
    idempotency_id: String(r.idempotency_id),
    idempotency_key: String(r.idempotency_key),
    source_attempt_no: Number(r.source_attempt_no || 1),
    source_execution_generation: Number(r.source_execution_generation || 1),
    execution_mode: (String(r.execution_mode || 'real') === 'simulated' ? 'simulated' : 'real') as ExecutionMode,
    canonical_occurrence_key: String(r.canonical_occurrence_key || ''),
    channel: String(r.channel || ''),
    action: String(r.action || ''),
    target_id: String(r.target_id || ''),
    sender_account_id: String(r.sender_account_id || ''),
    approval_id: r.approval_id ? String(r.approval_id) : null,
    approval_digest: String(r.approval_digest || ''),
    grant_token_hash: String(r.grant_token_hash || ''),
    status: r.status as ExecutionRetryGrantRecord['status'],
    authorized_by_id: String(r.authorized_by_id || ''),
    authorized_by_name: String(r.authorized_by_name || ''),
    consumed_at: toIso(r.consumed_at),
    consumed_attempt_no: r.consumed_attempt_no !== null && r.consumed_attempt_no !== undefined ? Number(r.consumed_attempt_no) : null,
    consumed_generation: r.consumed_generation !== null && r.consumed_generation !== undefined ? Number(r.consumed_generation) : null,
    consumed_by_worker: String(r.consumed_by_worker || ''),
    expires_at: toIso(r.expires_at) || new Date().toISOString(),
    created_at: toIso(r.created_at) || new Date().toISOString(),
  };
}

// =============================================================================
// ISOLATED TEST IN-MEMORY STORE (NEVER USED IN PRODUCTION OR WHEN DATABASE_URL IS SET!)
// =============================================================================
interface MemoryQuotaEntry {
  used_count: number;
  used_budget_vnd: number;
  last_executed_at: number | null;
  last_owner_idempotency_id?: string | null;
  last_owner_attempt_no?: number | null;
  last_owner_generation?: number | null;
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
  execution_mode: LedgerExecutionMode;
  incident_status: 'open' | 'reconciled_sent' | 'reconciled_not_sent' | 'retry_approved' | 'resolved' | 'cancelled';
  severity: 'low' | 'medium' | 'high' | 'critical';
  reason_code: string;
  summary: string;
  evidence_json: Record<string, unknown>;
  reconciliation_evidence_type: string;
  reconciliation_evidence_ref: string;
  reconciliation_evidence_json: Record<string, unknown>;
  reconciliation_evidence_digest: string;
  canonical_occurrence_key: string;
  verification_source: string;
  source_approval_digest: string;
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
  reservations: ExecutionQuotaReservationRow[] = [];
  attemptHistory: ExecutionAttemptHistoryRecord[] = [];
  retryGrants = new Map<string, ExecutionRetryGrantRecord>();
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
    this.reservations = [];
    this.attemptHistory = [];
    this.retryGrants.clear();
    this.incidents.clear();
    this.auditLogs = [];
  }
}

export const memoryExecutionControlStore = new MemoryExecutionControlStore();

// =============================================================================
// POSTGRESQL CLOCK, ENGINE COMPAT STAMP & LIVE DB ROLLBACK KILL SWITCH HELPERS
// =============================================================================
function hasTestNowOverride(overrideNowMs?: number): overrideNowMs is number {
  const isTestEnv = Boolean(process.env.VITEST) || process.env.NODE_ENV === 'test';
  return isTestEnv && typeof overrideNowMs === 'number' && Number.isFinite(overrideNowMs);
}

async function resolvePgNowMs(client: PoolClient, overrideNowMs?: number): Promise<{ nowMs: number; nowIso: string }> {
  if (hasTestNowOverride(overrideNowMs)) {
    return { nowMs: overrideNowMs, nowIso: new Date(overrideNowMs).toISOString() };
  }
  const r = await client.query<{ db_now: string | Date }>(`SELECT clock_timestamp() AS db_now`);
  const raw = r.rows[0]?.db_now;
  const d = raw instanceof Date ? raw : new Date(String(raw || Date.now()));
  return { nowMs: d.getTime(), nowIso: d.toISOString() };
}

/**
 * B08.4 (H01): Stamps transaction-local PostgreSQL capability version (`socgo.engine_compat_version = 4`)
 * so `trg_exec_idem_compat_guard` can provably distinguish B08.4 binaries from legacy B08.0–B08.3 binaries
 * on BOTH INSERT and UPDATE.
 */
export async function stampPgEngineCompatVersion(client: PoolClient): Promise<void> {
  await client.query(`SELECT set_config('socgo.engine_compat_version', $1, true)`, [
    String(ENGINE_SCHEMA_COMPAT_VERSION),
  ]);
}

/**
 * B08.5 (I01): STRICT MANDATORY live DB `execution_schema_guard` check — verifies BOTH
 * table/singleton existence, `rollback_kill_switch = FALSE`, AND `ENGINE_SCHEMA_COMPAT_VERSION >= min_compatible_engine_version`.
 * ALWAYS fails closed (`EXECUTION_SCHEMA_GUARD_MISSING`) when table (`42P01`) or singleton row is absent!
 */
export async function assertRollbackKillSwitchInactiveWithClient(
  client: Pick<PoolClient, 'query'>,
): Promise<{ ok: true; minCompatibleEngineVersion: number } | { ok: false; reason_code: string; message: string }> {
  try {
    const res = await client.query<{
      min_compatible_engine_version: number;
      rollback_kill_switch: boolean;
      reason: string;
    }>(
      `SELECT min_compatible_engine_version, rollback_kill_switch, reason
         FROM public.execution_schema_guard
        WHERE singleton_id = 1
        LIMIT 1`,
    );
    const row = res.rows[0];
    if (!row) {
      return {
        ok: false,
        reason_code: 'EXECUTION_SCHEMA_GUARD_MISSING',
        message: 'Thiếu bản ghi đơn nhất execution_schema_guard (singleton_id=1) — chặn thực thi (fail-closed).',
      };
    }
    if (Boolean(row.rollback_kill_switch)) {
      return {
        ok: false,
        reason_code: 'EXECUTION_ROLLBACK_KILL_SWITCH_ACTIVE',
        message: `Chặn thực thi (EXECUTION_ROLLBACK_KILL_SWITCH_ACTIVE): Công tắc dừng rollback DB đang bật${row.reason ? ` (${redactSensitiveString(row.reason)})` : ''}.`,
      };
    }
    const minVer = Number(row.min_compatible_engine_version || 0);
    if (ENGINE_SCHEMA_COMPAT_VERSION < minVer) {
      return {
        ok: false,
        reason_code: 'EXECUTION_SCHEMA_INCOMPATIBLE_ROLLBACK',
        message: `Phiên bản engine (v${ENGINE_SCHEMA_COMPAT_VERSION}) thấp hơn yêu cầu tối thiểu của DB (v${minVer}) — chặn thực thi.`,
      };
    }
    return { ok: true, minCompatibleEngineVersion: minVer };
  } catch (err) {
    const code = err && typeof err === 'object' && 'code' in err ? String((err as { code?: unknown }).code || '') : '';
    const msg = err instanceof Error ? err.message : String(err);
    if (code === '42P01' || /relation "public\.execution_schema_guard" does not exist/i.test(msg)) {
      return {
        ok: false,
        reason_code: 'EXECUTION_SCHEMA_GUARD_MISSING',
        message: 'Thiếu bảng public.execution_schema_guard (chưa hoàn tất migration bảo vệ schema) — chặn thực thi (fail-closed).',
      };
    }
    return {
      ok: false,
      reason_code: 'EXECUTION_DB_ERROR',
      message: `Không xác minh được trạng thái execution_schema_guard (${redactSensitiveString(msg)}) — chặn (fail-closed).`,
    };
  }
}

export async function assertRollbackKillSwitchInactive(): Promise<
  { ok: true; minCompatibleEngineVersion?: number } | { ok: false; reason_code: string; message: string }
> {
  const mode = assertStorageAvailable();
  if (mode !== 'postgres') return { ok: true };
  return assertRollbackKillSwitchInactiveWithClient(getPool());
}

const REQUIRED_EXECUTION_TABLES = [
  'public.execution_schema_guard',
  'public.execution_idempotency_records',
  'public.execution_idempotency_aliases',
  'public.execution_quota_counters',
  'public.execution_quota_reservations',
  'public.execution_incidents',
  'public.execution_retry_grants',
  'public.execution_reconciliation_evidences',
  'public.execution_attempt_history',
  'public.execution_migration_collisions',
] as const;

/**
 * B08.5 (I01): Startup preflight verifying execution_schema_guard singleton, rollback kill switch,
 * compatible engine version, and presence of all mandatory ledger/evidence/history tables!
 */
export async function verifyExecutionSchemaReadiness(
  clientOverride?: Pick<PoolClient, 'query'>,
): Promise<{ ok: true; engineVersion: number; minCompatibleEngineVersion: number }> {
  const client = clientOverride || (assertStorageAvailable() === 'postgres' ? getPool() : null);
  if (!client) {
    return { ok: true, engineVersion: ENGINE_SCHEMA_COMPAT_VERSION, minCompatibleEngineVersion: ENGINE_SCHEMA_COMPAT_VERSION };
  }
  const guardChk = await assertRollbackKillSwitchInactiveWithClient(client);
  if (!guardChk.ok) {
    throw new AppError(guardChk.message, 503, guardChk.reason_code);
  }
  const regRes = await client.query<{ tbl: string; reg: string | null }>(
    `SELECT t AS tbl, to_regclass(t)::text AS reg FROM unnest($1::text[]) AS t`,
    [Array.from(REQUIRED_EXECUTION_TABLES)],
  );
  const missing = regRes.rows.filter((r) => !r.reg).map((r) => r.tbl);
  if (missing.length > 0) {
    throw new AppError(
      `Thiếu bảng kiểm soát thực thi bắt buộc khi khởi động (${missing.join(', ')}) — chặn khởi động (EXECUTION_SCHEMA_GUARD_MISSING).`,
      503,
      'EXECUTION_SCHEMA_GUARD_MISSING',
    );
  }
  return {
    ok: true,
    engineVersion: ENGINE_SCHEMA_COMPAT_VERSION,
    minCompatibleEngineVersion: guardChk.minCompatibleEngineVersion,
  };
}

// =============================================================================
// IMMUTABLE PER-ATTEMPT EXECUTION HISTORY HELPERS (I03)
// =============================================================================
async function recordAttemptHistoryInPgTx(
  client: PoolClient,
  rec: ExecutionIdempotencyRecord,
  retryGrantId?: string | null,
): Promise<void> {
  await client.query(
    `INSERT INTO public.execution_attempt_history
      (company_id, idempotency_id, idempotency_key, canonical_occurrence_key, execution_mode,
       attempt_no, execution_generation, channel, action, sender_account_id, target_id,
       approval_id, approval_digest, worker_id, status, external_id, result_url,
       error_code, error_message, retry_grant_id, started_at, finished_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22)
     ON CONFLICT (company_id, idempotency_id, attempt_no, execution_generation) DO NOTHING`,
    [
      rec.company_id,
      rec.id,
      rec.idempotency_key,
      rec.canonical_occurrence_key || '',
      rec.execution_mode || 'real',
      rec.attempt_no,
      rec.execution_generation,
      rec.channel,
      rec.action,
      rec.sender_account_id,
      rec.target_id,
      isUuidString(rec.approval_id) ? rec.approval_id : null,
      rec.approval_digest || '',
      rec.worker_id || '',
      rec.status,
      rec.external_id || '',
      rec.result_url || '',
      rec.error_code || '',
      rec.error_message || '',
      isUuidString(retryGrantId) ? retryGrantId : null,
      rec.started_at || rec.created_at || new Date().toISOString(),
      rec.finished_at,
    ],
  );
}

async function updateAttemptHistoryOutcomeInPgTx(
  client: PoolClient,
  rec: ExecutionIdempotencyRecord,
): Promise<void> {
  // J04: Only transition non-terminal attempt rows; finalized rows remain strictly immutable!
  await client.query(
    `UPDATE public.execution_attempt_history
        SET status=$5,
            external_id=COALESCE(NULLIF($6, ''), external_id),
            result_url=COALESCE(NULLIF($7, ''), result_url),
            error_code=$8,
            error_message=$9,
            finished_at=$10,
            updated_at=clock_timestamp()
      WHERE company_id=$1 AND idempotency_id=$2 AND attempt_no=$3 AND execution_generation=$4
        AND status IN ('executing', 'not_executed')`,
    [
      rec.company_id,
      rec.id,
      rec.attempt_no,
      rec.execution_generation,
      rec.status,
      rec.external_id || '',
      rec.result_url || '',
      rec.error_code || '',
      rec.error_message || '',
      rec.finished_at,
    ],
  );
}

function recordAttemptHistoryInMemory(rec: ExecutionIdempotencyRecord, retryGrantId?: string | null): void {
  const exists = memoryExecutionControlStore.attemptHistory.some(
    (h) =>
      h.company_id === rec.company_id &&
      h.idempotency_id === rec.id &&
      h.attempt_no === rec.attempt_no &&
      h.execution_generation === rec.execution_generation,
  );
  if (exists) return;
  const nowIso = rec.started_at || rec.created_at || new Date().toISOString();
  memoryExecutionControlStore.attemptHistory.push({
    id: crypto.randomUUID(),
    company_id: rec.company_id,
    idempotency_id: rec.id,
    idempotency_key: rec.idempotency_key,
    canonical_occurrence_key: rec.canonical_occurrence_key || '',
    execution_mode: rec.execution_mode || 'real',
    attempt_no: rec.attempt_no,
    execution_generation: rec.execution_generation,
    channel: rec.channel,
    action: rec.action,
    sender_account_id: rec.sender_account_id,
    target_id: rec.target_id,
    approval_id: rec.approval_id,
    approval_digest: rec.approval_digest || '',
    worker_id: rec.worker_id || '',
    status: rec.status,
    external_id: rec.external_id || '',
    result_url: rec.result_url || '',
    error_code: rec.error_code || '',
    error_message: rec.error_message || '',
    retry_grant_id: retryGrantId || null,
    started_at: nowIso,
    finished_at: rec.finished_at,
    created_at: nowIso,
    updated_at: nowIso,
  });
}

function updateAttemptHistoryOutcomeInMemory(rec: ExecutionIdempotencyRecord): void {
  const entry = memoryExecutionControlStore.attemptHistory.find(
    (h) =>
      h.company_id === rec.company_id &&
      h.idempotency_id === rec.id &&
      h.attempt_no === rec.attempt_no &&
      h.execution_generation === rec.execution_generation,
  );
  if (!entry) return;
  // J04: Never overwrite an already-finalized attempt history row!
  if (entry.status !== 'executing' && entry.status !== 'not_executed') return;
  entry.status = rec.status;
  if (rec.external_id) entry.external_id = rec.external_id;
  if (rec.result_url) entry.result_url = rec.result_url;
  entry.error_code = rec.error_code || '';
  entry.error_message = rec.error_message || '';
  entry.finished_at = rec.finished_at;
  entry.updated_at = rec.updated_at || new Date().toISOString();
}

export async function listExecutionAttemptHistory(
  companyId: string,
  idempotencyId: string,
): Promise<ExecutionAttemptHistoryRecord[]> {
  const mode = assertStorageAvailable();
  if (mode === 'postgres') {
    const res = await getPool().query<Record<string, unknown>>(
      `SELECT * FROM public.execution_attempt_history
        WHERE company_id=$1 AND idempotency_id=$2
        ORDER BY attempt_no ASC, execution_generation ASC`,
      [companyId, idempotencyId],
    );
    const toIso = (v: unknown): string | null => (!v ? null : v instanceof Date ? v.toISOString() : String(v));
    return res.rows.map((r) => ({
      id: String(r.id),
      company_id: String(r.company_id),
      idempotency_id: String(r.idempotency_id),
      idempotency_key: String(r.idempotency_key),
      canonical_occurrence_key: String(r.canonical_occurrence_key || ''),
      execution_mode: (String(r.execution_mode || 'real') as LedgerExecutionMode) || 'real',
      attempt_no: Number(r.attempt_no || 1),
      execution_generation: Number(r.execution_generation || 1),
      channel: r.channel as ExecutionChannel,
      action: String(r.action || ''),
      sender_account_id: String(r.sender_account_id || ''),
      target_id: String(r.target_id || ''),
      approval_id: r.approval_id ? String(r.approval_id) : null,
      approval_digest: String(r.approval_digest || ''),
      worker_id: String(r.worker_id || ''),
      status: r.status as ExecutionLifecycleState,
      external_id: String(r.external_id || ''),
      result_url: String(r.result_url || ''),
      error_code: String(r.error_code || ''),
      error_message: String(r.error_message || ''),
      retry_grant_id: r.retry_grant_id ? String(r.retry_grant_id) : null,
      started_at: toIso(r.started_at) || new Date().toISOString(),
      finished_at: toIso(r.finished_at),
      created_at: toIso(r.created_at) || new Date().toISOString(),
      updated_at: toIso(r.updated_at) || new Date().toISOString(),
    }));
  }
  return memoryExecutionControlStore.attemptHistory
    .filter((h) => h.company_id === companyId && h.idempotency_id === idempotencyId)
    .sort((a, b) => a.attempt_no - b.attempt_no || a.execution_generation - b.execution_generation)
    .map((h) => ({ ...h }));
}

// =============================================================================
// EXACT SCOPED QUOTA / COOLDOWN / BUDGET RESERVATION & REFUND (PG + MEMORY)
// =============================================================================

type PlannedReservation = {
  scopeType: Exclude<QuotaScopeType, 'cooldown'>;
  scopeKey: string;
  windowKey: string;
  amountCount: number;
  amountBudgetVnd: number;
};

async function reserveQuotaInPgTx(
  client: PoolClient,
  args: {
    companyId: string;
    idempotencyId: string;
    idempotencyKey: string;
    attemptNo: number;
    executionGeneration: number;
    channel: ExecutionChannel;
    senderAccountId: string;
    executionMode: ExecutionMode;
    quota?: ExecutionQuotaRules;
    nowMs: number;
    nowIso: string;
  },
): Promise<
  | { ok: true; charged: boolean; dayWindow: string; costVnd: number }
  | {
      ok: false;
      outcome: 'QUOTA_EXCEEDED' | 'COOLDOWN_ACTIVE' | 'BUDGET_EXCEEDED';
      reason_code: string;
      message: string;
    }
> {
  const q = args.quota;
  if (!q) return { ok: true, charged: false, dayWindow: '', costVnd: 0 };
  validateQuotaRules(q);

  const modePrefix = args.executionMode === 'simulated' ? 'sim::' : '';
  const dayWindow = vnDayWindowKey(args.nowMs);
  const monthWindow = vnMonthWindowKey(args.nowMs);
  const companyScopeKey = `${modePrefix}company`;
  const channelScopeKey = `${modePrefix}${args.channel}`;
  const accScopeKey = `${modePrefix}${args.channel}:${args.senderAccountId}`;
  const accActionScopeKey = q.accountActionKey ? `${modePrefix}${args.channel}:${args.senderAccountId}:${q.accountActionKey}` : '';
  const campScopeKey = q.campaignId ? `${modePrefix}${args.channel}:${q.campaignId}` : '';
  const costVnd = Math.max(0, Math.round(q.estimatedCostVnd || 0));

  const hasCompanyDaily = typeof q.companyDailyLimit === 'number' && Number.isFinite(q.companyDailyLimit) && q.companyDailyLimit >= 0;
  const hasChannelDaily = typeof q.channelDailyLimit === 'number' && Number.isFinite(q.channelDailyLimit) && q.channelDailyLimit >= 0;
  const hasAccountDaily = typeof q.accountDailyLimit === 'number' && Number.isFinite(q.accountDailyLimit) && q.accountDailyLimit >= 0;
  const hasAccountActionDaily =
    Boolean(accActionScopeKey) &&
    typeof q.accountActionDailyLimit === 'number' &&
    Number.isFinite(q.accountActionDailyLimit) &&
    q.accountActionDailyLimit >= 0;
  const hasCampaignDaily =
    Boolean(campScopeKey) &&
    typeof q.campaignDailyLimit === 'number' &&
    Number.isFinite(q.campaignDailyLimit) &&
    q.campaignDailyLimit >= 0;
  const hasCooldown = typeof q.accountCooldownSec === 'number' && Number.isFinite(q.accountCooldownSec) && q.accountCooldownSec > 0;
  const hasBudget =
    typeof q.monthlyBudgetVnd === 'number' &&
    Number.isFinite(q.monthlyBudgetVnd) &&
    q.monthlyBudgetVnd >= 0 &&
    costVnd > 0;

  if (
    !hasCompanyDaily &&
    !hasChannelDaily &&
    !hasAccountDaily &&
    !hasAccountActionDaily &&
    !hasCampaignDaily &&
    !hasCooldown &&
    !hasBudget
  ) {
    return { ok: true, charged: false, dayWindow: '', costVnd: 0 };
  }

  const planned: PlannedReservation[] = [];

  // Lock counters in deterministic canonical order (company -> channel -> account -> account_action -> campaign -> budget -> cooldown) to prevent deadlocks!
  const checkDaily = async (
    scopeType: 'company' | 'channel' | 'account' | 'account_action' | 'campaign',
    scopeKey: string,
    limit: number,
    reasonCode: string,
    label: string,
  ) => {
    if (limit <= 0) {
      return {
        ok: false as const,
        outcome: 'QUOTA_EXCEEDED' as const,
        reason_code: reasonCode,
        message: `${label} có giới hạn ngày = 0 — chặn thực thi.`,
      };
    }
    await client.query(
      `INSERT INTO public.execution_quota_counters (company_id, scope_type, scope_key, window_key, used_count, used_budget_vnd, execution_mode)
       VALUES ($1, $2, $3, $4, 0, 0, $5)
       ON CONFLICT (company_id, scope_type, scope_key, window_key) DO NOTHING`,
      [args.companyId, scopeType, scopeKey, dayWindow, args.executionMode],
    );
    const r = await client.query<{ used_count: number }>(
      `SELECT used_count FROM public.execution_quota_counters
        WHERE company_id=$1 AND scope_type=$2 AND scope_key=$3 AND window_key=$4
        FOR UPDATE`,
      [args.companyId, scopeType, scopeKey, dayWindow],
    );
    const used = Number(r.rows[0]?.used_count || 0);
    if (used >= limit) {
      return {
        ok: false as const,
        outcome: 'QUOTA_EXCEEDED' as const,
        reason_code: reasonCode,
        message: `${label} đã chạm hạn mức ngày (${used}/${limit}).`,
      };
    }
    planned.push({
      scopeType,
      scopeKey,
      windowKey: dayWindow,
      amountCount: 1,
      amountBudgetVnd: 0,
    });
    return { ok: true as const };
  };

  if (hasCompanyDaily) {
    const chk = await checkDaily('company', companyScopeKey, q.companyDailyLimit!, 'COMPANY_DAILY_QUOTA_EXCEEDED', 'Doanh nghiệp');
    if (!chk.ok) return chk;
  }
  if (hasChannelDaily) {
    const chk = await checkDaily('channel', channelScopeKey, q.channelDailyLimit!, 'CHANNEL_DAILY_QUOTA_EXCEEDED', `Kênh ${args.channel}`);
    if (!chk.ok) return chk;
  }
  if (hasAccountDaily) {
    const chk = await checkDaily('account', accScopeKey, q.accountDailyLimit!, 'ACCOUNT_DAILY_QUOTA_EXCEEDED', `Tài khoản ${accScopeKey}`);
    if (!chk.ok) return chk;
  }
  if (hasAccountActionDaily) {
    // H06: Immutable legacy `account` carryover — subtract ONLY paired dual reservations
    // (`account` + `account_action` reserved on the EXACT same `(company_id, idempotency_key, attempt_no, window_key)`).
    // New unrelated `account_action`-only sends (e.g. `stranger`) NEVER decrement legacy carryover for `friend`,
    // and ZERO `LIKE` wildcard matching is used!
    let legacyCarryover = 0;
    const parentRes = await client.query<{ used_count: number }>(
      `SELECT used_count FROM public.execution_quota_counters
        WHERE company_id=$1 AND scope_type='account' AND scope_key=$2 AND window_key=$3
        FOR UPDATE`,
      [args.companyId, accScopeKey, dayWindow],
    );
    const parentAcctUsed = Number(parentRes.rows[0]?.used_count || 0);
    if (parentAcctUsed > 0) {
      const pairedRes = await client.query<{ total: string | number }>(
        `SELECT COALESCE(SUM(r_acc.amount_count), 0) AS total
           FROM public.execution_quota_reservations r_acc
          WHERE r_acc.company_id=$1
            AND r_acc.scope_type='account'
            AND r_acc.scope_key=$2
            AND r_acc.window_key=$3
            AND r_acc.status='reserved'
            AND EXISTS (
              SELECT 1 FROM public.execution_quota_reservations r_act
               WHERE r_act.company_id = r_acc.company_id
                 AND r_act.idempotency_key = r_acc.idempotency_key
                 AND r_act.attempt_no = r_acc.attempt_no
                 AND r_act.window_key = r_acc.window_key
                 AND r_act.scope_type = 'account_action'
                 AND r_act.status = 'reserved'
            )`,
        [args.companyId, accScopeKey, dayWindow],
      );
      const pairedDualSum = Number(pairedRes.rows[0]?.total || 0);
      legacyCarryover = Math.max(0, parentAcctUsed - pairedDualSum);
    }

    if (q.accountActionDailyLimit! <= 0) {
      return {
        ok: false,
        outcome: 'QUOTA_EXCEEDED',
        reason_code: 'ACCOUNT_DAILY_QUOTA_EXCEEDED',
        message: `Tài khoản ${accActionScopeKey} có giới hạn ngày = 0 — chặn thực thi.`,
      };
    }
    await client.query(
      `INSERT INTO public.execution_quota_counters (company_id, scope_type, scope_key, window_key, used_count, used_budget_vnd, execution_mode)
       VALUES ($1, 'account_action', $2, $3, 0, 0, $4)
       ON CONFLICT (company_id, scope_type, scope_key, window_key) DO NOTHING`,
      [args.companyId, accActionScopeKey, dayWindow, args.executionMode],
    );
    const r = await client.query<{ used_count: number }>(
      `SELECT used_count FROM public.execution_quota_counters
        WHERE company_id=$1 AND scope_type='account_action' AND scope_key=$2 AND window_key=$3
        FOR UPDATE`,
      [args.companyId, accActionScopeKey, dayWindow],
    );
    const used = Number(r.rows[0]?.used_count || 0);
    const effectiveUsed = used + legacyCarryover;
    if (effectiveUsed >= q.accountActionDailyLimit!) {
      return {
        ok: false,
        outcome: 'QUOTA_EXCEEDED',
        reason_code: 'ACCOUNT_DAILY_QUOTA_EXCEEDED',
        message: `Tài khoản ${accActionScopeKey} đã chạm hạn mức ngày (${effectiveUsed}/${q.accountActionDailyLimit!}${legacyCarryover > 0 ? `, gồm ${legacyCarryover} lượt từ bộ đếm tài khoản cũ cùng ngày` : ''}).`,
      };
    }
    planned.push({
      scopeType: 'account_action',
      scopeKey: accActionScopeKey,
      windowKey: dayWindow,
      amountCount: 1,
      amountBudgetVnd: 0,
    });
  }
  if (hasCampaignDaily) {
    const chk = await checkDaily('campaign', campScopeKey, q.campaignDailyLimit!, 'CAMPAIGN_DAILY_QUOTA_EXCEEDED', `Chiến dịch ${campScopeKey}`);
    if (!chk.ok) return chk;
  }

  if (hasBudget) {
    if (q.monthlyBudgetVnd! <= 0 || costVnd > q.monthlyBudgetVnd!) {
      return {
        ok: false,
        outcome: 'BUDGET_EXCEEDED',
        reason_code: 'MONTHLY_BUDGET_EXCEEDED',
        message: `Chi phí thực thi (${costVnd} VND) vượt ngân sách tháng (${q.monthlyBudgetVnd} VND).`,
      };
    }
    await client.query(
      `INSERT INTO public.execution_quota_counters (company_id, scope_type, scope_key, window_key, used_count, used_budget_vnd, execution_mode)
       VALUES ($1, 'budget', $2, $3, 0, 0, $4)
       ON CONFLICT (company_id, scope_type, scope_key, window_key) DO NOTHING`,
      [args.companyId, companyScopeKey, monthWindow, args.executionMode],
    );
    const bRes = await client.query<{ used_budget_vnd: string | number }>(
      `SELECT used_budget_vnd FROM public.execution_quota_counters
        WHERE company_id=$1 AND scope_type='budget' AND scope_key=$2 AND window_key=$3
        FOR UPDATE`,
      [args.companyId, companyScopeKey, monthWindow],
    );
    const usedVnd = Number(bRes.rows[0]?.used_budget_vnd || 0);
    if (usedVnd + costVnd > q.monthlyBudgetVnd!) {
      return {
        ok: false,
        outcome: 'BUDGET_EXCEEDED',
        reason_code: 'MONTHLY_BUDGET_EXCEEDED',
        message: `Vượt ngân sách tháng đã cấu hình (${usedVnd + costVnd} / ${q.monthlyBudgetVnd} VND).`,
      };
    }
    planned.push({
      scopeType: 'budget',
      scopeKey: companyScopeKey,
      windowKey: monthWindow,
      amountCount: 1,
      amountBudgetVnd: costVnd,
    });
  }

  // Date-independent cross-midnight cooldown (window_key = 'global', NEVER resets at 00:00!)
  if (hasCooldown) {
    await client.query(
      `INSERT INTO public.execution_quota_counters (company_id, scope_type, scope_key, window_key, used_count, used_budget_vnd, execution_mode)
       VALUES ($1, 'cooldown', $2, 'global', 0, 0, $3)
       ON CONFLICT (company_id, scope_type, scope_key, window_key) DO NOTHING`,
      [args.companyId, accScopeKey, args.executionMode],
    );
    const cdRes = await client.query<{ last_executed_at: string | Date | null }>(
      `SELECT last_executed_at FROM public.execution_quota_counters
        WHERE company_id=$1 AND scope_type='cooldown' AND scope_key=$2 AND window_key='global'
        FOR UPDATE`,
      [args.companyId, accScopeKey],
    );
    const lastExec = cdRes.rows[0]?.last_executed_at;
    if (lastExec) {
      const lastMs = lastExec instanceof Date ? lastExec.getTime() : new Date(String(lastExec)).getTime();
      if (Number.isFinite(lastMs)) {
        const elapsedSec = (args.nowMs - lastMs) / 1000;
        if (elapsedSec < q.accountCooldownSec!) {
          const remain = Math.max(1, Math.ceil(q.accountCooldownSec! - elapsedSec));
          return {
            ok: false,
            outcome: 'COOLDOWN_ACTIVE',
            reason_code: 'ACCOUNT_COOLDOWN_ACTIVE',
            message: `Tài khoản ${accScopeKey} đang trong thời gian giãn cách (${remain}s còn lại).`,
          };
        }
      }
    }
  }

  // All checks passed -> apply ONLY planned counter increments + persist exact reservation rows!
  for (const p of planned) {
    await client.query(
      `UPDATE public.execution_quota_counters
          SET used_count = used_count + $5,
              used_budget_vnd = used_budget_vnd + $6,
              last_executed_at = $7,
              updated_at = NOW()
        WHERE company_id=$1 AND scope_type=$2 AND scope_key=$3 AND window_key=$4`,
      [args.companyId, p.scopeType, p.scopeKey, p.windowKey, p.amountCount, p.amountBudgetVnd, args.nowIso],
    );
    await client.query(
      `INSERT INTO public.execution_quota_reservations
        (company_id, idempotency_id, idempotency_key, attempt_no, scope_type, scope_key, window_key, amount_count, amount_budget_vnd, status, execution_mode)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'reserved',$10)
       ON CONFLICT (company_id, idempotency_key, attempt_no, scope_type, scope_key) DO NOTHING`,
      [
        args.companyId,
        args.idempotencyId,
        args.idempotencyKey,
        args.attemptNo,
        p.scopeType,
        p.scopeKey,
        p.windowKey,
        p.amountCount,
        p.amountBudgetVnd,
        args.executionMode,
      ],
    );
  }

  if (hasCooldown) {
    await client.query(
      `UPDATE public.execution_quota_counters
          SET last_executed_at = $3,
              last_owner_idempotency_id = $4,
              last_owner_attempt_no = $5,
              last_owner_generation = $6,
              updated_at = NOW()
        WHERE company_id=$1 AND scope_type='cooldown' AND scope_key=$2 AND window_key='global'`,
      [
        args.companyId,
        accScopeKey,
        args.nowIso,
        isUuidString(args.idempotencyId) ? args.idempotencyId : null,
        args.attemptNo,
        args.executionGeneration,
      ],
    );
  }

  return {
    ok: true,
    charged: planned.length > 0,
    dayWindow: planned.length > 0 ? dayWindow : '',
    costVnd: hasBudget ? costVnd : 0,
  };
}

type LockedReservationRow = {
  id: string;
  scope_type: string;
  scope_key: string;
  window_key: string;
  amount_count: number;
  amount_budget_vnd: string | number;
};

/**
 * B08.5 (I04): Read-only row lock acquisition for an attempt's active quota reservations.
 * Allows `completeExecutionSlotInPgTx` to lock reservations BEFORE the final lease-expiry CAS
 * WITHOUT mutating/refunding anything if waiting on lock crosses `lease_expires_at`!
 */
async function lockExecutionAttemptReservationsInPgTx(
  client: PoolClient,
  companyId: string,
  idempotencyKey: string,
  attemptNo: number,
): Promise<LockedReservationRow[]> {
  const resRows = await client.query<LockedReservationRow>(
    `SELECT id, scope_type, scope_key, window_key, amount_count, amount_budget_vnd
       FROM public.execution_quota_reservations
      WHERE company_id=$1 AND idempotency_key=$2 AND attempt_no=$3 AND status='reserved'
      ORDER BY scope_type ASC, scope_key ASC
      FOR UPDATE`,
    [companyId, idempotencyKey, attemptNo],
  );
  return resRows.rows;
}

async function applyLockedReservationRefundsInPgTx(
  client: PoolClient,
  companyId: string,
  rows: LockedReservationRow[],
  reason: string,
): Promise<number> {
  if (rows.length === 0) return 0;
  let refunded = 0;
  for (const row of rows) {
    const upd = await client.query(
      `UPDATE public.execution_quota_reservations
          SET status='refunded', refunded_at=clock_timestamp(), refund_reason=$2
        WHERE id=$1 AND status='reserved'
        RETURNING id`,
      [row.id, reason.slice(0, 120)],
    );
    if (!upd.rowCount) continue;
    await client.query(
      `UPDATE public.execution_quota_counters
          SET used_count = GREATEST(0, used_count - $5),
              used_budget_vnd = GREATEST(0, used_budget_vnd - $6),
              updated_at = clock_timestamp()
        WHERE company_id=$1 AND scope_type=$2 AND scope_key=$3 AND window_key=$4`,
      [
        companyId,
        row.scope_type,
        row.scope_key,
        row.window_key,
        Number(row.amount_count || 0),
        Number(row.amount_budget_vnd || 0),
      ],
    );
    refunded += 1;
  }
  return refunded;
}

/**
 * B08.1 Hardening (Section 3): Atomically refunds ONLY the exact reservations charged
 * by this specific `(companyId, idempotencyKey, attemptNo)` — at most once!
 * NEVER touches another request's scopes or counters.
 */
export async function refundExecutionAttemptReservationsInPgTx(
  client: PoolClient,
  companyId: string,
  idempotencyKey: string,
  attemptNo: number,
  reason: string,
): Promise<number> {
  const locked = await lockExecutionAttemptReservationsInPgTx(client, companyId, idempotencyKey, attemptNo);
  return applyLockedReservationRefundsInPgTx(client, companyId, locked, reason);
}

function reserveQuotaInMemory(args: {
  companyId: string;
  idempotencyId: string;
  idempotencyKey: string;
  attemptNo: number;
  executionGeneration: number;
  channel: ExecutionChannel;
  senderAccountId: string;
  executionMode: ExecutionMode;
  quota?: ExecutionQuotaRules;
  nowMs: number;
}):
  | { ok: true; charged: boolean; dayWindow: string; costVnd: number }
  | {
      ok: false;
      outcome: 'QUOTA_EXCEEDED' | 'COOLDOWN_ACTIVE' | 'BUDGET_EXCEEDED';
      reason_code: string;
      message: string;
    } {
  const q = args.quota;
  if (!q) return { ok: true, charged: false, dayWindow: '', costVnd: 0 };
  validateQuotaRules(q);

  const modePrefix = args.executionMode === 'simulated' ? 'sim::' : '';
  const dayWindow = vnDayWindowKey(args.nowMs);
  const monthWindow = vnMonthWindowKey(args.nowMs);
  const companyScopeKey = `${modePrefix}company`;
  const channelScopeKey = `${modePrefix}${args.channel}`;
  const accScopeKey = `${modePrefix}${args.channel}:${args.senderAccountId}`;
  const accActionScopeKey = q.accountActionKey ? `${modePrefix}${args.channel}:${args.senderAccountId}:${q.accountActionKey}` : '';
  const campScopeKey = q.campaignId ? `${modePrefix}${args.channel}:${q.campaignId}` : '';
  const costVnd = Math.max(0, Math.round(q.estimatedCostVnd || 0));

  const hasCompanyDaily = typeof q.companyDailyLimit === 'number' && Number.isFinite(q.companyDailyLimit) && q.companyDailyLimit >= 0;
  const hasChannelDaily = typeof q.channelDailyLimit === 'number' && Number.isFinite(q.channelDailyLimit) && q.channelDailyLimit >= 0;
  const hasAccountDaily = typeof q.accountDailyLimit === 'number' && Number.isFinite(q.accountDailyLimit) && q.accountDailyLimit >= 0;
  const hasAccountActionDaily =
    Boolean(accActionScopeKey) &&
    typeof q.accountActionDailyLimit === 'number' &&
    Number.isFinite(q.accountActionDailyLimit) &&
    q.accountActionDailyLimit >= 0;
  const hasCampaignDaily =
    Boolean(campScopeKey) &&
    typeof q.campaignDailyLimit === 'number' &&
    Number.isFinite(q.campaignDailyLimit) &&
    q.campaignDailyLimit >= 0;
  const hasCooldown = typeof q.accountCooldownSec === 'number' && Number.isFinite(q.accountCooldownSec) && q.accountCooldownSec > 0;
  const hasBudget =
    typeof q.monthlyBudgetVnd === 'number' &&
    Number.isFinite(q.monthlyBudgetVnd) &&
    q.monthlyBudgetVnd >= 0 &&
    costVnd > 0;

  if (
    !hasCompanyDaily &&
    !hasChannelDaily &&
    !hasAccountDaily &&
    !hasAccountActionDaily &&
    !hasCampaignDaily &&
    !hasCooldown &&
    !hasBudget
  ) {
    return { ok: true, charged: false, dayWindow: '', costVnd: 0 };
  }

  const planned: PlannedReservation[] = [];
  const checkDaily = (
    scopeType: 'company' | 'channel' | 'account' | 'account_action' | 'campaign',
    scopeKey: string,
    limit: number,
    reasonCode: string,
    label: string,
  ) => {
    if (limit <= 0) {
      return {
        ok: false as const,
        outcome: 'QUOTA_EXCEEDED' as const,
        reason_code: reasonCode,
        message: `${label} có giới hạn ngày = 0 — chặn thực thi.`,
      };
    }
    const key = memoryExecutionControlStore.quotaKey(args.companyId, scopeType, scopeKey, dayWindow);
    const cur = memoryExecutionControlStore.quotas.get(key) || { used_count: 0, used_budget_vnd: 0, last_executed_at: null };
    if (cur.used_count >= limit) {
      return {
        ok: false as const,
        outcome: 'QUOTA_EXCEEDED' as const,
        reason_code: reasonCode,
        message: `${label} đã chạm hạn mức ngày (${cur.used_count}/${limit}).`,
      };
    }
    planned.push({ scopeType, scopeKey, windowKey: dayWindow, amountCount: 1, amountBudgetVnd: 0 });
    return { ok: true as const };
  };

  if (hasCompanyDaily) {
    const chk = checkDaily('company', companyScopeKey, q.companyDailyLimit!, 'COMPANY_DAILY_QUOTA_EXCEEDED', 'Doanh nghiệp');
    if (!chk.ok) return chk;
  }
  if (hasChannelDaily) {
    const chk = checkDaily('channel', channelScopeKey, q.channelDailyLimit!, 'CHANNEL_DAILY_QUOTA_EXCEEDED', `Kênh ${args.channel}`);
    if (!chk.ok) return chk;
  }
  if (hasAccountDaily) {
    const chk = checkDaily('account', accScopeKey, q.accountDailyLimit!, 'ACCOUNT_DAILY_QUOTA_EXCEEDED', `Tài khoản ${accScopeKey}`);
    if (!chk.ok) return chk;
  }
  if (hasAccountActionDaily) {
    if (q.accountActionDailyLimit! <= 0) {
      return {
        ok: false,
        outcome: 'QUOTA_EXCEEDED',
        reason_code: 'ACCOUNT_DAILY_QUOTA_EXCEEDED',
        message: `Tài khoản ${accActionScopeKey} có giới hạn ngày = 0 — chặn thực thi.`,
      };
    }
    const parentAcct = memoryExecutionControlStore.quotas.get(
      memoryExecutionControlStore.quotaKey(args.companyId, 'account', accScopeKey, dayWindow),
    );
    const parentUsed = parentAcct?.used_count || 0;
    let pairedDualSum = 0;
    if (parentUsed > 0) {
      for (const rAcc of memoryExecutionControlStore.reservations) {
        if (
          rAcc.company_id === args.companyId &&
          rAcc.scope_type === 'account' &&
          rAcc.scope_key === accScopeKey &&
          rAcc.window_key === dayWindow &&
          rAcc.status === 'reserved'
        ) {
          const hasPairedAction = memoryExecutionControlStore.reservations.some(
            (rAct) =>
              rAct.company_id === rAcc.company_id &&
              rAct.idempotency_key === rAcc.idempotency_key &&
              rAct.attempt_no === rAcc.attempt_no &&
              rAct.window_key === rAcc.window_key &&
              rAct.scope_type === 'account_action' &&
              rAct.status === 'reserved',
          );
          if (hasPairedAction) pairedDualSum += rAcc.amount_count;
        }
      }
    }
    const legacyCarryover = Math.max(0, parentUsed - pairedDualSum);
    const curKey = memoryExecutionControlStore.quotaKey(args.companyId, 'account_action', accActionScopeKey, dayWindow);
    const cur = memoryExecutionControlStore.quotas.get(curKey) || { used_count: 0, used_budget_vnd: 0, last_executed_at: null };
    const effectiveUsed = cur.used_count + legacyCarryover;
    if (effectiveUsed >= q.accountActionDailyLimit!) {
      return {
        ok: false,
        outcome: 'QUOTA_EXCEEDED',
        reason_code: 'ACCOUNT_DAILY_QUOTA_EXCEEDED',
        message: `Tài khoản ${accActionScopeKey} đã chạm hạn mức ngày (${effectiveUsed}/${q.accountActionDailyLimit!}).`,
      };
    }
    planned.push({ scopeType: 'account_action', scopeKey: accActionScopeKey, windowKey: dayWindow, amountCount: 1, amountBudgetVnd: 0 });
  }
  if (hasCampaignDaily) {
    const chk = checkDaily('campaign', campScopeKey, q.campaignDailyLimit!, 'CAMPAIGN_DAILY_QUOTA_EXCEEDED', `Chiến dịch ${campScopeKey}`);
    if (!chk.ok) return chk;
  }

  if (hasBudget) {
    const bKey = memoryExecutionControlStore.quotaKey(args.companyId, 'budget', companyScopeKey, monthWindow);
    const bCur = memoryExecutionControlStore.quotas.get(bKey) || { used_count: 0, used_budget_vnd: 0, last_executed_at: null };
    if (q.monthlyBudgetVnd! <= 0 || bCur.used_budget_vnd + costVnd > q.monthlyBudgetVnd!) {
      return {
        ok: false,
        outcome: 'BUDGET_EXCEEDED',
        reason_code: 'MONTHLY_BUDGET_EXCEEDED',
        message: `Vượt ngân sách tháng đã cấu hình (${bCur.used_budget_vnd + costVnd} / ${q.monthlyBudgetVnd} VND).`,
      };
    }
    planned.push({ scopeType: 'budget', scopeKey: companyScopeKey, windowKey: monthWindow, amountCount: 1, amountBudgetVnd: costVnd });
  }

  if (hasCooldown) {
    const cdKey = memoryExecutionControlStore.quotaKey(args.companyId, 'cooldown', accScopeKey, 'global');
    const cdCur = memoryExecutionControlStore.quotas.get(cdKey);
    if (cdCur?.last_executed_at !== null && cdCur?.last_executed_at !== undefined) {
      const elapsedSec = (args.nowMs - cdCur.last_executed_at) / 1000;
      if (elapsedSec < q.accountCooldownSec!) {
        return {
          ok: false,
          outcome: 'COOLDOWN_ACTIVE',
          reason_code: 'ACCOUNT_COOLDOWN_ACTIVE',
          message: `Tài khoản ${accScopeKey} đang trong thời gian giãn cách (${Math.max(1, Math.ceil(q.accountCooldownSec! - elapsedSec))}s còn lại).`,
        };
      }
    }
  }

  const nowIso = new Date(args.nowMs).toISOString();
  for (const p of planned) {
    const k = memoryExecutionControlStore.quotaKey(args.companyId, p.scopeType, p.scopeKey, p.windowKey);
    const cur = memoryExecutionControlStore.quotas.get(k) || { used_count: 0, used_budget_vnd: 0, last_executed_at: null };
    memoryExecutionControlStore.quotas.set(k, {
      used_count: cur.used_count + p.amountCount,
      used_budget_vnd: cur.used_budget_vnd + p.amountBudgetVnd,
      last_executed_at: args.nowMs,
    });
    memoryExecutionControlStore.reservations.push({
      id: crypto.randomUUID(),
      company_id: args.companyId,
      idempotency_id: args.idempotencyId,
      idempotency_key: args.idempotencyKey,
      attempt_no: args.attemptNo,
      scope_type: p.scopeType,
      scope_key: p.scopeKey,
      window_key: p.windowKey,
      amount_count: p.amountCount,
      amount_budget_vnd: p.amountBudgetVnd,
      status: 'reserved',
      refunded_at: null,
      refund_reason: '',
      created_at: nowIso,
    });
  }

  if (hasCooldown) {
    const cdKey = memoryExecutionControlStore.quotaKey(args.companyId, 'cooldown', accScopeKey, 'global');
    const cdCur = memoryExecutionControlStore.quotas.get(cdKey) || { used_count: 0, used_budget_vnd: 0, last_executed_at: null };
    memoryExecutionControlStore.quotas.set(cdKey, {
      ...cdCur,
      last_executed_at: args.nowMs,
      last_owner_idempotency_id: args.idempotencyId,
      last_owner_attempt_no: args.attemptNo,
      last_owner_generation: args.executionGeneration,
    });
  }

  return {
    ok: true,
    charged: planned.length > 0,
    dayWindow: planned.length > 0 ? dayWindow : '',
    costVnd: hasBudget ? costVnd : 0,
  };
}

export function refundExecutionAttemptReservationsInMemory(
  companyId: string,
  idempotencyKey: string,
  attemptNo: number,
  reason: string,
): number {
  const nowIso = new Date().toISOString();
  let refunded = 0;
  for (const row of memoryExecutionControlStore.reservations) {
    if (
      row.company_id === companyId &&
      row.idempotency_key === idempotencyKey &&
      row.attempt_no === attemptNo &&
      row.status === 'reserved'
    ) {
      row.status = 'refunded';
      row.refunded_at = nowIso;
      row.refund_reason = reason.slice(0, 120);
      const k = memoryExecutionControlStore.quotaKey(companyId, row.scope_type, row.scope_key, row.window_key);
      const cur = memoryExecutionControlStore.quotas.get(k);
      if (cur) {
        cur.used_count = Math.max(0, cur.used_count - row.amount_count);
        cur.used_budget_vnd = Math.max(0, cur.used_budget_vnd - row.amount_budget_vnd);
      }
      refunded += 1;
    }
  }
  return refunded;
}

/**
 * B08.6 (J02 + J03): Lease-fenced, canonical-lock-order, race-free live pre-send quota & cooldown
 * re-admission check right before calling an external adapter!
 * - REQUIRES exact live lease binding (`idempotencyId`, `idempotencyKey`, `attemptNo`,
 *   `executionGeneration`, `executionToken` / `executionTokenHash`, `executionMode`, `channel`,
 *   `senderAccountId`, `workerId`) — NEVER mutates quota or returns admission ok on stale/missing/wrong
 *   binding!
 * - Canonical lock order (zero ledger-vs-counter inversion):
 *     1) `execution_schema_guard` check + `SELECT ... FROM execution_idempotency_records ... FOR UPDATE`
 *     2) Sample fresh post-lock DB `clock_timestamp()` + verify active `executing` lease & exact binding
 *     3) Lock quota counters in canonical scope order (`company -> channel -> account -> account_action -> campaign -> budget -> cooldown`)
 *     4) Re-check `execution_quota_reservations` AFTER locks are held
 *     5) INSERT reservation `ON CONFLICT DO NOTHING RETURNING id` FIRST -> ONLY increment counter when INSERT actually won (`rowCount === 1`)!
 *     6) Final conditional CAS `UPDATE execution_idempotency_records ... WHERE status='executing' AND attempt_no=... AND execution_generation=... AND token AND lease_expires_at > clock_timestamp()` -> `ROLLBACK` entire TX if CAS returns 0 rows (ZERO orphan quota/reservation!).
 * - Bounded deadlock retry (`40P01`, max 2 retries, strictly pre-outbound).
 * - Exact server-derived cooldown ownership attribution (`last_owner_idempotency_id`,
 *   `last_owner_attempt_no`, `last_owner_generation`) — ZERO `±100ms` timestamp heuristics! Same live
 *   attempt may reverify repeatedly; distinct attempts (including same-ms) and ambiguous legacy
 *   timestamps (`last_owner_idempotency_id IS NULL`) obey strict fail-closed cooldown!
 */
export async function recheckLiveQuotaLimits(args: {
  companyId: string;
  channel: ExecutionChannel;
  senderAccountId: string;
  executionMode?: ExecutionMode;
  liveQuota?: ExecutionQuotaRules;
  idempotencyId?: string;
  idempotencyKey?: string;
  attemptNo?: number;
  executionGeneration?: number;
  executionToken?: string;
  executionTokenHash?: string;
  workerId?: string;
  startedAtIso?: string;
  dayWindowOverride?: string;
  nowMs?: number;
}): Promise<{ ok: true } | { ok: false; code: string; message: string; statusCode: number }> {
  const q = args.liveQuota;
  if (!q) return { ok: true };
  try {
    validateQuotaRules(q);
  } catch (err) {
    return {
      ok: false,
      code: 'INVALID_QUOTA_CONFIG',
      message: err instanceof Error ? err.message : 'Cấu hình hạn mức không hợp lệ (fail-closed).',
      statusCode: 400,
    };
  }

  // J02: Fail-closed if full live slot lease binding is missing — NEVER admit or mutate quota un-fenced!
  const hasToken = Boolean(args.executionToken || args.executionTokenHash);
  if (
    !args.companyId ||
    !args.idempotencyId ||
    !args.idempotencyKey ||
    typeof args.attemptNo !== 'number' ||
    typeof args.executionGeneration !== 'number' ||
    !hasToken
  ) {
    return {
      ok: false,
      code: 'EXECUTION_SLOT_BINDING_MISSING',
      message:
        'Thiếu ràng buộc lease đầy đủ (idempotencyId, idempotencyKey, attemptNo, executionGeneration, executionToken) khi kiểm tra lại hạn mức — chặn thực thi (fail-closed, 0 trừ hạn mức).',
      statusCode: 409,
    };
  }

  const execMode = resolveCurrentExecutionMode(args.executionMode);
  const modePrefix = execMode === 'simulated' ? 'sim::' : '';
  const isTestEnv = Boolean(process.env.VITEST) || process.env.NODE_ENV === 'test';
  const companyScopeKey = `${modePrefix}company`;
  const channelScopeKey = `${modePrefix}${args.channel}`;
  const accScopeKey = `${modePrefix}${args.channel}:${args.senderAccountId}`;
  const accActionScopeKey = q.accountActionKey ? `${modePrefix}${args.channel}:${args.senderAccountId}:${q.accountActionKey}` : '';
  const campScopeKey = q.campaignId ? `${modePrefix}${args.channel}:${q.campaignId}` : '';
  const costVnd = Math.max(0, Math.round(q.estimatedCostVnd || 0));
  const tokenHash = args.executionTokenHash || (args.executionToken ? hashExecutionToken(args.executionToken) : '');
  const storageMode = assertStorageAvailable();

  if (storageMode === 'postgres') {
    if (!isUuidString(args.companyId) || !isUuidString(args.idempotencyId)) {
      return {
        ok: false,
        code: 'EXECUTION_SLOT_BINDING_MISMATCH',
        message: 'Định danh doanh nghiệp hoặc bản ghi thực thi không hợp lệ — chặn thực thi (fail-closed).',
        statusCode: 409,
      };
    }

    const maxDeadlockAttempts = 3;
    for (let txAttempt = 1; txAttempt <= maxDeadlockAttempts; txAttempt += 1) {
      const client = await getPool().connect();
      try {
        await client.query('BEGIN');
        const guardChk = await assertRollbackKillSwitchInactiveWithClient(client);
        if (!guardChk.ok) {
          await client.query('ROLLBACK');
          return {
            ok: false,
            code: guardChk.reason_code,
            message: guardChk.message,
            statusCode: 503,
          };
        }
        await stampPgEngineCompatVersion(client);

        // LOCK 1 (Canonical order): Lock ledger row FOR UPDATE FIRST before ANY quota/reservation reads or locks!
        const ledRes = await client.query<Record<string, unknown>>(
          `SELECT * FROM public.execution_idempotency_records
            WHERE company_id=$1 AND id=$2
            FOR UPDATE`,
          [args.companyId, args.idempotencyId],
        );
        const ledRow = ledRes.rows[0];
        if (!ledRow) {
          await client.query('ROLLBACK');
          return {
            ok: false,
            code: 'EXECUTION_SLOT_BINDING_MISMATCH',
            message: 'Không tìm thấy bản ghi thực thi khớp doanh nghiệp/mã bản ghi — chặn thực thi.',
            statusCode: 409,
          };
        }
        const ledger = normalizeDbRow(ledRow);

        // Sample fresh post-lock DB clock (honors test-only nowMs consistently with acquire/verify/complete;
        // production ALWAYS uses live PostgreSQL clock_timestamp()!)
        const useTestNow = hasTestNowOverride(args.nowMs ?? q.nowMs);
        const { nowMs: liveNowMs, nowIso: liveNowIso } = await resolvePgNowMs(client, args.nowMs ?? q.nowMs);
        const expMs = ledger.lease_expires_at ? new Date(ledger.lease_expires_at).getTime() : Infinity;

        // Verify EXACT active executing lease binding (reject stale attempt/generation/sender/mode/token/worker/expired!)
        if (
          ledger.idempotency_key !== args.idempotencyKey ||
          ledger.status !== 'executing' ||
          ledger.is_cancelled ||
          ledger.reconciled_status === 'cancelled' ||
          ledger.legacy_quarantine_reason !== '' ||
          ledger.attempt_no !== args.attemptNo ||
          ledger.execution_generation !== args.executionGeneration ||
          ledger.execution_mode !== execMode ||
          ledger.channel !== args.channel ||
          ledger.sender_account_id !== args.senderAccountId ||
          (args.workerId && ledger.worker_id !== args.workerId) ||
          !doesExecutionTokenMatch(ledger, args.executionToken || '', tokenHash) ||
          (Number.isFinite(expMs) && expMs <= liveNowMs)
        ) {
          await client.query('ROLLBACK');
          return {
            ok: false,
            code: Number.isFinite(expMs) && expMs <= liveNowMs ? 'EXECUTION_LEASE_INVALID_OR_EXPIRED' : 'EXECUTION_SLOT_BINDING_MISMATCH',
            message:
              'Slot thực thi đã hết hạn, bị thu hồi hoặc lệch lượt/thế hệ/tài khoản/token — từ chối kiểm tra lại hạn mức (0 thay đổi bộ đếm).',
            statusCode: 409,
          };
        }

        const liveDayWindow = vnDayWindowKey(liveNowMs);
        const liveMonthWindow = vnMonthWindowKey(liveNowMs);
        const effectiveOrigDayWin = ledger.quota_window_key || args.dayWindowOverride || '';
        if (effectiveOrigDayWin && effectiveOrigDayWin !== liveDayWindow) {
          await client.query('ROLLBACK');
          return {
            ok: false,
            code: 'QUOTA_WINDOW_ROLLED_OVER',
            message: `Cửa sổ hạn mức ngày VN đã chuyển từ ${effectiveOrigDayWin} sang ${liveDayWindow} trước khi gửi (QUOTA_WINDOW_ROLLED_OVER) — chặn gửi không trừ hạn mức ngày mới.`,
            statusCode: 409,
          };
        }

        // Read existing reservations AFTER holding ledger FOR UPDATE (serializes concurrent rechecks for SAME attempt!)
        const existingResMap = new Map<string, string>();
        const resQ = await client.query<{ scope_type: string; scope_key: string; window_key: string }>(
          `SELECT scope_type, scope_key, window_key
             FROM public.execution_quota_reservations
            WHERE company_id=$1 AND idempotency_key=$2 AND attempt_no=$3 AND status='reserved'
            FOR UPDATE`,
          [args.companyId, ledger.idempotency_key, ledger.attempt_no],
        );
        for (const r of resQ.rows) {
          existingResMap.set(`${r.scope_type}::${r.scope_key}`, r.window_key);
        }

        for (const [sk, wk] of existingResMap.entries()) {
          if (sk.startsWith('budget::') && wk !== liveMonthWindow) {
            await client.query('ROLLBACK');
            return {
              ok: false,
              code: 'QUOTA_WINDOW_ROLLED_OVER',
              message: `Cửa sổ ngân sách tháng đã chuyển từ ${wk} sang ${liveMonthWindow} trước khi gửi (QUOTA_WINDOW_ROLLED_OVER) — chặn thực thi.`,
              statusCode: 409,
            };
          }
          if (!sk.startsWith('budget::') && wk !== liveDayWindow) {
            await client.query('ROLLBACK');
            return {
              ok: false,
              code: 'QUOTA_WINDOW_ROLLED_OVER',
              message: `Cửa sổ hạn mức ngày VN đã chuyển từ ${wk} sang ${liveDayWindow} trước khi gửi (QUOTA_WINDOW_ROLLED_OVER) — chặn thực thi.`,
              statusCode: 409,
            };
          }
        }

        const newlyPlanned: PlannedReservation[] = [];

        const checkOrPlanPgDaily = async (
          scopeType: 'company' | 'channel' | 'account' | 'campaign',
          scopeKey: string,
          limit: number | undefined,
          code: string,
          label: string,
        ): Promise<{ ok: true } | { ok: false; code: string; message: string; statusCode: number }> => {
          if (limit === undefined) return { ok: true };
          if (limit <= 0) {
            return {
              ok: false,
              code,
              message: `${label} có hạn mức ngày hiện hành giảm xuống ${limit} (${code}) ngay trước lúc gửi — chặn thực thi.`,
              statusCode: 429,
            };
          }
          await client.query(
            `INSERT INTO public.execution_quota_counters (company_id, scope_type, scope_key, window_key, used_count, used_budget_vnd, execution_mode)
             VALUES ($1, $2, $3, $4, 0, 0, $5)
             ON CONFLICT (company_id, scope_type, scope_key, window_key) DO NOTHING`,
            [args.companyId, scopeType, scopeKey, liveDayWindow, execMode],
          );
          const r = await client.query<{ used_count: number }>(
            `SELECT used_count FROM public.execution_quota_counters
              WHERE company_id=$1 AND scope_type=$2 AND scope_key=$3 AND window_key=$4
              FOR UPDATE`,
            [args.companyId, scopeType, scopeKey, liveDayWindow],
          );
          const used = Number(r.rows[0]?.used_count || 0);
          const alreadyReserved = existingResMap.get(`${scopeType}::${scopeKey}`) === liveDayWindow;
          if (alreadyReserved) {
            if (used > limit) {
              return {
                ok: false,
                code,
                message: `${label} vượt hạn mức ngày hiện hành sau khi thay đổi cấu hình (${used}/${limit}, ${code}) — chặn thực thi.`,
                statusCode: 429,
              };
            }
            return { ok: true };
          }
          if (used >= limit) {
            return {
              ok: false,
              code,
              message: `${label} đã chạm hạn mức ngày mới áp dụng (${used}/${limit}, ${code}) — chặn thực thi.`,
              statusCode: 429,
            };
          }
          newlyPlanned.push({
            scopeType,
            scopeKey,
            windowKey: liveDayWindow,
            amountCount: 1,
            amountBudgetVnd: 0,
          });
          return { ok: true };
        };

        const dailyChecks = [
          await checkOrPlanPgDaily('company', companyScopeKey, q.companyDailyLimit, 'COMPANY_DAILY_QUOTA_EXCEEDED', 'Doanh nghiệp'),
          await checkOrPlanPgDaily('channel', channelScopeKey, q.channelDailyLimit, 'CHANNEL_DAILY_QUOTA_EXCEEDED', `Kênh ${args.channel}`),
          await checkOrPlanPgDaily('account', accScopeKey, q.accountDailyLimit, 'ACCOUNT_DAILY_QUOTA_EXCEEDED', `Tài khoản ${accScopeKey}`),
          ...(campScopeKey
            ? [await checkOrPlanPgDaily('campaign', campScopeKey, q.campaignDailyLimit, 'CAMPAIGN_DAILY_QUOTA_EXCEEDED', `Chiến dịch ${campScopeKey}`)]
            : []),
        ];
        for (const c of dailyChecks) {
          if (!c.ok) {
            await client.query('ROLLBACK');
            return c;
          }
        }

        if (accActionScopeKey && q.accountActionDailyLimit !== undefined) {
          if (q.accountActionDailyLimit <= 0) {
            await client.query('ROLLBACK');
            return {
              ok: false,
              code: 'ACCOUNT_DAILY_QUOTA_EXCEEDED',
              message: `Hạn mức ngày hiện hành (${q.accountActionKey}) = ${q.accountActionDailyLimit} — chặn thực thi.`,
              statusCode: 429,
            };
          }
          const parentRes = await client.query<{ used_count: number }>(
            `SELECT used_count FROM public.execution_quota_counters
              WHERE company_id=$1 AND scope_type='account' AND scope_key=$2 AND window_key=$3
              FOR UPDATE`,
            [args.companyId, accScopeKey, liveDayWindow],
          );
          const parentUsed = Number(parentRes.rows[0]?.used_count || 0);
          let pairedDualSum = 0;
          if (parentUsed > 0) {
            const pRes = await client.query<{ total: string | number }>(
              `SELECT COALESCE(SUM(r_acc.amount_count), 0) AS total
                 FROM public.execution_quota_reservations r_acc
                WHERE r_acc.company_id=$1 AND r_acc.scope_type='account' AND r_acc.scope_key=$2
                  AND r_acc.window_key=$3 AND r_acc.status='reserved'
                  AND EXISTS (
                    SELECT 1 FROM public.execution_quota_reservations r_act
                     WHERE r_act.company_id=r_acc.company_id AND r_act.idempotency_key=r_acc.idempotency_key
                       AND r_act.attempt_no=r_acc.attempt_no AND r_act.window_key=r_acc.window_key
                       AND r_act.scope_type='account_action' AND r_act.status='reserved'
                  )`,
              [args.companyId, accScopeKey, liveDayWindow],
            );
            pairedDualSum = Number(pRes.rows[0]?.total || 0);
          }
          const legacyCarryover = Math.max(0, parentUsed - pairedDualSum);
          await client.query(
            `INSERT INTO public.execution_quota_counters (company_id, scope_type, scope_key, window_key, used_count, used_budget_vnd, execution_mode)
             VALUES ($1, 'account_action', $2, $3, 0, 0, $4)
             ON CONFLICT (company_id, scope_type, scope_key, window_key) DO NOTHING`,
            [args.companyId, accActionScopeKey, liveDayWindow, execMode],
          );
          const actRes = await client.query<{ used_count: number }>(
            `SELECT used_count FROM public.execution_quota_counters
              WHERE company_id=$1 AND scope_type='account_action' AND scope_key=$2 AND window_key=$3
              FOR UPDATE`,
            [args.companyId, accActionScopeKey, liveDayWindow],
          );
          const actUsed = Number(actRes.rows[0]?.used_count || 0);
          const alreadyReserved = existingResMap.get(`account_action::${accActionScopeKey}`) === liveDayWindow;
          const effectiveUsed = actUsed + legacyCarryover;
          if (alreadyReserved ? effectiveUsed > q.accountActionDailyLimit : effectiveUsed >= q.accountActionDailyLimit) {
            await client.query('ROLLBACK');
            return {
              ok: false,
              code: 'ACCOUNT_DAILY_QUOTA_EXCEEDED',
              message: `Hạn mức ngày hiện hành (${q.accountActionKey}) bị vượt (${effectiveUsed}/${q.accountActionDailyLimit}) — chặn thực thi.`,
              statusCode: 429,
            };
          }
          if (!alreadyReserved) {
            newlyPlanned.push({
              scopeType: 'account_action',
              scopeKey: accActionScopeKey,
              windowKey: liveDayWindow,
              amountCount: 1,
              amountBudgetVnd: 0,
            });
          }
        }

        if (q.monthlyBudgetVnd !== undefined && costVnd > 0) {
          if (q.monthlyBudgetVnd <= 0) {
            await client.query('ROLLBACK');
            return {
              ok: false,
              code: 'MONTHLY_BUDGET_EXCEEDED',
              message: `Ngân sách tháng hiện hành = ${q.monthlyBudgetVnd} VND — chặn thực thi.`,
              statusCode: 429,
            };
          }
          await client.query(
            `INSERT INTO public.execution_quota_counters (company_id, scope_type, scope_key, window_key, used_count, used_budget_vnd, execution_mode)
             VALUES ($1, 'budget', $2, $3, 0, 0, $4)
             ON CONFLICT (company_id, scope_type, scope_key, window_key) DO NOTHING`,
            [args.companyId, companyScopeKey, liveMonthWindow, execMode],
          );
          const bRes = await client.query<{ used_budget_vnd: string | number }>(
            `SELECT used_budget_vnd FROM public.execution_quota_counters
              WHERE company_id=$1 AND scope_type='budget' AND scope_key=$2 AND window_key=$3
              FOR UPDATE`,
            [args.companyId, companyScopeKey, liveMonthWindow],
          );
          const usedVnd = Number(bRes.rows[0]?.used_budget_vnd || 0);
          const alreadyReserved = existingResMap.get(`budget::${companyScopeKey}`) === liveMonthWindow;
          if (alreadyReserved ? usedVnd > q.monthlyBudgetVnd : usedVnd + costVnd > q.monthlyBudgetVnd) {
            await client.query('ROLLBACK');
            return {
              ok: false,
              code: 'MONTHLY_BUDGET_EXCEEDED',
              message: `Chi phí tích lũy vượt ngân sách tháng hiện hành (${alreadyReserved ? usedVnd : usedVnd + costVnd}/${q.monthlyBudgetVnd} VND) — chặn thực thi.`,
              statusCode: 429,
            };
          }
          if (!alreadyReserved) {
            newlyPlanned.push({
              scopeType: 'budget',
              scopeKey: companyScopeKey,
              windowKey: liveMonthWindow,
              amountCount: 1,
              amountBudgetVnd: costVnd,
            });
          }
        }

        // J03: Exact server-derived cooldown ownership attribution (NO ±100ms heuristic!)
        let claimCooldownOwner = false;
        if (typeof q.accountCooldownSec === 'number' && q.accountCooldownSec > 0) {
          await client.query(
            `INSERT INTO public.execution_quota_counters (company_id, scope_type, scope_key, window_key, used_count, used_budget_vnd, execution_mode)
             VALUES ($1, 'cooldown', $2, 'global', 0, 0, $3)
             ON CONFLICT (company_id, scope_type, scope_key, window_key) DO NOTHING`,
            [args.companyId, accScopeKey, execMode],
          );
          const cdRes = await client.query<{
            last_executed_at: string | Date | null;
            last_owner_idempotency_id: string | null;
            last_owner_attempt_no: number | null;
            last_owner_generation: number | null;
          }>(
            `SELECT last_executed_at, last_owner_idempotency_id, last_owner_attempt_no, last_owner_generation
               FROM public.execution_quota_counters
              WHERE company_id=$1 AND scope_type='cooldown' AND scope_key=$2 AND window_key='global'
              FOR UPDATE`,
            [args.companyId, accScopeKey],
          );
          const cdRow = cdRes.rows[0];
          const lastExec = cdRow?.last_executed_at;
          if (lastExec) {
            const isExactOwnAttempt =
              Boolean(cdRow.last_owner_idempotency_id) &&
              cdRow.last_owner_idempotency_id === ledger.id &&
              Number(cdRow.last_owner_attempt_no) === ledger.attempt_no &&
              Number(cdRow.last_owner_generation) === ledger.execution_generation;
            if (!isExactOwnAttempt) {
              const lastMs = lastExec instanceof Date ? lastExec.getTime() : new Date(String(lastExec)).getTime();
              if (Number.isFinite(lastMs)) {
                const elapsedSec = (liveNowMs - lastMs) / 1000;
                if (elapsedSec < q.accountCooldownSec) {
                  await client.query('ROLLBACK');
                  const remain = Math.max(1, Math.ceil(q.accountCooldownSec - elapsedSec));
                  return {
                    ok: false,
                    code: 'ACCOUNT_COOLDOWN_ACTIVE',
                    message: `Tài khoản ${accScopeKey} đang trong thời gian giãn cách mới cập nhật (${remain}s còn lại).`,
                    statusCode: 429,
                  };
                }
              }
              claimCooldownOwner = true;
            }
          } else {
            claimCooldownOwner = true;
          }
        }

        // K01: Re-sample authoritative DB clock AFTER ALL locks and BEFORE any mutation!
        // Verify that enforced VN daily/monthly windows did NOT roll over during quota counter lock wait.
        // Cooldown-only scope (window_key='global') without daily/monthly limits or reservations is NOT falsely blocked.
        const hasDailyWindowConstraint =
          Boolean(effectiveOrigDayWin) ||
          q.companyDailyLimit !== undefined ||
          q.channelDailyLimit !== undefined ||
          q.accountDailyLimit !== undefined ||
          q.campaignDailyLimit !== undefined ||
          q.accountActionDailyLimit !== undefined ||
          Array.from(existingResMap.keys()).some((k) => !k.startsWith('budget::')) ||
          newlyPlanned.some((p) => p.scopeType !== 'budget');
        const hasMonthlyWindowConstraint =
          (q.monthlyBudgetVnd !== undefined && costVnd > 0) ||
          Array.from(existingResMap.keys()).some((k) => k.startsWith('budget::')) ||
          newlyPlanned.some((p) => p.scopeType === 'budget');

        const { nowMs: postLocksMs, nowIso: postLocksIso } = await resolvePgNowMs(client, args.nowMs ?? q.nowMs);
        const postLocksDayWindow = vnDayWindowKey(postLocksMs);
        const postLocksMonthWindow = vnMonthWindowKey(postLocksMs);

        if (hasDailyWindowConstraint && postLocksDayWindow !== liveDayWindow) {
          await client.query('ROLLBACK');
          return {
            ok: false,
            code: 'QUOTA_WINDOW_ROLLED_OVER',
            message: `Cửa sổ hạn mức ngày VN đã chuyển từ ${liveDayWindow} sang ${postLocksDayWindow} trong lúc chờ khóa hạn mức (QUOTA_WINDOW_ROLLED_OVER) — đã rollback toàn bộ (0 orphan quota, 0 gửi).`,
            statusCode: 409,
          };
        }
        if (hasMonthlyWindowConstraint && postLocksMonthWindow !== liveMonthWindow) {
          await client.query('ROLLBACK');
          return {
            ok: false,
            code: 'QUOTA_WINDOW_ROLLED_OVER',
            message: `Cửa sổ ngân sách tháng VN đã chuyển từ ${liveMonthWindow} sang ${postLocksMonthWindow} trong lúc chờ khóa hạn mức (QUOTA_WINDOW_ROLLED_OVER) — đã rollback toàn bộ (0 orphan quota, 0 gửi).`,
            statusCode: 409,
          };
        }

        // J02: INSERT reservation FIRST (`ON CONFLICT DO NOTHING RETURNING id`) before incrementing counters;
        // THEN execute final conditional ledger CAS checking BOTH active lease AND VN day/month window -> ROLLBACK entire TX if CAS fails!
        let insertedNewReservations = 0;
        let insertedNewDailyReservations = 0;
        if (newlyPlanned.length > 0) {
          for (const p of newlyPlanned) {
            const insRes = await client.query<{ id: string }>(
              `INSERT INTO public.execution_quota_reservations
                (company_id, idempotency_id, idempotency_key, attempt_no, scope_type, scope_key, window_key, amount_count, amount_budget_vnd, status, execution_mode)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'reserved',$10)
               ON CONFLICT (company_id, idempotency_key, attempt_no, scope_type, scope_key) DO NOTHING
               RETURNING id`,
              [
                args.companyId,
                ledger.id,
                ledger.idempotency_key,
                ledger.attempt_no,
                p.scopeType,
                p.scopeKey,
                p.windowKey,
                p.amountCount,
                p.amountBudgetVnd,
                execMode,
              ],
            );
            if (insRes.rowCount === 1) {
              insertedNewReservations += 1;
              if (p.scopeType !== 'budget') insertedNewDailyReservations += 1;
              await client.query(
                `UPDATE public.execution_quota_counters
                    SET used_count = used_count + $5,
                        used_budget_vnd = used_budget_vnd + $6,
                        last_executed_at = $7,
                        updated_at = clock_timestamp()
                  WHERE company_id=$1 AND scope_type=$2 AND scope_key=$3 AND window_key=$4`,
                [args.companyId, p.scopeType, p.scopeKey, p.windowKey, p.amountCount, p.amountBudgetVnd, postLocksIso],
              );
            }
          }
        }

        if (claimCooldownOwner) {
          await client.query(
            `UPDATE public.execution_quota_counters
                SET last_executed_at = $3,
                    last_owner_idempotency_id = $4,
                    last_owner_attempt_no = $5,
                    last_owner_generation = $6,
                    updated_at = clock_timestamp()
              WHERE company_id=$1 AND scope_type='cooldown' AND scope_key=$2 AND window_key='global'`,
            [args.companyId, accScopeKey, postLocksIso, ledger.id, ledger.attempt_no, ledger.execution_generation],
          );
        }

        // Final conditional ledger CAS verifying lease is STILL active & un-expired AND VN day/month windows
        // have NOT rolled over even at commit time! Both `useTestNow` and production SQL branches enforce
        // identical VN day/month window predicates for full test/production parity.
        const casRes = await client.query<{ id: string }>(
          useTestNow
            ? `UPDATE public.execution_idempotency_records
                  SET quota_charged = CASE WHEN $10 > 0 THEN TRUE ELSE quota_charged END,
                      quota_window_key = CASE WHEN $12 > 0 THEN COALESCE(NULLIF(quota_window_key, ''), $2) ELSE quota_window_key END,
                      quota_cost_vnd = CASE WHEN $10 > 0 THEN GREATEST(quota_cost_vnd, $3) ELSE quota_cost_vnd END,
                      updated_at = clock_timestamp()
                WHERE company_id=$1 AND id=$4 AND idempotency_key=$5
                  AND status='executing' AND is_cancelled=FALSE AND legacy_quarantine_reason=''
                  AND attempt_no=$6 AND execution_generation=$7
                  AND (execution_token_hash=$8 OR (execution_token_hash='' AND execution_token=$9))
                  AND (lease_expires_at IS NULL OR lease_expires_at > $11::timestamptz)
                  AND (NOT $13::boolean OR to_char($11::timestamptz AT TIME ZONE 'Asia/Ho_Chi_Minh', 'YYYY-MM-DD') = $2)
                  AND (NOT $14::boolean OR to_char($11::timestamptz AT TIME ZONE 'Asia/Ho_Chi_Minh', 'YYYY-MM') = $15)
                RETURNING id`
            : `UPDATE public.execution_idempotency_records
                  SET quota_charged = CASE WHEN $10 > 0 THEN TRUE ELSE quota_charged END,
                      quota_window_key = CASE WHEN $11 > 0 THEN COALESCE(NULLIF(quota_window_key, ''), $2) ELSE quota_window_key END,
                      quota_cost_vnd = CASE WHEN $10 > 0 THEN GREATEST(quota_cost_vnd, $3) ELSE quota_cost_vnd END,
                      updated_at = clock_timestamp()
                WHERE company_id=$1 AND id=$4 AND idempotency_key=$5
                  AND status='executing' AND is_cancelled=FALSE AND legacy_quarantine_reason=''
                  AND attempt_no=$6 AND execution_generation=$7
                  AND (execution_token_hash=$8 OR (execution_token_hash='' AND execution_token=$9))
                  AND (lease_expires_at IS NULL OR lease_expires_at > clock_timestamp())
                  AND (NOT $12::boolean OR to_char(clock_timestamp() AT TIME ZONE 'Asia/Ho_Chi_Minh', 'YYYY-MM-DD') = $2)
                  AND (NOT $13::boolean OR to_char(clock_timestamp() AT TIME ZONE 'Asia/Ho_Chi_Minh', 'YYYY-MM') = $14)
                RETURNING id`,
          useTestNow
            ? [
                args.companyId,
                liveDayWindow,
                costVnd,
                ledger.id,
                ledger.idempotency_key,
                ledger.attempt_no,
                ledger.execution_generation,
                tokenHash,
                args.executionToken || '',
                insertedNewReservations,
                postLocksIso,
                insertedNewDailyReservations,
                hasDailyWindowConstraint,
                hasMonthlyWindowConstraint,
                liveMonthWindow,
              ]
            : [
                args.companyId,
                liveDayWindow,
                costVnd,
                ledger.id,
                ledger.idempotency_key,
                ledger.attempt_no,
                ledger.execution_generation,
                tokenHash,
                args.executionToken || '',
                insertedNewReservations,
                insertedNewDailyReservations,
                hasDailyWindowConstraint,
                hasMonthlyWindowConstraint,
                liveMonthWindow,
              ],
        );
        if (!casRes.rowCount) {
          let casRolledOver = false;
          if (hasDailyWindowConstraint || hasMonthlyWindowConstraint) {
            const casNow = await resolvePgNowMs(client, args.nowMs ?? q.nowMs).catch(() => null);
            if (casNow) {
              if (
                (hasDailyWindowConstraint && vnDayWindowKey(casNow.nowMs) !== liveDayWindow) ||
                (hasMonthlyWindowConstraint && vnMonthWindowKey(casNow.nowMs) !== liveMonthWindow)
              ) {
                casRolledOver = true;
              }
            }
          }
          await client.query('ROLLBACK');
          if (casRolledOver) {
            return {
              ok: false,
              code: 'QUOTA_WINDOW_ROLLED_OVER',
              message:
                'Cửa sổ hạn mức ngày/tháng VN đã chuyển tại thời điểm chốt CAS — đã rollback toàn bộ (0 orphan quota, 0 gửi).',
              statusCode: 409,
            };
          }
          return {
            ok: false,
            code: 'EXECUTION_LEASE_INVALID_OR_EXPIRED',
            message: 'Lease thực thi đã hết hạn hoặc thay đổi trong lúc chờ khóa hạn mức — đã rollback toàn bộ (0 orphan quota).',
            statusCode: 409,
          };
        }

        // K01 (post-CAS / pre-COMMIT boundary check): Re-verify authoritative DB clock immediately BEFORE COMMIT
        // so any VN day/month rollover occurring between final CAS completion and COMMIT triggers ROLLBACK
        // (0 committed stale-window reservation/counter). Note: Step 4c `verifyActiveExecutionLease` additionally
        // guards post-COMMIT pre-transport rollover and refunds cleanly; DB commit and external HTTP are not atomic.
        if (!useTestNow && (hasDailyWindowConstraint || hasMonthlyWindowConstraint)) {
          const preCommitNow = await resolvePgNowMs(client);
          const preCommitDayWin = vnDayWindowKey(preCommitNow.nowMs);
          const preCommitMonthWin = vnMonthWindowKey(preCommitNow.nowMs);
          if (
            (hasDailyWindowConstraint && preCommitDayWin !== liveDayWindow) ||
            (hasMonthlyWindowConstraint && preCommitMonthWin !== liveMonthWindow)
          ) {
            await client.query('ROLLBACK');
            return {
              ok: false,
              code: 'QUOTA_WINDOW_ROLLED_OVER',
              message: `Cửa sổ hạn mức ngày/tháng VN đã chuyển sau chốt CAS trước COMMIT (${liveDayWindow}/${liveMonthWindow} -> ${preCommitDayWin}/${preCommitMonthWin}) — đã rollback toàn bộ (0 orphan quota, 0 gửi).`,
              statusCode: 409,
            };
          }
        }

        await client.query('COMMIT');
        return { ok: true };
      } catch (err) {
        await client.query('ROLLBACK').catch(() => undefined);
        const pgCode = err && typeof err === 'object' && 'code' in err ? String((err as { code?: unknown }).code || '') : '';
        if (pgCode === '40P01' && txAttempt < maxDeadlockAttempts) {
          continue;
        }
        return {
          ok: false,
          code: 'EXECUTION_DB_ERROR',
          message: `Không xác minh được hạn mức hiện hành trên PostgreSQL (${redactSensitiveString(err instanceof Error ? err.message : String(err))}) — chặn (fail-closed).`,
          statusCode: 503,
        };
      } finally {
        client.release();
      }
    }
  }

  // Isolated unit-test memory path (100% behavioral parity with PG path!)
  const effectiveNowMs = isTestEnv && typeof (args.nowMs ?? q.nowMs) === 'number' ? (args.nowMs ?? q.nowMs)! : Date.now();
  const liveDayWindow = vnDayWindowKey(effectiveNowMs);
  const liveMonthWindow = vnMonthWindowKey(effectiveNowMs);
  const liveNowIso = new Date(effectiveNowMs).toISOString();

  // Verify exact live executing ledger binding in memory BEFORE any check or mutation!
  const liveRec = memoryExecutionControlStore.records.get(
    memoryExecutionControlStore.recordKey(args.companyId, args.idempotencyKey),
  );
  const expMs = liveRec?.lease_expires_at ? new Date(liveRec.lease_expires_at).getTime() : Infinity;
  if (
    !liveRec ||
    liveRec.id !== args.idempotencyId ||
    liveRec.company_id !== args.companyId ||
    liveRec.status !== 'executing' ||
    liveRec.is_cancelled ||
    liveRec.reconciled_status === 'cancelled' ||
    liveRec.legacy_quarantine_reason !== '' ||
    liveRec.attempt_no !== args.attemptNo ||
    liveRec.execution_generation !== args.executionGeneration ||
    liveRec.execution_mode !== execMode ||
    liveRec.channel !== args.channel ||
    liveRec.sender_account_id !== args.senderAccountId ||
    (args.workerId && liveRec.worker_id !== args.workerId) ||
    !doesExecutionTokenMatch(liveRec, args.executionToken || '', tokenHash) ||
    (Number.isFinite(expMs) && expMs <= effectiveNowMs)
  ) {
    return {
      ok: false,
      code: liveRec && Number.isFinite(expMs) && expMs <= effectiveNowMs ? 'EXECUTION_LEASE_INVALID_OR_EXPIRED' : 'EXECUTION_SLOT_BINDING_MISMATCH',
      message:
        'Slot thực thi trong bộ nhớ test không còn hiệu lực hoặc lệch lượt/thế hệ/tài khoản/token — từ chối kiểm tra lại hạn mức (0 thay đổi bộ đếm).',
      statusCode: 409,
    };
  }

  const effectiveOrigDayWin = liveRec.quota_window_key || args.dayWindowOverride || '';
  if (effectiveOrigDayWin && effectiveOrigDayWin !== liveDayWindow) {
    return {
      ok: false,
      code: 'QUOTA_WINDOW_ROLLED_OVER',
      message: `Cửa sổ hạn mức ngày VN đã chuyển từ ${effectiveOrigDayWin} sang ${liveDayWindow} trước khi gửi (QUOTA_WINDOW_ROLLED_OVER) — chặn gửi không trừ hạn mức ngày mới.`,
      statusCode: 409,
    };
  }

  const existingResMap = new Map<string, string>();
  for (const r of memoryExecutionControlStore.reservations) {
    if (
      r.company_id === args.companyId &&
      r.idempotency_key === liveRec.idempotency_key &&
      r.attempt_no === liveRec.attempt_no &&
      r.status === 'reserved'
    ) {
      existingResMap.set(`${r.scope_type}::${r.scope_key}`, r.window_key);
    }
  }
  for (const [sk, wk] of existingResMap.entries()) {
    if (sk.startsWith('budget::') && wk !== liveMonthWindow) {
      return {
        ok: false,
        code: 'QUOTA_WINDOW_ROLLED_OVER',
        message: `Cửa sổ ngân sách tháng đã chuyển từ ${wk} sang ${liveMonthWindow} (QUOTA_WINDOW_ROLLED_OVER) — chặn thực thi.`,
        statusCode: 409,
      };
    }
    if (!sk.startsWith('budget::') && wk !== liveDayWindow) {
      return {
        ok: false,
        code: 'QUOTA_WINDOW_ROLLED_OVER',
        message: `Cửa sổ hạn mức ngày VN đã chuyển từ ${wk} sang ${liveDayWindow} (QUOTA_WINDOW_ROLLED_OVER) — chặn thực thi.`,
        statusCode: 409,
      };
    }
  }

  const newlyPlanned: PlannedReservation[] = [];
  const readMemUsed = (scopeType: Exclude<QuotaScopeType, 'cooldown'>, scopeKey: string, windowKey: string) =>
    memoryExecutionControlStore.quotas.get(memoryExecutionControlStore.quotaKey(args.companyId, scopeType, scopeKey, windowKey)) || {
      used_count: 0,
      used_budget_vnd: 0,
      last_executed_at: null,
    };

  const checkOrPlanMemDaily = (
    scopeType: 'company' | 'channel' | 'account' | 'campaign',
    scopeKey: string,
    limit: number | undefined,
    code: string,
    label: string,
  ): { ok: true } | { ok: false; code: string; message: string; statusCode: number } => {
    if (limit === undefined) return { ok: true };
    if (limit <= 0) {
      return {
        ok: false,
        code,
        message: `${label} có hạn mức ngày hiện hành giảm xuống ${limit} (${code}) ngay trước lúc gửi — chặn thực thi.`,
        statusCode: 429,
      };
    }
    const cur = readMemUsed(scopeType, scopeKey, liveDayWindow);
    const alreadyReserved = existingResMap.get(`${scopeType}::${scopeKey}`) === liveDayWindow;
    if (alreadyReserved) {
      if (cur.used_count > limit) {
        return {
          ok: false,
          code,
          message: `${label} vượt hạn mức ngày hiện hành sau khi thay đổi cấu hình (${cur.used_count}/${limit}, ${code}) — chặn thực thi.`,
          statusCode: 429,
        };
      }
      return { ok: true };
    }
    if (cur.used_count >= limit) {
      return {
        ok: false,
        code,
        message: `${label} đã chạm hạn mức ngày mới áp dụng (${cur.used_count}/${limit}, ${code}) — chặn thực thi.`,
        statusCode: 429,
      };
    }
    newlyPlanned.push({ scopeType, scopeKey, windowKey: liveDayWindow, amountCount: 1, amountBudgetVnd: 0 });
    return { ok: true };
  };

  for (const c of [
    checkOrPlanMemDaily('company', companyScopeKey, q.companyDailyLimit, 'COMPANY_DAILY_QUOTA_EXCEEDED', 'Doanh nghiệp'),
    checkOrPlanMemDaily('channel', channelScopeKey, q.channelDailyLimit, 'CHANNEL_DAILY_QUOTA_EXCEEDED', `Kênh ${args.channel}`),
    checkOrPlanMemDaily('account', accScopeKey, q.accountDailyLimit, 'ACCOUNT_DAILY_QUOTA_EXCEEDED', `Tài khoản ${accScopeKey}`),
    ...(campScopeKey
      ? [checkOrPlanMemDaily('campaign', campScopeKey, q.campaignDailyLimit, 'CAMPAIGN_DAILY_QUOTA_EXCEEDED', `Chiến dịch ${campScopeKey}`)]
      : []),
  ]) {
    if (!c.ok) return c;
  }

  if (accActionScopeKey && q.accountActionDailyLimit !== undefined) {
    if (q.accountActionDailyLimit <= 0) {
      return {
        ok: false,
        code: 'ACCOUNT_DAILY_QUOTA_EXCEEDED',
        message: `Hạn mức ngày hiện hành (${q.accountActionKey}) = ${q.accountActionDailyLimit} — chặn thực thi.`,
        statusCode: 429,
      };
    }
    const actUsed = readMemUsed('account_action', accActionScopeKey, liveDayWindow).used_count;
    const parentUsed = readMemUsed('account', accScopeKey, liveDayWindow).used_count;
    let pairedDualSum = 0;
    if (parentUsed > 0) {
      for (const rAcc of memoryExecutionControlStore.reservations) {
        if (
          rAcc.company_id === args.companyId &&
          rAcc.scope_type === 'account' &&
          rAcc.scope_key === accScopeKey &&
          rAcc.window_key === liveDayWindow &&
          rAcc.status === 'reserved' &&
          memoryExecutionControlStore.reservations.some(
            (rAct) =>
              rAct.company_id === rAcc.company_id &&
              rAct.idempotency_key === rAcc.idempotency_key &&
              rAct.attempt_no === rAcc.attempt_no &&
              rAct.window_key === rAcc.window_key &&
              rAct.scope_type === 'account_action' &&
              rAct.status === 'reserved',
          )
        ) {
          pairedDualSum += rAcc.amount_count;
        }
      }
    }
    const legacyCarryover = Math.max(0, parentUsed - pairedDualSum);
    const alreadyReserved = existingResMap.get(`account_action::${accActionScopeKey}`) === liveDayWindow;
    const effectiveUsed = actUsed + legacyCarryover;
    if (alreadyReserved ? effectiveUsed > q.accountActionDailyLimit : effectiveUsed >= q.accountActionDailyLimit) {
      return {
        ok: false,
        code: 'ACCOUNT_DAILY_QUOTA_EXCEEDED',
        message: `Hạn mức ngày hiện hành (${q.accountActionKey}) bị vượt (${effectiveUsed}/${q.accountActionDailyLimit}) — chặn thực thi.`,
        statusCode: 429,
      };
    }
    if (!alreadyReserved) {
      newlyPlanned.push({ scopeType: 'account_action', scopeKey: accActionScopeKey, windowKey: liveDayWindow, amountCount: 1, amountBudgetVnd: 0 });
    }
  }

  if (q.monthlyBudgetVnd !== undefined && costVnd > 0) {
    if (q.monthlyBudgetVnd <= 0) {
      return {
        ok: false,
        code: 'MONTHLY_BUDGET_EXCEEDED',
        message: `Ngân sách tháng hiện hành = ${q.monthlyBudgetVnd} VND — chặn thực thi.`,
        statusCode: 429,
      };
    }
    const bCur = readMemUsed('budget', companyScopeKey, liveMonthWindow);
    const alreadyReserved = existingResMap.get(`budget::${companyScopeKey}`) === liveMonthWindow;
    if (alreadyReserved ? bCur.used_budget_vnd > q.monthlyBudgetVnd : bCur.used_budget_vnd + costVnd > q.monthlyBudgetVnd) {
      return {
        ok: false,
        code: 'MONTHLY_BUDGET_EXCEEDED',
        message: `Chi phí tích lũy vượt ngân sách tháng hiện hành (${alreadyReserved ? bCur.used_budget_vnd : bCur.used_budget_vnd + costVnd}/${q.monthlyBudgetVnd} VND) — chặn thực thi.`,
        statusCode: 429,
      };
    }
    if (!alreadyReserved) {
      newlyPlanned.push({ scopeType: 'budget', scopeKey: companyScopeKey, windowKey: liveMonthWindow, amountCount: 1, amountBudgetVnd: costVnd });
    }
  }

  // J03: Exact server-derived cooldown ownership attribution in memory (NO ±100ms heuristic!)
  let claimMemCooldown = false;
  if (typeof q.accountCooldownSec === 'number' && q.accountCooldownSec > 0) {
    const cdKey = memoryExecutionControlStore.quotaKey(args.companyId, 'cooldown', accScopeKey, 'global');
    const cdCur = memoryExecutionControlStore.quotas.get(cdKey);
    if (cdCur?.last_executed_at !== null && cdCur?.last_executed_at !== undefined) {
      const isExactOwnAttempt =
        Boolean(cdCur.last_owner_idempotency_id) &&
        cdCur.last_owner_idempotency_id === liveRec.id &&
        cdCur.last_owner_attempt_no === liveRec.attempt_no &&
        cdCur.last_owner_generation === liveRec.execution_generation;
      if (!isExactOwnAttempt) {
        const elapsedSec = (effectiveNowMs - cdCur.last_executed_at) / 1000;
        if (elapsedSec < q.accountCooldownSec) {
          return {
            ok: false,
            code: 'ACCOUNT_COOLDOWN_ACTIVE',
            message: `Tài khoản ${accScopeKey} đang trong thời gian giãn cách mới cập nhật (${Math.max(1, Math.ceil(q.accountCooldownSec - elapsedSec))}s còn lại).`,
            statusCode: 429,
          };
        }
        claimMemCooldown = true;
      }
    } else {
      claimMemCooldown = true;
    }
  }

  // All checks passed -> atomically mutate reservations, counters, cooldown ownership & ledger flags
  if (newlyPlanned.length > 0) {
    for (const p of newlyPlanned) {
      const dupExists = memoryExecutionControlStore.reservations.some(
        (r) =>
          r.company_id === args.companyId &&
          r.idempotency_key === liveRec.idempotency_key &&
          r.attempt_no === liveRec.attempt_no &&
          r.scope_type === p.scopeType &&
          r.scope_key === p.scopeKey,
      );
      if (dupExists) continue;
      memoryExecutionControlStore.reservations.push({
        id: crypto.randomUUID(),
        company_id: args.companyId,
        idempotency_id: liveRec.id,
        idempotency_key: liveRec.idempotency_key,
        attempt_no: liveRec.attempt_no,
        scope_type: p.scopeType,
        scope_key: p.scopeKey,
        window_key: p.windowKey,
        amount_count: p.amountCount,
        amount_budget_vnd: p.amountBudgetVnd,
        status: 'reserved',
        refunded_at: null,
        refund_reason: '',
        created_at: liveNowIso,
      });
      const k = memoryExecutionControlStore.quotaKey(args.companyId, p.scopeType, p.scopeKey, p.windowKey);
      const cur = memoryExecutionControlStore.quotas.get(k) || { used_count: 0, used_budget_vnd: 0, last_executed_at: null };
      memoryExecutionControlStore.quotas.set(k, {
        ...cur,
        used_count: cur.used_count + p.amountCount,
        used_budget_vnd: cur.used_budget_vnd + p.amountBudgetVnd,
        last_executed_at: effectiveNowMs,
      });
    }
    liveRec.quota_charged = true;
    if (!liveRec.quota_window_key) liveRec.quota_window_key = liveDayWindow;
    if (costVnd > liveRec.quota_cost_vnd) liveRec.quota_cost_vnd = costVnd;
  }

  if (claimMemCooldown) {
    const cdKey = memoryExecutionControlStore.quotaKey(args.companyId, 'cooldown', accScopeKey, 'global');
    const cdCur = memoryExecutionControlStore.quotas.get(cdKey) || { used_count: 0, used_budget_vnd: 0, last_executed_at: null };
    memoryExecutionControlStore.quotas.set(cdKey, {
      ...cdCur,
      last_executed_at: effectiveNowMs,
      last_owner_idempotency_id: liveRec.id,
      last_owner_attempt_no: liveRec.attempt_no,
      last_owner_generation: liveRec.execution_generation,
    });
  }

  return { ok: true };
}

// =============================================================================
// PER-ATTEMPT INCIDENT OPENING (NEVER OVERWRITES PRIOR ATTEMPT'S INCIDENT!)
// =============================================================================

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
  const safeSummary = redactSensitiveString(args.summary).slice(0, 1000);
  const safeEvidence = redactRecord(args.evidence || args.rec.evidence_json || {});

  // Bind deduplication strictly to (company_id, idempotency_key, attempt_no) so Attempt 2 ALWAYS creates a NEW incident!
  const existing = await client.query<{ id: string }>(
    `SELECT id FROM public.execution_incidents
      WHERE company_id=$1 AND idempotency_key=$2 AND attempt_no=$3 AND incident_status='open'
      ORDER BY created_at DESC LIMIT 1`,
    [args.rec.company_id, args.rec.idempotency_key, args.rec.attempt_no],
  );
  if (existing.rows[0]) {
    const id = existing.rows[0].id;
    await client.query(
      `UPDATE public.execution_incidents
          SET execution_state=$2, reason_code=$3, summary=$4,
              evidence_json=$5::jsonb, source_approval_digest=$6, updated_at=NOW()
        WHERE id=$1`,
      [
        id,
        args.rec.status,
        args.reasonCode,
        safeSummary,
        JSON.stringify(safeEvidence),
        args.rec.approval_digest,
      ],
    );
    return id;
  }

  const ins = await client.query<{ id: string }>(
    `INSERT INTO public.execution_incidents
      (company_id, idempotency_id, idempotency_key, channel, action, task_id, approval_id,
       entity_type, entity_id, sender_account_id, target_id, attempt_no, execution_state,
       execution_mode, incident_status, severity, reason_code, summary, evidence_json,
       source_approval_digest, canonical_occurrence_key)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,'open',$15,$16,$17,$18::jsonb,$19,$20)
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
      args.rec.execution_mode || 'real',
      args.severity || 'high',
      args.reasonCode,
      safeSummary,
      JSON.stringify(safeEvidence),
      args.rec.approval_digest,
      args.rec.canonical_occurrence_key || '',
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
      safeSummary,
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
  const safeSummary = redactSensitiveString(args.summary).slice(0, 1000);
  const safeEvidence = redactRecord(args.evidence || args.rec.evidence_json || {});
  for (const inc of memoryExecutionControlStore.incidents.values()) {
    if (
      inc.company_id === args.rec.company_id &&
      inc.idempotency_key === args.rec.idempotency_key &&
      inc.attempt_no === args.rec.attempt_no &&
      inc.incident_status === 'open'
    ) {
      inc.execution_state = args.rec.status;
      inc.reason_code = args.reasonCode;
      inc.summary = safeSummary;
      inc.evidence_json = safeEvidence;
      inc.source_approval_digest = args.rec.approval_digest;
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
    execution_mode: args.rec.execution_mode || 'real',
    incident_status: 'open',
    severity: args.severity || 'high',
    reason_code: args.reasonCode,
    summary: safeSummary,
    evidence_json: safeEvidence,
    reconciliation_evidence_type: '',
    reconciliation_evidence_ref: '',
    reconciliation_evidence_json: {},
    reconciliation_evidence_digest: '',
    canonical_occurrence_key: args.rec.canonical_occurrence_key || '',
    verification_source: '',
    source_approval_digest: args.rec.approval_digest,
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
    note: safeSummary,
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
// PUBLIC API: acquireExecutionSlot / verifyActiveExecutionLease / completeExecutionSlot
// =============================================================================

function doesExecutionTokenMatch(
  rec: Pick<ExecutionIdempotencyRecord, 'execution_token' | 'execution_token_hash'>,
  rawToken: string,
  preHashedToken?: string,
): boolean {
  const expectedHash = preHashedToken || (rawToken ? hashExecutionToken(rawToken) : '');
  if (rec.execution_token_hash && expectedHash) {
    return rec.execution_token_hash === expectedHash;
  }
  // Backward compatibility ONLY for pre-070 in-flight rows without execution_token_hash
  return Boolean(rec.execution_token && rawToken && rec.execution_token === rawToken);
}

/**
 * B08.2 (F03, F04, F06, F07, F08): Transactional acquire helper callable inside an existing
 * PostgreSQL `BEGIN ... COMMIT` transaction (used by both `acquireExecutionSlot` AND
 * `authorizeBrowserJob` so Browser lease + ledger + quota + retry grant commit atomically!).
 */
export async function acquireExecutionSlotInPgTx(
  client: PoolClient,
  params: AcquireSlotParams,
): Promise<AcquireSlotResult> {
  validateQuotaRules(params.quota);

  const currentExecMode = resolveCurrentExecutionMode(params.executionModeOverride);
  const idempotencyKey = buildServerIdempotencyKey(params, currentExecMode);
  const legacyB080Key = buildLegacyB080IdempotencyKey(params);
  const legacyB081Key = buildLegacyB081IdempotencyKey(params);
  const legacyB082Key = buildLegacyB082IdempotencyKey(params);
  const canonicalOccurrenceKey = buildCanonicalOccurrenceKey(params);
  const legacyV3CanonKey = buildLegacyV3CanonicalOccurrenceKey(params);
  const queryStrippedCanonKey = buildQueryStrippedUrlCanonicalKey(params);
  const logicalOccurrenceKey = buildLogicalOccurrenceKey(params);
  const legacySqlOccurrenceKey = buildLegacySqlLogicalOccurrenceKey(params);

  const canonicalCandidates = Array.from(
    new Set([canonicalOccurrenceKey, legacyV3CanonKey].filter(Boolean)),
  );
  const quarantineCanonicalCandidates = Array.from(
    new Set([canonicalOccurrenceKey, legacyV3CanonKey, queryStrippedCanonKey].filter(Boolean)),
  );
  const candidateKeys = Array.from(
    new Set(
      [params.expectedIdempotencyKey, idempotencyKey, legacyB082Key, legacyB080Key, legacyB081Key].filter(
        (v): v is string => Boolean(v && v.trim()),
      ),
    ),
  );
  const candidateOccurrences = Array.from(
    new Set(
      [
        canonicalOccurrenceKey,
        legacyV3CanonKey,
        logicalOccurrenceKey,
        legacySqlOccurrenceKey,
        String(params.businessRunKey || '').trim(),
        String(params.businessRunKey || '').trim().toLowerCase(),
      ].filter(Boolean),
    ),
  );
  const candidateAliases = Array.from(
    new Set([
      ...candidateKeys,
      `${canonicalOccurrenceKey}::${currentExecMode}`,
      `${legacyV3CanonKey}::${currentExecMode}`,
    ]),
  );

  const leaseTtlMs = Math.max(5_000, params.leaseTtlMs ?? 120_000);
  const executionToken = `exec_${crypto.randomBytes(20).toString('hex')}`;
  const executionTokenHash = hashExecutionToken(executionToken);
  const safeRetryCtx = redactRecord(params.retryContext);
  const normalizedTarget = normalizeTargetIdForKey(params.channel, params.targetId, params.action);
  const isRetryRequest = Boolean(params.retryGrantId || params.retryGrantToken || params.allowAuthorizedRetry);

  // H01: Check live DB rollback kill switch & stamp v4 transaction capability BEFORE any mutation!
  const guardChk = await assertRollbackKillSwitchInactiveWithClient(client);
  if (!guardChk.ok) {
    throw createVerifiedPreSendError(guardChk.message, guardChk.reason_code, 503);
  }
  await stampPgEngineCompatVersion(client);

  // 0) H01 + H02: Fail-closed quarantine check for `legacy_unknown` rows (matches v4, v3, query-stripped URL, or legacy key)
  if (currentExecMode === 'real') {
    const legUnk = await client.query<Record<string, unknown>>(
      `SELECT * FROM public.execution_idempotency_records
        WHERE company_id=$1
          AND execution_mode='legacy_unknown'
          AND (canonical_occurrence_key = ANY($2::text[]) OR idempotency_key = ANY($3::text[]))
        ORDER BY created_at ASC
        LIMIT 1
        FOR UPDATE`,
      [params.companyId, quarantineCanonicalCandidates, candidateKeys],
    );
    if (legUnk.rows[0]) {
      return {
        acquired: false,
        outcome: 'RECONCILIATION_REQUIRED',
        record: normalizeDbRow(legUnk.rows[0]),
        reason_code: 'LEGACY_MODE_AMBIGUOUS_QUARANTINED',
        message:
          'Bản ghi kế thừa không xác minh được chế độ thực thi (legacy_unknown) — cách ly fail-closed, bắt buộc Giám đốc đối soát trước khi gửi thật.',
      };
    }
  }

  // 1) H01 + H02: Acquire row lock (FOR UPDATE) FIRST before sampling DB clock!
  //    Pinned lookup DOES NOT exclude quarantined rows so quarantined IDs ALWAYS hit the fail-closed guard below.
  let existingRow: Record<string, unknown> | undefined;
  let matchedByPinnedId = false;
  if (params.expectedIdempotencyId && isUuidString(params.expectedIdempotencyId)) {
    const pinned = await client.query<Record<string, unknown>>(
      `SELECT * FROM public.execution_idempotency_records
        WHERE company_id=$1 AND id=$2
        FOR UPDATE`,
      [params.companyId, params.expectedIdempotencyId],
    );
    existingRow = pinned.rows[0];
    if (existingRow) matchedByPinnedId = true;
  }
  if (!existingRow) {
    const lookup = await client.query<Record<string, unknown>>(
      `SELECT * FROM public.execution_idempotency_records
        WHERE company_id=$1
          AND execution_mode=$4
          AND legacy_quarantine_reason = ''
          AND (
            canonical_occurrence_key = ANY($5::text[])
            OR idempotency_key = ANY($2::text[])
            OR (
              logical_occurrence_key = ANY($3::text[])
              AND LOWER(TRIM(channel)) = $6
              AND LOWER(TRIM(action)) = $7
            )
            OR id IN (
              SELECT primary_record_id FROM public.execution_idempotency_aliases
               WHERE company_id=$1 AND alias_key = ANY($8::text[])
            )
          )
        ORDER BY
          CASE status
            WHEN 'succeeded' THEN 1
            WHEN 'executing' THEN 2
            WHEN 'unknown_result' THEN 3
            WHEN 'pending_reconciliation' THEN 4
            ELSE 5
          END ASC,
          created_at ASC
        LIMIT 1
        FOR UPDATE`,
      [
        params.companyId,
        candidateKeys,
        candidateOccurrences,
        currentExecMode,
        canonicalCandidates,
        String(params.channel || '').trim().toLowerCase(),
        String(params.action || '').trim().toLowerCase(),
        candidateAliases,
      ],
    );
    existingRow = lookup.rows[0];
  }

  // H01: Check quarantined rows (ambiguous query-stripped URL legacy rows, collision losers by key/alias/URL!)
  if (!existingRow) {
    const qLookup = await client.query<Record<string, unknown>>(
      `SELECT * FROM public.execution_idempotency_records
        WHERE company_id=$1
          AND legacy_quarantine_reason <> ''
          AND (
            canonical_occurrence_key = ANY($2::text[])
            OR idempotency_key = ANY($3::text[])
            OR id IN (
              SELECT primary_record_id FROM public.execution_idempotency_aliases
               WHERE company_id=$1 AND alias_key = ANY($4::text[])
            )
          )
        ORDER BY created_at ASC
        LIMIT 1
        FOR UPDATE`,
      [params.companyId, quarantineCanonicalCandidates, candidateKeys, candidateAliases],
    );
    if (qLookup.rows[0]) {
      const qRec = normalizeDbRow(qLookup.rows[0]);
      return {
        acquired: false,
        outcome: 'RECONCILIATION_REQUIRED',
        record: qRec,
        reason_code: qRec.legacy_quarantine_reason.startsWith('AMBIGUOUS_LEGACY_TARGET')
          ? 'AMBIGUOUS_LEGACY_TARGET_QUARANTINED'
          : 'LEGACY_ROW_QUARANTINED',
        message: `Bản ghi kế thừa đang bị cách ly (${qRec.legacy_quarantine_reason}) — cấm thực thi hoặc dùng kết quả đệm khi chưa đối soát.`,
      };
    }
  }

  // H04: Sample fresh DB `clock_timestamp()` AFTER row lock acquisition!
  const { nowMs, nowIso } = await resolvePgNowMs(client, params.quota?.nowMs);
  const leaseExpIso = new Date(nowMs + leaseTtlMs).toISOString();

  // 2) CRITICAL F03/G03 FIX: Retry requests MUST NEVER fall into initial INSERT branch!
  if (!existingRow && isRetryRequest) {
    return {
      acquired: false,
      outcome: 'RECONCILIATION_REQUIRED',
      reason_code: 'RETRY_LEDGER_NOT_FOUND',
      message:
        'Từ chối chạy lại (RETRY_LEDGER_NOT_FOUND): Không tìm thấy bản ghi thực thi gốc khớp khóa/grant — cấm mở lượt thực thi mới khi có yêu cầu retry.',
    };
  }

  // 3) Initial execution path (no existing ledger row in THIS execution_mode and NOT a retry request)
  if (!existingRow) {
    const ins = await client.query<Record<string, unknown>>(
      `INSERT INTO public.execution_idempotency_records
        (company_id, idempotency_key, action, channel, sender_account_id, target_id,
         task_id, approval_id, approval_digest, entity_type, entity_id, business_run_key,
         logical_occurrence_key, canonical_occurrence_key, legacy_quarantine_reason,
         schema_compat_version, status, execution_mode, execution_token, execution_token_hash,
         execution_generation, is_cancelled, worker_id, attempt_no, retry_context_json,
         started_at, lease_expires_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,'',$15,'executing',$16,'',$17,1,FALSE,$18,1,$19::jsonb,$20,$21)
       ON CONFLICT DO NOTHING
       RETURNING *`,
      [
        params.companyId,
        idempotencyKey,
        params.action,
        params.channel,
        params.senderAccountId,
        normalizedTarget,
        isUuidString(params.taskId) ? params.taskId : null,
        isUuidString(params.approvalId) ? params.approvalId : null,
        String(params.approvalDigest || ''),
        String(params.entityType || ''),
        String(params.entityId || ''),
        params.businessRunKey,
        logicalOccurrenceKey,
        canonicalOccurrenceKey,
        ENGINE_SCHEMA_COMPAT_VERSION,
        currentExecMode,
        executionTokenHash,
        params.workerId,
        JSON.stringify(safeRetryCtx),
        nowIso,
        leaseExpIso,
      ],
    );

    if (ins.rows.length === 1) {
      let rec = normalizeDbRow(ins.rows[0]);
      // Register mode-scoped canonical & primary aliases so dual-lookup works across versions without cross-mode collision
      const aliasesToRegister: Array<[string, string]> = [
        [idempotencyKey, 'primary'],
        [`${canonicalOccurrenceKey}::${currentExecMode}`, 'canonical_mode_alias'],
      ];
      if (currentExecMode === 'real') {
        aliasesToRegister.push([legacyB082Key, 'legacy_b082_alias']);
        aliasesToRegister.push([legacyB080Key, 'legacy_b080_alias']);
        // H01: NEVER register lossy B08.1 query-stripped alias when URL contains query identity!
        if (!normalizedTarget.includes('?')) {
          aliasesToRegister.push([legacyB081Key, 'legacy_b081_alias']);
        }
      }
      for (const [aliasKey, aliasKind] of aliasesToRegister) {
        if (!aliasKey) continue;
        await client
          .query(
            `INSERT INTO public.execution_idempotency_aliases (company_id, alias_key, primary_record_id, alias_kind, execution_mode)
             VALUES ($1,$2,$3,$4,$5)
             ON CONFLICT (company_id, alias_key) DO NOTHING`,
            [params.companyId, aliasKey, rec.id, aliasKind, currentExecMode],
          )
          .catch(() => undefined);
      }

      const qRes = await reserveQuotaInPgTx(client, {
        companyId: params.companyId,
        idempotencyId: rec.id,
        idempotencyKey: rec.idempotency_key,
        attemptNo: 1,
        executionGeneration: 1,
        channel: params.channel,
        senderAccountId: params.senderAccountId,
        executionMode: currentExecMode,
        quota: params.quota,
        nowMs,
        nowIso,
      });
      if (!qRes.ok) {
        return {
          acquired: false,
          outcome: qRes.outcome,
          reason_code: qRes.reason_code,
          message: qRes.message,
        };
      }
      if (qRes.charged) {
        const updQ = await client.query<Record<string, unknown>>(
          `UPDATE public.execution_idempotency_records
              SET quota_charged=TRUE, quota_window_key=$2, quota_cost_vnd=$3, updated_at=NOW()
            WHERE id=$1 RETURNING *`,
          [rec.id, qRes.dayWindow, qRes.costVnd],
        );
        rec = normalizeDbRow(updQ.rows[0]);
      }
      await recordAttemptHistoryInPgTx(client, rec, null);
      return { acquired: true, outcome: 'ACQUIRED', record: rec, executionToken };
    }

    // Concurrent race hit UNIQUE index (idempotency_key OR canonical_occurrence_key) -> lock winning row FOR UPDATE now!
    const selRace = await client.query<Record<string, unknown>>(
      `SELECT * FROM public.execution_idempotency_records
        WHERE company_id=$1
          AND execution_mode=$4
          AND legacy_quarantine_reason = ''
          AND (idempotency_key=$2 OR canonical_occurrence_key=$3)
        ORDER BY created_at ASC
        LIMIT 1
        FOR UPDATE`,
      [params.companyId, idempotencyKey, canonicalOccurrenceKey, currentExecMode],
    );
    existingRow = selRace.rows[0];
    if (!existingRow) {
      throw new AppError('Không đọc được bản ghi chống trùng sau khi phát hiện xung đột.', 503, 'EXECUTION_DB_ERROR');
    }
  }

  const existing = normalizeDbRow(existingRow);

  // H01: UNIVERSAL QUARANTINE GUARD — blocks pinned ID lookup, alias, normal, retry on ANY quarantined row!
  if (existing.legacy_quarantine_reason) {
    return {
      acquired: false,
      outcome: 'RECONCILIATION_REQUIRED',
      record: existing,
      reason_code: existing.legacy_quarantine_reason.startsWith('AMBIGUOUS_LEGACY_TARGET')
        ? 'AMBIGUOUS_LEGACY_TARGET_QUARANTINED'
        : 'LEGACY_ROW_QUARANTINED',
      message: `Bản ghi thực thi đang bị cách ly (${existing.legacy_quarantine_reason}) — chặn mọi lượt thực thi/retry/dùng đệm (0 hạn mức, 0 grant).`,
    };
  }

  // H02: Strict mode isolation — NEVER let a mismatched-mode or legacy_unknown ledger satisfy or mutate this execution!
  if (existing.execution_mode === 'legacy_unknown') {
    return {
      acquired: false,
      outcome: 'RECONCILIATION_REQUIRED',
      record: existing,
      reason_code: 'LEGACY_MODE_AMBIGUOUS_QUARANTINED',
      message: 'Bản ghi kế thừa không xác minh được chế độ thực thi (legacy_unknown) — bắt buộc đối soát.',
    };
  }
  if (existing.execution_mode !== currentExecMode) {
    return {
      acquired: false,
      outcome: 'RECONCILIATION_REQUIRED',
      record: existing,
      reason_code:
        existing.execution_mode === 'real' && currentExecMode === 'simulated'
          ? 'SIMULATION_CANNOT_RESOLVE_REAL_INCIDENT'
          : 'EXECUTION_MODE_MISMATCH',
      message: `Lệch chế độ thực thi (ledger=${existing.execution_mode}, hiện tại=${currentExecMode}) — cấm dùng chung hoặc ghi đè chéo chế độ.`,
    };
  }

  // H01 + H03: Exact target & canonical verification on BOTH retry AND non-retry lookups!
  // Prevents broad legacy alias/key matches from returning cached success or auto-retrying for a DIFFERENT target!
  const existingNormTarget = normalizeTargetIdForKey(existing.channel, existing.target_id, existing.action);
  const existingCanonComputed = buildCanonicalOccurrenceKey({
    companyId: existing.company_id,
    action: existing.action,
    channel: existing.channel,
    senderAccountId: existing.sender_account_id,
    targetId: existing.target_id,
    businessRunKey: existing.business_run_key,
  });
  const existingCanon =
    existing.canonical_occurrence_key && existing.canonical_occurrence_key.startsWith('canon:v4:')
      ? existing.canonical_occurrence_key
      : existingCanonComputed;

  if (!isRetryRequest && !matchedByPinnedId && existingNormTarget !== normalizedTarget) {
    return {
      acquired: false,
      outcome: 'RECONCILIATION_REQUIRED',
      record: existing,
      reason_code: 'AMBIGUOUS_LEGACY_TARGET_QUARANTINED',
      message:
        'Bản ghi kế thừa khớp khóa rộng nhưng không khớp chính xác đích thực thi hiện hành — chặn fail-closed (không trả kết quả đệm nhầm đích và không tự gửi lại).',
    };
  }

  if (
    (params.expectedIdempotencyId && existing.id !== params.expectedIdempotencyId) ||
    (params.expectedIdempotencyKey && existing.idempotency_key !== params.expectedIdempotencyKey) ||
    (typeof params.expectedSourceAttemptNo === 'number' && existing.attempt_no !== params.expectedSourceAttemptNo) ||
    existing.channel !== params.channel ||
    existing.action.toLowerCase() !== String(params.action || '').trim().toLowerCase() ||
    existingNormTarget !== normalizedTarget ||
    (isRetryRequest && existingCanon !== canonicalOccurrenceKey)
  ) {
    return {
      acquired: false,
      outcome: 'RECONCILIATION_REQUIRED',
      record: existing,
      reason_code: 'RETRY_KEY_DRIFT_MISMATCH',
      message: 'Khóa, đích, hành động hoặc lượt thực thi bị lệch so với bản ghi ledger gốc đã cấp quyền.',
    };
  }

  // H01: If a winner in failed_no_side_effect/not_executed has an unresolved non-safe quarantined sibling, block concurrent launch!
  if (existing.status === 'failed_no_side_effect' || existing.status === 'not_executed') {
    const qSibling = await client.query<{ id: string; legacy_quarantine_reason: string }>(
      `SELECT id, legacy_quarantine_reason FROM public.execution_idempotency_records
        WHERE company_id=$1 AND id <> $2 AND legacy_quarantine_reason <> ''
          AND canonical_occurrence_key = ANY($3::text[])
          AND status IN ('succeeded', 'executing', 'unknown_result', 'pending_reconciliation')
        LIMIT 1`,
      [params.companyId, existing.id, quarantineCanonicalCandidates],
    );
    if (qSibling.rows[0]) {
      return {
        acquired: false,
        outcome: 'RECONCILIATION_REQUIRED',
        record: existing,
        reason_code: 'LEGACY_ROW_QUARANTINED',
        message: 'Tồn tại bản ghi va chạm bị cách ly cùng đối tượng chưa đối soát — chặn chạy song song.',
      };
    }
  }

  // Terminal CANCELLED state can NEVER be resurrected!
  if (existing.is_cancelled || existing.reconciled_status === 'cancelled') {
    return {
      acquired: false,
      outcome: 'CANCELLED',
      record: existing,
      reason_code: 'EXECUTION_CANCELLED',
      message: 'Yêu cầu thực thi đã bị hủy vĩnh viễn sau đối soát — không được phép hồi sinh hoặc chạy lại.',
    };
  }

  if (existing.status === 'succeeded') {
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
      const staleMsg = `Worker "${existing.worker_id}" quá hạn lease khi đang thực thi (lượt #${existing.attempt_no}) — chuyển unknown_result chờ đối soát, cấm tự gửi lại.`;
      const upd = await client.query<Record<string, unknown>>(
        `UPDATE public.execution_idempotency_records
            SET status='unknown_result', error_code='WORKER_LEASE_EXPIRED_UNCERTAIN', error_message=$2,
                finished_at=$3, updated_at=NOW()
          WHERE id=$1 RETURNING *`,
        [existing.id, staleMsg, nowIso],
      );
      const updated = normalizeDbRow(upd.rows[0]);
      await updateAttemptHistoryOutcomeInPgTx(client, updated);
      await openIncidentInPgTx(client, {
        rec: updated,
        reasonCode: 'WORKER_LEASE_EXPIRED_UNCERTAIN',
        summary: staleMsg,
        severity: 'high',
      });
      return {
        acquired: false,
        outcome: 'RECONCILIATION_REQUIRED',
        record: updated,
        reason_code: 'RECONCILIATION_REQUIRED',
        message: staleMsg,
        _persistedStateTransition: true,
      };
    }
    return {
      acquired: false,
      outcome: 'IN_FLIGHT_DUPLICATE',
      record: existing,
      reason_code: 'IDEMPOTENT_IN_FLIGHT',
      message: `Một Worker khác (${existing.worker_id}) đang thực thi yêu cầu này — chặn gọi trùng.`,
    };
  }

  const nextAttempt = existing.attempt_no + 1;
  const nextGeneration = existing.execution_generation + 1;
  let consumedGrantId: string | undefined;
  let consumedIncidentId: string | undefined;

  // UNKNOWN / PENDING_RECONCILIATION -> MUST atomically consume a strictly bound single-use server retry grant!
  if (existing.status === 'unknown_result' || existing.status === 'pending_reconciliation') {
    if (!isRetryRequest || existing.reconciled_status !== 'confirmed_not_sent') {
      return {
        acquired: false,
        outcome: 'RECONCILIATION_REQUIRED',
        record: existing,
        reason_code: 'RECONCILIATION_REQUIRED',
        message: `Yêu cầu đang ở trạng thái "${existing.status}" — bắt buộc đối soát có bằng chứng xác nhận chưa gửi và cấp quyền retry dùng một lần.`,
      };
    }

    // H03: CANONICAL LOCK ORDER across ALL entrypoints:
    //      1. execution_idempotency_records (ALREADY locked FOR UPDATE above!)
    //      2. execution_incidents (lock BEFORE execution_retry_grants!)
    //      3. execution_retry_grants (lock & validate expiry with post-lock DB clock_timestamp()!)
    //      4. execution_quota_counters (locked inside reserveQuotaInPgTx)
    const incSel = await client.query<{
      id: string;
      company_id: string;
      idempotency_id: string | null;
      idempotency_key: string;
      canonical_occurrence_key: string;
      source_approval_digest: string;
      incident_status: string;
      attempt_no: number;
      execution_mode: string;
      reconciliation_evidence_type: string;
      reconciliation_evidence_ref: string;
    }>(
      `SELECT id, company_id, idempotency_id, idempotency_key, canonical_occurrence_key,
              source_approval_digest, incident_status, attempt_no, execution_mode,
              reconciliation_evidence_type, reconciliation_evidence_ref
         FROM public.execution_incidents
        WHERE company_id=$1
          AND idempotency_key=$2
          AND attempt_no=$3
          AND execution_mode=$4
          AND incident_status='retry_approved'
        ORDER BY updated_at DESC, created_at DESC
        LIMIT 1
        FOR UPDATE`,
      [params.companyId, existing.idempotency_key, existing.attempt_no, currentExecMode],
    );
    const incRow = incSel.rows[0];
    if (
      !incRow ||
      incRow.company_id !== params.companyId ||
      (incRow.idempotency_id && incRow.idempotency_id !== existing.id) ||
      incRow.idempotency_key !== existing.idempotency_key ||
      incRow.incident_status !== 'retry_approved' ||
      Number(incRow.attempt_no) !== existing.attempt_no ||
      String(incRow.execution_mode || '') !== currentExecMode ||
      !String(incRow.reconciliation_evidence_type || '').trim() ||
      !String(incRow.reconciliation_evidence_ref || '').trim() ||
      (String(incRow.canonical_occurrence_key || '').trim() !== '' &&
        incRow.canonical_occurrence_key !== canonicalOccurrenceKey &&
        incRow.canonical_occurrence_key !== legacyV3CanonKey) ||
      (String(existing.approval_digest || '').trim() !== '' &&
        String(incRow.source_approval_digest || '').trim() !== String(existing.approval_digest || '').trim())
    ) {
      return {
        acquired: false,
        outcome: 'RECONCILIATION_REQUIRED',
        record: existing,
        reason_code: 'RETRY_INCIDENT_STATE_INVALID',
        message: 'Sự cố liên kết với quyền retry không còn ở trạng thái retry_approved hợp lệ hoặc lệch ràng buộc — chặn chạy lại.',
      };
    }

    // Lock table 3 (`execution_retry_grants`) pinned strictly to the locked `incRow.id`!
    const useTestNow = hasTestNowOverride(params.quota?.nowMs);
    const grantConds = [
      'company_id = $1',
      'incident_id = $2',
      'idempotency_id = $3',
      'idempotency_key = $4',
      'source_attempt_no = $5',
      'source_execution_generation = $6',
      'execution_mode = $7',
      `status = 'active'`,
    ];
    const grantParams: unknown[] = [
      params.companyId,
      incRow.id,
      existing.id,
      existing.idempotency_key,
      existing.attempt_no,
      existing.execution_generation,
      currentExecMode,
    ];
    if (params.retryGrantId) {
      if (!isUuidString(params.retryGrantId)) {
        return {
          acquired: false,
          outcome: 'RECONCILIATION_REQUIRED',
          record: existing,
          reason_code: 'RETRY_GRANT_INVALID',
          message: 'Mã quyền retry không hợp lệ.',
        };
      }
      grantParams.push(params.retryGrantId);
      grantConds.push(`id = $${grantParams.length}`);
    }
    if (params.retryGrantToken) {
      grantParams.push(hashGrantToken(params.retryGrantToken));
      grantConds.push(`grant_token_hash = $${grantParams.length}`);
    }

    const gSel = await client.query<Record<string, unknown>>(
      `SELECT * FROM public.execution_retry_grants
        WHERE ${grantConds.join(' AND ')}
        ORDER BY created_at DESC LIMIT 1
        FOR UPDATE`,
      grantParams,
    );
    const grantRow = gSel.rows[0] ? normalizeRetryGrantRow(gSel.rows[0]) : null;
    if (!grantRow) {
      return {
        acquired: false,
        outcome: 'RECONCILIATION_REQUIRED',
        record: existing,
        reason_code: 'RECONCILIATION_REQUIRED',
        message:
          'Không có quyền retry hợp lệ khớp sự cố/lượt/thế hệ/chế độ hiện tại (hoặc quyền đã dùng/thu hồi) — bắt buộc đối soát và cấp phép mới.',
      };
    }

    // H04: Sample fresh post-lock DB `clock_timestamp()` AFTER locking incident & grant!
    const postGrantClock = await resolvePgNowMs(client, params.quota?.nowMs);
    const grantExpMs = grantRow.expires_at ? new Date(grantRow.expires_at).getTime() : 0;
    if (!Number.isFinite(grantExpMs) || grantExpMs <= postGrantClock.nowMs) {
      await client.query(`UPDATE public.execution_retry_grants SET status='expired' WHERE id=$1 AND status='active'`, [
        grantRow.id,
      ]);
      return {
        acquired: false,
        outcome: 'RECONCILIATION_REQUIRED',
        record: existing,
        reason_code: 'RECONCILIATION_REQUIRED',
        message: 'Quyền retry đã hết hạn theo đồng hồ DB sau khi giữ khóa — bắt buộc cấp phép mới.',
        _persistedStateTransition: true,
      };
    }

    // H03: STRICT NON-EMPTY exact grant binding — ZERO `!grantRow.field ||` wildcards!
    const reqDigest = String(params.approvalDigest || '').trim();
    const grantDigest = String(grantRow.approval_digest || '').trim();
    const ledgerDigest = String(existing.approval_digest || '').trim();
    const reqApprovalId = String(params.approvalId || '').trim();
    const grantApprovalId = String(grantRow.approval_id || '').trim();
    const ledgerApprovalId = String(existing.approval_id || '').trim();
    const needsApprovalExact = Boolean(grantDigest || ledgerDigest || grantApprovalId || ledgerApprovalId || reqDigest || reqApprovalId);

    const exactDigestOk = needsApprovalExact
      ? Boolean(reqDigest) && reqDigest === grantDigest && grantDigest === ledgerDigest
      : reqDigest === grantDigest;
    const exactApprovalIdOk = reqApprovalId === grantApprovalId && grantApprovalId === ledgerApprovalId;
    const grantCanonTrim = String(grantRow.canonical_occurrence_key || '').trim();
    const exactCanonOk = Boolean(grantCanonTrim) && (grantCanonTrim === canonicalOccurrenceKey || grantCanonTrim === legacyV3CanonKey);
    const exactChannelOk = Boolean(String(grantRow.channel || '').trim()) && grantRow.channel === params.channel;
    const exactActionOk =
      Boolean(String(grantRow.action || '').trim()) &&
      grantRow.action.toLowerCase() === String(params.action || '').trim().toLowerCase();
    const exactTargetOk =
      Boolean(String(grantRow.target_id || '').trim()) &&
      normalizeTargetIdForKey(params.channel, grantRow.target_id, params.action) === normalizedTarget;
    const exactSenderOk = Boolean(String(grantRow.sender_account_id || '').trim()) && grantRow.sender_account_id === params.senderAccountId;

    if (!exactDigestOk || !exactApprovalIdOk || !exactCanonOk || !exactChannelOk || !exactActionOk || !exactTargetOk || !exactSenderOk) {
      return {
        acquired: false,
        outcome: 'RECONCILIATION_REQUIRED',
        record: existing,
        reason_code: 'RETRY_GRANT_BINDING_MISMATCH',
        message:
          'Quyền retry thiếu trường ràng buộc bắt buộc hoặc không khớp chính xác phiên bản duyệt/kênh/đích/tài khoản gửi — từ chối thực thi (0 trừ hạn mức, 0 tiêu thụ grant).',
      };
    }

    // I03: Wrap post-check quota reservation + single-use grant consume CAS inside a SAVEPOINT so ANY
    // post-reserve CAS failure (e.g. grant expired during quota lock wait!) atomically rolls back the
    // reservation & counter increment with ZERO orphaned rows even inside an outer caller transaction!
    await client.query(`SAVEPOINT sp_retry_reserve`);
    const qRes = await reserveQuotaInPgTx(client, {
      companyId: params.companyId,
      idempotencyId: existing.id,
      idempotencyKey: existing.idempotency_key,
      attemptNo: nextAttempt,
      executionGeneration: nextGeneration,
      channel: params.channel,
      senderAccountId: params.senderAccountId,
      executionMode: currentExecMode,
      quota: params.quota,
      nowMs: postGrantClock.nowMs,
      nowIso: postGrantClock.nowIso,
    });
    if (!qRes.ok) {
      await client.query(`ROLLBACK TO SAVEPOINT sp_retry_reserve`);
      await client.query(`RELEASE SAVEPOINT sp_retry_reserve`);
      return {
        acquired: false,
        outcome: qRes.outcome,
        record: existing,
        reason_code: qRes.reason_code,
        message: qRes.message,
      };
    }

    // Atomically consume this single-use grant with live `expires_at > clock_timestamp()` CAS AND revoke any other grants!
    const consumed = await client.query<{ id: string }>(
      useTestNow
        ? `UPDATE public.execution_retry_grants
              SET status='consumed', consumed_at=$2, consumed_attempt_no=$3, consumed_generation=$4, consumed_by_worker=$5
            WHERE id=$1 AND status='active' AND expires_at > $2::timestamptz
            RETURNING id`
        : `UPDATE public.execution_retry_grants
              SET status='consumed', consumed_at=clock_timestamp(), consumed_attempt_no=$2, consumed_generation=$3, consumed_by_worker=$4
            WHERE id=$1 AND status='active' AND expires_at > clock_timestamp()
            RETURNING id`,
      useTestNow
        ? [grantRow.id, postGrantClock.nowIso, nextAttempt, nextGeneration, params.workerId]
        : [grantRow.id, nextAttempt, nextGeneration, params.workerId],
    );
    if (!consumed.rowCount) {
      await client.query(`ROLLBACK TO SAVEPOINT sp_retry_reserve`);
      await client.query(`RELEASE SAVEPOINT sp_retry_reserve`);
      return {
        acquired: false,
        outcome: 'RECONCILIATION_REQUIRED',
        record: existing,
        reason_code: 'RECONCILIATION_REQUIRED',
        message: 'Quyền retry đã được Worker khác sử dụng hoặc vừa hết hạn theo đồng hồ DB (đã hủy giữ chỗ hạn mức).',
      };
    }
    await client.query(`RELEASE SAVEPOINT sp_retry_reserve`);
    consumedGrantId = grantRow.id;
    consumedIncidentId = grantRow.incident_id;

    await client.query(
      `UPDATE public.execution_retry_grants
          SET status='revoked'
        WHERE company_id=$1 AND idempotency_key=$2 AND status='active' AND id <> $3`,
      [params.companyId, existing.idempotency_key, grantRow.id],
    );

    await recordAttemptHistoryInPgTx(client, existing, null);
    const retryLeaseExpIso = new Date(postGrantClock.nowMs + leaseTtlMs).toISOString();
    // Reset reconciliation & retry authorization flags on the ledger so Attempt N+1 starts clean!
    const upd = await client.query<Record<string, unknown>>(
      `UPDATE public.execution_idempotency_records
          SET status='executing',
              schema_compat_version=GREATEST(schema_compat_version, $11),
              execution_token='',
              execution_token_hash=$2,
              execution_generation=$3,
              worker_id=$4,
              attempt_no=$5,
              quota_charged=$6,
              quota_window_key=$7,
              quota_cost_vnd=$8,
              reconciled_status='',
              reconciled_by_id='',
              reconciled_by_name='',
              reconciled_at=NULL,
              reconciled_note='',
              retry_authorized_by_id='',
              retry_authorized_by_name='',
              retry_authorized_at=NULL,
              error_code='',
              error_message='',
              started_at=$9,
              finished_at=NULL,
              lease_expires_at=$10,
              updated_at=clock_timestamp()
        WHERE id=$1
        RETURNING *`,
      [
        existing.id,
        executionTokenHash,
        nextGeneration,
        params.workerId,
        nextAttempt,
        qRes.charged,
        qRes.dayWindow,
        qRes.costVnd,
        postGrantClock.nowIso,
        retryLeaseExpIso,
        ENGINE_SCHEMA_COMPAT_VERSION,
      ],
    );
    const nextRec = normalizeDbRow(upd.rows[0]);
    await recordAttemptHistoryInPgTx(client, nextRec, consumedGrantId);
    return {
      acquired: true,
      outcome: 'ACQUIRED',
      record: nextRec,
      executionToken,
      consumedGrantId,
      consumedIncidentId,
    };
  }

  // Reaching here means status === 'failed_no_side_effect' or 'not_executed' -> safe re-attempt with fresh quota!
  if (isRetryRequest) {
    return {
      acquired: false,
      outcome: 'RECONCILIATION_REQUIRED',
      record: existing,
      reason_code: 'RETRY_GRANT_INVALID',
      message: `Bản ghi thực thi đang ở trạng thái "${existing.status}", không khớp điều kiện tiêu thụ quyền retry.`,
    };
  }

  const qRes = await reserveQuotaInPgTx(client, {
    companyId: params.companyId,
    idempotencyId: existing.id,
    idempotencyKey: existing.idempotency_key,
    attemptNo: nextAttempt,
    executionGeneration: nextGeneration,
    channel: params.channel,
    senderAccountId: params.senderAccountId,
    executionMode: currentExecMode,
    quota: params.quota,
    nowMs,
    nowIso,
  });
  if (!qRes.ok) {
    return {
      acquired: false,
      outcome: qRes.outcome,
      record: existing,
      reason_code: qRes.reason_code,
      message: qRes.message,
    };
  }

  await client.query(
    `UPDATE public.execution_retry_grants SET status='revoked'
      WHERE company_id=$1 AND idempotency_key=$2 AND status='active'`,
    [params.companyId, existing.idempotency_key],
  );

  // I03: Preserve immutable Attempt N snapshot in `execution_attempt_history` BEFORE updating ledger
  // pointer to the ACTUAL sender_account_id / approval_id / approval_digest of Attempt N+1!
  await recordAttemptHistoryInPgTx(client, existing, null);

  const upd = await client.query<Record<string, unknown>>(
    `UPDATE public.execution_idempotency_records
        SET status='executing',
            schema_compat_version=GREATEST(schema_compat_version, $11),
            sender_account_id=$12,
            approval_id=$13,
            approval_digest=$14,
            retry_context_json=$15::jsonb,
            execution_token='',
            execution_token_hash=$2,
            execution_generation=$3,
            worker_id=$4,
            attempt_no=$5,
            quota_charged=$6,
            quota_window_key=$7,
            quota_cost_vnd=$8,
            error_code='',
            error_message='',
            started_at=$9,
            finished_at=NULL,
            lease_expires_at=$10,
            updated_at=clock_timestamp()
      WHERE id=$1
      RETURNING *`,
    [
      existing.id,
      executionTokenHash,
      nextGeneration,
      params.workerId,
      nextAttempt,
      qRes.charged,
      qRes.dayWindow,
      qRes.costVnd,
      nowIso,
      leaseExpIso,
      ENGINE_SCHEMA_COMPAT_VERSION,
      params.senderAccountId,
      isUuidString(params.approvalId) ? params.approvalId : null,
      String(params.approvalDigest || ''),
      JSON.stringify(safeRetryCtx),
    ],
  );
  const nextRec = normalizeDbRow(upd.rows[0]);
  await recordAttemptHistoryInPgTx(client, nextRec, null);
  return { acquired: true, outcome: 'ACQUIRED', record: nextRec, executionToken };
}

export async function acquireExecutionSlot(params: AcquireSlotParams): Promise<AcquireSlotResult> {
  const mode = assertStorageAvailable();
  validateQuotaRules(params.quota);

  if (mode === 'postgres') {
    // H03: Bounded deadlock retry (SQLSTATE 40P01 ONLY, max 2 retries, strictly BEFORE any outbound call!)
    const maxDeadlockAttempts = 3;
    for (let txAttempt = 1; txAttempt <= maxDeadlockAttempts; txAttempt += 1) {
      let client: PoolClient;
      try {
        client = await getPool().connect();
      } catch (err) {
        throw new AppError(
          `Chặn thực thi (EXECUTION_DB_ERROR): Không kết nối được PostgreSQL để kiểm soát chống trùng & hạn mức (${redactSensitiveString(err instanceof Error ? err.message : String(err))}).`,
          503,
          'EXECUTION_DB_ERROR',
        );
      }

      try {
        await client.query('BEGIN');
        const out = await acquireExecutionSlotInPgTx(client, params);
        // I03: ONLY COMMIT when slot was acquired OR an intentional state transition (expired lease/grant)
        // was persisted; ALL other denied paths ROLLBACK so zero orphaned quota rows can ever commit!
        if (out.acquired || (!out.acquired && out._persistedStateTransition === true)) {
          await client.query('COMMIT');
        } else {
          await client.query('ROLLBACK');
        }
        return out;
      } catch (err) {
        await client.query('ROLLBACK').catch(() => undefined);
        const pgCode = err && typeof err === 'object' && 'code' in err ? String((err as { code?: unknown }).code || '') : '';
        if (pgCode === '40P01' && txAttempt < maxDeadlockAttempts) {
          continue;
        }
        if (err instanceof AppError) throw err;
        throw new AppError(
          `Chặn thực thi (EXECUTION_DB_ERROR): Lỗi PostgreSQL khi kiểm soát chống trùng/hạn mức (${redactSensitiveString(err instanceof Error ? err.message : String(err))}).`,
          503,
          'EXECUTION_DB_ERROR',
        );
      } finally {
        client.release();
      }
    }
  }

  // =========================================================================
  // ISOLATED UNIT-TEST MEMORY PATH (ONLY WHEN !config.databaseUrl & TEST MODE)
  // =========================================================================
  const currentExecMode = resolveCurrentExecutionMode(params.executionModeOverride);
  const idempotencyKey = buildServerIdempotencyKey(params, currentExecMode);
  const legacyB080Key = buildLegacyB080IdempotencyKey(params);
  const legacyB081Key = buildLegacyB081IdempotencyKey(params);
  const legacyB082Key = buildLegacyB082IdempotencyKey(params);
  const canonicalOccurrenceKey = buildCanonicalOccurrenceKey(params);
  const legacyV3CanonKey = buildLegacyV3CanonicalOccurrenceKey(params);
  const queryStrippedCanonKey = buildQueryStrippedUrlCanonicalKey(params);
  const logicalOccurrenceKey = buildLogicalOccurrenceKey(params);
  const quarantineCanonicalCandidates = new Set(
    [canonicalOccurrenceKey, legacyV3CanonKey, queryStrippedCanonKey].filter(Boolean),
  );
  const candidateKeysSet = new Set(
    [params.expectedIdempotencyKey, idempotencyKey, legacyB082Key, legacyB080Key, legacyB081Key].filter(
      (v): v is string => Boolean(v && v.trim()),
    ),
  );
  const leaseTtlMs = Math.max(5_000, params.leaseTtlMs ?? 120_000);
  const executionToken = `exec_${crypto.randomBytes(20).toString('hex')}`;
  const executionTokenHash = hashExecutionToken(executionToken);
  const safeRetryCtx = redactRecord(params.retryContext);
  const normalizedTarget = normalizeTargetIdForKey(params.channel, params.targetId, params.action);
  const isRetryRequest = Boolean(params.retryGrantId || params.retryGrantToken || params.allowAuthorizedRetry);

  const isTestEnv = Boolean(process.env.VITEST) || process.env.NODE_ENV === 'test';
  const nowMs = isTestEnv && typeof params.quota?.nowMs === 'number' ? params.quota.nowMs : Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const leaseExpIso = new Date(nowMs + leaseTtlMs).toISOString();

  // G02 + I01: Legacy unknown quarantine check in memory (100% parity with PG!)
  if (currentExecMode === 'real') {
    for (const r of memoryExecutionControlStore.records.values()) {
      if (
        r.company_id === params.companyId &&
        r.execution_mode === 'legacy_unknown' &&
        (quarantineCanonicalCandidates.has(r.canonical_occurrence_key) ||
          candidateKeysSet.has(r.idempotency_key) ||
          r.logical_occurrence_key === logicalOccurrenceKey)
      ) {
        return {
          acquired: false,
          outcome: 'RECONCILIATION_REQUIRED',
          record: { ...r },
          reason_code: 'LEGACY_MODE_AMBIGUOUS_QUARANTINED',
          message: 'Bản ghi kế thừa không xác minh được chế độ thực thi (legacy_unknown) — cách ly fail-closed.',
        };
      }
    }
  }

  let existing: ExecutionIdempotencyRecord | undefined;
  if (params.expectedIdempotencyId) {
    for (const r of memoryExecutionControlStore.records.values()) {
      if (r.company_id === params.companyId && r.id === params.expectedIdempotencyId) {
        existing = r;
        break;
      }
    }
  }
  if (!existing) {
    for (const keyCandidate of [params.expectedIdempotencyKey, idempotencyKey, legacyB082Key, legacyB080Key, legacyB081Key]) {
      if (!keyCandidate) continue;
      const found = memoryExecutionControlStore.records.get(
        memoryExecutionControlStore.recordKey(params.companyId, keyCandidate),
      );
      if (found && found.execution_mode === currentExecMode && !found.legacy_quarantine_reason) {
        existing = found;
        break;
      }
    }
  }
  if (!existing) {
    for (const r of memoryExecutionControlStore.records.values()) {
      if (r.company_id !== params.companyId || r.execution_mode !== currentExecMode || r.legacy_quarantine_reason) continue;
      let rCanon = r.canonical_occurrence_key;
      if (!rCanon) {
        try {
          rCanon = buildCanonicalOccurrenceKey({
            companyId: r.company_id,
            action: r.action,
            channel: r.channel,
            senderAccountId: r.sender_account_id,
            targetId: r.target_id,
            businessRunKey: r.business_run_key,
          });
        } catch {
          rCanon = '';
        }
      }
      if (rCanon === canonicalOccurrenceKey || rCanon === legacyV3CanonKey || r.logical_occurrence_key === logicalOccurrenceKey) {
        existing = r;
        break;
      }
    }
  }

  // I01: Memory quarantined-row parity lookup (matches query-stripped B08.1 URLs, v3/v4 canonical keys & legacy keys!)
  if (!existing) {
    for (const r of memoryExecutionControlStore.records.values()) {
      if (r.company_id !== params.companyId || !r.legacy_quarantine_reason) continue;
      if (
        quarantineCanonicalCandidates.has(r.canonical_occurrence_key) ||
        candidateKeysSet.has(r.idempotency_key)
      ) {
        return {
          acquired: false,
          outcome: 'RECONCILIATION_REQUIRED',
          record: { ...r },
          reason_code: r.legacy_quarantine_reason.startsWith('AMBIGUOUS_LEGACY_TARGET')
            ? 'AMBIGUOUS_LEGACY_TARGET_QUARANTINED'
            : 'LEGACY_ROW_QUARANTINED',
          message: `Bản ghi kế thừa đang bị cách ly (${r.legacy_quarantine_reason}) — cấm thực thi hoặc dùng kết quả đệm khi chưa đối soát.`,
        };
      }
    }
  }

  if (!existing && isRetryRequest) {
    return {
      acquired: false,
      outcome: 'RECONCILIATION_REQUIRED',
      reason_code: 'RETRY_LEDGER_NOT_FOUND',
      message: 'Từ chối chạy lại (RETRY_LEDGER_NOT_FOUND): Không tìm thấy bản ghi thực thi gốc.',
    };
  }

  if (!existing) {
    const recId = crypto.randomUUID();
    const qRes = reserveQuotaInMemory({
      companyId: params.companyId,
      idempotencyId: recId,
      idempotencyKey,
      attemptNo: 1,
      executionGeneration: 1,
      channel: params.channel,
      senderAccountId: params.senderAccountId,
      executionMode: currentExecMode,
      quota: params.quota,
      nowMs,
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
      id: recId,
      company_id: params.companyId,
      idempotency_key: idempotencyKey,
      action: params.action,
      channel: params.channel,
      sender_account_id: params.senderAccountId,
      target_id: normalizedTarget,
      task_id: params.taskId ?? null,
      approval_id: params.approvalId ?? null,
      approval_digest: String(params.approvalDigest || ''),
      entity_type: String(params.entityType || ''),
      entity_id: String(params.entityId || ''),
      business_run_key: params.businessRunKey,
      logical_occurrence_key: logicalOccurrenceKey,
      canonical_occurrence_key: canonicalOccurrenceKey,
      legacy_quarantine_reason: '',
      schema_compat_version: ENGINE_SCHEMA_COMPAT_VERSION,
      status: 'executing',
      execution_mode: currentExecMode,
      execution_token: '',
      execution_token_hash: executionTokenHash,
      execution_generation: 1,
      is_cancelled: false,
      worker_id: params.workerId,
      attempt_no: 1,
      quota_charged: qRes.charged,
      quota_window_key: qRes.dayWindow,
      quota_cost_vnd: qRes.costVnd,
      external_id: '',
      result_url: '',
      result_payload: {},
      evidence_json: {},
      retry_context_json: safeRetryCtx,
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
    memoryExecutionControlStore.records.set(
      memoryExecutionControlStore.recordKey(params.companyId, idempotencyKey),
      rec,
    );
    recordAttemptHistoryInMemory(rec, null);
    return { acquired: true, outcome: 'ACQUIRED', record: { ...rec }, executionToken };
  }

  if (existing.legacy_quarantine_reason) {
    return {
      acquired: false,
      outcome: 'RECONCILIATION_REQUIRED',
      record: { ...existing },
      reason_code: existing.legacy_quarantine_reason.startsWith('AMBIGUOUS_LEGACY_TARGET')
        ? 'AMBIGUOUS_LEGACY_TARGET_QUARANTINED'
        : 'LEGACY_ROW_QUARANTINED',
      message: `Bản ghi thực thi đang bị cách ly (${existing.legacy_quarantine_reason}) — chặn mọi lượt thực thi.`,
    };
  }

  if (existing.execution_mode === 'legacy_unknown') {
    return {
      acquired: false,
      outcome: 'RECONCILIATION_REQUIRED',
      record: { ...existing },
      reason_code: 'LEGACY_MODE_AMBIGUOUS_QUARANTINED',
      message: 'Bản ghi kế thừa không xác minh được chế độ thực thi (legacy_unknown) — bắt buộc đối soát.',
    };
  }

  if (existing.execution_mode !== currentExecMode) {
    return {
      acquired: false,
      outcome: 'RECONCILIATION_REQUIRED',
      record: { ...existing },
      reason_code:
        existing.execution_mode === 'real' && currentExecMode === 'simulated'
          ? 'SIMULATION_CANNOT_RESOLVE_REAL_INCIDENT'
          : 'EXECUTION_MODE_MISMATCH',
      message: 'Lệch chế độ thực thi giữa yêu cầu và ledger.',
    };
  }

  const existingNormTargetMem = normalizeTargetIdForKey(existing.channel, existing.target_id, existing.action);
  const existingCanonMem =
    existing.canonical_occurrence_key && existing.canonical_occurrence_key.startsWith('canon:v4:')
      ? existing.canonical_occurrence_key
      : buildCanonicalOccurrenceKey({
          companyId: existing.company_id,
          action: existing.action,
          channel: existing.channel,
          senderAccountId: existing.sender_account_id,
          targetId: existing.target_id,
          businessRunKey: existing.business_run_key,
        });
  if (
    (params.expectedIdempotencyId && existing.id !== params.expectedIdempotencyId) ||
    (params.expectedIdempotencyKey && existing.idempotency_key !== params.expectedIdempotencyKey) ||
    (typeof params.expectedSourceAttemptNo === 'number' && existing.attempt_no !== params.expectedSourceAttemptNo) ||
    existing.channel !== params.channel ||
    existing.action.toLowerCase() !== String(params.action || '').trim().toLowerCase() ||
    existingNormTargetMem !== normalizedTarget ||
    (isRetryRequest && existingCanonMem !== canonicalOccurrenceKey)
  ) {
    return {
      acquired: false,
      outcome: 'RECONCILIATION_REQUIRED',
      record: { ...existing },
      reason_code: 'RETRY_KEY_DRIFT_MISMATCH',
      message: 'Khóa, đích, hành động hoặc lượt thực thi bị lệch so với bản ghi ledger gốc.',
    };
  }

  if (existing.is_cancelled || existing.reconciled_status === 'cancelled') {
    return {
      acquired: false,
      outcome: 'CANCELLED',
      record: { ...existing },
      reason_code: 'EXECUTION_CANCELLED',
      message: 'Yêu cầu thực thi đã bị hủy vĩnh viễn.',
    };
  }
  if (existing.status === 'succeeded') {
    return {
      acquired: false,
      outcome: 'DUPLICATE_SUCCEEDED',
      record: { ...existing },
      cachedResult: existing.result_payload,
      reason_code: 'IDEMPOTENT_ALREADY_SUCCEEDED',
      message: 'Yêu cầu đã thực thi thành công trước đó — trả lại kết quả đã ghi nhận.',
    };
  }
  if (existing.status === 'executing') {
    const expMs = existing.lease_expires_at ? new Date(existing.lease_expires_at).getTime() : Infinity;
    if (Number.isFinite(expMs) && expMs <= nowMs) {
      const staleMsg = `Worker "${existing.worker_id}" quá hạn lease (lượt #${existing.attempt_no}) — chuyển unknown_result chờ đối soát.`;
      existing.status = 'unknown_result';
      existing.error_code = 'WORKER_LEASE_EXPIRED_UNCERTAIN';
      existing.error_message = staleMsg;
      existing.finished_at = nowIso;
      existing.updated_at = nowIso;
      openIncidentInMemory({ rec: existing, reasonCode: 'WORKER_LEASE_EXPIRED_UNCERTAIN', summary: staleMsg });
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

  const nextAttempt = existing.attempt_no + 1;
  const nextGeneration = existing.execution_generation + 1;
  let consumedGrantId: string | undefined;
  let consumedIncidentId: string | undefined;

  if (existing.status === 'unknown_result' || existing.status === 'pending_reconciliation') {
    if (!isRetryRequest || existing.reconciled_status !== 'confirmed_not_sent') {
      return {
        acquired: false,
        outcome: 'RECONCILIATION_REQUIRED',
        record: { ...existing },
        reason_code: 'RECONCILIATION_REQUIRED',
        message: 'Bắt buộc đối soát có bằng chứng và cấp quyền retry dùng một lần trước khi chạy lại.',
      };
    }
    const tokenHash = params.retryGrantToken ? hashGrantToken(params.retryGrantToken) : '';
    const reqDigest = String(params.approvalDigest || '').trim();
    const reqApprovalId = String(params.approvalId || '').trim();
    let matchedGrant: ExecutionRetryGrantRecord | null = null;
    for (const g of memoryExecutionControlStore.retryGrants.values()) {
      const gDigest = String(g.approval_digest || '').trim();
      const lDigest = String(existing.approval_digest || '').trim();
      const gApprId = String(g.approval_id || '').trim();
      const lApprId = String(existing.approval_id || '').trim();
      const needsApprovalExact = Boolean(gDigest || lDigest || gApprId || lApprId || reqDigest || reqApprovalId);
      const exactDigestOk = needsApprovalExact
        ? Boolean(reqDigest) && reqDigest === gDigest && gDigest === lDigest
        : reqDigest === gDigest;
      const exactApprIdOk = reqApprovalId === gApprId && gApprId === lApprId;
      // H03: ZERO wildcard skips in memory — strict 1-for-1 parity with PG path!
      const exactCanonOk = Boolean(String(g.canonical_occurrence_key || '').trim()) && g.canonical_occurrence_key === canonicalOccurrenceKey;
      const exactChannelOk = Boolean(String(g.channel || '').trim()) && g.channel === params.channel;
      const exactActionOk =
        Boolean(String(g.action || '').trim()) &&
        g.action.toLowerCase() === String(params.action || '').trim().toLowerCase();
      const exactTargetOk =
        Boolean(String(g.target_id || '').trim()) &&
        normalizeTargetIdForKey(params.channel, g.target_id, params.action) === normalizedTarget;
      const exactSenderOk = Boolean(String(g.sender_account_id || '').trim()) && g.sender_account_id === params.senderAccountId;
      const inc = memoryExecutionControlStore.incidents.get(g.incident_id);
      const incOk = Boolean(
        inc &&
          inc.company_id === params.companyId &&
          inc.incident_status === 'retry_approved' &&
          inc.attempt_no === existing.attempt_no &&
          inc.execution_mode === currentExecMode &&
          (!inc.idempotency_id || inc.idempotency_id === existing.id) &&
          inc.idempotency_key === existing.idempotency_key &&
          (!inc.canonical_occurrence_key || inc.canonical_occurrence_key === canonicalOccurrenceKey) &&
          Boolean(String(inc.reconciliation_evidence_type || '').trim()) &&
          Boolean(String(inc.reconciliation_evidence_ref || '').trim()),
      );
      if (
        g.company_id === params.companyId &&
        g.idempotency_id === existing.id &&
        g.idempotency_key === existing.idempotency_key &&
        g.source_attempt_no === existing.attempt_no &&
        g.source_execution_generation === existing.execution_generation &&
        g.execution_mode === currentExecMode &&
        g.status === 'active' &&
        new Date(g.expires_at).getTime() > nowMs &&
        (!params.retryGrantId || g.id === params.retryGrantId) &&
        (!tokenHash || g.grant_token_hash === tokenHash) &&
        exactDigestOk &&
        exactApprIdOk &&
        exactCanonOk &&
        exactChannelOk &&
        exactActionOk &&
        exactTargetOk &&
        exactSenderOk &&
        incOk
      ) {
        matchedGrant = g;
        break;
      }
    }
    if (!matchedGrant) {
      return {
        acquired: false,
        outcome: 'RECONCILIATION_REQUIRED',
        record: { ...existing },
        reason_code: 'RECONCILIATION_REQUIRED',
        message: 'Quyền retry không tồn tại, đã được sử dụng hoặc không khớp thế hệ/phiên bản duyệt/đích thực thi.',
      };
    }
    const qRes = reserveQuotaInMemory({
      companyId: params.companyId,
      idempotencyId: existing.id,
      idempotencyKey: existing.idempotency_key,
      attemptNo: nextAttempt,
      executionGeneration: nextGeneration,
      channel: params.channel,
      senderAccountId: params.senderAccountId,
      executionMode: currentExecMode,
      quota: params.quota,
      nowMs,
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
    matchedGrant.status = 'consumed';
    matchedGrant.consumed_at = nowIso;
    matchedGrant.consumed_attempt_no = nextAttempt;
    matchedGrant.consumed_generation = nextGeneration;
    matchedGrant.consumed_by_worker = params.workerId;
    consumedGrantId = matchedGrant.id;
    consumedIncidentId = matchedGrant.incident_id;
    for (const g of memoryExecutionControlStore.retryGrants.values()) {
      if (g.company_id === params.companyId && g.idempotency_key === existing.idempotency_key && g.status === 'active') {
        g.status = 'revoked';
      }
    }
    existing.quota_charged = qRes.charged;
    existing.quota_window_key = qRes.dayWindow;
    existing.quota_cost_vnd = qRes.costVnd;
    existing.reconciled_status = '';
    existing.reconciled_by_id = '';
    existing.reconciled_by_name = '';
    existing.reconciled_at = null;
    existing.reconciled_note = '';
    existing.retry_authorized_by_id = '';
    existing.retry_authorized_by_name = '';
    existing.retry_authorized_at = null;
  } else {
    if (isRetryRequest) {
      return {
        acquired: false,
        outcome: 'RECONCILIATION_REQUIRED',
        record: { ...existing },
        reason_code: 'RETRY_GRANT_INVALID',
        message: 'Trạng thái ledger không khớp điều kiện tiêu thụ quyền retry.',
      };
    }
    const qRes = reserveQuotaInMemory({
      companyId: params.companyId,
      idempotencyId: existing.id,
      idempotencyKey: existing.idempotency_key,
      attemptNo: nextAttempt,
      executionGeneration: nextGeneration,
      channel: params.channel,
      senderAccountId: params.senderAccountId,
      executionMode: currentExecMode,
      quota: params.quota,
      nowMs,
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
    recordAttemptHistoryInMemory(existing, null);
    existing.quota_charged = qRes.charged;
    existing.quota_window_key = qRes.dayWindow;
    existing.quota_cost_vnd = qRes.costVnd;
    // I03: Update current attempt pointer to actual sender/approval/digest while Attempt N stays immutable in attemptHistory!
    existing.sender_account_id = params.senderAccountId;
    existing.approval_id = params.approvalId ?? null;
    existing.approval_digest = String(params.approvalDigest || '');
    existing.retry_context_json = safeRetryCtx;
  }

  existing.status = 'executing';
  existing.execution_token = '';
  existing.execution_token_hash = executionTokenHash;
  existing.execution_generation = nextGeneration;
  existing.worker_id = params.workerId;
  existing.attempt_no = nextAttempt;
  existing.error_code = '';
  existing.error_message = '';
  existing.started_at = nowIso;
  existing.finished_at = null;
  existing.lease_expires_at = leaseExpIso;
  existing.updated_at = nowIso;
  recordAttemptHistoryInMemory(existing, consumedGrantId || null);
  return {
    acquired: true,
    outcome: 'ACQUIRED',
    record: { ...existing },
    executionToken,
    consumedGrantId,
    consumedIncidentId,
  };
}

/**
 * B08.5 (I01, I04): Atomic live pre-send DB guard + active lease check right before calling external adapter.
 * Evaluates `execution_schema_guard` (table/singleton existence, `rollback_kill_switch`, `min_compatible_engine_version`)
 * AND live active lease (`clock_timestamp()`) in a SINGLE PostgreSQL query — zero TOCTOU gap, fail-closed on missing guard!
 */
export async function verifyActiveExecutionLease(args: {
  companyId: string;
  idempotencyKey: string;
  executionToken: string;
  executionGeneration: number;
  workerId?: string;
  executionMode?: ExecutionMode;
  nowMs?: number;
}): Promise<{ ok: boolean; reason_code?: string; message?: string }> {
  const mode = assertStorageAvailable();
  const isTestEnv = Boolean(process.env.VITEST) || process.env.NODE_ENV === 'test';
  const tokenHash = hashExecutionToken(args.executionToken);
  if (mode === 'postgres') {
    const nowParam = isTestEnv && typeof args.nowMs === 'number' ? new Date(args.nowMs).toISOString() : null;
    try {
      const res = await getPool().query<{
        guard_present: number | null;
        rollback_kill_switch: boolean | null;
        min_compatible_engine_version: number | null;
        guard_reason: string | null;
        lease_valid: boolean | null;
        window_valid: boolean | null;
      }>(
        nowParam
          ? `SELECT
               g.singleton_id AS guard_present,
               g.rollback_kill_switch,
               g.min_compatible_engine_version,
               g.reason AS guard_reason,
               (
                 r.id IS NOT NULL
                 AND r.status='executing'
                 AND r.is_cancelled=FALSE
                 AND r.legacy_quarantine_reason=''
                 AND r.execution_generation=$4
                 AND (r.execution_token_hash=$3 OR (r.execution_token_hash='' AND r.execution_token=$5))
                 AND ($6::text = '' OR r.worker_id=$6)
                 AND ($7::text = '' OR r.execution_mode=$7)
                 AND (r.lease_expires_at IS NULL OR r.lease_expires_at > $8::timestamptz)
               ) AS lease_valid,
               (
                 r.id IS NULL
                 OR (
                   (COALESCE(r.quota_window_key, '') = '' OR r.quota_window_key = to_char($8::timestamptz AT TIME ZONE 'Asia/Ho_Chi_Minh', 'YYYY-MM-DD'))
                   AND NOT EXISTS (
                     SELECT 1 FROM public.execution_quota_reservations qr
                      WHERE qr.company_id = r.company_id
                        AND qr.idempotency_key = r.idempotency_key
                        AND qr.attempt_no = r.attempt_no
                        AND qr.status = 'reserved'
                        AND (
                          (qr.scope_type = 'budget' AND qr.window_key <> to_char($8::timestamptz AT TIME ZONE 'Asia/Ho_Chi_Minh', 'YYYY-MM'))
                          OR (qr.scope_type <> 'budget' AND qr.window_key <> to_char($8::timestamptz AT TIME ZONE 'Asia/Ho_Chi_Minh', 'YYYY-MM-DD'))
                        )
                   )
                 )
               ) AS window_valid
             FROM (SELECT 1 AS anchor) a
             LEFT JOIN public.execution_schema_guard g ON g.singleton_id = 1
             LEFT JOIN public.execution_idempotency_records r
               ON r.company_id=$1 AND r.idempotency_key=$2
             LIMIT 1`
          : `SELECT
               g.singleton_id AS guard_present,
               g.rollback_kill_switch,
               g.min_compatible_engine_version,
               g.reason AS guard_reason,
               (
                 r.id IS NOT NULL
                 AND r.status='executing'
                 AND r.is_cancelled=FALSE
                 AND r.legacy_quarantine_reason=''
                 AND r.execution_generation=$4
                 AND (r.execution_token_hash=$3 OR (r.execution_token_hash='' AND r.execution_token=$5))
                 AND ($6::text = '' OR r.worker_id=$6)
                 AND ($7::text = '' OR r.execution_mode=$7)
                 AND (r.lease_expires_at IS NULL OR r.lease_expires_at > clock_timestamp())
               ) AS lease_valid,
               (
                 r.id IS NULL
                 OR (
                   (COALESCE(r.quota_window_key, '') = '' OR r.quota_window_key = to_char(clock_timestamp() AT TIME ZONE 'Asia/Ho_Chi_Minh', 'YYYY-MM-DD'))
                   AND NOT EXISTS (
                     SELECT 1 FROM public.execution_quota_reservations qr
                      WHERE qr.company_id = r.company_id
                        AND qr.idempotency_key = r.idempotency_key
                        AND qr.attempt_no = r.attempt_no
                        AND qr.status = 'reserved'
                        AND (
                          (qr.scope_type = 'budget' AND qr.window_key <> to_char(clock_timestamp() AT TIME ZONE 'Asia/Ho_Chi_Minh', 'YYYY-MM'))
                          OR (qr.scope_type <> 'budget' AND qr.window_key <> to_char(clock_timestamp() AT TIME ZONE 'Asia/Ho_Chi_Minh', 'YYYY-MM-DD'))
                        )
                   )
                 )
               ) AS window_valid
             FROM (SELECT 1 AS anchor) a
             LEFT JOIN public.execution_schema_guard g ON g.singleton_id = 1
             LEFT JOIN public.execution_idempotency_records r
               ON r.company_id=$1 AND r.idempotency_key=$2
             LIMIT 1`,
        nowParam
          ? [args.companyId, args.idempotencyKey, tokenHash, args.executionGeneration, args.executionToken, args.workerId || '', args.executionMode || '', nowParam]
          : [args.companyId, args.idempotencyKey, tokenHash, args.executionGeneration, args.executionToken, args.workerId || '', args.executionMode || ''],
      );
      const row = res.rows[0];
      if (!row || row.guard_present === null || row.guard_present === undefined) {
        return {
          ok: false,
          reason_code: 'EXECUTION_SCHEMA_GUARD_MISSING',
          message: 'Thiếu bản ghi đơn nhất execution_schema_guard (singleton_id=1) — chặn gửi (fail-closed).',
        };
      }
      if (Boolean(row.rollback_kill_switch)) {
        return {
          ok: false,
          reason_code: 'EXECUTION_ROLLBACK_KILL_SWITCH_ACTIVE',
          message: `Chặn thực thi (EXECUTION_ROLLBACK_KILL_SWITCH_ACTIVE): Công tắc dừng rollback DB đang bật${row.guard_reason ? ` (${redactSensitiveString(row.guard_reason)})` : ''}.`,
        };
      }
      const minVer = Number(row.min_compatible_engine_version || 0);
      if (ENGINE_SCHEMA_COMPAT_VERSION < minVer) {
        return {
          ok: false,
          reason_code: 'EXECUTION_SCHEMA_INCOMPATIBLE_ROLLBACK',
          message: `Phiên bản engine (v${ENGINE_SCHEMA_COMPAT_VERSION}) thấp hơn yêu cầu tối thiểu của DB (v${minVer}) — chặn thực thi.`,
        };
      }
      if (!row.lease_valid) {
        return {
          ok: false,
          reason_code: 'EXECUTION_LEASE_INVALID_OR_EXPIRED',
          message: 'Lease thực thi đã hết hạn hoặc bị thu hồi ngay trước khi gọi nhà cung cấp — chặn gửi.',
        };
      }
      if (row.window_valid === false) {
        return {
          ok: false,
          reason_code: 'QUOTA_WINDOW_ROLLED_OVER',
          message: 'Cửa sổ hạn mức ngày/tháng VN đã chuyển ngay trước khi gọi nhà cung cấp — chặn gửi không trừ hạn mức kỳ mới.',
        };
      }
      return { ok: true };
    } catch (err) {
      const code = err && typeof err === 'object' && 'code' in err ? String((err as { code?: unknown }).code || '') : '';
      const msg = err instanceof Error ? err.message : String(err);
      if (code === '42P01' || /relation "public\.execution_schema_guard" does not exist/i.test(msg)) {
        return {
          ok: false,
          reason_code: 'EXECUTION_SCHEMA_GUARD_MISSING',
          message: 'Thiếu bảng public.execution_schema_guard — chặn gửi (fail-closed).',
        };
      }
      return {
        ok: false,
        reason_code: 'EXECUTION_DB_ERROR',
        message: `Không xác minh được lease/guard trên DB (${redactSensitiveString(msg)}) — chặn gửi (fail-closed).`,
      };
    }
  }
  const cur = memoryExecutionControlStore.records.get(
    memoryExecutionControlStore.recordKey(args.companyId, args.idempotencyKey),
  );
  const nowMs = isTestEnv && typeof args.nowMs === 'number' ? args.nowMs : Date.now();
  const expMs = cur?.lease_expires_at ? new Date(cur.lease_expires_at).getTime() : Infinity;
  if (
    !cur ||
    cur.status !== 'executing' ||
    cur.is_cancelled ||
    !doesExecutionTokenMatch(cur, args.executionToken, tokenHash) ||
    cur.execution_generation !== args.executionGeneration ||
    (args.workerId && cur.worker_id !== args.workerId) ||
    (args.executionMode && cur.execution_mode !== args.executionMode) ||
    (Number.isFinite(expMs) && expMs <= nowMs)
  ) {
    return {
      ok: false,
      reason_code: 'EXECUTION_LEASE_INVALID_OR_EXPIRED',
      message: 'Lease thực thi đã hết hạn hoặc không còn hợp lệ ngay trước lúc gửi.',
    };
  }
  const curDayWin = vnDayWindowKey(nowMs);
  const curMonthWin = vnMonthWindowKey(nowMs);
  if (cur.quota_window_key && cur.quota_window_key !== curDayWin) {
    return {
      ok: false,
      reason_code: 'QUOTA_WINDOW_ROLLED_OVER',
      message: 'Cửa sổ hạn mức ngày VN đã chuyển ngay trước lúc gửi — chặn gửi không trừ hạn mức ngày mới.',
    };
  }
  const hasRolledMemRes = memoryExecutionControlStore.reservations.some(
    (r) =>
      r.company_id === args.companyId &&
      r.idempotency_key === cur.idempotency_key &&
      r.attempt_no === cur.attempt_no &&
      r.status === 'reserved' &&
      ((r.scope_type === 'budget' && r.window_key !== curMonthWin) ||
        (r.scope_type !== 'budget' && r.window_key !== curDayWin)),
  );
  if (hasRolledMemRes) {
    return {
      ok: false,
      reason_code: 'QUOTA_WINDOW_ROLLED_OVER',
      message: 'Cửa sổ hạn mức ngày/tháng VN của reservation đã chuyển ngay trước lúc gửi — chặn gửi.',
    };
  }
  return { ok: true };
}

/**
 * B08.2 (F01, F06): Transactional completion helper callable inside an existing PG transaction.
 * Strictly enforces:
 * - active `executing` state, `is_cancelled = FALSE`, token hash, generation, optional workerId, AND
 * - DB clock `lease_expires_at > NOW()`!
 * If lease already expired (even BEFORE sweep ran!), rejects (`applied: false, staleWorkerRejected: true`)
 * AND atomically transitions the row to `unknown_result` + opens an incident inside the SAME transaction!
 */
export async function completeExecutionSlotInPgTx(
  client: PoolClient,
  params: CompleteSlotParams,
): Promise<CompleteSlotResult> {
  const safeErrMsg = redactSensitiveString(params.errorMessage || '').slice(0, 1000);
  const safeResultUrl = redactSensitiveString(params.resultUrl || '').slice(0, 600);
  const safePayload = redactRecord(params.resultPayload);
  const safeEvidence = redactRecord(params.evidence);
  const tokenHash = params.executionTokenHash || (params.executionToken ? hashExecutionToken(params.executionToken) : '');

  await stampPgEngineCompatVersion(client);

  // H04: Acquire `FOR UPDATE` row lock FIRST, THEN sample fresh DB `clock_timestamp()` AFTER lock wait!
  const sel = await client.query<Record<string, unknown>>(
    `SELECT * FROM public.execution_idempotency_records
      WHERE company_id=$1 AND idempotency_key=$2
      FOR UPDATE`,
    [params.companyId, params.idempotencyKey],
  );
  if (sel.rows.length === 0) {
    return { applied: false, staleWorkerRejected: true };
  }
  const cur = normalizeDbRow(sel.rows[0]);
  if (
    cur.status !== 'executing' ||
    cur.is_cancelled ||
    cur.reconciled_status === 'cancelled' ||
    !doesExecutionTokenMatch(cur, params.executionToken, tokenHash) ||
    (typeof params.executionGeneration === 'number' && cur.execution_generation !== params.executionGeneration) ||
    (params.workerId && cur.worker_id !== params.workerId) ||
    (params.executionMode && cur.execution_mode !== params.executionMode)
  ) {
    return { applied: false, staleWorkerRejected: true, record: cur };
  }

  // H04: Sample fresh DB clock strictly AFTER `FOR UPDATE` lock is held!
  const useTestNow = hasTestNowOverride(params.nowMs);
  const { nowMs, nowIso } = await resolvePgNowMs(client, params.nowMs);
  const expMs = cur.lease_expires_at ? new Date(cur.lease_expires_at).getTime() : Infinity;
  if (Number.isFinite(expMs) && expMs <= nowMs) {
    const expiredMsg = `Worker "${cur.worker_id}" báo hoàn tất sau khi lease đã quá hạn (${cur.lease_expires_at}) — từ chối xác nhận thành công, chuyển unknown_result chờ đối soát.`;
    const expUpd = await client.query<Record<string, unknown>>(
      `UPDATE public.execution_idempotency_records
          SET status='unknown_result',
              schema_compat_version=GREATEST(schema_compat_version, $4),
              error_code='WORKER_LEASE_EXPIRED_UNCERTAIN',
              error_message=$2,
              finished_at=$3,
              updated_at=clock_timestamp()
        WHERE id=$1 AND status='executing'
        RETURNING *`,
      [cur.id, expiredMsg, nowIso, ENGINE_SCHEMA_COMPAT_VERSION],
    );
    const updatedExp = expUpd.rows[0] ? normalizeDbRow(expUpd.rows[0]) : cur;
    const incId = await openIncidentInPgTx(client, {
      rec: updatedExp,
      reasonCode: 'WORKER_LEASE_EXPIRED_UNCERTAIN',
      summary: expiredMsg,
      severity: 'high',
      evidence: Object.keys(safeEvidence).length > 0 ? safeEvidence : safePayload,
    });
    return { applied: false, staleWorkerRejected: true, record: updatedExp, incidentId: incId };
  }

  // I04: Lock active reservations READ-ONLY BEFORE the conditional lease-expiry CAS!
  // NEVER refund/mutate reservations before the `failed_no_side_effect` CAS succeeds — if waiting on
  // reservation locks crosses `lease_expires_at`, CAS returns 0 rows -> transitions to `unknown_result`
  // + opens incident AND RETAINS quota (ZERO premature refund)!
  const shouldAttemptRefund = params.status === 'failed_no_side_effect' && cur.quota_charged;
  const lockedReservations = shouldAttemptRefund
    ? await lockExecutionAttemptReservationsInPgTx(client, cur.company_id, cur.idempotency_key, cur.attempt_no)
    : [];
  const nextQuotaCharged = shouldAttemptRefund ? false : cur.quota_charged;

  // H04 + I04: Use live `clock_timestamp()` directly inside SQL conditional UPDATE when not using isolated test nowMs!
  const upd = await client.query<Record<string, unknown>>(
    useTestNow
      ? `UPDATE public.execution_idempotency_records
            SET status=$2,
                schema_compat_version=GREATEST(schema_compat_version, $14),
                quota_charged=$3,
                external_id=COALESCE(NULLIF($4, ''), external_id),
                result_url=COALESCE(NULLIF($5, ''), result_url),
                result_payload=$6::jsonb,
                evidence_json=$7::jsonb,
                error_code=$8,
                error_message=$9,
                finished_at=$10,
                updated_at=clock_timestamp()
          WHERE id=$1
            AND status='executing'
            AND is_cancelled=FALSE
            AND legacy_quarantine_reason=''
            AND execution_generation=$12
            AND (execution_token_hash=$11 OR (execution_token_hash='' AND execution_token=$13))
            AND (lease_expires_at IS NULL OR lease_expires_at > $10::timestamptz)
          RETURNING *`
      : `UPDATE public.execution_idempotency_records
            SET status=$2,
                schema_compat_version=GREATEST(schema_compat_version, $13),
                quota_charged=$3,
                external_id=COALESCE(NULLIF($4, ''), external_id),
                result_url=COALESCE(NULLIF($5, ''), result_url),
                result_payload=$6::jsonb,
                evidence_json=$7::jsonb,
                error_code=$8,
                error_message=$9,
                finished_at=clock_timestamp(),
                updated_at=clock_timestamp()
          WHERE id=$1
            AND status='executing'
            AND is_cancelled=FALSE
            AND legacy_quarantine_reason=''
            AND execution_generation=$11
            AND (execution_token_hash=$10 OR (execution_token_hash='' AND execution_token=$12))
            AND (lease_expires_at IS NULL OR lease_expires_at > clock_timestamp())
          RETURNING *`,
    useTestNow
      ? [
          cur.id,
          params.status,
          nextQuotaCharged,
          String(params.externalId || ''),
          safeResultUrl,
          JSON.stringify(safePayload),
          JSON.stringify(safeEvidence),
          String(params.errorCode || ''),
          safeErrMsg,
          nowIso,
          tokenHash,
          cur.execution_generation,
          params.executionToken,
          ENGINE_SCHEMA_COMPAT_VERSION,
        ]
      : [
          cur.id,
          params.status,
          nextQuotaCharged,
          String(params.externalId || ''),
          safeResultUrl,
          JSON.stringify(safePayload),
          JSON.stringify(safeEvidence),
          String(params.errorCode || ''),
          safeErrMsg,
          tokenHash,
          cur.execution_generation,
          params.executionToken,
          ENGINE_SCHEMA_COMPAT_VERSION,
        ],
  );
  if (upd.rows.length === 0) {
    // Re-check if lease expired right at the SQL clock_timestamp() boundary (including during reservation lock wait!)
    // -> transition to unknown_result + open incident + RETAIN quota (ZERO refund)!
    const expUpd2 = await client.query<Record<string, unknown>>(
      `UPDATE public.execution_idempotency_records
          SET status='unknown_result',
              schema_compat_version=GREATEST(schema_compat_version, $3),
              error_code='WORKER_LEASE_EXPIRED_UNCERTAIN',
              error_message=$2,
              finished_at=clock_timestamp(),
              updated_at=clock_timestamp()
        WHERE id=$1 AND status='executing' AND lease_expires_at IS NOT NULL AND lease_expires_at <= clock_timestamp()
        RETURNING *`,
      [
        cur.id,
        `Worker "${cur.worker_id}" quá hạn lease tại thời điểm chốt kết quả — chuyển unknown_result chờ đối soát (giữ nguyên hạn mức).`,
        ENGINE_SCHEMA_COMPAT_VERSION,
      ],
    );
    if (expUpd2.rows[0]) {
      const updatedExp = normalizeDbRow(expUpd2.rows[0]);
      await updateAttemptHistoryOutcomeInPgTx(client, updatedExp);
      const incId = await openIncidentInPgTx(client, {
        rec: updatedExp,
        reasonCode: 'WORKER_LEASE_EXPIRED_UNCERTAIN',
        summary: updatedExp.error_message,
        severity: 'high',
        evidence: Object.keys(safeEvidence).length > 0 ? safeEvidence : safePayload,
      });
      return { applied: false, staleWorkerRejected: true, record: updatedExp, incidentId: incId };
    }
    return { applied: false, staleWorkerRejected: true };
  }
  const updated = normalizeDbRow(upd.rows[0]);
  // I04: ONLY AFTER conditional `failed_no_side_effect` CAS succeeded -> apply atomic refund!
  if (shouldAttemptRefund && lockedReservations.length > 0) {
    await applyLockedReservationRefundsInPgTx(
      client,
      cur.company_id,
      lockedReservations,
      params.errorCode || 'failed_no_side_effect',
    );
  }
  await updateAttemptHistoryOutcomeInPgTx(client, updated);
  let incidentId: string | undefined;
  if (params.status === 'unknown_result' || params.status === 'pending_reconciliation') {
    incidentId = await openIncidentInPgTx(client, {
      rec: updated,
      reasonCode: params.errorCode || 'UNCERTAIN_EXECUTION_RESULT',
      summary:
        safeErrMsg ||
        `Kết quả thực thi ${updated.channel}/${updated.action} (lượt #${updated.attempt_no}) chưa xác định — cần Giám đốc đối soát có bằng chứng trước khi thử lại.`,
      severity: params.incidentSeverity || 'high',
      evidence: Object.keys(safeEvidence).length > 0 ? safeEvidence : safePayload,
    });
  } else if (params.status === 'succeeded') {
    // H05: ATOMICALLY resolve the original `retry_approved` incident in the SAME TX as ledger completion!
    // Preserves canonical lock order (1. ledger ALREADY locked -> 2. incident -> 3. grant lookup)!
    const targetIncRes = params.consumedIncidentId
      ? await client.query<{ id: string }>(
          `SELECT id FROM public.execution_incidents
            WHERE company_id=$1 AND id=$2 AND incident_status='retry_approved'
            FOR UPDATE`,
          [updated.company_id, params.consumedIncidentId],
        )
      : await client.query<{ id: string }>(
          `SELECT i.id FROM public.execution_incidents i
            WHERE i.company_id=$1
              AND i.incident_status='retry_approved'
              AND EXISTS (
                SELECT 1 FROM public.execution_retry_grants g
                 WHERE g.company_id=i.company_id
                   AND g.incident_id=i.id
                   AND g.idempotency_id=$2
                   AND g.status='consumed'
                   AND g.consumed_attempt_no=$3
                   AND (g.consumed_generation IS NULL OR g.consumed_generation=$4)
              )
            FOR UPDATE`,
          [updated.company_id, updated.id, updated.attempt_no, updated.execution_generation],
        );

    for (const row of targetIncRes.rows) {
      const resUpd = await client.query<{ id: string }>(
        `UPDATE public.execution_incidents
            SET incident_status='resolved', execution_state='succeeded', updated_at=clock_timestamp()
          WHERE company_id=$1 AND id=$2 AND incident_status='retry_approved'
          RETURNING id`,
        [updated.company_id, row.id],
      );
      if (resUpd.rowCount) {
        await client.query(
          `INSERT INTO public.execution_incident_audit_logs
            (company_id, incident_id, actor_id, actor_name, actor_role, action, previous_status, next_status, note, metadata)
           VALUES ($1,$2,$3,$4,'system','retry_executed','retry_approved','resolved',$5,$6::jsonb)`,
          [
            updated.company_id,
            row.id,
            params.workerId || updated.worker_id || 'system',
            params.workerId || updated.worker_id || 'Execution Control Engine',
            `Thực thi lại thành công ở lượt #${updated.attempt_no} (đồng bộ nguyên tử trong cùng transaction ledger).`,
            JSON.stringify(
              redactRecord({
                retry_grant_id: params.consumedGrantId || '',
                attempt_no: updated.attempt_no,
                execution_generation: updated.execution_generation,
                external_id: updated.external_id,
                result_url: updated.result_url,
                execution_mode: updated.execution_mode,
              }),
            ),
          ],
        );
      }
    }
  }
  return { applied: true, record: updated, incidentId };
}

export async function completeExecutionSlot(params: CompleteSlotParams): Promise<CompleteSlotResult> {
  const mode = assertStorageAvailable();

  if (mode === 'postgres') {
    let client: PoolClient;
    try {
      client = await getPool().connect();
    } catch (err) {
      throw new AppError(
        `Lỗi PostgreSQL khi chốt trạng thái thực thi (${redactSensitiveString(err instanceof Error ? err.message : String(err))}).`,
        503,
        'EXECUTION_DB_ERROR',
      );
    }

    try {
      await client.query('BEGIN');
      const res = await completeExecutionSlotInPgTx(client, params);
      // Commit both applied completions AND atomic lease-expired -> unknown_result transitions!
      if (res.applied || res.incidentId) {
        await client.query('COMMIT');
      } else {
        await client.query('ROLLBACK');
      }
      return res;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw new AppError(
        `Lỗi PostgreSQL khi lưu kết quả thực thi (${redactSensitiveString(err instanceof Error ? err.message : String(err))}).`,
        503,
        'EXECUTION_DB_ERROR',
      );
    } finally {
      client.release();
    }
  }

  // Isolated test memory path
  const isTestEnv = Boolean(process.env.VITEST) || process.env.NODE_ENV === 'test';
  const safeErrMsg = redactSensitiveString(params.errorMessage || '').slice(0, 1000);
  const safeResultUrl = redactSensitiveString(params.resultUrl || '').slice(0, 600);
  const safePayload = redactRecord(params.resultPayload);
  const safeEvidence = redactRecord(params.evidence);
  const nowMs = isTestEnv && typeof params.nowMs === 'number' ? params.nowMs : Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const k = memoryExecutionControlStore.recordKey(params.companyId, params.idempotencyKey);
  const cur = memoryExecutionControlStore.records.get(k);
  const tokenHash = params.executionTokenHash || (params.executionToken ? hashExecutionToken(params.executionToken) : '');
  if (
    !cur ||
    cur.status !== 'executing' ||
    cur.is_cancelled ||
    cur.reconciled_status === 'cancelled' ||
    !doesExecutionTokenMatch(cur, params.executionToken, tokenHash) ||
    (typeof params.executionGeneration === 'number' && cur.execution_generation !== params.executionGeneration) ||
    (params.workerId && cur.worker_id !== params.workerId) ||
    (params.executionMode && cur.execution_mode !== params.executionMode)
  ) {
    return { applied: false, staleWorkerRejected: true, record: cur ? { ...cur } : undefined };
  }

  // F01: Reject completion if lease already expired (before sweep!) and atomically transition to unknown_result + incident!
  const expMs = cur.lease_expires_at ? new Date(cur.lease_expires_at).getTime() : Infinity;
  if (Number.isFinite(expMs) && expMs <= nowMs) {
    const expiredMsg = `Worker "${cur.worker_id}" báo hoàn tất sau khi lease quá hạn — chuyển unknown_result chờ đối soát.`;
    cur.status = 'unknown_result';
    cur.error_code = 'WORKER_LEASE_EXPIRED_UNCERTAIN';
    cur.error_message = expiredMsg;
    cur.finished_at = nowIso;
    cur.updated_at = nowIso;
    const incId = openIncidentInMemory({
      rec: cur,
      reasonCode: 'WORKER_LEASE_EXPIRED_UNCERTAIN',
      summary: expiredMsg,
      evidence: Object.keys(safeEvidence).length > 0 ? safeEvidence : safePayload,
    });
    return { applied: false, staleWorkerRejected: true, record: { ...cur }, incidentId: incId };
  }

  if (params.status === 'failed_no_side_effect' && cur.quota_charged) {
    refundExecutionAttemptReservationsInMemory(
      cur.company_id,
      cur.idempotency_key,
      cur.attempt_no,
      params.errorCode || 'failed_no_side_effect',
    );
    cur.quota_charged = false;
  }
  cur.status = params.status;
  if (params.externalId) cur.external_id = params.externalId;
  if (safeResultUrl) cur.result_url = safeResultUrl;
  cur.result_payload = safePayload;
  cur.evidence_json = safeEvidence;
  cur.error_code = params.errorCode || '';
  cur.error_message = safeErrMsg;
  cur.finished_at = nowIso;
  cur.updated_at = nowIso;
  updateAttemptHistoryOutcomeInMemory(cur);

  let incidentId: string | undefined;
  if (params.status === 'unknown_result' || params.status === 'pending_reconciliation') {
    incidentId = openIncidentInMemory({
      rec: cur,
      reasonCode: params.errorCode || 'UNCERTAIN_EXECUTION_RESULT',
      summary:
        safeErrMsg ||
        `Kết quả thực thi ${cur.channel}/${cur.action} (lượt #${cur.attempt_no}) chưa xác định — cần Giám đốc đối soát.`,
      severity: params.incidentSeverity || 'high',
      evidence: Object.keys(safeEvidence).length > 0 ? safeEvidence : safePayload,
    });
  } else if (params.status === 'succeeded') {
    // H05: Atomic memory resolution matching PG TX behavior!
    const resolveInc = (inc: MemoryIncidentEntry) => {
      if (inc.company_id === cur.company_id && inc.incident_status === 'retry_approved') {
        inc.incident_status = 'resolved';
        inc.execution_state = 'succeeded';
        inc.updated_at = nowIso;
      }
    };
    if (params.consumedIncidentId) {
      const memInc = memoryExecutionControlStore.incidents.get(params.consumedIncidentId);
      if (memInc) resolveInc(memInc);
    } else {
      for (const g of memoryExecutionControlStore.retryGrants.values()) {
        if (
          g.company_id === cur.company_id &&
          g.idempotency_id === cur.id &&
          g.status === 'consumed' &&
          g.consumed_attempt_no === cur.attempt_no
        ) {
          const memInc = memoryExecutionControlStore.incidents.get(g.incident_id);
          if (memInc) resolveInc(memInc);
        }
      }
    }
  }
  return { applied: true, record: { ...cur }, incidentId };
}

/**
 * B08.1 Hardening (Section 4): Multi-tenant periodic recovery of expired `executing` slots
 * (including slots orphaned by crash + restart BEFORE lease expiry!) + durable incident outbox flush.
 * When `companyId` is omitted/undefined, sweeps ALL companies using PostgreSQL `NOW()`.
 */
export async function recoverStaleExecutingSlots(
  companyId?: string,
  nowMs?: number,
): Promise<{ recoveredCount: number; incidentIds: string[]; outboxProcessed: number }> {
  const mode = assertStorageAvailable();
  const incidentIds: string[] = [];
  let outboxProcessed = 0;

  if (mode === 'postgres') {
    const client = await getPool().connect();
    try {
      await client.query('BEGIN');
      await stampPgEngineCompatVersion(client);
      const { nowIso } = await resolvePgNowMs(client, nowMs);
      const staleRes = companyId
        ? await client.query<Record<string, unknown>>(
            `UPDATE public.execution_idempotency_records
                SET status='unknown_result',
                    schema_compat_version=GREATEST(schema_compat_version, $3),
                    error_code='SERVER_RESTART_OR_LEASE_EXPIRED',
                    error_message='Phiên thực thi đang chạy bị gián đoạn hoặc quá hạn lease — chuyển unknown_result chờ đối soát, không tự gửi lại.',
                    finished_at=$2,
                    updated_at=clock_timestamp()
              WHERE company_id=$1 AND status='executing' AND lease_expires_at <= $2
              RETURNING *`,
            [companyId, nowIso, ENGINE_SCHEMA_COMPAT_VERSION],
          )
        : await client.query<Record<string, unknown>>(
            `UPDATE public.execution_idempotency_records
                SET status='unknown_result',
                    schema_compat_version=GREATEST(schema_compat_version, $2),
                    error_code='SERVER_RESTART_OR_LEASE_EXPIRED',
                    error_message='Phiên thực thi đang chạy bị gián đoạn hoặc quá hạn lease — chuyển unknown_result chờ đối soát, không tự gửi lại.',
                    finished_at=$1,
                    updated_at=clock_timestamp()
              WHERE status='executing' AND lease_expires_at <= $1
              RETURNING *`,
            [nowIso, ENGINE_SCHEMA_COMPAT_VERSION],
          );

      for (const row of staleRes.rows) {
        const rec = normalizeDbRow(row);
        await updateAttemptHistoryOutcomeInPgTx(client, rec);
        if (rec.channel === 'browser' && rec.entity_type === 'social_browser_job' && isUuidString(rec.entity_id)) {
          await client
            .query(
              `UPDATE public.social_browser_jobs
                  SET status='pending_review',
                      lease_state='EXPIRED',
                      error_msg='Lease thực thi trình duyệt quá hạn trong quá trình recovery định kỳ — chuyển chờ đối soát.',
                      finished_at=$2,
                      updated_at=NOW()
                WHERE id=$1 AND company_id=$3 AND status='running'`,
              [rec.entity_id, nowIso, rec.company_id],
            )
            .catch(() => undefined);
        }
        const incId = await openIncidentInPgTx(client, {
          rec,
          reasonCode: 'SERVER_RESTART_OR_LEASE_EXPIRED',
          summary: rec.error_message,
          severity: 'high',
        });
        incidentIds.push(incId);
      }

      // Expire stale active retry grants whose expires_at passed
      await client
        .query(
          `UPDATE public.execution_retry_grants SET status='expired' WHERE status='active' AND expires_at <= $1`,
          [nowIso],
        )
        .catch(() => undefined);

      // H05: Idempotent recovery sweep for any `retry_approved` incident whose consumed grant's ledger
      // ALREADY succeeded (closes any crash gap between ledger completion & incident closure!)
      const healRes = await client
        .query<{ id: string; company_id: string; attempt_no: number; grant_id: string }>(
          companyId
            ? `SELECT i.id, i.company_id, r.attempt_no, g.id AS grant_id
                 FROM public.execution_incidents i
                 JOIN public.execution_retry_grants g
                   ON g.company_id = i.company_id AND g.incident_id = i.id AND g.status = 'consumed'
                 JOIN public.execution_idempotency_records r
                   ON r.id = g.idempotency_id AND r.company_id = i.company_id
                WHERE i.company_id = $1
                  AND i.incident_status = 'retry_approved'
                  AND r.status = 'succeeded'
                  AND r.attempt_no >= COALESCE(g.consumed_attempt_no, i.attempt_no + 1)
                FOR UPDATE OF i SKIP LOCKED`
            : `SELECT i.id, i.company_id, r.attempt_no, g.id AS grant_id
                 FROM public.execution_incidents i
                 JOIN public.execution_retry_grants g
                   ON g.company_id = i.company_id AND g.incident_id = i.id AND g.status = 'consumed'
                 JOIN public.execution_idempotency_records r
                   ON r.id = g.idempotency_id AND r.company_id = i.company_id
                WHERE i.incident_status = 'retry_approved'
                  AND r.status = 'succeeded'
                  AND r.attempt_no >= COALESCE(g.consumed_attempt_no, i.attempt_no + 1)
                FOR UPDATE OF i SKIP LOCKED`,
          companyId ? [companyId] : [],
        )
        .catch(() => ({ rows: [] as Array<{ id: string; company_id: string; attempt_no: number; grant_id: string }> }));

      for (const h of healRes.rows) {
        const updHeal = await client.query<{ id: string }>(
          `UPDATE public.execution_incidents
              SET incident_status='resolved', execution_state='succeeded', updated_at=clock_timestamp()
            WHERE company_id=$1 AND id=$2 AND incident_status='retry_approved'
            RETURNING id`,
          [h.company_id, h.id],
        );
        if (updHeal.rowCount) {
          await client.query(
            `INSERT INTO public.execution_incident_audit_logs
              (company_id, incident_id, actor_id, actor_name, actor_role, action, previous_status, next_status, note, metadata)
             VALUES ($1,$2,'system','Execution Recovery Sweeper','system','retry_recovered_resolved','retry_approved','resolved',$3,$4::jsonb)`,
            [
              h.company_id,
              h.id,
              `Khôi phục đồng bộ: lượt thực thi lại #${h.attempt_no} đã hoàn tất thành công trên ledger.`,
              JSON.stringify({ retry_grant_id: h.grant_id, attempt_no: h.attempt_no }),
            ],
          );
        }
      }

      // Process any pending durable incident outbox items inside a SAVEPOINT so a missing table/grant
      // can NEVER silently abort the surrounding PG transaction (`25P02`) on COMMIT!
      await client.query('SAVEPOINT sp_recovery_outbox');
      let outboxRows: { rows: Array<{ id: string; company_id: string; payload_json: Record<string, unknown> }> } = { rows: [] };
      try {
        outboxRows = await client.query<{ id: string; company_id: string; payload_json: Record<string, unknown> }>(
          `SELECT id, company_id, payload_json FROM public.execution_incident_outbox
            WHERE status='pending' ORDER BY created_at ASC LIMIT 25 FOR UPDATE SKIP LOCKED`,
        );
        await client.query('RELEASE SAVEPOINT sp_recovery_outbox');
      } catch {
        await client.query('ROLLBACK TO SAVEPOINT sp_recovery_outbox').catch(() => undefined);
        outboxRows = { rows: [] };
      }
      for (const item of outboxRows.rows) {
        const p = item.payload_json || {};
        const ins = await client.query<{ id: string }>(
          `INSERT INTO public.execution_incidents
            (company_id, idempotency_key, channel, action, approval_id, entity_type, entity_id,
             sender_account_id, target_id, attempt_no, execution_state, incident_status, severity,
             reason_code, summary, evidence_json)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'open',$12,$13,$14,$15::jsonb)
           RETURNING id`,
          [
            item.company_id,
            String(p.idempotencyKey || ''),
            String(p.channel || 'browser'),
            String(p.action || 'facebook.browser_post'),
            isUuidString(typeof p.approvalId === 'string' ? p.approvalId : null) ? String(p.approvalId) : null,
            String(p.entityType || ''),
            String(p.entityId || ''),
            String(p.senderAccountId || ''),
            String(p.targetId || ''),
            Number(p.attemptNo || 1),
            String(p.executionState || 'pending_reconciliation'),
            String(p.severity || 'high'),
            String(p.reasonCode || 'OUTBOX_RECOVERED_INCIDENT'),
            redactSensitiveString(String(p.summary || 'Sự cố thực thi cần đối soát.')).slice(0, 1000),
            JSON.stringify(redactRecord((p.evidence as Record<string, unknown>) || {})),
          ],
        );
        if (ins.rows[0]) {
          incidentIds.push(ins.rows[0].id);
          await client.query(
            `UPDATE public.execution_incident_outbox SET status='processed', processed_at=NOW() WHERE id=$1`,
            [item.id],
          );
          outboxProcessed += 1;
        }
      }

      await client.query('COMMIT');
      return { recoveredCount: staleRes.rows.length, incidentIds, outboxProcessed };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  const effectiveNow = nowMs ?? Date.now();
  const nowIso = new Date(effectiveNow).toISOString();
  let count = 0;
  for (const rec of memoryExecutionControlStore.records.values()) {
    if (companyId && rec.company_id !== companyId) continue;
    if (rec.status !== 'executing') continue;
    const expMs = rec.lease_expires_at ? new Date(rec.lease_expires_at).getTime() : Infinity;
    if (expMs <= effectiveNow) {
      rec.status = 'unknown_result';
      rec.error_code = 'SERVER_RESTART_OR_LEASE_EXPIRED';
      rec.error_message =
        'Phiên thực thi đang chạy bị gián đoạn hoặc quá hạn lease — chuyển unknown_result chờ đối soát.';
      rec.finished_at = nowIso;
      rec.updated_at = nowIso;
      updateAttemptHistoryOutcomeInMemory(rec);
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
  return { recoveredCount: count, incidentIds, outboxProcessed: 0 };
}

let recoveryTimer: ReturnType<typeof setInterval> | null = null;

/**
 * Starts the periodic recovery sweeper (default 30s) so slots orphaned before expiry
 * are always recovered after `lease_expires_at` passes even across Backend restarts.
 */
export function startExecutionRecoverySweeper(intervalMs = 30_000): () => void {
  if (recoveryTimer) clearInterval(recoveryTimer);
  const runTick = async () => {
    try {
      await recoverStaleExecutingSlots(undefined);
    } catch (err) {
      logWarn('Periodic execution recovery sweep lỗi', {
        err: redactSensitiveString(err instanceof Error ? err.message : String(err)),
      });
    }
  };
  recoveryTimer = setInterval(() => void runTick(), Math.max(5_000, intervalMs));
  return () => {
    if (recoveryTimer) {
      clearInterval(recoveryTimer);
      recoveryTimer = null;
    }
  };
}

export async function getExecutionIdempotencyRecord(
  companyId: string,
  idempotencyKey: string,
): Promise<ExecutionIdempotencyRecord | null> {
  const mode = assertStorageAvailable();
  if (mode === 'postgres') {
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
  scopeType: QuotaScopeType;
  scopeKey: string;
  windowKey?: string;
  executionMode?: ExecutionMode;
}): Promise<{ used_count: number; used_budget_vnd: number; last_executed_at: string | null }> {
  const effectiveWindowKey =
    args.windowKey ||
    (args.scopeType === 'cooldown'
      ? 'global'
      : args.scopeType === 'budget'
        ? vnMonthWindowKey(Date.now())
        : vnDayWindowKey(Date.now()));
  const effectiveExecMode = resolveCurrentExecutionMode(args.executionMode);
  const effectiveScopeKey =
    effectiveExecMode === 'simulated' && !args.scopeKey.startsWith('sim::')
      ? `sim::${args.scopeKey}`
      : args.scopeKey;
  const mode = assertStorageAvailable();
  if (mode === 'postgres') {
    const res = await getPool().query<{
      used_count: number;
      used_budget_vnd: string | number;
      last_executed_at: string | Date | null;
    }>(
      `SELECT used_count, used_budget_vnd, last_executed_at
         FROM public.execution_quota_counters
        WHERE company_id=$1 AND scope_type=$2 AND scope_key=$3 AND window_key=$4
        LIMIT 1`,
      [args.companyId, args.scopeType, effectiveScopeKey, effectiveWindowKey],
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
    memoryExecutionControlStore.quotaKey(args.companyId, args.scopeType, effectiveScopeKey, effectiveWindowKey),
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
  retryGrantId?: string;
  retryGrantToken?: string;
  allowAuthorizedRetry?: boolean;
  expectedIdempotencyId?: string;
  expectedIdempotencyKey?: string;
  expectedSourceAttemptNo?: number;
  executionModeOverride?: ExecutionMode;
  retryContext?: Record<string, unknown>;
  /** Test-only emergency override (strictly ignored outside NODE_ENV==='test' / VITEST!) */
  emergencyStopStateOverride?: EmergencyStopState;
  /** Live post-acquire check right before calling external adapter (pause, approval, live entity snapshot, live non-zero quota) */
  reverifyBeforeSend?: (
    slotRecord?: ExecutionIdempotencyRecord,
    slotAuth?: ExecutionSlotLeaseBinding,
  ) => Promise<{ ok: true } | { ok: false; code: string; message: string; statusCode?: number }>;
  fromCachedResult: (cached: Record<string, unknown>, record: ExecutionIdempotencyRecord) => T;
  toSuccessMeta: (res: T) => {
    externalId?: string;
    resultUrl?: string;
    payload: Record<string, unknown>;
    evidence?: Record<string, unknown>;
  };
  execute: (slot: {
    executionToken: string;
    record: ExecutionIdempotencyRecord;
    /** Marks that the request has crossed an external outbound boundary; any subsequent error becomes `unknown_result` (0 false refund). */
    markOutboundCrossed: () => void;
    /**
     * Multi-stage adapters call this right before intermediate/final publish/send boundaries.
     * Re-verifies LIVE Emergency Stop, LIVE DB `rollback_kill_switch`, LIVE DB lease, AND LIVE `reverifyBeforeSend`!
     * Pass `{ priorOutboundStepSent: true }` whenever an earlier outbound API call ALREADY left
     * this process so a fence trip holds `unknown_result` (NEVER marks `failed_no_side_effect` or refunds quota!).
     */
    verifyDispatchFence: (fenceOpts?: { priorOutboundStepSent?: boolean }) => Promise<void>;
  }) => Promise<T>;
}

/**
 * B08.2 Hardening (F01, F02): Unified execution control runner shared by ALL 6 outbound channels.
 * 1) Validates quota config & reads LIVE Emergency Stop before acquiring slot (0 quota charged when stopped).
 * 2) Atomically acquires PostgreSQL idempotency slot + exact scoped quota/cooldown/budget reservations
 *    (and consumes single-use retry grant when retrying).
 * 3) Runs async `reverifyBeforeSend` (live pause, live account, live approval, live entity snapshot).
 * 4) FINAL DISPATCH GUARD immediately AFTER ALL awaits & RIGHT BEFORE calling adapter:
 *    - Fresh LIVE `readEmergencyStopState()` (ignores captured override outside test mode!)
 *    - Fresh LIVE `verifyActiveExecutionLease()` against PostgreSQL DB clock!
 *    Catches Emergency Stop toggles OR recovery sweeps occurring DURING `reverifyBeforeSend` -> 0 adapter calls!
 * 5) Calls adapter, then strictly checks `completeExecutionSlot.applied` — NEVER returns success if
 *    lease expired before sweep, stale Worker rejected, or DB completion failed!
 */
export async function runControlledExternalExecution<T>(
  opts: ControlledExecutionOptions<T>,
): Promise<T> {
  validateQuotaRules(opts.quota);

  const isTestEnv = Boolean(process.env.VITEST) || process.env.NODE_ENV === 'test';
  const readLiveEmergency = async (): Promise<EmergencyStopState> => {
    if (isTestEnv && opts.emergencyStopStateOverride !== undefined) {
      return opts.emergencyStopStateOverride;
    }
    return (await readEmergencyStopState()).state;
  };

  // 1. Pre-acquire LIVE Emergency Stop check
  const emergencyBefore = await readLiveEmergency();
  if (emergencyBefore === 'active') {
    throw createVerifiedPreSendError(
      `Chặn thực thi ${opts.channel}/${opts.action} (EMERGENCY_STOP_ACTIVE): Hệ thống đang bật Dừng khẩn cấp.`,
      'EMERGENCY_STOP_ACTIVE',
      409,
    );
  }
  if (emergencyBefore === 'unverified') {
    throw createVerifiedPreSendError(
      `Chặn thực thi ${opts.channel}/${opts.action} (EMERGENCY_STATE_UNVERIFIED): Không xác minh được trạng thái Dừng khẩn cấp.`,
      'EMERGENCY_STATE_UNVERIFIED',
      503,
    );
  }

  const effectiveWorkerId = opts.workerId || 'backend-worker';

  // 2. Atomic Idempotency + Exact Scoped Quota/Cooldown/Budget + Single-Use Retry Grant consumption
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
    workerId: effectiveWorkerId,
    leaseTtlMs: opts.leaseTtlMs,
    quota: opts.quota,
    retryGrantId: opts.retryGrantId,
    retryGrantToken: opts.retryGrantToken,
    allowAuthorizedRetry: opts.allowAuthorizedRetry,
    expectedIdempotencyId: opts.expectedIdempotencyId,
    expectedIdempotencyKey: opts.expectedIdempotencyKey,
    expectedSourceAttemptNo: opts.expectedSourceAttemptNo,
    executionModeOverride: opts.executionModeOverride,
    retryContext: opts.retryContext,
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

  const abortPreSend = async (code: string, message: string, statusCode = 409): Promise<never> => {
    await completeExecutionSlot({
      companyId: opts.companyId,
      idempotencyKey: slot.record.idempotency_key,
      executionToken: slot.executionToken,
      executionGeneration: slot.record.execution_generation,
      workerId: effectiveWorkerId,
      status: 'failed_no_side_effect',
      errorCode: code,
      errorMessage: message,
      evidence: { aborted_pre_send: true, code },
      nowMs: opts.quota?.nowMs,
    }).catch(() => undefined);
    throw createVerifiedPreSendError(message, code, statusCode);
  };

  const effectiveExecMode: ExecutionMode =
    slot.record.execution_mode === 'simulated' ? 'simulated' : 'real';
  const slotLeaseBinding: ExecutionSlotLeaseBinding = {
    idempotencyId: slot.record.id,
    idempotencyKey: slot.record.idempotency_key,
    attemptNo: slot.record.attempt_no,
    executionGeneration: slot.record.execution_generation,
    executionToken: slot.executionToken,
    workerId: effectiveWorkerId,
    executionMode: effectiveExecMode,
    channel: opts.channel,
    senderAccountId: slot.record.sender_account_id,
    startedAtIso: slot.record.started_at || undefined,
    quotaWindowKey: slot.record.quota_window_key || undefined,
  };

  // 3. Async live domain revalidation (pause, account, approval, live entity snapshot, live non-zero quota)
  const runLiveReverify = async (afterOutbound: boolean): Promise<void> => {
    if (!opts.reverifyBeforeSend) return;
    let rev: { ok: true } | { ok: false; code: string; message: string; statusCode?: number };
    try {
      rev = await opts.reverifyBeforeSend(slot.record, slotLeaseBinding);
    } catch (revErr) {
      const msg = redactSensitiveString(revErr instanceof Error ? revErr.message : String(revErr));
      const code =
        revErr && typeof revErr === 'object' && 'code' in revErr && typeof (revErr as { code?: unknown }).code === 'string'
          ? String((revErr as { code: string }).code)
          : 'REVERIFY_FAILED';
      const sc =
        revErr && typeof revErr === 'object' && 'statusCode' in revErr && typeof (revErr as { statusCode?: unknown }).statusCode === 'number'
          ? Number((revErr as { statusCode: number }).statusCode)
          : 503;
      if (afterOutbound) {
        await abortUncertainMultiStage(code, msg, sc);
      } else {
        await abortPreSend(code, msg, sc);
      }
      throw revErr; // unreachable
    }
    if (!rev.ok) {
      if (afterOutbound) {
        await abortUncertainMultiStage(rev.code, rev.message, rev.statusCode || 403);
      } else {
        await abortPreSend(rev.code, rev.message, rev.statusCode || 403);
      }
    }
  };

  // 4. FINAL DISPATCH FENCE AFTER ALL AWAITS & IMMEDIATELY BEFORE TRANSPORT (0 adapter calls if tripped!)
  // H04: Tracks `outboundCrossed` internally across multi-stage sends AND re-runs live Emergency Stop,
  // live DB `rollback_kill_switch` + lease, AND live `reverifyBeforeSend` on every stage boundary!
  let outboundCrossed = false;
  const markOutboundCrossed = () => {
    outboundCrossed = true;
  };

  const abortUncertainMultiStage = async (code: string, message: string, statusCode = 409): Promise<never> => {
    await completeExecutionSlot({
      companyId: opts.companyId,
      idempotencyKey: slot.record.idempotency_key,
      executionToken: slot.executionToken,
      executionGeneration: slot.record.execution_generation,
      workerId: effectiveWorkerId,
      executionMode: effectiveExecMode,
      status: 'unknown_result',
      errorCode: code,
      errorMessage: message,
      evidence: { multi_stage_aborted_after_outbound_step: true, code },
      nowMs: isTestEnv ? opts.quota?.nowMs : undefined,
    }).catch(() => undefined);
    const err = new AppError(redactSensitiveString(message), statusCode, code);
    (err as { executionState?: string }).executionState = 'unknown_result';
    throw err;
  };

  await runLiveReverify(false);

  const verifyDispatchFenceInternal = async (
    fenceOpts?: { priorOutboundStepSent?: boolean; skipLiveReverify?: boolean },
  ): Promise<void> => {
    if (fenceOpts?.priorOutboundStepSent) {
      outboundCrossed = true;
    }
    const afterOutbound = outboundCrossed;

    // 4a (I04): Run async live domain checks (approval, account, pause, dynamic quota admission) FIRST
    // so NO async domain await ever runs AFTER the final Emergency Stop & DB guard/lease check!
    if (!fenceOpts?.skipLiveReverify) {
      await runLiveReverify(afterOutbound);
    }

    // 4b. FINAL Live Emergency Stop immediately after all domain awaits
    const emergencyNow = await readLiveEmergency();
    if (emergencyNow === 'active') {
      const msg = afterOutbound
        ? `Dừng khẩn cấp được kích hoạt giữa quy trình đa bước ${opts.channel}/${opts.action} (MULTI_STAGE_ABORTED_AFTER_OUTBOUND_STEP) — chặn bước tiếp theo và giữ trạng thái unknown_result chờ đối soát.`
        : `Dừng khẩn cấp được kích hoạt trước thời điểm gửi ${opts.channel}/${opts.action} — chặn gọi nhà cung cấp.`;
      if (afterOutbound) {
        await abortUncertainMultiStage('EMERGENCY_STOP_ACTIVE', msg, 409);
      } else {
        await abortPreSend('EMERGENCY_STOP_ACTIVE', msg, 409);
      }
    }
    if (emergencyNow === 'unverified') {
      const msg = afterOutbound
        ? `Không xác minh được Dừng khẩn cấp giữa quy trình đa bước ${opts.channel}/${opts.action} — chặn bước tiếp theo và giữ unknown_result.`
        : `Không xác minh được Dừng khẩn cấp ngay trước lúc gửi ${opts.channel}/${opts.action} — chặn gọi nhà cung cấp.`;
      if (afterOutbound) {
        await abortUncertainMultiStage('EMERGENCY_STATE_UNVERIFIED', msg, 503);
      } else {
        await abortPreSend('EMERGENCY_STATE_UNVERIFIED', msg, 503);
      }
    }

    // 4c. FINAL atomic DB `execution_schema_guard` + active lease (`clock_timestamp()`) — ZERO awaits after this before transport!
    const leaseCheck = await verifyActiveExecutionLease({
      companyId: opts.companyId,
      idempotencyKey: slot.record.idempotency_key,
      executionToken: slot.executionToken,
      executionGeneration: slot.record.execution_generation,
      workerId: effectiveWorkerId,
      executionMode: effectiveExecMode,
      nowMs: isTestEnv ? opts.quota?.nowMs : undefined,
    });
    if (!leaseCheck.ok) {
      const reasonCode = leaseCheck.reason_code || 'EXECUTION_LEASE_INVALID_OR_EXPIRED';
      const msg = leaseCheck.message || 'Lease thực thi không còn hiệu lực ngay trước khi gửi.';
      if (afterOutbound) {
        await abortUncertainMultiStage(reasonCode, msg, 409);
      } else if (reasonCode === 'QUOTA_WINDOW_ROLLED_OVER') {
        await abortPreSend(reasonCode, msg, 409);
      } else if (
        reasonCode === 'EXECUTION_ROLLBACK_KILL_SWITCH_ACTIVE' ||
        reasonCode === 'EXECUTION_SCHEMA_INCOMPATIBLE_ROLLBACK' ||
        reasonCode === 'EXECUTION_SCHEMA_GUARD_MISSING'
      ) {
        await abortPreSend(reasonCode, msg, 503);
      }
      throw new AppError(msg, 409, reasonCode);
    }
  };

  const verifyDispatchFence = (fenceOpts?: { priorOutboundStepSent?: boolean }) =>
    verifyDispatchFenceInternal(fenceOpts);

  await verifyDispatchFenceInternal({ skipLiveReverify: true });

  // 5. Execute adapter + STRICT completion confirmation (NEVER pretend success on expiry/stale/DB error!)
  let res: T;
  try {
    res = await opts.execute({
      executionToken: slot.executionToken,
      record: slot.record,
      markOutboundCrossed,
      verifyDispatchFence,
    });
  } catch (err) {
    // If multi-stage fence already transitioned ledger to `unknown_result`, do NOT re-complete or re-classify!
    const alreadyUnknown =
      err && typeof err === 'object' && 'executionState' in err && (err as { executionState?: string }).executionState === 'unknown_result';
    if (!alreadyUnknown) {
      const classified = classifyTransportFailure(err);
      // H04: Once ANY outbound step crossed the process boundary, NEVER classify as `failed_no_side_effect` or refund quota!
      const finalErrorState: 'failed_no_side_effect' | 'unknown_result' = outboundCrossed
        ? 'unknown_result'
        : classified.state;
      await completeExecutionSlot({
        companyId: opts.companyId,
        idempotencyKey: slot.record.idempotency_key,
        executionToken: slot.executionToken,
        executionGeneration: slot.record.execution_generation,
        workerId: effectiveWorkerId,
        executionMode: effectiveExecMode,
        status: finalErrorState,
        errorCode: classified.reasonCode,
        errorMessage: classified.message,
        evidence: {
          error_code: classified.reasonCode,
          error_message: classified.message,
          worker_id: effectiveWorkerId,
          outbound_crossed: outboundCrossed,
        },
        nowMs: isTestEnv ? opts.quota?.nowMs : undefined,
      }).catch((dbErr) => {
        logWarn('Không thể lưu trạng thái lỗi thực thi vào ledger (giữ unknown_result)', {
          key: slot.record.idempotency_key,
          err: redactSensitiveString(dbErr instanceof Error ? dbErr.message : String(dbErr)),
        });
      });
      if (err && typeof err === 'object') {
        (err as { executionState?: string }).executionState = finalErrorState;
      }
    }
    throw err;
  }

  const meta = opts.toSuccessMeta(res);
  let comp: CompleteSlotResult;
  try {
    comp = await completeExecutionSlot({
      companyId: opts.companyId,
      idempotencyKey: slot.record.idempotency_key,
      executionToken: slot.executionToken,
      executionGeneration: slot.record.execution_generation,
      workerId: effectiveWorkerId,
      executionMode: effectiveExecMode,
      status: 'succeeded',
      externalId: meta.externalId,
      resultUrl: meta.resultUrl,
      resultPayload: meta.payload,
      evidence: meta.evidence || meta.payload,
      consumedIncidentId: slot.consumedIncidentId,
      consumedGrantId: slot.consumedGrantId,
      nowMs: isTestEnv ? opts.quota?.nowMs : undefined,
    });
  } catch (dbErr) {
    // DB write failed AFTER provider responded -> DO NOT return success! Force reconciliation!
    const err = new AppError(
      `Đã gọi nhà cung cấp nhưng lỗi lưu kết quả vào ledger PostgreSQL (${redactSensitiveString(dbErr instanceof Error ? dbErr.message : String(dbErr))}) — chuyển chờ đối soát, KHÔNG cập nhật thành công.`,
      503,
      'EXECUTION_COMPLETION_UNCONFIRMED_UNKNOWN',
    );
    (err as { executionState?: string }).executionState = 'unknown_result';
    throw err;
  }

  if (!comp.applied) {
    throw new AppError(
      'Worker quá hạn hoặc không còn giữ quyền sở hữu ledger (staleWorkerRejected) — từ chối trả kết quả thành công và cấm cập nhật trạng thái nghiệp vụ.',
      409,
      'EXECUTION_COMPLETION_REJECTED_STALE',
    );
  }

  return res;
}
