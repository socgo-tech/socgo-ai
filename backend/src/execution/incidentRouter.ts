/**
 * SOCGO AI CEO 2.0 — Step 08 & 08.1/48 Hardening:
 * Director Incident, Provider-Verified Reconciliation & Server-Side Controlled Retry API Router (`/api/incidents`).
 *
 * Security guarantees:
 * - Strictly restricted to authenticated Director matching `config.defaultCompanyId`.
 * - Clients NEVER pass `allowAuthorizedRetry` or raw tokens; retry execution runs strictly server-side
 *   via `POST /api/incidents/:id/execute-retry` using the server-bound single-use grant.
 * - All responses return DTO-whitelisted, redacted records (zero execution_token/claim_token/secret leakage).
 */
import { Router, type Request } from 'express';
import { z } from 'zod';
import { config } from '../config.js';
import { AppError } from '../utils/errors.js';
import { broadcastRealtime } from '../utils/realtime.js';
import {
  authorizeIncidentRetry,
  executeAuthorizedIncidentRetry,
  getIncidentDetail,
  listIncidents,
  reconcileIncident,
  RECONCILIATION_EVIDENCE_TYPES,
  type IncidentActor,
} from './incidentService.js';

export const incidentRouter = Router();

function requireScopedDirector(req: Request): IncidentActor {
  const user = req.user;
  if (!user || user.role !== 'director') {
    throw new AppError('Chỉ Giám đốc mới có quyền quản lý và đối soát sự cố thực thi.', 403, 'FORBIDDEN');
  }
  const companyId = String(user.companyId || '').trim();
  if (!companyId || companyId !== config.defaultCompanyId) {
    throw new AppError('Phiên đăng nhập không khớp doanh nghiệp hiện tại.', 403, 'TENANT_OUT_OF_SCOPE');
  }
  return {
    id: String(user.id || '').trim(),
    name: String(user.name || user.email || 'Giám đốc').trim(),
    role: user.role,
    companyId,
  };
}

incidentRouter.get('/', async (req, res, next) => {
  try {
    const actor = requireScopedDirector(req);
    const status = typeof req.query.status === 'string' ? req.query.status : undefined;
    const channel = typeof req.query.channel === 'string' ? req.query.channel : undefined;
    const limit = Number(req.query.limit || 100);
    const result = await listIncidents(actor.companyId, { status, channel, limit });
    res.json({ data: result.incidents, summary: result.summary });
  } catch (err) {
    next(err);
  }
});

incidentRouter.get('/:id', async (req, res, next) => {
  try {
    const actor = requireScopedDirector(req);
    const detail = await getIncidentDetail(actor.companyId, req.params.id);
    res.json({ data: detail });
  } catch (err) {
    next(err);
  }
});

const evidenceSchema = z.object({
  evidence_type: z.enum(RECONCILIATION_EVIDENCE_TYPES),
  provider_check_ref: z.string().trim().min(3).max(300),
  checked_at: z.string().trim().min(10).max(80),
  summary: z.string().trim().max(500).optional(),
  provider_status: z.string().trim().max(120).optional(),
  // G07: External HTTP requests can ONLY submit manual attestation (any `provider_api_verified` attempt is rejected!)
  verification_source: z.string().trim().max(80).optional(),
});

const reconcileSchema = z.object({
  decision: z.enum(['confirmed_sent', 'confirmed_not_sent', 'cancel']),
  note: z.string().trim().min(1, 'Vui lòng nhập ghi chú xác minh đối soát.'),
  evidence: evidenceSchema.optional(),
  external_id: z.string().trim().max(300).optional(),
  result_url: z.string().trim().max(600).optional(),
});

incidentRouter.post('/:id/reconcile', async (req, res, next) => {
  try {
    const actor = requireScopedDirector(req);
    const body = reconcileSchema.parse(req.body || {});
    if (body.evidence?.verification_source && body.evidence.verification_source !== 'manual_director_attestation') {
      throw new AppError(
        'Yêu cầu đối soát từ client không được tự nâng cấp verification_source thành provider_api_verified — chỉ chấp nhận manual_director_attestation.',
        400,
        'PROVIDER_VERIFICATION_NOT_ALLOWED_FROM_CLIENT',
      );
    }
    const out = await reconcileIncident({
      companyId: actor.companyId,
      incidentId: req.params.id,
      actor,
      decision: body.decision,
      note: body.note,
      evidence: body.evidence
        ? {
            evidence_type: body.evidence.evidence_type,
            provider_check_ref: body.evidence.provider_check_ref,
            checked_at: body.evidence.checked_at,
            summary: body.evidence.summary,
            provider_status: body.evidence.provider_status,
            verification_source: 'manual_director_attestation',
          }
        : undefined,
      externalId: body.external_id,
      resultUrl: body.result_url,
    });
    broadcastRealtime('incidents', 'UPDATE', out.incident.id);
    res.json({ data: out });
  } catch (err) {
    next(err);
  }
});

const authorizeRetrySchema = z.object({
  note: z.string().trim().max(1000).optional(),
});

incidentRouter.post('/:id/authorize-retry', async (req, res, next) => {
  try {
    const actor = requireScopedDirector(req);
    const body = authorizeRetrySchema.parse(req.body || {});
    const out = await authorizeIncidentRetry({
      companyId: actor.companyId,
      incidentId: req.params.id,
      actor,
      note: body.note,
    });
    broadcastRealtime('incidents', 'UPDATE', out.incident.id);
    res.json({ data: out });
  } catch (err) {
    next(err);
  }
});

const executeRetrySchema = z.object({
  note: z.string().trim().max(1000).optional(),
});

incidentRouter.post('/:id/execute-retry', async (req, res, next) => {
  try {
    const actor = requireScopedDirector(req);
    const body = executeRetrySchema.parse(req.body || {});
    const out = await executeAuthorizedIncidentRetry({
      companyId: actor.companyId,
      incidentId: req.params.id,
      actor,
      note: body.note,
    });
    broadcastRealtime('incidents', 'UPDATE', out.incident_id);
    res.json({ data: out });
  } catch (err) {
    next(err);
  }
});
