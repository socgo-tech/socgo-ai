/**
 * SOCGO AI CEO 2.0 — Step 08 & 08.1/48 Hardening:
 * Execution Incident, Provider-Verified Reconciliation, Single-Use Retry Grants,
 * Server-Side Controlled Retry Dispatch & Strict Redacted DTO Whitelists.
 *
 * Guarantees:
 * - Reconciling `confirmed_sent` or `confirmed_not_sent` REQUIRES structured provider proof
 *   (`evidence_type`, `provider_check_ref`, `checked_at`) — note-only reconciliation is rejected (`400`).
 * - Attempt-bound reconciliation: an old incident from Attempt N CANNOT mutate Attempt N+1's ledger (`409`).
 * - `cancelled` is strictly terminal (`is_cancelled = TRUE`): can NEVER be reconciled or retried.
 * - `authorizeIncidentRetry` rebuilds the LIVE current snapshot from the business entity (when available),
 *   re-verifies Emergency Stop, channel/account pause, Policy Engine & approval version, and issues a
 *   SINGLE-USE server grant in `public.execution_retry_grants` (never exposing raw grant/execution tokens!).
 * - `executeAuthorizedIncidentRetry` executes retries strictly server-side using the server-bound grant
 *   (clients NEVER pass `allowAuthorizedRetry`).
 * - All API responses pass through explicit DTO whitelists + secret redaction (`redaction.ts`).
 */
import crypto from 'node:crypto';
import type { PoolClient } from 'pg';
import { config } from '../config.js';
import { getPool } from '../db/pgClient.js';
import { AppError } from '../utils/errors.js';
import { readEmergencyStopState } from '../emergency/emergencyService.js';
import {
  buildExecutionSnapshot,
  isUuidString,
  resolveStoredApprovalRecord,
  type ApprovalExecutionSnapshot,
  type StoredApprovalRecord,
} from '../policy/approvalBinding.js';
import {
  buildBrowserJobExecutionSnapshot,
  buildFacebookPostExecutionSnapshot,
  buildVideoPostExecutionSnapshot,
} from '../policy/executionSnapshotBuilders.js';
import { buildDirectorSubject, evaluateExecutionPolicy } from '../policy/policyEngine.js';
import { socialRepo } from '../social/socialRepo.js';
import { emailRepo } from '../email/emailRepo.js';
import { sendAccountEmail } from '../email/emailService.js';
import { zaloRepo } from '../zalo/zaloRepo.js';
import { zaloPersonalService } from '../zalo/zaloPersonalService.js';
import { isFacebookWorkerPaused, publishToPage } from '../social/facebookPublisher.js';
import type { FacebookGraphClient } from '../social/facebookGraphClient.js';
import { publishTikTok, publishYouTube, type PublishResult } from '../social/videoPublishers.js';
import {
  assertRollbackKillSwitchInactive,
  assertRollbackKillSwitchInactiveWithClient,
  assertStorageAvailable,
  buildCanonicalOccurrenceKey,
  ENGINE_SCHEMA_COMPAT_VERSION,
  getExecutionIdempotencyRecord,
  hashGrantToken,
  memoryExecutionControlStore,
  normalizeRetryGrantRow,
  refundExecutionAttemptReservationsInMemory,
  refundExecutionAttemptReservationsInPgTx,
  resolveCurrentExecutionMode,
  stampPgEngineCompatVersion,
  type ExecutionChannel,
  type ExecutionIdempotencyRecord,
  type ExecutionLifecycleState,
  type ExecutionMode,
  type ExecutionRetryGrantRecord,
  type LedgerExecutionMode,
  type MemoryIncidentAuditEntry,
  type MemoryIncidentEntry,
} from './idempotencyEngine.js';
import {
  maskBusinessRunKeyForDto,
  maskSensitiveTargetForDto,
  redactRecord,
  redactSensitiveString,
  whitelistPublicResultPayload,
} from './redaction.js';

export type IncidentStatus =
  | 'open'
  | 'reconciled_sent'
  | 'reconciled_not_sent'
  | 'retry_approved'
  | 'resolved'
  | 'cancelled';

export const RECONCILIATION_EVIDENCE_TYPES = [
  'provider_delivery_log',
  'provider_message_id',
  'provider_dashboard_check',
  'provider_api_404',
  'provider_status_query',
  'smtp_dsn_bounce',
  'browser_page_audit',
] as const;

export type ReconciliationEvidenceType = (typeof RECONCILIATION_EVIDENCE_TYPES)[number];

export interface ReconciliationEvidenceInput {
  evidence_type: ReconciliationEvidenceType;
  provider_check_ref: string;
  checked_at: string;
  summary?: string;
  provider_status?: string;
  /** Client-supplied values are NEVER allowed to elevate to `provider_api_verified` (G07)! */
  verification_source?: 'provider_api_verified' | 'manual_director_attestation';
}

/**
 * H07: Explicit honest runtime capability declaration — NO live provider lookup adapter is configured
 * in production yet, so `provider_api_verified` is NOT AVAILABLE in production runtime (manual Director
 * attestation ONLY). Automated/server-verified reconciliation requires wiring an explicit
 * `ProviderVerificationAdapter` implementation.
 */
export const PROVIDER_API_VERIFICATION_AVAILABLE = false as const;

/** H07: Explicit allowlisted provider status maps (NO loose free-text/negative-regex guessing!) */
export const PROVIDER_STATUS_ALLOWLIST_CONFIRMED_SENT = new Set([
  'delivered',
  'sent',
  'published',
  'succeeded',
  'success',
  'live',
  'posted',
  'accepted',
  'ok',
  '200',
  '250_ok',
]);

export const PROVIDER_STATUS_ALLOWLIST_CONFIRMED_NOT_SENT = new Set([
  'not_found',
  'absent',
  'missing',
  '404',
  'bounced',
  'hard_bounce',
  'failed',
  'rejected',
  'unsent',
  'not_sent',
  'never_created',
  'deleted_before_publish',
]);

export interface ProviderLookupQuery {
  company_id: string;
  incident_id: string;
  idempotency_id: string | null;
  idempotency_key: string;
  canonical_occurrence_key: string;
  execution_mode: LedgerExecutionMode;
  channel: ExecutionChannel;
  sender_account_id: string;
  target_id: string;
  source_attempt_no: number;
  source_execution_generation: number;
}

export interface ProviderLookupResult {
  evidence_type: ReconciliationEvidenceType;
  provider_check_ref: string;
  checked_at: string;
  provider_status: string;
  summary?: string;
  external_id?: string;
  result_url?: string;
}

export interface ProviderVerificationAdapter {
  readonly name: string;
  readonly channel: ExecutionChannel;
  lookupExecution(query: ProviderLookupQuery): Promise<ProviderLookupResult>;
}

const SERVER_PROVIDER_PROOF_BRAND = Symbol('SocgoServerVerifiedProviderProof');

/**
 * H07: Server-produced provider verification proof — ONLY created by a verified `ProviderVerificationAdapter`
 * lookup (or in isolated test fixtures marked `MOCK_TEST_FIXTURE_ONLY`). Production has
 * `PROVIDER_API_VERIFICATION_AVAILABLE = false` until real provider adapters are wired.
 */
export interface ServerVerifiedProviderProof {
  readonly [SERVER_PROVIDER_PROOF_BRAND]: true;
  readonly provenance_mode: 'adapter_verified' | 'mock_test_fixture_only';
  readonly company_id: string;
  readonly incident_id: string;
  readonly channel: ExecutionChannel;
  readonly sender_account_id: string;
  readonly target_id: string;
  readonly canonical_occurrence_key: string;
  readonly source_attempt_no: number;
  readonly evidence_type: ReconciliationEvidenceType;
  readonly provider_check_ref: string;
  readonly checked_at: string;
  readonly provider_status: string;
  readonly summary: string;
  readonly external_id: string;
  readonly result_url: string;
  readonly evidence_digest: string;
}

function buildVerifiedProviderProofInternal(
  input: {
    companyId: string;
    incidentId: string;
    channel: ExecutionChannel;
    senderAccountId: string;
    targetId: string;
    canonicalOccurrenceKey?: string;
    sourceAttemptNo: number;
    evidenceType: ReconciliationEvidenceType;
    providerCheckRef: string;
    checkedAt: string;
    providerStatus: string;
    summary?: string;
    externalId?: string;
    resultUrl?: string;
  },
  provenanceMode: 'adapter_verified' | 'mock_test_fixture_only',
): ServerVerifiedProviderProof {
  const cleanRef = redactSensitiveString(String(input.providerCheckRef || '').trim());
  const cleanStatus = String(input.providerStatus || '').trim();
  const cleanCheckedAt = String(input.checkedAt || '').trim();
  const cleanCanon = String(input.canonicalOccurrenceKey || '').trim();
  const cleanExtId = redactSensitiveString(String(input.externalId || '').trim());
  const cleanResUrl = redactSensitiveString(String(input.resultUrl || '').trim());
  const cleanSummary = redactSensitiveString(String(input.summary || '').trim());
  const digestPayload = JSON.stringify({
    v: '2026.08.4.proof',
    provenance_mode: provenanceMode,
    company_id: input.companyId,
    incident_id: input.incidentId,
    channel: input.channel,
    sender_account_id: input.senderAccountId,
    target_id: input.targetId,
    canonical_occurrence_key: cleanCanon,
    source_attempt_no: input.sourceAttemptNo,
    evidence_type: input.evidenceType,
    provider_check_ref: cleanRef,
    checked_at: cleanCheckedAt,
    provider_status: cleanStatus,
    external_id: cleanExtId,
    result_url: cleanResUrl,
  });
  const evidenceDigest = `ev_${crypto.createHash('sha256').update(digestPayload, 'utf8').digest('hex')}`;
  return Object.freeze({
    [SERVER_PROVIDER_PROOF_BRAND]: true as const,
    provenance_mode: provenanceMode,
    company_id: input.companyId,
    incident_id: input.incidentId,
    channel: input.channel,
    sender_account_id: input.senderAccountId,
    target_id: input.targetId,
    canonical_occurrence_key: cleanCanon,
    source_attempt_no: input.sourceAttemptNo,
    evidence_type: input.evidenceType,
    provider_check_ref: cleanRef,
    checked_at: cleanCheckedAt,
    provider_status: cleanStatus,
    summary: cleanSummary,
    external_id: cleanExtId,
    result_url: cleanResUrl,
    evidence_digest: evidenceDigest,
  });
}

/**
 * MOCK_TEST_FIXTURE_ONLY (H07): Strictly restricted to isolated test runs (`VITEST` / `NODE_ENV==='test'`).
 * In non-test runtime, throws `501 PROVIDER_VERIFICATION_NOT_AVAILABLE` so no unverified string factory
 * can ever fabricate `provider_api_verified` in production!
 */
export function createServerVerifiedProviderProof(input: {
  companyId: string;
  incidentId: string;
  channel: ExecutionChannel;
  senderAccountId: string;
  targetId: string;
  canonicalOccurrenceKey?: string;
  sourceAttemptNo: number;
  evidenceType: ReconciliationEvidenceType;
  providerCheckRef: string;
  checkedAt: string;
  providerStatus: string;
  summary?: string;
  externalId?: string;
  resultUrl?: string;
}): ServerVerifiedProviderProof {
  const isTestEnv = Boolean(process.env.VITEST) || process.env.NODE_ENV === 'test';
  if (!isTestEnv) {
    throw new AppError(
      'Xác minh tự động từ API nhà cung cấp chưa khả dụng ở môi trường vận hành (PROVIDER_VERIFICATION_NOT_AVAILABLE) — chỉ hỗ trợ đối soát thủ công bởi Giám đốc (manual_director_attestation).',
      501,
      'PROVIDER_VERIFICATION_NOT_AVAILABLE',
    );
  }
  return buildVerifiedProviderProofInternal(input, 'mock_test_fixture_only');
}

/**
 * H07 + I02: Internal server reconciliation flow backed by an explicit `ProviderVerificationAdapter`.
 * Production enforces `PROVIDER_API_VERIFICATION_AVAILABLE` (currently FALSE — manual director
 * attestation only) and rejects arbitrary injected adapters with `501 PROVIDER_VERIFICATION_NOT_AVAILABLE`.
 * Only isolated tests passing explicit `allowTestMockAdapter: true` under VITEST/NODE_ENV==='test'
 * may exercise the mock contract, tagged as `mock_test_fixture_only`.
 */
export async function reconcileIncidentWithProviderAdapter(params: {
  companyId: string;
  incidentId: string;
  actor: IncidentActor;
  decision: 'confirmed_sent' | 'confirmed_not_sent';
  note: string;
  adapter: ProviderVerificationAdapter;
  /** Strictly isolated test-only opt-in to exercise mock adapter contract when PROVIDER_API_VERIFICATION_AVAILABLE=false */
  allowTestMockAdapter?: boolean;
}): Promise<{ incident: ExecutionIncidentRecord; audit_log: ExecutionIncidentAuditRecord }> {
  assertDirectorActor(params.actor, params.companyId);
  const isTestEnv = Boolean(process.env.VITEST) || process.env.NODE_ENV === 'test';
  if (!PROVIDER_API_VERIFICATION_AVAILABLE && !(isTestEnv && params.allowTestMockAdapter === true)) {
    throw new AppError(
      'Xác minh tự động từ API nhà cung cấp chưa khả dụng trên máy chủ (PROVIDER_VERIFICATION_NOT_AVAILABLE) — không cho phép tiêm adapter tùy ý ở runtime; vui lòng đối soát thủ công bởi Giám đốc (manual_director_attestation).',
      501,
      'PROVIDER_VERIFICATION_NOT_AVAILABLE',
    );
  }
  const detail = await getIncidentDetailInternal(params.companyId, params.incidentId);
  const inc = detail.incident;
  const idem = detail.idempotency_record;
  if (params.adapter.channel !== inc.channel) {
    throw new AppError(
      `Adapter xác minh kênh "${params.adapter.channel}" không khớp kênh sự cố "${inc.channel}".`,
      400,
      'RECONCILIATION_PROOF_INVALID',
    );
  }
  const canonicalKey = inc.canonical_occurrence_key || idem?.canonical_occurrence_key || '';
  const lookup = await params.adapter.lookupExecution({
    company_id: inc.company_id,
    incident_id: inc.id,
    idempotency_id: inc.idempotency_id,
    idempotency_key: inc.idempotency_key,
    canonical_occurrence_key: canonicalKey,
    execution_mode: inc.execution_mode,
    channel: inc.channel,
    sender_account_id: inc.sender_account_id,
    target_id: inc.target_id,
    source_attempt_no: inc.attempt_no,
    source_execution_generation: idem?.execution_generation || 1,
  });
  const proof = buildVerifiedProviderProofInternal(
    {
      companyId: inc.company_id,
      incidentId: inc.id,
      channel: inc.channel,
      senderAccountId: inc.sender_account_id,
      targetId: inc.target_id,
      canonicalOccurrenceKey: canonicalKey,
      sourceAttemptNo: inc.attempt_no,
      evidenceType: lookup.evidence_type,
      providerCheckRef: lookup.provider_check_ref,
      checkedAt: lookup.checked_at,
      providerStatus: lookup.provider_status,
      summary: lookup.summary,
      externalId: lookup.external_id,
      resultUrl: lookup.result_url,
    },
    PROVIDER_API_VERIFICATION_AVAILABLE ? 'adapter_verified' : 'mock_test_fixture_only',
  );
  return reconcileIncident({
    companyId: params.companyId,
    incidentId: params.incidentId,
    actor: params.actor,
    decision: params.decision,
    note: params.note,
    serverProviderProof: proof,
  });
}

export interface ExecutionIncidentRecord extends MemoryIncidentEntry {}
export interface ExecutionIncidentAuditRecord extends MemoryIncidentAuditEntry {}

/** Strict public DTO for idempotency record — OMITS execution_token & redacts all sensitive fields */
export interface PublicIdempotencyDto {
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
  execution_generation: number;
  is_cancelled: boolean;
  attempt_no: number;
  worker_id: string;
  lease_expires_at: string | null;
  external_id: string;
  result_url: string;
  result_payload: Record<string, unknown>;
  error_code: string;
  error_message: string;
  quota_charged: boolean;
  reconciled_status: string;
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

export interface IncidentActor {
  id: string;
  name: string;
  role: string;
  companyId: string;
}

export function toPublicIdempotencyDto(rec: ExecutionIdempotencyRecord): PublicIdempotencyDto {
  return {
    id: rec.id,
    company_id: rec.company_id,
    idempotency_key: rec.idempotency_key,
    action: rec.action,
    channel: rec.channel,
    sender_account_id: rec.sender_account_id,
    target_id: maskSensitiveTargetForDto(rec.channel, rec.target_id),
    task_id: rec.task_id,
    approval_id: rec.approval_id,
    approval_digest: rec.approval_digest,
    entity_type: rec.entity_type,
    entity_id: rec.entity_id,
    business_run_key: maskBusinessRunKeyForDto(rec.channel, rec.business_run_key),
    status: rec.status,
    execution_generation: rec.execution_generation,
    is_cancelled: rec.is_cancelled,
    attempt_no: rec.attempt_no,
    worker_id: rec.worker_id,
    lease_expires_at: rec.lease_expires_at,
    external_id: redactSensitiveString(rec.external_id),
    result_url: redactSensitiveString(rec.result_url),
    result_payload: whitelistPublicResultPayload(rec.result_payload),
    error_code: rec.error_code,
    error_message: redactSensitiveString(rec.error_message),
    quota_charged: rec.quota_charged,
    reconciled_status: rec.reconciled_status,
    reconciled_by_id: rec.reconciled_by_id,
    reconciled_by_name: rec.reconciled_by_name,
    reconciled_at: rec.reconciled_at,
    reconciled_note: redactSensitiveString(rec.reconciled_note),
    retry_authorized_by_id: rec.retry_authorized_by_id,
    retry_authorized_by_name: rec.retry_authorized_by_name,
    retry_authorized_at: rec.retry_authorized_at,
    created_at: rec.created_at,
    updated_at: rec.updated_at,
  };
}

export function toPublicIncidentDto(inc: ExecutionIncidentRecord): ExecutionIncidentRecord {
  return {
    id: inc.id,
    company_id: inc.company_id,
    idempotency_id: inc.idempotency_id,
    idempotency_key: inc.idempotency_key,
    channel: inc.channel,
    action: inc.action,
    task_id: inc.task_id,
    approval_id: inc.approval_id,
    entity_type: inc.entity_type,
    entity_id: inc.entity_id,
    sender_account_id: inc.sender_account_id,
    target_id: maskSensitiveTargetForDto(inc.channel, inc.target_id),
    attempt_no: inc.attempt_no,
    execution_state: inc.execution_state,
    execution_mode: inc.execution_mode || 'real',
    incident_status: inc.incident_status,
    severity: inc.severity,
    reason_code: inc.reason_code,
    summary: redactSensitiveString(inc.summary),
    evidence_json: redactRecord(inc.evidence_json),
    reconciliation_evidence_type: inc.reconciliation_evidence_type || '',
    reconciliation_evidence_ref: redactSensitiveString(inc.reconciliation_evidence_ref || ''),
    reconciliation_evidence_json: redactRecord(inc.reconciliation_evidence_json),
    reconciliation_evidence_digest: inc.reconciliation_evidence_digest || '',
    canonical_occurrence_key: maskBusinessRunKeyForDto(inc.channel, inc.canonical_occurrence_key || ''),
    verification_source: inc.verification_source || '',
    source_approval_digest: inc.source_approval_digest || '',
    reconciled_by_id: inc.reconciled_by_id,
    reconciled_by_name: inc.reconciled_by_name,
    reconciled_at: inc.reconciled_at,
    reconciled_note: redactSensitiveString(inc.reconciled_note),
    retry_authorized_by_id: inc.retry_authorized_by_id,
    retry_authorized_by_name: inc.retry_authorized_by_name,
    retry_authorized_at: inc.retry_authorized_at,
    created_at: inc.created_at,
    updated_at: inc.updated_at,
  };
}

export function toPublicAuditDto(log: ExecutionIncidentAuditRecord): ExecutionIncidentAuditRecord {
  return {
    id: log.id,
    company_id: log.company_id,
    incident_id: log.incident_id,
    actor_id: log.actor_id,
    actor_name: log.actor_name,
    actor_role: log.actor_role,
    action: log.action,
    previous_status: log.previous_status,
    next_status: log.next_status,
    note: redactSensitiveString(log.note),
    metadata: redactRecord(log.metadata),
    created_at: log.created_at,
  };
}

function assertDirectorActor(actor: IncidentActor, companyId: string): void {
  if (!actor || actor.role !== 'director' || !String(actor.id || '').trim() || !String(actor.name || '').trim()) {
    throw new AppError('Chỉ Giám đốc đã xác thực mới có quyền đối soát và xử lý sự cố.', 403, 'FORBIDDEN');
  }
  if (!actor.companyId || actor.companyId !== companyId) {
    throw new AppError('Phiên đăng nhập không khớp doanh nghiệp hiện tại.', 403, 'TENANT_OUT_OF_SCOPE');
  }
}

const TRIVIAL_REF_PLACEHOLDERS = new Set(['ok', 'yes', 'no', '123', '1234', 'test', 'checked', 'done', 'none', 'n/a']);

function validateReconciliationEvidence(
  decision: 'confirmed_sent' | 'confirmed_not_sent' | 'cancel',
  evidence?: ReconciliationEvidenceInput | null,
  externalId?: string,
  resultUrl?: string,
  opts?: {
    incidentCreatedAt?: string;
    nowMs?: number;
    incident?: Pick<
      ExecutionIncidentRecord,
      'id' | 'company_id' | 'channel' | 'sender_account_id' | 'target_id' | 'attempt_no' | 'canonical_occurrence_key'
    >;
    serverProviderProof?: ServerVerifiedProviderProof | null;
  },
): {
  type: string;
  ref: string;
  verificationSource: 'director_cancel' | 'manual_director_attestation' | 'provider_api_verified';
  evidenceDigest: string;
  json: Record<string, unknown>;
} {
  if (decision === 'cancel') {
    return {
      type: 'director_cancel',
      ref: '',
      verificationSource: 'director_cancel',
      evidenceDigest: '',
      json: {},
    };
  }

  // G07: NEVER trust client-supplied `verification_source === 'provider_api_verified'`!
  const hasTrustedServerProof = Boolean(
    opts?.serverProviderProof &&
      typeof opts.serverProviderProof === 'object' &&
      opts.serverProviderProof[SERVER_PROVIDER_PROOF_BRAND] === true,
  );
  if (evidence?.verification_source === 'provider_api_verified' && !hasTrustedServerProof) {
    throw new AppError(
      'Client không được tự gán verification_source="provider_api_verified" (PROVIDER_VERIFICATION_NOT_ALLOWED_FROM_CLIENT) — chỉ bằng chứng do server xác minh trực tiếp từ nhà cung cấp mới được gán mức này.',
      400,
      'PROVIDER_VERIFICATION_NOT_ALLOWED_FROM_CLIENT',
    );
  }

  const effectiveEv: ReconciliationEvidenceInput | null | undefined = hasTrustedServerProof
    ? {
        evidence_type: opts!.serverProviderProof!.evidence_type,
        provider_check_ref: opts!.serverProviderProof!.provider_check_ref,
        checked_at: opts!.serverProviderProof!.checked_at,
        summary: opts!.serverProviderProof!.summary,
        provider_status: opts!.serverProviderProof!.provider_status,
      }
    : evidence;

  if (!effectiveEv || typeof effectiveEv !== 'object') {
    throw new AppError(
      'Bắt buộc cung cấp bằng chứng đối soát từ nhà cung cấp (evidence_type, provider_check_ref, checked_at) — không chấp nhận chỉ ghi chú chữ.',
      400,
      'RECONCILIATION_PROOF_REQUIRED',
    );
  }
  const evType = String(effectiveEv.evidence_type || '').trim();
  if (!(RECONCILIATION_EVIDENCE_TYPES as readonly string[]).includes(evType)) {
    throw new AppError(
      `Loại bằng chứng đối soát "${evType}" không hợp lệ (chấp nhận: ${RECONCILIATION_EVIDENCE_TYPES.join(', ')}).`,
      400,
      'RECONCILIATION_PROOF_REQUIRED',
    );
  }
  const ref = redactSensitiveString(String(effectiveEv.provider_check_ref || '').trim());
  if (ref.length < 3 || TRIVIAL_REF_PLACEHOLDERS.has(ref.toLowerCase())) {
    throw new AppError(
      'Thiếu mã tham chiếu/log xác minh cụ thể từ nhà cung cấp (provider_check_ref không được là chuỗi chung chung).',
      400,
      'RECONCILIATION_PROOF_INVALID',
    );
  }
  const checkedAt = String(effectiveEv.checked_at || '').trim();
  const checkedAtMs = checkedAt ? new Date(checkedAt).getTime() : NaN;
  if (!checkedAt || Number.isNaN(checkedAtMs)) {
    throw new AppError(
      'Thiếu thời điểm kiểm tra xác minh hợp lệ (checked_at ISO timestamp).',
      400,
      'RECONCILIATION_PROOF_REQUIRED',
    );
  }

  // F09/G07: Enforce causal freshness — proof CANNOT predate the incident/attempt and CANNOT be far in the future!
  const nowMs = opts?.nowMs ?? Date.now();
  if (opts?.incidentCreatedAt) {
    const incCreatedMs = new Date(opts.incidentCreatedAt).getTime();
    if (Number.isFinite(incCreatedMs) && checkedAtMs < incCreatedMs - 5_000) {
      throw new AppError(
        `Thời điểm kiểm tra bằng chứng (${checkedAt}) cũ hơn thời điểm phát sinh sự cố (${opts.incidentCreatedAt}) — không hợp lệ.`,
        400,
        'RECONCILIATION_PROOF_INVALID',
      );
    }
  }
  if (checkedAtMs > nowMs + 5 * 60_000) {
    throw new AppError(
      'Thời điểm kiểm tra bằng chứng (checked_at) nằm ở tương lai vượt giới hạn cho phép.',
      400,
      'RECONCILIATION_PROOF_INVALID',
    );
  }

  // H07: In non-test runtime, mock test fixtures are NEVER accepted as `provider_api_verified`!
  const isTestEnv = Boolean(process.env.VITEST) || process.env.NODE_ENV === 'test';
  if (hasTrustedServerProof && opts!.serverProviderProof!.provenance_mode === 'mock_test_fixture_only' && !isTestEnv) {
    throw new AppError(
      'Bằng chứng mô phỏng chỉ dùng cho test nội bộ — không được phép dùng ở môi trường vận hành (PROVIDER_VERIFICATION_NOT_AVAILABLE).',
      501,
      'PROVIDER_VERIFICATION_NOT_AVAILABLE',
    );
  }

  // H07: NEVER mix client-supplied externalId / resultUrl overrides into serverProviderProof path!
  if (hasTrustedServerProof && (String(externalId || '').trim() || String(resultUrl || '').trim())) {
    throw new AppError(
      'Không được truyền kèm externalId/resultUrl từ client khi dùng bằng chứng xác minh từ nhà cung cấp (RECONCILIATION_PROOF_CLIENT_OVERRIDE_FORBIDDEN).',
      400,
      'RECONCILIATION_PROOF_CLIENT_OVERRIDE_FORBIDDEN',
    );
  }

  // H07: Enforce strict ALLOWLISTED provider_status -> decision mapping (NO loose negative-regex guessing!)
  const provStatus = String(effectiveEv.provider_status || '').trim().toLowerCase();
  if (hasTrustedServerProof) {
    if (!provStatus) {
      throw new AppError(
        'Bằng chứng xác minh từ nhà cung cấp bắt buộc phải có provider_status nằm trong danh sách cho phép.',
        400,
        'RECONCILIATION_PROOF_INVALID',
      );
    }
    if (decision === 'confirmed_sent' && !PROVIDER_STATUS_ALLOWLIST_CONFIRMED_SENT.has(provStatus)) {
      throw new AppError(
        `Trạng thái nhà cung cấp "${effectiveEv.provider_status}" không nằm trong danh sách xác nhận đã gửi (allowlist).`,
        400,
        'RECONCILIATION_PROOF_INVALID',
      );
    }
    if (decision === 'confirmed_not_sent' && !PROVIDER_STATUS_ALLOWLIST_CONFIRMED_NOT_SENT.has(provStatus)) {
      throw new AppError(
        `Trạng thái nhà cung cấp "${effectiveEv.provider_status}" không nằm trong danh sách xác nhận chưa gửi (allowlist).`,
        400,
        'RECONCILIATION_PROOF_INVALID',
      );
    }
  } else if (provStatus) {
    if (decision === 'confirmed_not_sent' && PROVIDER_STATUS_ALLOWLIST_CONFIRMED_SENT.has(provStatus)) {
      throw new AppError(
        `Trạng thái nhà cung cấp "${effectiveEv.provider_status}" mâu thuẫn với quyết định confirmed_not_sent.`,
        400,
        'RECONCILIATION_PROOF_INVALID',
      );
    }
    if (decision === 'confirmed_sent' && PROVIDER_STATUS_ALLOWLIST_CONFIRMED_NOT_SENT.has(provStatus)) {
      throw new AppError(
        `Trạng thái nhà cung cấp "${effectiveEv.provider_status}" mâu thuẫn với quyết định confirmed_sent.`,
        400,
        'RECONCILIATION_PROOF_INVALID',
      );
    }
  }

  // H07: Strictly use ONLY server proof's own external_id/result_url on server proof path (ZERO client fallback!)
  const effExternalId = hasTrustedServerProof ? opts!.serverProviderProof!.external_id : externalId;
  const effResultUrl = hasTrustedServerProof ? opts!.serverProviderProof!.result_url : resultUrl;

  if (decision === 'confirmed_sent' && !String(effExternalId || '').trim() && !String(effResultUrl || '').trim() && ref.length < 5) {
    throw new AppError(
      'Xác nhận đã gửi thành công cần mã external_id, link kết quả hoặc mã tham chiếu nhà cung cấp cụ thể.',
      400,
      'RECONCILIATION_PROOF_REQUIRED',
    );
  }

  // H07: Verify server-produced proof strictly binds ALL non-empty scope fields including canonical_occurrence_key!
  if (hasTrustedServerProof && opts?.incident) {
    const sp = opts.serverProviderProof!;
    const inc = opts.incident;
    const spCanon = String(sp.canonical_occurrence_key || '').trim();
    const incCanon = String(inc.canonical_occurrence_key || '').trim();
    if (
      !sp.company_id ||
      !sp.incident_id ||
      !sp.channel ||
      !sp.sender_account_id ||
      !sp.target_id ||
      !spCanon ||
      sp.company_id !== inc.company_id ||
      sp.incident_id !== inc.id ||
      sp.channel !== inc.channel ||
      sp.sender_account_id !== inc.sender_account_id ||
      sp.target_id !== inc.target_id ||
      sp.source_attempt_no !== inc.attempt_no ||
      (incCanon !== '' && spCanon !== incCanon)
    ) {
      throw new AppError(
        'Bằng chứng xác minh từ nhà cung cấp thiếu trường phạm vi bắt buộc (gồm canonical_occurrence_key) hoặc không khớp đúng sự cố/kênh/tài khoản/đích/lượt thực thi (RECONCILIATION_PROOF_BINDING_MISMATCH).',
        400,
        'RECONCILIATION_PROOF_BINDING_MISMATCH',
      );
    }
  }

  const verificationSource = hasTrustedServerProof ? 'provider_api_verified' : 'manual_director_attestation';
  const confidence = hasTrustedServerProof ? 'server_verified_provider_api' : 'manual_human_attestation';

  const canonicalEvidence = redactRecord({
    evidence_type: evType,
    provider_check_ref: ref,
    checked_at: checkedAt,
    verification_source: verificationSource,
    confidence,
    ...(hasTrustedServerProof ? { provenance_mode: opts!.serverProviderProof!.provenance_mode } : {}),
    summary: effectiveEv.summary || '',
    provider_status: effectiveEv.provider_status || '',
    ...(effExternalId ? { verified_external_id: effExternalId } : {}),
    ...(effResultUrl ? { verified_result_url: effResultUrl } : {}),
  });
  const evidenceDigest =
    hasTrustedServerProof && opts?.serverProviderProof?.evidence_digest
      ? opts.serverProviderProof.evidence_digest
      : `ev_${crypto.createHash('sha256').update(JSON.stringify(canonicalEvidence), 'utf8').digest('hex')}`;

  return {
    type: evType,
    ref: ref.slice(0, 300),
    verificationSource,
    evidenceDigest,
    json: { ...canonicalEvidence, evidence_digest: evidenceDigest },
  };
}

function normalizeIncidentRow(r: Record<string, unknown>): ExecutionIncidentRecord {
  const toIso = (v: unknown): string | null => {
    if (!v) return null;
    if (v instanceof Date) return v.toISOString();
    return String(v);
  };
  return {
    id: String(r.id),
    company_id: String(r.company_id),
    idempotency_id: r.idempotency_id ? String(r.idempotency_id) : null,
    idempotency_key: String(r.idempotency_key || ''),
    channel: r.channel as ExecutionChannel,
    action: String(r.action || ''),
    task_id: r.task_id ? String(r.task_id) : null,
    approval_id: r.approval_id ? String(r.approval_id) : null,
    entity_type: String(r.entity_type || ''),
    entity_id: String(r.entity_id || ''),
    sender_account_id: String(r.sender_account_id || ''),
    target_id: String(r.target_id || ''),
    attempt_no: Number(r.attempt_no || 1),
    execution_state: r.execution_state as ExecutionLifecycleState,
    execution_mode: (
      String(r.execution_mode || 'real') === 'simulated'
        ? 'simulated'
        : String(r.execution_mode || 'real') === 'legacy_unknown'
          ? 'legacy_unknown'
          : 'real'
    ) as LedgerExecutionMode,
    incident_status: r.incident_status as IncidentStatus,
    severity: (r.severity as ExecutionIncidentRecord['severity']) || 'high',
    reason_code: String(r.reason_code || ''),
    summary: String(r.summary || ''),
    evidence_json:
      r.evidence_json && typeof r.evidence_json === 'object'
        ? (r.evidence_json as Record<string, unknown>)
        : {},
    reconciliation_evidence_type: String(r.reconciliation_evidence_type || ''),
    reconciliation_evidence_ref: String(r.reconciliation_evidence_ref || ''),
    reconciliation_evidence_json:
      r.reconciliation_evidence_json && typeof r.reconciliation_evidence_json === 'object'
        ? (r.reconciliation_evidence_json as Record<string, unknown>)
        : {},
    reconciliation_evidence_digest: String(r.reconciliation_evidence_digest || ''),
    canonical_occurrence_key: String(r.canonical_occurrence_key || ''),
    verification_source: String(r.verification_source || ''),
    source_approval_digest: String(r.source_approval_digest || ''),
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

function normalizeAuditRow(r: Record<string, unknown>): ExecutionIncidentAuditRecord {
  const toIso = (v: unknown): string => {
    if (!v) return new Date().toISOString();
    if (v instanceof Date) return v.toISOString();
    return String(v);
  };
  return {
    id: String(r.id),
    company_id: String(r.company_id),
    incident_id: String(r.incident_id),
    actor_id: String(r.actor_id || ''),
    actor_name: String(r.actor_name || ''),
    actor_role: String(r.actor_role || ''),
    action: String(r.action),
    previous_status: String(r.previous_status || ''),
    next_status: String(r.next_status || ''),
    note: String(r.note || ''),
    metadata:
      r.metadata && typeof r.metadata === 'object'
        ? (r.metadata as Record<string, unknown>)
        : {},
    created_at: toIso(r.created_at),
  };
}

/**
 * B08.2 (F05): Fail-closed channel pause check — DB read errors NEVER return `{ paused: false }`!
 */
export async function checkChannelPausedState(channel: ExecutionChannel): Promise<{
  paused: boolean;
  reason?: string;
}> {
  const isTestEnv = Boolean(process.env.VITEST) || process.env.NODE_ENV === 'test';
  if (channel === 'email') {
    try {
      const s = await emailRepo.getEmailSettings();
      if (s?.email_global_paused) {
        return { paused: true, reason: 'Kênh Email đang ở trạng thái tạm dừng toàn cục (email_global_paused).' };
      }
    } catch (err) {
      if (!config.databaseUrl && isTestEnv && /DATABASE_URL/i.test(String(err))) {
        return { paused: false };
      }
      throw new AppError(
        `Không xác minh được trạng thái tạm dừng kênh Email (PAUSE_STATE_UNVERIFIED): ${err instanceof Error ? err.message : String(err)}`,
        503,
        'PAUSE_STATE_UNVERIFIED',
      );
    }
  } else if (channel === 'zalo') {
    try {
      const paused = await zaloRepo.getGlobalPaused();
      if (paused) {
        return { paused: true, reason: 'Kênh Zalo đang ở trạng thái tạm dừng toàn cục (zalo_global_paused).' };
      }
    } catch (err) {
      if (!config.databaseUrl && isTestEnv && /DATABASE_URL/i.test(String(err))) {
        return { paused: false };
      }
      throw new AppError(
        `Không xác minh được trạng thái tạm dừng kênh Zalo (PAUSE_STATE_UNVERIFIED): ${err instanceof Error ? err.message : String(err)}`,
        503,
        'PAUSE_STATE_UNVERIFIED',
      );
    }
  } else if (channel === 'facebook') {
    if (isFacebookWorkerPaused()) {
      return { paused: true, reason: 'Facebook Publishing Worker đang ở trạng thái tạm dừng (paused).' };
    }
  }
  return { paused: false };
}

/**
 * B08.2 (F07): Rebuilds the LIVE current execution snapshot from the live database entity
 * across ALL 6 channels — NEVER reuses `approvedRec.snapshot` as a fake proxy!
 */
async function rebuildLiveCurrentSnapshotForIncident(
  inc: ExecutionIncidentRecord,
  idem: ExecutionIdempotencyRecord | null,
  override?: ApprovalExecutionSnapshot | null,
): Promise<{
  snapshot: ApprovalExecutionSnapshot | null;
  accountPaused?: boolean;
  pauseReason?: string;
  resolvedEntityType?: string;
  resolvedEntityId?: string;
}> {
  const isTestEnv = Boolean(process.env.VITEST) || process.env.NODE_ENV === 'test';
  if (isTestEnv && override) return { snapshot: override };

  if (inc.entity_type === 'social_post' && inc.entity_id) {
    const post = await socialRepo.getPost(inc.entity_id);
    const acc = post.account_id ? await socialRepo.getAccount(post.account_id) : null;
    if (acc && (!acc.enabled || acc.connection_status === 'PAUSED' || acc.status === 'restricted')) {
      return {
        snapshot: null,
        accountPaused: true,
        pauseReason: `Tài khoản ${acc.name} đang bị tắt hoặc tạm dừng (${acc.connection_status || acc.status}).`,
      };
    }
    if (post.platform === 'facebook' && acc && inc.channel === 'facebook') {
      return {
        snapshot: buildFacebookPostExecutionSnapshot({
          accountId: acc.id,
          pageId: acc.platform_account_id || acc.id,
          post,
        }),
      };
    }
    if ((post.platform === 'youtube' || post.platform === 'tiktok') && acc) {
      return {
        snapshot: buildVideoPostExecutionSnapshot({
          platform: post.platform,
          accountId: acc.id,
          channelId: acc.platform_account_id || acc.id,
          post,
        }),
      };
    }
    if (inc.channel === 'browser' && acc) {
      return {
        snapshot: buildBrowserJobExecutionSnapshot({
          accountId: acc.id,
          targetUrl: inc.target_id,
          post,
        }),
      };
    }
  }

  if (inc.entity_type === 'social_browser_job' && inc.entity_id && config.databaseUrl) {
    const jRes = await getPool().query<{ post_id: string; account_id: string | null; target_url: string }>(
      `SELECT post_id, account_id, target_url FROM public.social_browser_jobs WHERE id=$1 AND company_id=$2 LIMIT 1`,
      [inc.entity_id, inc.company_id],
    );
    const jRow = jRes.rows[0];
    if (jRow) {
      const post = await socialRepo.getPost(jRow.post_id);
      const acc = jRow.account_id ? await socialRepo.getAccount(jRow.account_id) : null;
      if (acc && (!acc.enabled || acc.status === 'needs_auth' || acc.status === 'restricted')) {
        return {
          snapshot: null,
          accountPaused: true,
          pauseReason: `Tài khoản Browser ${acc.name} đang tạm dừng hoặc cần đăng nhập lại (${acc.status}).`,
        };
      }
      if (acc) {
        return {
          snapshot: buildBrowserJobExecutionSnapshot({
            accountId: acc.id,
            targetUrl: jRow.target_url || inc.target_id,
            post,
          }),
          resolvedEntityType: 'social_post',
          resolvedEntityId: jRow.post_id,
        };
      }
    }
  }

  if (inc.channel === 'email' && idem?.retry_context_json && Object.keys(idem.retry_context_json).length > 0) {
    const ctx = idem.retry_context_json;
    if (!ctx.to || !ctx.html) {
      return { snapshot: null };
    }
    if (inc.sender_account_id && (!isTestEnv || isUuidString(inc.sender_account_id))) {
      const acc = await emailRepo.getAccount(inc.sender_account_id);
      const st = String(acc?.status || '').toLowerCase();
      if (!acc || ['disabled', 'error', 'paused'].includes(st)) {
        return {
          snapshot: null,
          accountPaused: true,
          pauseReason: `Tài khoản Email đang tạm dừng hoặc bị vô hiệu hóa (${st || 'missing'}).`,
        };
      }
    }
    // G04: Check LIVE campaign state when retrying an email campaign send!
    if (inc.entity_type === 'email_campaign' && inc.entity_id && (!isTestEnv || isUuidString(inc.entity_id))) {
      const liveCamp = await emailRepo.getCampaign(inc.entity_id);
      if (
        !liveCamp ||
        ['paused', 'cancelled', 'pending_approval', 'draft'].includes(String(liveCamp.status || '').toLowerCase()) ||
        (inc.approval_id && liveCamp.approval_id && liveCamp.approval_id !== inc.approval_id)
      ) {
        return {
          snapshot: null,
          accountPaused: true,
          pauseReason: `Chiến dịch Email đang ở trạng thái "${liveCamp?.status || 'missing'}" hoặc đã thay đổi phê duyệt — chặn thực thi lại.`,
        };
      }
    }
    return {
      snapshot: buildExecutionSnapshot({
        action: String(ctx.action || inc.action || 'email.campaign_send'),
        channel: 'email',
        entityType: inc.entity_type || undefined,
        entityId: inc.entity_id || undefined,
        senderAccountId: inc.sender_account_id,
        targetIds: [String(ctx.to || inc.target_id)],
        emailSubject: String(ctx.subject || ''),
        emailText: String(ctx.text || ''),
        emailHtml: String(ctx.html || ''),
        mediaRefs: Array.isArray(ctx.mediaRefs) ? ctx.mediaRefs.map(String) : [],
        scheduledAt: typeof ctx.scheduledAt === 'string' ? ctx.scheduledAt : null,
      }),
    };
  }

  if (inc.channel === 'zalo' && idem?.retry_context_json && Object.keys(idem.retry_context_json).length > 0) {
    const ctx = idem.retry_context_json;
    if (inc.sender_account_id && (!isTestEnv || isUuidString(inc.sender_account_id))) {
      const acc = await zaloRepo.getAccount(inc.sender_account_id);
      const st = String(acc?.status || '').toLowerCase();
      if (!acc || acc.enabled === false || ['paused', 'locked', 'expired', 'disabled', 'banned', 'restricted'].includes(st)) {
        return {
          snapshot: null,
          accountPaused: true,
          pauseReason: `Tài khoản Zalo đang tạm dừng hoặc bị vô hiệu hóa (${st || 'missing'}).`,
        };
      }
    }
    // G04: Check LIVE campaign state when retrying a Zalo campaign send!
    if (inc.entity_type === 'zalo_campaign' && inc.entity_id && (!isTestEnv || isUuidString(inc.entity_id))) {
      const liveCamp = await zaloRepo.getCampaign(inc.entity_id);
      if (
        !liveCamp ||
        ['paused', 'cancelled', 'pending_approval', 'draft'].includes(String(liveCamp.status || '').toLowerCase()) ||
        (inc.approval_id && liveCamp.approval_id && liveCamp.approval_id !== inc.approval_id)
      ) {
        return {
          snapshot: null,
          accountPaused: true,
          pauseReason: `Chiến dịch Zalo đang ở trạng thái "${liveCamp?.status || 'missing'}" hoặc đã thay đổi phê duyệt — chặn thực thi lại.`,
        };
      }
    }
    return {
      snapshot: buildExecutionSnapshot({
        action: String(ctx.action || inc.action || 'zalo.direct_message'),
        channel: 'zalo',
        entityType: inc.entity_type || undefined,
        entityId: inc.entity_id || undefined,
        senderAccountId: inc.sender_account_id,
        targetIds: [String(ctx.threadId || ctx.userId || ctx.phone || inc.target_id)],
        contentText: String(ctx.content ?? ctx.message ?? ''),
        mediaRefs: Array.isArray(ctx.filePaths) ? ctx.filePaths.map(String) : [],
      }),
    };
  }

  return { snapshot: null };
}

/**
 * Records a new incident (durable: uses PostgreSQL TX or falls back to `execution_incident_outbox`
 * rather than silently swallowing errors!).
 */
export async function recordExecutionIncident(input: {
  companyId: string;
  idempotencyKey?: string;
  idempotencyId?: string | null;
  channel: ExecutionChannel;
  action: string;
  taskId?: string | null;
  approvalId?: string | null;
  entityType?: string;
  entityId?: string;
  senderAccountId?: string;
  targetId?: string;
  attemptNo?: number;
  executionState: ExecutionLifecycleState;
  severity?: 'low' | 'medium' | 'high' | 'critical';
  reasonCode: string;
  summary: string;
  evidence?: Record<string, unknown>;
  sourceApprovalDigest?: string;
}): Promise<ExecutionIncidentRecord> {
  const mode = assertStorageAvailable();
  const safeSummary = redactSensitiveString(input.summary).slice(0, 1000);
  const safeEvidence = redactRecord(input.evidence);

  if (mode === 'postgres') {
    const client = await getPool().connect();
    try {
      await client.query('BEGIN');
      const ins = await client.query<Record<string, unknown>>(
        `INSERT INTO public.execution_incidents
          (company_id, idempotency_id, idempotency_key, channel, action, task_id, approval_id,
           entity_type, entity_id, sender_account_id, target_id, attempt_no, execution_state,
           incident_status, severity, reason_code, summary, evidence_json, source_approval_digest)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'open',$14,$15,$16,$17::jsonb,$18)
         RETURNING *`,
        [
          input.companyId,
          isUuidString(input.idempotencyId) ? input.idempotencyId : null,
          String(input.idempotencyKey || ''),
          input.channel,
          input.action,
          isUuidString(input.taskId) ? input.taskId : null,
          isUuidString(input.approvalId) ? input.approvalId : null,
          String(input.entityType || ''),
          String(input.entityId || ''),
          String(input.senderAccountId || ''),
          String(input.targetId || ''),
          Number(input.attemptNo || 1),
          input.executionState,
          input.severity || 'high',
          input.reasonCode,
          safeSummary,
          JSON.stringify(safeEvidence),
          String(input.sourceApprovalDigest || ''),
        ],
      );
      const inc = normalizeIncidentRow(ins.rows[0]);
      await client.query(
        `INSERT INTO public.execution_incident_audit_logs
          (company_id, incident_id, actor_id, actor_name, actor_role, action, previous_status, next_status, note, metadata)
         VALUES ($1,$2,'system','Execution Control Engine','system','incident_created','','open',$3,$4::jsonb)`,
        [
          input.companyId,
          inc.id,
          safeSummary,
          JSON.stringify({ reason_code: input.reasonCode, execution_state: input.executionState }),
        ],
      );
      await client.query('COMMIT');
      return toPublicIncidentDto(inc);
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      // Durable recovery fallback: attempt to persist in `execution_incident_outbox` before propagating error!
      await getPool()
        .query(
          `INSERT INTO public.execution_incident_outbox (company_id, payload_json, status, last_error)
           VALUES ($1, $2::jsonb, 'pending', $3)`,
          [
            input.companyId,
            JSON.stringify({ ...input, summary: safeSummary, evidence: safeEvidence }),
            redactSensitiveString(err instanceof Error ? err.message : String(err)).slice(0, 500),
          ],
        )
        .catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  const nowIso = new Date().toISOString();
  const id = crypto.randomUUID();
  const inc: ExecutionIncidentRecord = {
    id,
    company_id: input.companyId,
    idempotency_id: input.idempotencyId ?? null,
    idempotency_key: String(input.idempotencyKey || ''),
    channel: input.channel,
    action: input.action,
    task_id: input.taskId ?? null,
    approval_id: input.approvalId ?? null,
    entity_type: String(input.entityType || ''),
    entity_id: String(input.entityId || ''),
    sender_account_id: String(input.senderAccountId || ''),
    target_id: String(input.targetId || ''),
    attempt_no: Number(input.attemptNo || 1),
    execution_state: input.executionState,
    execution_mode: resolveCurrentExecutionMode(),
    incident_status: 'open',
    severity: input.severity || 'high',
    reason_code: input.reasonCode,
    summary: safeSummary,
    evidence_json: safeEvidence,
    reconciliation_evidence_type: '',
    reconciliation_evidence_ref: '',
    reconciliation_evidence_json: {},
    reconciliation_evidence_digest: '',
    canonical_occurrence_key: '',
    verification_source: '',
    source_approval_digest: String(input.sourceApprovalDigest || ''),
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
  memoryExecutionControlStore.incidents.set(id, inc);
  memoryExecutionControlStore.auditLogs.push({
    id: crypto.randomUUID(),
    company_id: input.companyId,
    incident_id: id,
    actor_id: 'system',
    actor_name: 'Execution Control Engine',
    actor_role: 'system',
    action: 'incident_created',
    previous_status: '',
    next_status: 'open',
    note: safeSummary,
    metadata: { reason_code: input.reasonCode, execution_state: input.executionState },
    created_at: nowIso,
  });
  return toPublicIncidentDto(inc);
}

export async function listIncidents(
  companyId: string,
  filter?: { status?: string; channel?: string; limit?: number },
): Promise<{
  incidents: ExecutionIncidentRecord[];
  summary: {
    total: number;
    open: number;
    reconciled_not_sent: number;
    retry_approved: number;
    reconciled_sent: number;
    cancelled: number;
  };
}> {
  const mode = assertStorageAvailable();
  const limit = Math.min(Math.max(Number(filter?.limit || 100), 1), 300);

  if (mode === 'postgres') {
    const conds = ['company_id = $1'];
    const params: unknown[] = [companyId];
    if (filter?.status && filter.status !== 'all') {
      params.push(filter.status);
      conds.push(`incident_status = $${params.length}`);
    }
    if (filter?.channel && filter.channel !== 'all') {
      params.push(filter.channel);
      conds.push(`channel = $${params.length}`);
    }
    params.push(limit);
    const [listRes, countRes] = await Promise.all([
      getPool().query<Record<string, unknown>>(
        `SELECT * FROM public.execution_incidents
          WHERE ${conds.join(' AND ')}
          ORDER BY created_at DESC
          LIMIT $${params.length}`,
        params,
      ),
      getPool().query<{ incident_status: string; cnt: string }>(
        `SELECT incident_status, COUNT(*)::text AS cnt
           FROM public.execution_incidents
          WHERE company_id = $1
          GROUP BY incident_status`,
        [companyId],
      ),
    ]);

    const counts = new Map<string, number>();
    for (const r of countRes.rows) counts.set(r.incident_status, Number(r.cnt || 0));
    const open = counts.get('open') || 0;
    const reconciled_not_sent = counts.get('reconciled_not_sent') || 0;
    const retry_approved = counts.get('retry_approved') || 0;
    const reconciled_sent = (counts.get('reconciled_sent') || 0) + (counts.get('resolved') || 0);
    const cancelled = counts.get('cancelled') || 0;

    return {
      incidents: listRes.rows.map((row) => toPublicIncidentDto(normalizeIncidentRow(row))),
      summary: {
        total: open + reconciled_not_sent + retry_approved + reconciled_sent + cancelled,
        open,
        reconciled_not_sent,
        retry_approved,
        reconciled_sent,
        cancelled,
      },
    };
  }

  const all = Array.from(memoryExecutionControlStore.incidents.values())
    .filter((i) => i.company_id === companyId)
    .sort((a, b) => b.created_at.localeCompare(a.created_at));
  const filtered = all
    .filter((i) => (!filter?.status || filter.status === 'all' ? true : i.incident_status === filter.status))
    .filter((i) => (!filter?.channel || filter.channel === 'all' ? true : i.channel === filter.channel))
    .slice(0, limit)
    .map(toPublicIncidentDto);

  const open = all.filter((i) => i.incident_status === 'open').length;
  const reconciled_not_sent = all.filter((i) => i.incident_status === 'reconciled_not_sent').length;
  const retry_approved = all.filter((i) => i.incident_status === 'retry_approved').length;
  const reconciled_sent = all.filter((i) => i.incident_status === 'reconciled_sent' || i.incident_status === 'resolved').length;
  const cancelled = all.filter((i) => i.incident_status === 'cancelled').length;

  return {
    incidents: filtered,
    summary: {
      total: all.length,
      open,
      reconciled_not_sent,
      retry_approved,
      reconciled_sent,
      cancelled,
    },
  };
}

async function getIncidentDetailInternal(
  companyId: string,
  incidentId: string,
): Promise<{
  incident: ExecutionIncidentRecord;
  idempotency_record: ExecutionIdempotencyRecord | null;
  audit_logs: ExecutionIncidentAuditRecord[];
}> {
  const mode = assertStorageAvailable();
  if (mode === 'postgres') {
    const incRes = await getPool().query<Record<string, unknown>>(
      `SELECT * FROM public.execution_incidents WHERE company_id=$1 AND id=$2 LIMIT 1`,
      [companyId, incidentId],
    );
    if (!incRes.rows[0]) {
      throw new AppError('Không tìm thấy sự cố thực thi trong phạm vi doanh nghiệp.', 404, 'NOT_FOUND');
    }
    const incident = normalizeIncidentRow(incRes.rows[0]);
    // H05: Sequential queries (NEVER Promise.all on 2 separate pool connections -> prevents pool.max=1 deadlock!)
    const idem = incident.idempotency_key
      ? await getExecutionIdempotencyRecord(companyId, incident.idempotency_key)
      : null;
    const logsRes = await getPool().query<Record<string, unknown>>(
      `SELECT * FROM public.execution_incident_audit_logs
        WHERE company_id=$1 AND incident_id=$2
        ORDER BY created_at ASC`,
      [companyId, incidentId],
    );
    return {
      incident,
      idempotency_record: idem,
      audit_logs: logsRes.rows.map((r) => normalizeAuditRow(r)),
    };
  }

  const found = memoryExecutionControlStore.incidents.get(incidentId);
  if (!found || found.company_id !== companyId) {
    throw new AppError('Không tìm thấy sự cố thực thi trong phạm vi doanh nghiệp.', 404, 'NOT_FOUND');
  }
  const idem = found.idempotency_key
    ? await getExecutionIdempotencyRecord(companyId, found.idempotency_key)
    : null;
  const logs = memoryExecutionControlStore.auditLogs.filter(
    (l) => l.company_id === companyId && l.incident_id === incidentId,
  );
  return {
    incident: { ...found },
    idempotency_record: idem,
    audit_logs: logs,
  };
}

export async function getIncidentDetail(
  companyId: string,
  incidentId: string,
): Promise<{
  incident: ExecutionIncidentRecord;
  idempotency_record: PublicIdempotencyDto | null;
  audit_logs: ExecutionIncidentAuditRecord[];
}> {
  const raw = await getIncidentDetailInternal(companyId, incidentId);
  return {
    incident: toPublicIncidentDto(raw.incident),
    idempotency_record: raw.idempotency_record ? toPublicIdempotencyDto(raw.idempotency_record) : null,
    audit_logs: raw.audit_logs.map(toPublicAuditDto),
  };
}

/**
 * B08.1 Hardening (Section 2): Director reconciles an incident with MANDATORY provider evidence
 * (except for terminal `cancel`). Strictly bound to `attempt_no` so old incidents CANNOT mutate
 * newer attempts; `cancel` marks ledger permanently cancelled; `confirmed_not_sent` atomically
 * refunds ONLY that attempt's proven-unused reservations!
 */
export async function reconcileIncident(params: {
  companyId: string;
  incidentId: string;
  actor: IncidentActor;
  decision: 'confirmed_sent' | 'confirmed_not_sent' | 'cancel';
  note: string;
  evidence?: ReconciliationEvidenceInput | null;
  /** G07: ONLY server-produced branded proof may elevate verification_source to `provider_api_verified`! */
  serverProviderProof?: ServerVerifiedProviderProof | null;
  externalId?: string;
  resultUrl?: string;
}): Promise<{ incident: ExecutionIncidentRecord; audit_log: ExecutionIncidentAuditRecord }> {
  assertDirectorActor(params.actor, params.companyId);
  const note = redactSensitiveString(String(params.note || '').trim());
  if (!note) {
    throw new AppError('Vui lòng ghi rõ ghi chú xác minh đối soát.', 400, 'RECONCILE_NOTE_REQUIRED');
  }
  validateReconciliationEvidence(params.decision, params.evidence, params.externalId, params.resultUrl, {
    serverProviderProof: params.serverProviderProof,
  });
  const safeExtId = redactSensitiveString(String(params.serverProviderProof?.external_id || params.externalId || '').trim());
  const safeResUrl = redactSensitiveString(String(params.serverProviderProof?.result_url || params.resultUrl || '').trim());
  const currentExecMode = resolveCurrentExecutionMode();

  const nextIncidentStatus: IncidentStatus =
    params.decision === 'confirmed_sent'
      ? 'reconciled_sent'
      : params.decision === 'confirmed_not_sent'
        ? 'reconciled_not_sent'
        : 'cancelled';
  const nextIdemReconciled =
    params.decision === 'confirmed_sent'
      ? 'confirmed_sent'
      : params.decision === 'confirmed_not_sent'
        ? 'confirmed_not_sent'
        : 'cancelled';
  const auditAction =
    params.decision === 'confirmed_sent'
      ? 'reconciled_sent'
      : params.decision === 'confirmed_not_sent'
        ? 'reconciled_not_sent'
        : 'incident_cancelled';

  const mode = assertStorageAvailable();
  if (mode === 'postgres') {
    const client: PoolClient = await getPool().connect();
    try {
      await client.query('BEGIN');
      await stampPgEngineCompatVersion(client);

      // H03: CANONICAL LOCK ORDER across ALL entrypoints:
      //      1. execution_idempotency_records -> 2. execution_incidents -> 3. execution_retry_grants -> 4. quota
      const preMeta = await client.query<{ idempotency_key: string; idempotency_id: string | null }>(
        `SELECT idempotency_key, idempotency_id FROM public.execution_incidents WHERE company_id=$1 AND id=$2 LIMIT 1`,
        [params.companyId, params.incidentId],
      );
      if (!preMeta.rows[0]) {
        await client.query('ROLLBACK');
        throw new AppError('Không tìm thấy sự cố thực thi.', 404, 'NOT_FOUND');
      }

      // Lock table 1 (`execution_idempotency_records`) FIRST!
      let ledger: Record<string, unknown> | undefined;
      if (preMeta.rows[0].idempotency_key) {
        const lSel = await client.query<Record<string, unknown>>(
          `SELECT id, status, attempt_no, execution_generation, is_cancelled, reconciled_status, execution_mode, legacy_quarantine_reason
             FROM public.execution_idempotency_records
            WHERE company_id=$1 AND idempotency_key=$2
            FOR UPDATE`,
          [params.companyId, preMeta.rows[0].idempotency_key],
        );
        ledger = lSel.rows[0];
      }

      // Lock table 2 (`execution_incidents`) SECOND!
      const sel = await client.query<Record<string, unknown>>(
        `SELECT * FROM public.execution_incidents WHERE company_id=$1 AND id=$2 FOR UPDATE`,
        [params.companyId, params.incidentId],
      );
      if (!sel.rows[0]) {
        await client.query('ROLLBACK');
        throw new AppError('Không tìm thấy sự cố thực thi.', 404, 'NOT_FOUND');
      }
      const cur = normalizeIncidentRow(sel.rows[0]);

      // H04: Sample fresh DB `clock_timestamp()` AFTER row locks are held!
      const nowRes = await client.query<{ db_now: string | Date }>(`SELECT clock_timestamp() AS db_now`);
      const nowMs =
        nowRes.rows[0]?.db_now instanceof Date
          ? nowRes.rows[0].db_now.getTime()
          : new Date(String(nowRes.rows[0]?.db_now || Date.now())).getTime();
      const nowIso = new Date(nowMs).toISOString();

      if (['reconciled_sent', 'resolved', 'cancelled'].includes(cur.incident_status)) {
        await client.query('ROLLBACK');
        throw new AppError(`Sự cố đã đóng (${cur.incident_status}), không thể đối soát lại.`, 409, 'INVALID_STATE');
      }

      // G02 & G07: Strict execution_mode guard — Sandbox/DRY_RUN MUST NEVER reconcile or cancel a real incident!
      if (currentExecMode === 'simulated' && cur.execution_mode !== 'simulated') {
        await client.query('ROLLBACK');
        throw new AppError(
          'Môi trường mô phỏng/Sandbox không được phép đối soát hoặc hủy sự cố vận hành thực tế (SIMULATION_CANNOT_MUTATE_REAL_INCIDENT).',
          409,
          'SIMULATION_CANNOT_MUTATE_REAL_INCIDENT',
        );
      }
      if (currentExecMode === 'real' && cur.execution_mode === 'simulated') {
        await client.query('ROLLBACK');
        throw new AppError(
          'Môi trường thực tế không được dùng sự cố mô phỏng làm đối soát thật (SIMULATED_INCIDENT_MODE_MISMATCH).',
          409,
          'SIMULATED_INCIDENT_MODE_MISMATCH',
        );
      }

      const validatedProof = validateReconciliationEvidence(
        params.decision,
        params.evidence,
        params.externalId,
        params.resultUrl,
        {
          incidentCreatedAt: cur.created_at,
          nowMs,
          incident: cur,
          serverProviderProof: params.serverProviderProof,
        },
      );

      // Re-verify locked ledger row (attempt-level + mode + quarantine fencing!)
      if (ledger) {
        const ledgerMode = String(ledger.execution_mode || 'real');
        const ledgerQuarantine = String(ledger.legacy_quarantine_reason || '');
        if (ledgerQuarantine && params.decision !== 'cancel') {
          await client.query('ROLLBACK');
          throw new AppError(
            `Bản ghi thực thi đang bị cách ly (${ledgerQuarantine}) — chỉ cho phép hủy (cancel) kèm audit.`,
            409,
            'LEGACY_ROW_QUARANTINED',
          );
        }
        if (currentExecMode === 'simulated' && ledgerMode !== 'simulated') {
          await client.query('ROLLBACK');
          throw new AppError(
            'Môi trường mô phỏng không được phép tác động ledger thực tế (SIMULATION_CANNOT_MUTATE_REAL_INCIDENT).',
            409,
            'SIMULATION_CANNOT_MUTATE_REAL_INCIDENT',
          );
        }
        if (Boolean(ledger.is_cancelled) || String(ledger.reconciled_status || '') === 'cancelled') {
          await client.query('ROLLBACK');
          throw new AppError('Lệnh thực thi đã bị hủy vĩnh viễn — không thể đối soát lại.', 409, 'EXECUTION_CANCELLED');
        }
        if (
          Number(ledger.attempt_no) !== Number(cur.attempt_no) ||
          !['unknown_result', 'pending_reconciliation'].includes(String(ledger.status || ''))
        ) {
          await client.query('ROLLBACK');
          throw new AppError(
            `Sự cố thuộc lượt #${cur.attempt_no} đã cũ (ledger hiện tại đang ở lượt #${ledger.attempt_no}, trạng thái "${ledger.status}") — cấm sửa đổi lượt mới.`,
            409,
            'STALE_INCIDENT_ATTEMPT_MISMATCH',
          );
        }
      }

      const nextExecState: ExecutionLifecycleState =
        params.decision === 'confirmed_sent' ? 'succeeded' : cur.execution_state;
      const mergedEvidence = redactRecord({
        ...cur.evidence_json,
        reconciliation_decision: params.decision,
        reconciliation_proof: validatedProof.json,
      });

      const updInc = await client.query<Record<string, unknown>>(
        `UPDATE public.execution_incidents
            SET incident_status=$2,
                execution_state=$3,
                reconciled_by_id=$4,
                reconciled_by_name=$5,
                reconciled_at=$6,
                reconciled_note=$7,
                evidence_json=$8::jsonb,
                reconciliation_evidence_type=$9,
                reconciliation_evidence_ref=$10,
                reconciliation_evidence_json=$11::jsonb,
                reconciliation_evidence_digest=$12,
                verification_source=$13,
                updated_at=NOW()
          WHERE id=$1
          RETURNING *`,
        [
          cur.id,
          nextIncidentStatus,
          nextExecState,
          params.actor.id,
          params.actor.name,
          nowIso,
          note.slice(0, 1000),
          JSON.stringify(mergedEvidence),
          validatedProof.type,
          validatedProof.ref,
          JSON.stringify(validatedProof.json),
          validatedProof.evidenceDigest,
          validatedProof.verificationSource,
        ],
      );

      if (cur.idempotency_key) {
        if (params.decision === 'confirmed_sent') {
          await client.query(
            `UPDATE public.execution_idempotency_records
                SET status='succeeded',
                    reconciled_status='confirmed_sent',
                    reconciled_by_id=$3,
                    reconciled_by_name=$4,
                    reconciled_at=$5,
                    reconciled_note=$6,
                    external_id=COALESCE(NULLIF($7, ''), external_id),
                    result_url=COALESCE(NULLIF($8, ''), result_url),
                    updated_at=NOW()
              WHERE company_id=$1 AND idempotency_key=$2 AND attempt_no=$9`,
            [
              params.companyId,
              cur.idempotency_key,
              params.actor.id,
              params.actor.name,
              nowIso,
              note.slice(0, 1000),
              safeExtId,
              safeResUrl,
              cur.attempt_no,
            ],
          );
          await client.query(
            `UPDATE public.execution_retry_grants SET status='revoked'
              WHERE company_id=$1 AND idempotency_key=$2 AND status='active'`,
            [params.companyId, cur.idempotency_key],
          );
        } else if (params.decision === 'cancel') {
          await client.query(
            `UPDATE public.execution_idempotency_records
                SET is_cancelled=TRUE,
                    reconciled_status='cancelled',
                    reconciled_by_id=$3,
                    reconciled_by_name=$4,
                    reconciled_at=$5,
                    reconciled_note=$6,
                    retry_authorized_by_id='',
                    retry_authorized_by_name='',
                    retry_authorized_at=NULL,
                    updated_at=NOW()
              WHERE company_id=$1 AND idempotency_key=$2 AND attempt_no=$7`,
            [
              params.companyId,
              cur.idempotency_key,
              params.actor.id,
              params.actor.name,
              nowIso,
              note.slice(0, 1000),
              cur.attempt_no,
            ],
          );
          await client.query(
            `UPDATE public.execution_retry_grants SET status='revoked'
              WHERE company_id=$1 AND idempotency_key=$2 AND status='active'`,
            [params.companyId, cur.idempotency_key],
          );
        } else {
          // confirmed_not_sent with verified provider proof -> atomically release this attempt's unused reservations!
          await refundExecutionAttemptReservationsInPgTx(
            client,
            params.companyId,
            cur.idempotency_key,
            cur.attempt_no,
            'reconciled_confirmed_not_sent',
          );
          await client.query(
            `UPDATE public.execution_idempotency_records
                SET quota_charged=FALSE,
                    reconciled_status='confirmed_not_sent',
                    reconciled_by_id=$3,
                    reconciled_by_name=$4,
                    reconciled_at=$5,
                    reconciled_note=$6,
                    updated_at=NOW()
              WHERE company_id=$1 AND idempotency_key=$2 AND attempt_no=$7`,
            [
              params.companyId,
              cur.idempotency_key,
              params.actor.id,
              params.actor.name,
              nowIso,
              note.slice(0, 1000),
              cur.attempt_no,
            ],
          );
        }
      }

      // H07 + I02: MANDATORY append-only immutable evidence persistence on PostgreSQL (NEVER silently skip if missing!)
      await client.query(
        `INSERT INTO public.execution_reconciliation_evidences
          (company_id, incident_id, idempotency_id, idempotency_key, canonical_occurrence_key,
           execution_mode, attempt_no, execution_generation, channel, sender_account_id, target_id,
           decision, verification_source, evidence_type, provider_check_ref, provider_status,
           checked_at, verified_external_id, verified_result_url, evidence_payload_json,
           evidence_digest, actor_id, actor_name)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20::jsonb,$21,$22,$23)`,
        [
          params.companyId,
          cur.id,
          cur.idempotency_id && isUuidString(cur.idempotency_id) ? cur.idempotency_id : null,
          cur.idempotency_key,
          cur.canonical_occurrence_key || '',
          cur.execution_mode || 'real',
          cur.attempt_no,
          ledger ? Number(ledger.execution_generation || 1) : 1,
          cur.channel,
          cur.sender_account_id,
          cur.target_id,
          params.decision,
          validatedProof.verificationSource,
          validatedProof.type,
          validatedProof.ref,
          String(validatedProof.json.provider_status || ''),
          validatedProof.json.checked_at ? String(validatedProof.json.checked_at) : null,
          safeExtId,
          safeResUrl,
          JSON.stringify(validatedProof.json),
          validatedProof.evidenceDigest,
          params.actor.id,
          params.actor.name,
        ],
      );

      const audIns = await client.query<Record<string, unknown>>(
        `INSERT INTO public.execution_incident_audit_logs
          (company_id, incident_id, actor_id, actor_name, actor_role, action, previous_status, next_status, note, metadata)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb)
         RETURNING *`,
        [
          params.companyId,
          cur.id,
          params.actor.id,
          params.actor.name,
          params.actor.role,
          auditAction,
          cur.incident_status,
          nextIncidentStatus,
          note.slice(0, 1000),
          JSON.stringify(
            redactRecord({
              decision: params.decision,
              attempt_no: cur.attempt_no,
              evidence_type: validatedProof.type,
              provider_check_ref: validatedProof.ref,
              external_id: safeExtId,
              result_url: safeResUrl,
            }),
          ),
        ],
      );
      await client.query('COMMIT');
      return {
        incident: toPublicIncidentDto(normalizeIncidentRow(updInc.rows[0])),
        audit_log: toPublicAuditDto(normalizeAuditRow(audIns.rows[0])),
      };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  // Isolated test memory path
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const cur = memoryExecutionControlStore.incidents.get(params.incidentId);
  if (!cur || cur.company_id !== params.companyId) {
    throw new AppError('Không tìm thấy sự cố thực thi.', 404, 'NOT_FOUND');
  }
  if (['reconciled_sent', 'resolved', 'cancelled'].includes(cur.incident_status)) {
    throw new AppError(`Sự cố đã đóng (${cur.incident_status}), không thể đối soát lại.`, 409, 'INVALID_STATE');
  }
  if (currentExecMode === 'simulated' && cur.execution_mode !== 'simulated') {
    throw new AppError(
      'Môi trường mô phỏng/Sandbox không được phép đối soát hoặc hủy sự cố vận hành thực tế (SIMULATION_CANNOT_MUTATE_REAL_INCIDENT).',
      409,
      'SIMULATION_CANNOT_MUTATE_REAL_INCIDENT',
    );
  }
  if (currentExecMode === 'real' && cur.execution_mode === 'simulated') {
    throw new AppError(
      'Môi trường thực tế không được dùng sự cố mô phỏng làm đối soát thật.',
      409,
      'SIMULATED_INCIDENT_MODE_MISMATCH',
    );
  }
  const validatedProof = validateReconciliationEvidence(
    params.decision,
    params.evidence,
    params.externalId,
    params.resultUrl,
    {
      incidentCreatedAt: cur.created_at,
      nowMs,
      incident: cur,
      serverProviderProof: params.serverProviderProof,
    },
  );
  const rec = cur.idempotency_key
    ? memoryExecutionControlStore.records.get(
        memoryExecutionControlStore.recordKey(params.companyId, cur.idempotency_key),
      )
    : undefined;
  if (rec) {
    if (rec.is_cancelled || rec.reconciled_status === 'cancelled') {
      throw new AppError('Lệnh thực thi đã bị hủy vĩnh viễn.', 409, 'EXECUTION_CANCELLED');
    }
    if (rec.attempt_no !== cur.attempt_no || !['unknown_result', 'pending_reconciliation'].includes(rec.status)) {
      throw new AppError(
        `Sự cố lượt #${cur.attempt_no} đã cũ so với ledger lượt #${rec.attempt_no}.`,
        409,
        'STALE_INCIDENT_ATTEMPT_MISMATCH',
      );
    }
  }

  const prevStatus = cur.incident_status;
  cur.incident_status = nextIncidentStatus;
  if (params.decision === 'confirmed_sent') cur.execution_state = 'succeeded';
  cur.reconciled_by_id = params.actor.id;
  cur.reconciled_by_name = params.actor.name;
  cur.reconciled_at = nowIso;
  cur.reconciled_note = note;
  cur.reconciliation_evidence_type = validatedProof.type;
  cur.reconciliation_evidence_ref = validatedProof.ref;
  cur.reconciliation_evidence_json = validatedProof.json;
  cur.reconciliation_evidence_digest = validatedProof.evidenceDigest;
  cur.verification_source = validatedProof.verificationSource;
  cur.evidence_json = redactRecord({
    ...cur.evidence_json,
    reconciliation_decision: params.decision,
    reconciliation_proof: validatedProof.json,
  });
  cur.updated_at = nowIso;

  if (rec) {
    if (params.decision === 'confirmed_sent') {
      rec.status = 'succeeded';
      if (safeExtId) rec.external_id = safeExtId;
      if (safeResUrl) rec.result_url = safeResUrl;
    } else if (params.decision === 'cancel') {
      rec.is_cancelled = true;
      rec.retry_authorized_by_id = '';
      rec.retry_authorized_by_name = '';
      rec.retry_authorized_at = null;
    } else {
      refundExecutionAttemptReservationsInMemory(
        params.companyId,
        rec.idempotency_key,
        cur.attempt_no,
        'reconciled_confirmed_not_sent',
      );
      rec.quota_charged = false;
    }
    rec.reconciled_status = nextIdemReconciled;
    rec.reconciled_by_id = params.actor.id;
    rec.reconciled_by_name = params.actor.name;
    rec.reconciled_at = nowIso;
    rec.reconciled_note = note;
    rec.updated_at = nowIso;

    if (params.decision !== 'confirmed_not_sent') {
      for (const g of memoryExecutionControlStore.retryGrants.values()) {
        if (g.company_id === params.companyId && g.idempotency_key === rec.idempotency_key && g.status === 'active') {
          g.status = 'revoked';
        }
      }
    }
  }

  const auditLog: ExecutionIncidentAuditRecord = {
    id: crypto.randomUUID(),
    company_id: params.companyId,
    incident_id: cur.id,
    actor_id: params.actor.id,
    actor_name: params.actor.name,
    actor_role: params.actor.role,
    action: auditAction,
    previous_status: prevStatus,
    next_status: nextIncidentStatus,
    note,
    metadata: redactRecord({
      decision: params.decision,
      attempt_no: cur.attempt_no,
      evidence_type: validatedProof.type,
      provider_check_ref: validatedProof.ref,
      external_id: safeExtId,
      result_url: safeResUrl,
    }),
    created_at: nowIso,
  };
  memoryExecutionControlStore.auditLogs.push(auditLog);
  return { incident: toPublicIncidentDto(cur), audit_log: toPublicAuditDto(auditLog) };
}

/**
 * B08.1 Hardening (Section 2): Director authorizes a SINGLE-USE retry grant ONLY after:
 * 1) Reconciled as `confirmed_not_sent` with valid provider proof on the CURRENT attempt,
 * 2) Ledger is NOT cancelled and NOT superseded by a newer attempt,
 * 3) Live Emergency Stop is verified `inactive`,
 * 4) Live Channel & Account are NOT paused,
 * 5) LIVE current snapshot (rebuilt from current entity!) still matches approved snapshot & Policy Engine `ALLOW`!
 */
export async function authorizeIncidentRetry(params: {
  companyId: string;
  incidentId: string;
  actor: IncidentActor;
  note?: string;
  approvedRecordOverride?: StoredApprovalRecord | null;
  currentSnapshotOverride?: ApprovalExecutionSnapshot | null;
}): Promise<{
  incident: ExecutionIncidentRecord;
  audit_log: ExecutionIncidentAuditRecord;
  retry_grant_id: string;
}> {
  assertDirectorActor(params.actor, params.companyId);

  const detail = await getIncidentDetailInternal(params.companyId, params.incidentId);
  const inc = detail.incident;
  const idem = detail.idempotency_record;
  const currentExecMode = resolveCurrentExecutionMode();

  // G02: Strict mode guard on retry authorization
  if (currentExecMode === 'simulated' && (inc.execution_mode !== 'simulated' || (idem && idem.execution_mode !== 'simulated'))) {
    throw new AppError(
      'Môi trường mô phỏng/Sandbox không được phép cấp quyền thực thi lại cho sự cố vận hành thực tế (SIMULATION_CANNOT_MUTATE_REAL_INCIDENT).',
      409,
      'SIMULATION_CANNOT_MUTATE_REAL_INCIDENT',
    );
  }
  if (currentExecMode === 'real' && (inc.execution_mode === 'simulated' || idem?.execution_mode === 'simulated')) {
    throw new AppError(
      'Không được cấp quyền thực thi thật từ sự cố mô phỏng (SIMULATED_INCIDENT_MODE_MISMATCH).',
      409,
      'SIMULATED_INCIDENT_MODE_MISMATCH',
    );
  }

  if (idem?.legacy_quarantine_reason || idem?.execution_mode === 'legacy_unknown' || inc.execution_mode === 'legacy_unknown') {
    throw new AppError(
      `Bản ghi đang bị cách ly (${idem?.legacy_quarantine_reason || 'legacy_unknown'}) — không được cấp quyền thực thi lại.`,
      409,
      idem?.legacy_quarantine_reason ? 'LEGACY_ROW_QUARANTINED' : 'LEGACY_MODE_AMBIGUOUS_QUARANTINED',
    );
  }
  const killChkAuth = await assertRollbackKillSwitchInactive();
  if (!killChkAuth.ok) {
    throw new AppError(killChkAuth.message, 503, killChkAuth.reason_code);
  }

  if (idem?.is_cancelled || inc.incident_status === 'cancelled') {
    throw new AppError('Sự cố đã bị hủy vĩnh viễn — không được phép cấp quyền thực thi lại.', 409, 'EXECUTION_CANCELLED');
  }
  if (inc.incident_status !== 'reconciled_not_sent') {
    throw new AppError(
      `Chỉ được cấp phép thực thi lại sau khi Giám đốc đã đối soát có bằng chứng xác nhận "chưa gửi thành công" (trạng thái hiện tại: ${inc.incident_status}).`,
      409,
      'RECONCILIATION_REQUIRED',
    );
  }
  if (!inc.reconciliation_evidence_type || !inc.reconciliation_evidence_ref) {
    throw new AppError(
      'Sự cố thiếu bằng chứng đối soát từ nhà cung cấp — không thể cấp phép chạy lại.',
      409,
      'RECONCILIATION_PROOF_REQUIRED',
    );
  }
  if (idem) {
    if (idem.attempt_no !== inc.attempt_no || !['unknown_result', 'pending_reconciliation'].includes(idem.status)) {
      throw new AppError(
        `Sự cố lượt #${inc.attempt_no} đã cũ so với trạng thái ledger hiện tại (lượt #${idem.attempt_no}, ${idem.status}).`,
        409,
        'STALE_INCIDENT_ATTEMPT_MISMATCH',
      );
    }
    if (idem.reconciled_status !== 'confirmed_not_sent') {
      throw new AppError(
        'Bản ghi thực thi chưa có xác nhận đối soát confirmed_not_sent — không được phép chạy lại.',
        409,
        'RECONCILIATION_REQUIRED',
      );
    }
  }

  // Precondition 2: Live Emergency Stop MUST be verified inactive!
  const emergency = await readEmergencyStopState();
  if (emergency.state === 'active') {
    throw new AppError('Đang bật Chế độ Dừng khẩn cấp — không được phép cấp quyền thực thi lại.', 409, 'EMERGENCY_STOP_ACTIVE');
  }
  if (emergency.state === 'unverified') {
    throw new AppError('Không xác minh được trạng thái Dừng khẩn cấp — chặn cấp quyền thực thi lại.', 503, 'EMERGENCY_STATE_UNVERIFIED');
  }

  // Precondition 3: Live Channel Pause check!
  const pauseChk = await checkChannelPausedState(inc.channel);
  if (pauseChk.paused) {
    throw new AppError(pauseChk.reason || 'Kênh đang tạm dừng.', 409, 'CHANNEL_PAUSED');
  }

  // Precondition 4: Rebuild LIVE current snapshot & verify Policy Engine + Approval!
  let approvedRec: StoredApprovalRecord | null = null;
  if (inc.approval_id) {
    try {
      approvedRec = await resolveStoredApprovalRecord(inc.approval_id, params.approvedRecordOverride);
    } catch (err) {
      throw new AppError(
        `Không đọc được bản phê duyệt từ cơ sở dữ liệu (${redactSensitiveString(err instanceof Error ? err.message : String(err))}) — chặn cấp quyền chạy lại.`,
        503,
        'POLICY_LOOKUP_ERROR',
      );
    }
    if (!approvedRec || approvedRec.status !== 'approved') {
      throw new AppError(
        `Bản phê duyệt ${inc.approval_id} không còn hiệu lực (${approvedRec?.status || 'missing'}) — cần phê duyệt mới thay vì chạy lại.`,
        409,
        'APPROVAL_REVOKED_OR_INVALID',
      );
    }
  }

  const liveRebuild = await rebuildLiveCurrentSnapshotForIncident(inc, idem, params.currentSnapshotOverride);
  if (liveRebuild.accountPaused) {
    throw new AppError(liveRebuild.pauseReason || 'Tài khoản gửi đang tạm dừng.', 409, 'ACCOUNT_PAUSED');
  }

  // CRITICAL F07 FIX: NEVER reuse approvedRec.snapshot as a proxy for live current state!
  const currentSnapshot = liveRebuild.snapshot;
  if (inc.approval_id && !currentSnapshot) {
    throw new AppError(
      'Không dựng lại được snapshot hiện tại của đối tượng để đối chiếu bản phê duyệt — chặn cấp quyền chạy lại (fail-closed).',
      403,
      'APPROVAL_VERSION_MISMATCH',
    );
  }

  const directorSubject = buildDirectorSubject({
    id: params.actor.id,
    email: `${params.actor.id}@verified`,
    role: 'director',
    name: params.actor.name,
    companyId: params.actor.companyId,
  });
  const policyRes = evaluateExecutionPolicy({
    entryPoint: 'retry',
    action: inc.action || `${inc.channel}.retry`,
    subject: directorSubject,
    resource: {
      companyId: params.companyId,
      resourceOwnerCompanyId: params.companyId,
      taskId: inc.task_id,
      senderAccountId: inc.sender_account_id || 'verified_account',
      targetId: inc.target_id || 'verified_target',
      serverAutonomy: 'red',
    },
    approval: {
      requiresApproval: Boolean(inc.approval_id),
      approvalStatus: approvedRec?.status === 'approved' ? 'approved' : 'none',
      approvalId: inc.approval_id,
      currentSnapshot,
      approvedRecordOverride: approvedRec,
      expectedEntityType: liveRebuild.resolvedEntityType || inc.entity_type || undefined,
      expectedEntityId: liveRebuild.resolvedEntityId || inc.entity_id || undefined,
    },
    emergencyStopState: emergency.state,
  });
  if (policyRes.decision !== 'ALLOW') {
    throw new AppError(
      `Policy Engine từ chối cấp quyền thực thi lại (${policyRes.reason_code}): ${policyRes.message}`,
      403,
      policyRes.reason_code,
    );
  }

  const note = redactSensitiveString(
    String(params.note || 'Giám đốc cấp phép thực thi lại 1 lượt sau khi đối soát có bằng chứng.').trim(),
  );
  const rawGrantToken = `grant_${crypto.randomBytes(24).toString('hex')}`;
  const grantTokenHash = hashGrantToken(rawGrantToken);
  const grantTtlMs = 30 * 60_000;
  const mode = assertStorageAvailable();

  if (mode === 'postgres') {
    const client = await getPool().connect();
    try {
      await client.query('BEGIN');
      await stampPgEngineCompatVersion(client);
      const txGuard = await assertRollbackKillSwitchInactiveWithClient(client);
      if (!txGuard.ok) {
        await client.query('ROLLBACK');
        throw new AppError(txGuard.message, 503, txGuard.reason_code);
      }

      // H03: CANONICAL LOCK ORDER: 1. execution_idempotency_records -> 2. execution_incidents -> 3. execution_retry_grants!
      let idempotencyId = inc.idempotency_id;
      let approvalDigest = inc.source_approval_digest || idem?.approval_digest || '';
      let sourceExecGen = idem?.execution_generation || 1;
      let grantExecMode: ExecutionMode =
        (inc.execution_mode === 'simulated' || idem?.execution_mode === 'simulated') ? 'simulated' : 'real';
      let grantCanonKey = idem?.canonical_occurrence_key || inc.canonical_occurrence_key || '';
      let grantChannel = idem?.channel || inc.channel;
      let grantAction = idem?.action || inc.action;
      let grantTarget = idem?.target_id || inc.target_id;
      let grantSender = idem?.sender_account_id || inc.sender_account_id;

      if (inc.idempotency_key) {
        const lRes = await client.query<{
          id: string;
          attempt_no: number;
          approval_digest: string;
          execution_generation: number;
          execution_mode: string;
          legacy_quarantine_reason: string;
          canonical_occurrence_key: string;
          channel: string;
          action: string;
          target_id: string;
          sender_account_id: string;
        }>(
          `SELECT id, attempt_no, approval_digest, execution_generation, execution_mode,
                  legacy_quarantine_reason, canonical_occurrence_key, channel, action, target_id, sender_account_id
             FROM public.execution_idempotency_records
            WHERE company_id=$1 AND idempotency_key=$2 FOR UPDATE`,
          [params.companyId, inc.idempotency_key],
        );
        if (!lRes.rows[0] || Number(lRes.rows[0].attempt_no) !== Number(inc.attempt_no)) {
          await client.query('ROLLBACK');
          throw new AppError('Ledger đã chuyển sang lượt thực thi khác — hủy cấp quyền retry.', 409, 'STALE_INCIDENT_ATTEMPT_MISMATCH');
        }
        if (lRes.rows[0].legacy_quarantine_reason || lRes.rows[0].execution_mode === 'legacy_unknown') {
          await client.query('ROLLBACK');
          throw new AppError('Bản ghi thực thi đang bị cách ly — không thể cấp quyền retry.', 409, 'LEGACY_ROW_QUARANTINED');
        }
        idempotencyId = lRes.rows[0].id;
        approvalDigest = lRes.rows[0].approval_digest || approvalDigest;
        sourceExecGen = Number(lRes.rows[0].execution_generation || 1);
        grantExecMode = lRes.rows[0].execution_mode === 'simulated' ? 'simulated' : 'real';
        grantCanonKey = lRes.rows[0].canonical_occurrence_key || grantCanonKey;
        grantChannel = (lRes.rows[0].channel as ExecutionChannel) || grantChannel;
        grantAction = lRes.rows[0].action || grantAction;
        grantTarget = lRes.rows[0].target_id || grantTarget;
        grantSender = lRes.rows[0].sender_account_id || grantSender;
      }

      if (!idempotencyId) {
        await client.query('ROLLBACK');
        throw new AppError('Sự cố không liên kết với bản ghi ledger hợp lệ — không thể cấp quyền retry.', 409, 'INVALID_STATE');
      }

      // Lock table 2 (`execution_incidents`) AFTER ledger lock!
      const nowRes = await client.query<{ db_now: string | Date }>(`SELECT clock_timestamp() AS db_now`);
      const nowMs =
        nowRes.rows[0]?.db_now instanceof Date
          ? nowRes.rows[0].db_now.getTime()
          : new Date(String(nowRes.rows[0]?.db_now || Date.now())).getTime();
      const nowIso = new Date(nowMs).toISOString();
      const expIso = new Date(nowMs + grantTtlMs).toISOString();

      const updInc = await client.query<Record<string, unknown>>(
        `UPDATE public.execution_incidents
            SET incident_status='retry_approved',
                retry_authorized_by_id=$2,
                retry_authorized_by_name=$3,
                retry_authorized_at=$4,
                updated_at=clock_timestamp()
          WHERE company_id=$1 AND id=$5 AND incident_status='reconciled_not_sent'
          RETURNING *`,
        [params.companyId, params.actor.id, params.actor.name, nowIso, inc.id],
      );
      if (!updInc.rows[0]) {
        await client.query('ROLLBACK');
        throw new AppError('Trạng thái sự cố đã thay đổi — không thể cấp quyền chạy lại.', 409, 'INVALID_STATE');
      }

      // Update ledger metadata + table 3 (`execution_retry_grants`)
      await client.query(
        `UPDATE public.execution_idempotency_records
            SET retry_authorized_by_id=$3,
                retry_authorized_by_name=$4,
                retry_authorized_at=$5,
                updated_at=clock_timestamp()
          WHERE id=$1 AND attempt_no=$2`,
        [idempotencyId, inc.attempt_no, params.actor.id, params.actor.name, nowIso],
      );
      await client.query(
        `UPDATE public.execution_retry_grants SET status='revoked'
          WHERE company_id=$1 AND idempotency_key=$2 AND status='active'`,
        [params.companyId, inc.idempotency_key],
      );

      const grantIns = await client.query<{ id: string }>(
        `INSERT INTO public.execution_retry_grants
          (company_id, incident_id, idempotency_id, idempotency_key, source_attempt_no,
           source_execution_generation, execution_mode, canonical_occurrence_key, channel,
           action, target_id, sender_account_id, approval_id, approval_digest,
           grant_token_hash, status, authorized_by_id, authorized_by_name, expires_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,'active',$16,$17,$18)
         RETURNING id`,
        [
          params.companyId,
          inc.id,
          idempotencyId,
          inc.idempotency_key,
          inc.attempt_no,
          sourceExecGen,
          grantExecMode,
          grantCanonKey,
          grantChannel,
          grantAction,
          grantTarget,
          grantSender,
          isUuidString(inc.approval_id) ? inc.approval_id : null,
          approvalDigest,
          grantTokenHash,
          params.actor.id,
          params.actor.name,
          expIso,
        ],
      );
      const grantId = grantIns.rows[0].id;

      const audIns = await client.query<Record<string, unknown>>(
        `INSERT INTO public.execution_incident_audit_logs
          (company_id, incident_id, actor_id, actor_name, actor_role, action, previous_status, next_status, note, metadata)
         VALUES ($1,$2,$3,$4,$5,'retry_authorized','reconciled_not_sent','retry_approved',$6,$7::jsonb)
         RETURNING *`,
        [
          params.companyId,
          inc.id,
          params.actor.id,
          params.actor.name,
          params.actor.role,
          note.slice(0, 1000),
          JSON.stringify({
            retry_grant_id: grantId,
            source_attempt_no: inc.attempt_no,
            policy_trace_id: policyRes.trace_id,
            policy_decision: policyRes.decision,
          }),
        ],
      );
      await client.query('COMMIT');
      return {
        incident: toPublicIncidentDto(normalizeIncidentRow(updInc.rows[0])),
        audit_log: toPublicAuditDto(normalizeAuditRow(audIns.rows[0])),
        retry_grant_id: grantId,
      };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  // Isolated test memory path
  const nowIso = new Date().toISOString();
  const expIso = new Date(Date.now() + grantTtlMs).toISOString();
  const cur = memoryExecutionControlStore.incidents.get(inc.id)!;
  cur.incident_status = 'retry_approved';
  cur.retry_authorized_by_id = params.actor.id;
  cur.retry_authorized_by_name = params.actor.name;
  cur.retry_authorized_at = nowIso;
  cur.updated_at = nowIso;

  const rec = cur.idempotency_key
    ? memoryExecutionControlStore.records.get(
        memoryExecutionControlStore.recordKey(params.companyId, cur.idempotency_key),
      )
    : undefined;
  if (rec) {
    rec.retry_authorized_by_id = params.actor.id;
    rec.retry_authorized_by_name = params.actor.name;
    rec.retry_authorized_at = nowIso;
    rec.updated_at = nowIso;
    for (const g of memoryExecutionControlStore.retryGrants.values()) {
      if (g.company_id === params.companyId && g.idempotency_key === rec.idempotency_key && g.status === 'active') {
        g.status = 'revoked';
      }
    }
  }

  const grantId = crypto.randomUUID();
  const memGrantMode: ExecutionMode =
    rec?.execution_mode === 'simulated' || cur.execution_mode === 'simulated' ? 'simulated' : 'real';
  memoryExecutionControlStore.retryGrants.set(grantId, {
    id: grantId,
    company_id: params.companyId,
    incident_id: cur.id,
    idempotency_id: rec?.id || cur.idempotency_id || cur.id,
    idempotency_key: cur.idempotency_key,
    source_attempt_no: cur.attempt_no,
    source_execution_generation: rec?.execution_generation || 1,
    execution_mode: memGrantMode,
    canonical_occurrence_key:
      rec?.canonical_occurrence_key ||
      cur.canonical_occurrence_key ||
      buildCanonicalOccurrenceKey({
        companyId: params.companyId,
        action: rec?.action || cur.action,
        channel: rec?.channel || cur.channel,
        senderAccountId: rec?.sender_account_id || cur.sender_account_id,
        targetId: rec?.target_id || cur.target_id,
        businessRunKey: rec?.business_run_key || cur.idempotency_key,
      }),
    channel: rec?.channel || cur.channel,
    action: rec?.action || cur.action,
    target_id: rec?.target_id || cur.target_id,
    sender_account_id: rec?.sender_account_id || cur.sender_account_id,
    approval_id: cur.approval_id,
    approval_digest: rec?.approval_digest || cur.source_approval_digest || '',
    grant_token_hash: grantTokenHash,
    status: 'active',
    authorized_by_id: params.actor.id,
    authorized_by_name: params.actor.name,
    consumed_at: null,
    consumed_attempt_no: null,
    consumed_generation: null,
    consumed_by_worker: '',
    expires_at: expIso,
    created_at: nowIso,
  });

  const auditLog: ExecutionIncidentAuditRecord = {
    id: crypto.randomUUID(),
    company_id: params.companyId,
    incident_id: cur.id,
    actor_id: params.actor.id,
    actor_name: params.actor.name,
    actor_role: params.actor.role,
    action: 'retry_authorized',
    previous_status: 'reconciled_not_sent',
    next_status: 'retry_approved',
    note,
    metadata: {
      retry_grant_id: grantId,
      source_attempt_no: cur.attempt_no,
      policy_trace_id: policyRes.trace_id,
      policy_decision: policyRes.decision,
    },
    created_at: nowIso,
  };
  memoryExecutionControlStore.auditLogs.push(auditLog);
  return {
    incident: toPublicIncidentDto(cur),
    audit_log: toPublicAuditDto(auditLog),
    retry_grant_id: grantId,
  };
}

/**
 * B08.2 Hardening (F03, F07): Real server-side controlled retry execution dispatcher across ALL 6 channels!
 * - Strictly pins `idempotency_id`, `idempotency_key`, `source_attempt_no`, `approval_id`, `approval_digest`.
 * - Enforces simulation segregation: Sandbox/DRY_RUN simulations NEVER consume a real retry grant or resolve a real incident!
 * - Verifies post-dispatch DB state (`grant.status === 'consumed'`, `ledger.attempt_no > source`, `ledger.status === 'succeeded'`)
 *   BEFORE marking incident `'resolved'` — ZERO fake success fallbacks!
 */
export async function executeAuthorizedIncidentRetry(params: {
  companyId: string;
  incidentId: string;
  actor: IncidentActor;
  note?: string;
  /** Test-only transport overrides (strictly ignored outside NODE_ENV==='test' / VITEST) */
  facebookClientOverride?: FacebookGraphClient;
  videoUploadOverride?: () => Promise<PublishResult>;
  emailTransportOverride?: (mail: Record<string, unknown>) => Promise<{ messageId?: string }>;
  zaloAdapterOverride?: () => Promise<unknown>;
}): Promise<{
  ok: true;
  incident_id: string;
  idempotency_key: string;
  attempt_no: number;
  status: string;
  external_id: string;
  result_url: string;
  simulated?: boolean;
}> {
  assertDirectorActor(params.actor, params.companyId);
  const isTestEnv = Boolean(process.env.VITEST) || process.env.NODE_ENV === 'test';
  const mode = assertStorageAvailable();

  const detail = await getIncidentDetailInternal(params.companyId, params.incidentId);
  const inc = detail.incident;
  const idem = detail.idempotency_record;

  if (inc.incident_status !== 'retry_approved') {
    throw new AppError(
      `Sự cố chưa được cấp quyền thực thi lại (trạng thái hiện tại: ${inc.incident_status}).`,
      409,
      'RETRY_NOT_AUTHORIZED',
    );
  }
  if (!idem || idem.is_cancelled) {
    throw new AppError('Không tìm thấy bản ghi thực thi hợp lệ hoặc đã bị hủy.', 409, 'EXECUTION_CANCELLED');
  }
  if (idem.legacy_quarantine_reason || idem.execution_mode === 'legacy_unknown') {
    throw new AppError('Bản ghi đang bị cách ly — chặn thực thi lại.', 409, 'LEGACY_ROW_QUARANTINED');
  }
  const killChkExec = await assertRollbackKillSwitchInactive();
  if (!killChkExec.ok) {
    throw new AppError(killChkExec.message, 503, killChkExec.reason_code);
  }

  // Locate active single-use grant strictly server-side
  let activeGrant: ExecutionRetryGrantRecord | null = null;
  if (mode === 'postgres') {
    const gRes = await getPool().query<Record<string, unknown>>(
      `SELECT * FROM public.execution_retry_grants
        WHERE company_id=$1 AND incident_id=$2 AND idempotency_id=$3 AND idempotency_key=$4
          AND source_attempt_no=$5 AND source_execution_generation=$6 AND status='active' AND expires_at > clock_timestamp()
        ORDER BY created_at DESC LIMIT 1`,
      [params.companyId, inc.id, idem.id, idem.idempotency_key, inc.attempt_no, idem.execution_generation],
    );
    activeGrant = gRes.rows[0] ? normalizeRetryGrantRow(gRes.rows[0]) : null;
  } else {
    for (const g of memoryExecutionControlStore.retryGrants.values()) {
      if (
        g.company_id === params.companyId &&
        g.incident_id === inc.id &&
        g.idempotency_id === idem.id &&
        g.idempotency_key === idem.idempotency_key &&
        g.source_attempt_no === inc.attempt_no &&
        g.status === 'active' &&
        new Date(g.expires_at).getTime() > Date.now()
      ) {
        activeGrant = g;
        break;
      }
    }
  }
  if (!activeGrant) {
    throw new AppError(
      'Không còn quyền retry hợp lệ (đã sử dụng, bị thu hồi hoặc hết hạn) — cần đối soát và cấp phép mới.',
      409,
      'RECONCILIATION_REQUIRED',
    );
  }

  // CRITICAL F07/G02 FIX: Bidirectional execution mode segregation!
  const currentExecMode = resolveCurrentExecutionMode();
  if (
    (inc.execution_mode !== 'simulated' || idem.execution_mode !== 'simulated' || activeGrant.execution_mode === 'real') &&
    currentExecMode === 'simulated'
  ) {
    throw new AppError(
      'Chặn thực thi lại (SIMULATION_CANNOT_RESOLVE_REAL_INCIDENT): Môi trường Sandbox/DRY_RUN không được phép tiêu thụ quyền retry thật hoặc đóng sự cố vận hành thực tế.',
      409,
      'SIMULATION_CANNOT_RESOLVE_REAL_INCIDENT',
    );
  }
  if (
    (inc.execution_mode === 'simulated' || idem.execution_mode === 'simulated' || activeGrant.execution_mode === 'simulated') &&
    currentExecMode === 'real'
  ) {
    throw new AppError(
      'Chặn thực thi lại (SIMULATED_INCIDENT_MODE_MISMATCH): Sự cố mô phỏng không được phép kích hoạt thực thi thật.',
      409,
      'SIMULATED_INCIDENT_MODE_MISMATCH',
    );
  }

  // Re-verify LIVE Emergency Stop & Fail-Closed Pause right before dispatching
  const emergency = await readEmergencyStopState();
  if (emergency.state !== 'inactive') {
    throw new AppError(
      emergency.state === 'active'
        ? 'Đang bật Chế độ Dừng khẩn cấp — chặn thực thi lại.'
        : 'Không xác minh được Dừng khẩn cấp — chặn thực thi lại.',
      emergency.state === 'active' ? 409 : 503,
      emergency.state === 'active' ? 'EMERGENCY_STOP_ACTIVE' : 'EMERGENCY_STATE_UNVERIFIED',
    );
  }
  const pauseChk = await checkChannelPausedState(inc.channel);
  if (pauseChk.paused) {
    throw new AppError(pauseChk.reason || 'Kênh đang tạm dừng.', 409, 'CHANNEL_PAUSED');
  }

  const directorSubject = buildDirectorSubject({
    id: params.actor.id,
    email: `${params.actor.id}@verified`,
    role: 'director',
    name: params.actor.name,
    companyId: params.actor.companyId,
  });

  const pinnedControl = {
    businessRunKey: idem.business_run_key,
    workerId: `director-retry:${params.actor.id}`,
    retryGrantId: activeGrant.id,
    expectedIdempotencyId: idem.id,
    expectedIdempotencyKey: idem.idempotency_key,
    expectedSourceAttemptNo: inc.attempt_no,
    executionModeOverride: currentExecMode,
  };

  let externalId = '';
  let resultUrl = '';
  let simulated = currentExecMode === 'simulated';

  if (inc.channel === 'browser' && inc.entity_type === 'social_browser_job' && inc.entity_id) {
    if (mode !== 'postgres') {
      throw new AppError('Browser retry yêu cầu kết nối PostgreSQL.', 503, 'EXECUTION_DB_ERROR');
    }
    const client = await getPool().connect();
    try {
      await client.query('BEGIN');
      const upd = await client.query<{ id: string }>(
        `UPDATE public.social_browser_jobs
            SET status='queued',
                lease_state='',
                pending_retry_grant_id=$3,
                error_msg='',
                started_at=NULL,
                finished_at=NULL,
                updated_at=NOW()
          WHERE id=$1 AND company_id=$2 AND status IN ('pending_review', 'failed')
          RETURNING id`,
        [inc.entity_id, params.companyId, activeGrant.id],
      );
      if (!upd.rowCount) {
        await client.query('ROLLBACK');
        throw new AppError('Không thể xếp lại hàng đợi Browser job ở trạng thái hiện tại.', 409, 'INVALID_STATE');
      }
      await client.query(
        `INSERT INTO public.execution_incident_audit_logs
          (company_id, incident_id, actor_id, actor_name, actor_role, action, previous_status, next_status, note, metadata)
         VALUES ($1,$2,$3,$4,$5,'retry_dispatched_browser','retry_approved','retry_approved',$6,$7::jsonb)`,
        [
          params.companyId,
          inc.id,
          params.actor.id,
          params.actor.name,
          params.actor.role,
          redactSensitiveString(String(params.note || 'Đã xếp lại Browser job gắn quyền retry dùng một lần chờ PC Worker thực thi.')).slice(0, 1000),
          JSON.stringify({ retry_grant_id: activeGrant.id, browser_job_id: inc.entity_id }),
        ],
      );
      await client.query('COMMIT');
      return {
        ok: true,
        incident_id: inc.id,
        idempotency_key: idem.idempotency_key,
        attempt_no: inc.attempt_no,
        status: 'requeued_with_grant',
        external_id: '',
        result_url: '',
        simulated,
      };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  } else if (inc.entity_type === 'social_post' && inc.entity_id) {
    const post = await socialRepo.getPost(inc.entity_id);
    if (!post.account_id) {
      throw new AppError('Bài viết thiếu tài khoản đích — không thể thực thi lại.', 400, 'ACCOUNT_OUT_OF_SCOPE');
    }
    const acc = await socialRepo.getAccount(post.account_id);
    if (inc.channel === 'facebook') {
      const fbClient = isTestEnv ? params.facebookClientOverride : undefined;
      const out = await publishToPage(acc, post, fbClient, {
        entryPoint: 'retry',
        subject: directorSubject,
        approvalStatus: 'none',
        approvalId: post.approval_id ?? inc.approval_id ?? null,
        executionControl: {
          ...pinnedControl,
          runMockAdapter: Boolean(fbClient),
          quota: {
            accountDailyLimit: acc.daily_post_limit,
          },
        },
      });
      externalId = out.id;
      resultUrl = out.permalink_url || out.url;
      simulated = out.id.startsWith('sim_');
    } else if (inc.channel === 'youtube' || inc.channel === 'tiktok') {
      const fn = inc.channel === 'youtube' ? publishYouTube : publishTikTok;
      const out = await fn(acc, post, {
        subject: directorSubject,
        approvalStatus: 'none',
        approvalId: post.approval_id ?? inc.approval_id ?? null,
        executionControl: {
          ...pinnedControl,
          uploadOverride: isTestEnv ? params.videoUploadOverride : undefined,
          quota: {
            accountDailyLimit: acc.daily_post_limit,
          },
        },
      });
      externalId = out.external_id;
      resultUrl = out.url;
      simulated = out.external_id.startsWith('sim_');
    } else {
      throw new AppError(`Kênh "${inc.channel}" không hỗ trợ thực thi lại trực tiếp từ social_post.`, 400, 'UNSUPPORTED_RETRY_CHANNEL');
    }
  } else if (inc.channel === 'email') {
    const ctx = idem.retry_context_json || {};
    if (!ctx.to || !ctx.html) {
      throw new AppError(
        'Bản ghi Email thiếu ngữ cảnh nội dung đã lưu (retry_context_json) — không thể thực thi lại an toàn.',
        400,
        'RETRY_CONTEXT_REQUIRED',
      );
    }
    const acc = await emailRepo.getAccount(inc.sender_account_id);
    if (!acc) {
      throw new AppError('Không tìm thấy tài khoản Email gửi để thực thi lại.', 404, 'ACCOUNT_OUT_OF_SCOPE');
    }
    const out = await sendAccountEmail({
      account: acc,
      to: String(ctx.to),
      subject: String(ctx.subject || ''),
      html: String(ctx.html),
      text: typeof ctx.text === 'string' ? ctx.text : undefined,
      mediaRefs: Array.isArray(ctx.mediaRefs) ? ctx.mediaRefs.map(String) : undefined,
      inReplyTo: typeof ctx.inReplyTo === 'string' && ctx.inReplyTo ? ctx.inReplyTo : undefined,
      references: Array.isArray(ctx.references) ? ctx.references.map(String) : undefined,
      messageId: typeof ctx.messageId === 'string' && ctx.messageId ? ctx.messageId : undefined,
      policyContext: {
        entryPoint: 'retry',
        action: (String(ctx.action || inc.action || 'email.campaign_send') as 'email.manual_send' | 'email.campaign_send' | 'email.auto_reply'),
        subject: directorSubject ?? undefined,
        approvalId: inc.approval_id,
        entityType: inc.entity_type || undefined,
        entityId: inc.entity_id || undefined,
        scheduledAt: typeof ctx.scheduledAt === 'string' ? ctx.scheduledAt : null,
        executionControl: {
          ...pinnedControl,
          transportOverride: isTestEnv ? params.emailTransportOverride : undefined,
        },
      },
    });
    externalId = out.messageId;
    simulated = out.messageId.includes('@sandbox.local');
  } else if (inc.channel === 'zalo') {
    const ctx = idem.retry_context_json || {};
    if (inc.action === 'zalo.friend_request') {
      const out = await zaloPersonalService.sendFriendRequest(inc.sender_account_id, {
        userId: String(ctx.userId || ''),
        phone: String(ctx.phone || ''),
        message: String(ctx.message || ''),
        displayName: String(ctx.displayName || ''),
        policyContext: {
          entryPoint: 'retry',
          subject: directorSubject,
          approvalId: inc.approval_id,
          entityType: inc.entity_type || undefined,
          entityId: inc.entity_id || undefined,
          executionControl: {
            ...pinnedControl,
            adapterOverride: isTestEnv ? params.zaloAdapterOverride : undefined,
          },
        },
      });
      externalId = out.uid;
      simulated = Boolean((out as { simulated?: boolean }).simulated);
    } else {
      if (!ctx.threadId && !inc.target_id) {
        throw new AppError('Bản ghi Zalo thiếu đích gửi (retry_context_json) — không thể thực thi lại.', 400, 'RETRY_CONTEXT_REQUIRED');
      }
      const out = await zaloPersonalService.sendMessage(
        inc.sender_account_id,
        String(ctx.threadId || inc.target_id),
        {
          content: String(ctx.content || ''),
          isGroup: Boolean(ctx.isGroup),
          filePaths: Array.isArray(ctx.filePaths) ? ctx.filePaths.map(String) : undefined,
          policyContext: {
            entryPoint: 'retry',
            subject: directorSubject,
            approvalId: inc.approval_id,
            entityType: inc.entity_type || undefined,
            entityId: inc.entity_id || undefined,
            executionControl: {
              ...pinnedControl,
              adapterOverride: isTestEnv ? params.zaloAdapterOverride : undefined,
            },
          },
        },
      );
      const resObj = (out.res || {}) as { msgId?: string };
      externalId = String(resObj.msgId || '');
      simulated = Boolean((out as { simulated?: boolean }).simulated) || externalId.startsWith('sim_');
    }
  } else {
    throw new AppError(
      `Chưa hỗ trợ thực thi lại tự động cho đối tượng "${inc.entity_type || inc.channel}".`,
      400,
      'RETRY_DISPATCH_MANUAL_REQUIRED',
    );
  }

  // CRITICAL F03/G03 & F07 POST-DISPATCH VERIFICATION:
  const updatedLedger = await getExecutionIdempotencyRecord(params.companyId, idem.idempotency_key);
  let grantStatusAfter = '';
  let grantConsumedAttempt: number | null = null;
  let grantConsumedGen: number | null = null;
  if (mode === 'postgres') {
    const gCheck = await getPool().query<{
      status: string;
      consumed_attempt_no: number | null;
      consumed_generation: number | null;
    }>(
      `SELECT status, consumed_attempt_no, consumed_generation FROM public.execution_retry_grants WHERE id=$1 LIMIT 1`,
      [activeGrant.id],
    );
    grantStatusAfter = String(gCheck.rows[0]?.status || '');
    grantConsumedAttempt =
      gCheck.rows[0]?.consumed_attempt_no !== null && gCheck.rows[0]?.consumed_attempt_no !== undefined
        ? Number(gCheck.rows[0].consumed_attempt_no)
        : null;
    grantConsumedGen =
      gCheck.rows[0]?.consumed_generation !== null && gCheck.rows[0]?.consumed_generation !== undefined
        ? Number(gCheck.rows[0].consumed_generation)
        : null;
  } else {
    const mg = memoryExecutionControlStore.retryGrants.get(activeGrant.id);
    grantStatusAfter = mg?.status || '';
    grantConsumedAttempt = mg?.consumed_attempt_no ?? null;
    grantConsumedGen = mg?.consumed_generation ?? null;
  }

  if (
    grantStatusAfter !== 'consumed' ||
    !updatedLedger ||
    updatedLedger.id !== idem.id ||
    updatedLedger.idempotency_key !== idem.idempotency_key ||
    updatedLedger.attempt_no !== inc.attempt_no + 1 ||
    grantConsumedAttempt !== updatedLedger.attempt_no ||
    updatedLedger.execution_generation !== activeGrant.source_execution_generation + 1 ||
    (grantConsumedGen !== null && grantConsumedGen !== updatedLedger.execution_generation) ||
    updatedLedger.execution_mode !== currentExecMode ||
    updatedLedger.status !== 'succeeded'
  ) {
    throw new AppError(
      `Thực thi lại chưa được xác nhận hoàn tất đúng lượt/thế hệ/chế độ trên ledger/grant (grant=${grantStatusAfter || 'missing'}, consumedAttempt=${grantConsumedAttempt}, ledger=${updatedLedger?.status || 'missing'}, attempt=${updatedLedger?.attempt_no ?? 0}, gen=${updatedLedger?.execution_generation ?? 0}) — KHÔNG đánh dấu sự cố đã xử lý.`,
      409,
      'RETRY_POST_DISPATCH_UNCONFIRMED',
    );
  }

  const nextAttemptNo = updatedLedger.attempt_no;
  const note = redactSensitiveString(
    String(params.note || `Thực thi lại thành công ở lượt #${nextAttemptNo} bằng quyền retry dùng một lần.`).trim(),
  );

  // H05: Incident is ALREADY atomically resolved inside `completeExecutionSlot` TX;
  // this final audit block is strictly idempotent (zero crash gap if process stopped before here!).
  if (mode === 'postgres') {
    const client = await getPool().connect();
    try {
      await client.query('BEGIN');
      const upd = await client.query<{ id: string }>(
        `UPDATE public.execution_incidents
            SET incident_status='resolved', execution_state='succeeded', updated_at=clock_timestamp()
          WHERE company_id=$1 AND id=$2 AND incident_status='retry_approved'
          RETURNING id`,
        [params.companyId, inc.id],
      );
      if (upd.rowCount) {
        await client.query(
          `INSERT INTO public.execution_incident_audit_logs
            (company_id, incident_id, actor_id, actor_name, actor_role, action, previous_status, next_status, note, metadata)
           VALUES ($1,$2,$3,$4,$5,'retry_executed','retry_approved','resolved',$6,$7::jsonb)`,
          [
            params.companyId,
            inc.id,
            params.actor.id,
            params.actor.name,
            params.actor.role,
            note.slice(0, 1000),
            JSON.stringify(
              redactRecord({
                retry_grant_id: activeGrant.id,
                attempt_no: nextAttemptNo,
                external_id: externalId,
                result_url: resultUrl,
                simulated,
                execution_mode: currentExecMode,
              }),
            ),
          ],
        );
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  } else {
    const memInc = memoryExecutionControlStore.incidents.get(inc.id);
    if (memInc) {
      memInc.incident_status = 'resolved';
      memInc.execution_state = 'succeeded';
      memInc.updated_at = new Date().toISOString();
    }
  }

  return {
    ok: true,
    incident_id: inc.id,
    idempotency_key: idem.idempotency_key,
    attempt_no: nextAttemptNo,
    status: updatedLedger.status,
    external_id: redactSensitiveString(externalId),
    result_url: redactSensitiveString(resultUrl),
    simulated,
  };
}
