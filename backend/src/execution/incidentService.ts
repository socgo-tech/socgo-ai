/**
 * SOCGO AI CEO 2.0 — Step 08/48 (B08.3 & B08.4):
 * Execution Incident & Reconciliation Service (PostgreSQL-backed with immutable Audit Trail)
 *
 * Guarantees:
 * - Directors can inspect open/reconciled/resolved incidents with full cause, task, channel,
 *   account/target, attempt number, idempotency key, evidence JSON, and audit history.
 * - Reconciling `confirmed_sent` closes the incident as succeeded without ever re-sending.
 * - Reconciling `confirmed_not_sent` records verified non-delivery and unlocks retry review.
 * - Authorizing retry (`authorizeIncidentRetry`) enforces ALL hard preconditions:
 *   1. Authenticated Director identity (`role === 'director'`, non-empty `id` & `name`) + tenant match.
 *   2. Incident MUST already be reconciled as `confirmed_not_sent` (NEVER retry unreconciled incidents!).
 *   3. Emergency Stop MUST be verified `inactive`.
 *   4. Policy Engine & Approval Snapshot MUST still allow execution (`ALLOW` + `status === 'approved'`).
 * - Every decision writes an immutable row to `public.execution_incident_audit_logs`.
 */
import crypto from 'node:crypto';
import type { PoolClient } from 'pg';
import { config } from '../config.js';
import { getPool } from '../db/pgClient.js';
import { AppError } from '../utils/errors.js';
import { readEmergencyStopState } from '../emergency/emergencyService.js';
import {
  isUuidString,
  resolveStoredApprovalRecord,
  type StoredApprovalRecord,
} from '../policy/approvalBinding.js';
import { buildDirectorSubject, evaluateExecutionPolicy } from '../policy/policyEngine.js';
import {
  getExecutionIdempotencyRecord,
  memoryExecutionControlStore,
  type ExecutionChannel,
  type ExecutionIdempotencyRecord,
  type ExecutionLifecycleState,
  type MemoryIncidentAuditEntry,
  type MemoryIncidentEntry,
} from './idempotencyEngine.js';

export type IncidentStatus =
  | 'open'
  | 'reconciled_sent'
  | 'reconciled_not_sent'
  | 'retry_approved'
  | 'resolved'
  | 'cancelled';

export interface ExecutionIncidentRecord extends MemoryIncidentEntry {}
export interface ExecutionIncidentAuditRecord extends MemoryIncidentAuditEntry {}

export interface IncidentActor {
  id: string;
  name: string;
  role: string;
  companyId: string;
}

function assertDirectorActor(actor: IncidentActor, companyId: string): void {
  if (!actor || actor.role !== 'director' || !String(actor.id || '').trim() || !String(actor.name || '').trim()) {
    throw new AppError('Chỉ Giám đốc đã xác thực mới có quyền đối soát và xử lý sự cố.', 403, 'FORBIDDEN');
  }
  if (!actor.companyId || actor.companyId !== companyId) {
    throw new AppError('Phiên đăng nhập không khớp doanh nghiệp hiện tại.', 403, 'TENANT_OUT_OF_SCOPE');
  }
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
    incident_status: r.incident_status as IncidentStatus,
    severity: (r.severity as ExecutionIncidentRecord['severity']) || 'high',
    reason_code: String(r.reason_code || ''),
    summary: String(r.summary || ''),
    evidence_json:
      r.evidence_json && typeof r.evidence_json === 'object'
        ? (r.evidence_json as Record<string, unknown>)
        : {},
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
    actor_id: String(r.actor_id),
    actor_name: String(r.actor_name),
    actor_role: String(r.actor_role),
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
 * Records a new incident (e.g. from Browser wrong-target / lease expiry / timeout) directly into DB/store.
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
}): Promise<ExecutionIncidentRecord> {
  if (config.databaseUrl) {
    const client = await getPool().connect();
    try {
      await client.query('BEGIN');
      const ins = await client.query<Record<string, unknown>>(
        `INSERT INTO public.execution_incidents
          (company_id, idempotency_id, idempotency_key, channel, action, task_id, approval_id,
           entity_type, entity_id, sender_account_id, target_id, attempt_no, execution_state,
           incident_status, severity, reason_code, summary, evidence_json)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'open',$14,$15,$16,$17::jsonb)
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
          input.summary.slice(0, 1000),
          JSON.stringify(input.evidence || {}),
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
          input.summary.slice(0, 1000),
          JSON.stringify({ reason_code: input.reasonCode, execution_state: input.executionState }),
        ],
      );
      await client.query('COMMIT');
      return inc;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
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
    incident_status: 'open',
    severity: input.severity || 'high',
    reason_code: input.reasonCode,
    summary: input.summary.slice(0, 1000),
    evidence_json: input.evidence || {},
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
    note: inc.summary,
    metadata: { reason_code: input.reasonCode, execution_state: input.executionState },
    created_at: nowIso,
  });
  return { ...inc };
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
  const limit = Math.min(Math.max(Number(filter?.limit || 100), 1), 300);

  if (config.databaseUrl) {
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
    for (const r of countRes.rows) {
      counts.set(r.incident_status, Number(r.cnt || 0));
    }
    const open = counts.get('open') || 0;
    const reconciled_not_sent = counts.get('reconciled_not_sent') || 0;
    const retry_approved = counts.get('retry_approved') || 0;
    const reconciled_sent = (counts.get('reconciled_sent') || 0) + (counts.get('resolved') || 0);
    const cancelled = counts.get('cancelled') || 0;

    return {
      incidents: listRes.rows.map(normalizeIncidentRow),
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
    .map((i) => ({ ...i }));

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

export async function getIncidentDetail(
  companyId: string,
  incidentId: string,
): Promise<{
  incident: ExecutionIncidentRecord;
  idempotency_record: ExecutionIdempotencyRecord | null;
  audit_logs: ExecutionIncidentAuditRecord[];
}> {
  if (config.databaseUrl) {
    const incRes = await getPool().query<Record<string, unknown>>(
      `SELECT * FROM public.execution_incidents WHERE company_id=$1 AND id=$2 LIMIT 1`,
      [companyId, incidentId],
    );
    if (!incRes.rows[0]) {
      throw new AppError('Không tìm thấy sự cố thực thi trong phạm vi doanh nghiệp.', 404, 'NOT_FOUND');
    }
    const incident = normalizeIncidentRow(incRes.rows[0]);
    const [idem, logsRes] = await Promise.all([
      incident.idempotency_key
        ? getExecutionIdempotencyRecord(companyId, incident.idempotency_key)
        : Promise.resolve(null),
      getPool().query<Record<string, unknown>>(
        `SELECT * FROM public.execution_incident_audit_logs
          WHERE company_id=$1 AND incident_id=$2
          ORDER BY created_at ASC`,
        [companyId, incidentId],
      ),
    ]);
    return {
      incident,
      idempotency_record: idem,
      audit_logs: logsRes.rows.map(normalizeAuditRow),
    };
  }

  const found = memoryExecutionControlStore.incidents.get(incidentId);
  if (!found || found.company_id !== companyId) {
    throw new AppError('Không tìm thấy sự cố thực thi trong phạm vi doanh nghiệp.', 404, 'NOT_FOUND');
  }
  const idem = found.idempotency_key
    ? await getExecutionIdempotencyRecord(companyId, found.idempotency_key)
    : null;
  const logs = memoryExecutionControlStore.auditLogs
    .filter((l) => l.company_id === companyId && l.incident_id === incidentId)
    .map((l) => ({ ...l }));
  return { incident: { ...found }, idempotency_record: idem, audit_logs: logs };
}

/**
 * B08.3 & B08.4: Director reconciles an uncertain/pending_reconciliation incident.
 */
export async function reconcileIncident(params: {
  companyId: string;
  incidentId: string;
  actor: IncidentActor;
  decision: 'confirmed_sent' | 'confirmed_not_sent' | 'cancel';
  note: string;
  externalId?: string;
  resultUrl?: string;
}): Promise<{ incident: ExecutionIncidentRecord; audit_log: ExecutionIncidentAuditRecord }> {
  assertDirectorActor(params.actor, params.companyId);
  const note = String(params.note || '').trim();
  if (!note) {
    throw new AppError('Vui lòng ghi rõ ghi chú xác minh đối soát.', 400, 'RECONCILE_NOTE_REQUIRED');
  }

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
  const nowIso = new Date().toISOString();

  if (config.databaseUrl) {
    const client: PoolClient = await getPool().connect();
    try {
      await client.query('BEGIN');
      const sel = await client.query<Record<string, unknown>>(
        `SELECT * FROM public.execution_incidents WHERE company_id=$1 AND id=$2 FOR UPDATE`,
        [params.companyId, params.incidentId],
      );
      if (!sel.rows[0]) {
        await client.query('ROLLBACK');
        throw new AppError('Không tìm thấy sự cố thực thi.', 404, 'NOT_FOUND');
      }
      const cur = normalizeIncidentRow(sel.rows[0]);
      if (['reconciled_sent', 'resolved', 'cancelled'].includes(cur.incident_status)) {
        await client.query('ROLLBACK');
        throw new AppError(`Sự cố đã đóng (${cur.incident_status}), không thể đối soát lại.`, 409, 'INVALID_STATE');
      }

      const nextExecState: ExecutionLifecycleState =
        params.decision === 'confirmed_sent' ? 'succeeded' : cur.execution_state;
      const mergedEvidence = {
        ...cur.evidence_json,
        reconciliation_decision: params.decision,
        ...(params.externalId ? { verified_external_id: params.externalId } : {}),
        ...(params.resultUrl ? { verified_result_url: params.resultUrl } : {}),
      };

      const updInc = await client.query<Record<string, unknown>>(
        `UPDATE public.execution_incidents
            SET incident_status=$2,
                execution_state=$3,
                reconciled_by_id=$4,
                reconciled_by_name=$5,
                reconciled_at=$6,
                reconciled_note=$7,
                evidence_json=$8::jsonb,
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
              WHERE company_id=$1 AND idempotency_key=$2`,
            [
              params.companyId,
              cur.idempotency_key,
              params.actor.id,
              params.actor.name,
              nowIso,
              note.slice(0, 1000),
              String(params.externalId || ''),
              String(params.resultUrl || ''),
            ],
          );
        } else {
          await client.query(
            `UPDATE public.execution_idempotency_records
                SET reconciled_status=$3,
                    reconciled_by_id=$4,
                    reconciled_by_name=$5,
                    reconciled_at=$6,
                    reconciled_note=$7,
                    updated_at=NOW()
              WHERE company_id=$1 AND idempotency_key=$2`,
            [
              params.companyId,
              cur.idempotency_key,
              nextIdemReconciled,
              params.actor.id,
              params.actor.name,
              nowIso,
              note.slice(0, 1000),
            ],
          );
        }
      }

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
          JSON.stringify({
            decision: params.decision,
            external_id: params.externalId || '',
            result_url: params.resultUrl || '',
          }),
        ],
      );
      await client.query('COMMIT');
      return {
        incident: normalizeIncidentRow(updInc.rows[0]),
        audit_log: normalizeAuditRow(audIns.rows[0]),
      };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  // Memory path when !config.databaseUrl
  const cur = memoryExecutionControlStore.incidents.get(params.incidentId);
  if (!cur || cur.company_id !== params.companyId) {
    throw new AppError('Không tìm thấy sự cố thực thi.', 404, 'NOT_FOUND');
  }
  if (['reconciled_sent', 'resolved', 'cancelled'].includes(cur.incident_status)) {
    throw new AppError(`Sự cố đã đóng (${cur.incident_status}), không thể đối soát lại.`, 409, 'INVALID_STATE');
  }
  const prevStatus = cur.incident_status;
  cur.incident_status = nextIncidentStatus;
  if (params.decision === 'confirmed_sent') cur.execution_state = 'succeeded';
  cur.reconciled_by_id = params.actor.id;
  cur.reconciled_by_name = params.actor.name;
  cur.reconciled_at = nowIso;
  cur.reconciled_note = note;
  cur.evidence_json = {
    ...cur.evidence_json,
    reconciliation_decision: params.decision,
    ...(params.externalId ? { verified_external_id: params.externalId } : {}),
    ...(params.resultUrl ? { verified_result_url: params.resultUrl } : {}),
  };
  cur.updated_at = nowIso;

  if (cur.idempotency_key) {
    const rec = memoryExecutionControlStore.records.get(
      memoryExecutionControlStore.recordKey(params.companyId, cur.idempotency_key),
    );
    if (rec) {
      if (params.decision === 'confirmed_sent') {
        rec.status = 'succeeded';
        if (params.externalId) rec.external_id = params.externalId;
        if (params.resultUrl) rec.result_url = params.resultUrl;
      }
      rec.reconciled_status = nextIdemReconciled;
      rec.reconciled_by_id = params.actor.id;
      rec.reconciled_by_name = params.actor.name;
      rec.reconciled_at = nowIso;
      rec.reconciled_note = note;
      rec.updated_at = nowIso;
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
    metadata: {
      decision: params.decision,
      external_id: params.externalId || '',
      result_url: params.resultUrl || '',
    },
    created_at: nowIso,
  };
  memoryExecutionControlStore.auditLogs.push(auditLog);
  return { incident: { ...cur }, audit_log: auditLog };
}

/**
 * B08.3 & B08.4: Director authorizes retry for an incident ONLY after:
 * 1) Reconciled as `confirmed_not_sent`,
 * 2) Emergency Stop verified `inactive`,
 * 3) Policy Engine & approved snapshot still allow execution!
 */
export async function authorizeIncidentRetry(params: {
  companyId: string;
  incidentId: string;
  actor: IncidentActor;
  note?: string;
  approvedRecordOverride?: StoredApprovalRecord | null;
}): Promise<{ incident: ExecutionIncidentRecord; audit_log: ExecutionIncidentAuditRecord }> {
  assertDirectorActor(params.actor, params.companyId);

  const detail = await getIncidentDetail(params.companyId, params.incidentId);
  const inc = detail.incident;

  if (inc.incident_status !== 'reconciled_not_sent') {
    throw new AppError(
      `Chỉ được cấp phép thực thi lại sau khi Giám đốc đã đối soát xác nhận "chưa gửi thành công" (trạng thái hiện tại: ${inc.incident_status}).`,
      409,
      'RECONCILIATION_REQUIRED',
    );
  }
  if (detail.idempotency_record && detail.idempotency_record.reconciled_status !== 'confirmed_not_sent') {
    throw new AppError(
      'Bản ghi thực thi chưa có xác nhận đối soát confirmed_not_sent — không được phép chạy lại.',
      409,
      'RECONCILIATION_REQUIRED',
    );
  }

  // Hard Precondition 2: Emergency Stop MUST be verified inactive!
  const emergency = await readEmergencyStopState();
  if (emergency.state === 'active') {
    throw new AppError(
      'Đang bật Chế độ Dừng khẩn cấp — không được phép cấp quyền thực thi lại.',
      409,
      'EMERGENCY_STOP_ACTIVE',
    );
  }
  if (emergency.state === 'unverified') {
    throw new AppError(
      'Không xác minh được trạng thái Dừng khẩn cấp — chặn cấp quyền thực thi lại (fail-closed).',
      503,
      'EMERGENCY_STATE_UNVERIFIED',
    );
  }

  // Hard Precondition 3: Re-verify Policy Engine & Approval Snapshot!
  let approvedRec: StoredApprovalRecord | null = null;
  if (inc.approval_id) {
    try {
      approvedRec = await resolveStoredApprovalRecord(inc.approval_id, params.approvedRecordOverride);
    } catch (err) {
      throw new AppError(
        `Không đọc được bản phê duyệt từ cơ sở dữ liệu (${err instanceof Error ? err.message : String(err)}) — chặn cấp quyền chạy lại.`,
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

  const directorSubject = buildDirectorSubject({
    id: params.actor.id,
    email: `${params.actor.id}@verified`,
    role: 'director',
    name: params.actor.name,
    companyId: params.actor.companyId,
  });
  const policyRes = evaluateExecutionPolicy({
    entryPoint: 'manual_api',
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
      currentSnapshot: approvedRec?.snapshot ?? null,
      approvedRecordOverride: approvedRec,
      expectedEntityType: inc.entity_type || undefined,
      expectedEntityId: inc.entity_id || undefined,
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

  const note = String(params.note || 'Giám đốc cấp phép thực thi lại sau khi đối soát xác nhận chưa gửi thành công.').trim();
  const nowIso = new Date().toISOString();

  if (config.databaseUrl) {
    const client = await getPool().connect();
    try {
      await client.query('BEGIN');
      const updInc = await client.query<Record<string, unknown>>(
        `UPDATE public.execution_incidents
            SET incident_status='retry_approved',
                retry_authorized_by_id=$2,
                retry_authorized_by_name=$3,
                retry_authorized_at=$4,
                updated_at=NOW()
          WHERE company_id=$1 AND id=$5 AND incident_status='reconciled_not_sent'
          RETURNING *`,
        [params.companyId, params.actor.id, params.actor.name, nowIso, inc.id],
      );
      if (!updInc.rows[0]) {
        await client.query('ROLLBACK');
        throw new AppError('Trạng thái sự cố đã thay đổi — không thể cấp quyền chạy lại.', 409, 'INVALID_STATE');
      }
      if (inc.idempotency_key) {
        await client.query(
          `UPDATE public.execution_idempotency_records
              SET retry_authorized_by_id=$3,
                  retry_authorized_by_name=$4,
                  retry_authorized_at=$5,
                  updated_at=NOW()
            WHERE company_id=$1 AND idempotency_key=$2`,
          [params.companyId, inc.idempotency_key, params.actor.id, params.actor.name, nowIso],
        );
      }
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
          JSON.stringify({ policy_trace_id: policyRes.trace_id, policy_decision: policyRes.decision }),
        ],
      );
      await client.query('COMMIT');
      return {
        incident: normalizeIncidentRow(updInc.rows[0]),
        audit_log: normalizeAuditRow(audIns.rows[0]),
      };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  // Memory path when !config.databaseUrl
  const cur = memoryExecutionControlStore.incidents.get(inc.id)!;
  cur.incident_status = 'retry_approved';
  cur.retry_authorized_by_id = params.actor.id;
  cur.retry_authorized_by_name = params.actor.name;
  cur.retry_authorized_at = nowIso;
  cur.updated_at = nowIso;

  if (cur.idempotency_key) {
    const rec = memoryExecutionControlStore.records.get(
      memoryExecutionControlStore.recordKey(params.companyId, cur.idempotency_key),
    );
    if (rec) {
      rec.retry_authorized_by_id = params.actor.id;
      rec.retry_authorized_by_name = params.actor.name;
      rec.retry_authorized_at = nowIso;
      rec.updated_at = nowIso;
    }
  }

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
    metadata: { policy_trace_id: policyRes.trace_id, policy_decision: policyRes.decision },
    created_at: nowIso,
  };
  memoryExecutionControlStore.auditLogs.push(auditLog);
  return { incident: { ...cur }, audit_log: auditLog };
}
