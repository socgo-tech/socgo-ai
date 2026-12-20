/**
 * SOCGO AI CEO 2.0 — Step 08/48 (B08.4):
 * Director Incident & Reconciliation API Router (`/api/incidents`)
 * Strictly restricted to authenticated Director matching `config.defaultCompanyId`.
 */
import { Router, type Request } from 'express';
import { z } from 'zod';
import { config } from '../config.js';
import { AppError } from '../utils/errors.js';
import { broadcastRealtime } from '../utils/realtime.js';
import {
  authorizeIncidentRetry,
  getIncidentDetail,
  listIncidents,
  reconcileIncident,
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

const reconcileSchema = z.object({
  decision: z.enum(['confirmed_sent', 'confirmed_not_sent', 'cancel']),
  note: z.string().trim().min(1, 'Vui lòng nhập ghi chú xác minh đối soát.'),
  external_id: z.string().trim().max(300).optional(),
  result_url: z.string().trim().max(600).optional(),
});

incidentRouter.post('/:id/reconcile', async (req, res, next) => {
  try {
    const actor = requireScopedDirector(req);
    const body = reconcileSchema.parse(req.body || {});
    const out = await reconcileIncident({
      companyId: actor.companyId,
      incidentId: req.params.id,
      actor,
      decision: body.decision,
      note: body.note,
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
