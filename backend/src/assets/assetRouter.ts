import { Router } from 'express';
import { z } from 'zod';
import { assetRepo, type AssetKind } from './assetRepo.js';
import { AppError } from '../utils/errors.js';
import { broadcastRealtime } from '../utils/realtime.js';

export const assetRouter = Router();

const patchSchema = z.object({
  title: z.string().trim().min(1).max(180).optional(),
  description: z.string().max(400).optional(),
  tags: z.array(z.string().trim().min(1).max(40)).max(12).optional(),
  channel: z.string().trim().max(40).optional(),
  approved: z.boolean().optional(),
  is_prompt_template: z.boolean().optional(),
});

// GET /api/assets
assetRouter.get('/', async (req, res, next) => {
  try {
    const kindRaw = String(req.query.kind || '').trim();
    const validKinds: AssetKind[] = ['video', 'anh', 'bai_viet', 'kich_ban', 'prompt'];
    const kind = validKinds.includes(kindRaw as AssetKind) ? (kindRaw as AssetKind) : '';
    const items = await assetRepo.list({
      kind,
      tag: String(req.query.tag || '').trim() || undefined,
      channel: String(req.query.channel || '').trim() || undefined,
      q: String(req.query.q || '').trim() || undefined,
      date_from: String(req.query.date_from || '').trim() || undefined,
      date_to: String(req.query.date_to || '').trim() || undefined,
      prompt_only: req.query.prompt_only === 'true',
      limit: req.query.limit ? Number(req.query.limit) : 120,
    });
    res.json({ data: items });
  } catch (err) {
    next(err);
  }
});

// GET /api/assets/:id
assetRouter.get('/:id', async (req, res, next) => {
  try {
    const item = await assetRepo.getById(req.params.id);
    if (!item) throw new AppError('Không tìm thấy tài sản.', 404, 'ASSET_NOT_FOUND');
    res.json({ data: item });
  } catch (err) {
    next(err);
  }
});

// PATCH /api/assets/:id
assetRouter.patch('/:id', async (req, res, next) => {
  try {
    const body = patchSchema.parse(req.body || {});
    const updated = await assetRepo.update(req.params.id, body);
    if (!updated) throw new AppError('Không tìm thấy tài sản.', 404, 'ASSET_NOT_FOUND');
    broadcastRealtime('assets', 'UPDATE', updated.id);
    res.json({ data: updated });
  } catch (err) {
    next(err);
  }
});

// DELETE /api/assets/:id
assetRouter.delete('/:id', async (req, res, next) => {
  try {
    const ok = await assetRepo.remove(req.params.id);
    if (!ok) throw new AppError('Không tìm thấy tài sản.', 404, 'ASSET_NOT_FOUND');
    broadcastRealtime('assets', 'DELETE', req.params.id);
    res.json({ data: { ok: true } });
  } catch (err) {
    next(err);
  }
});

// POST /api/assets/:id/reuse
assetRouter.post('/:id/reuse', async (req, res, next) => {
  try {
    const updated = await assetRepo.incrementReuse(req.params.id);
    if (!updated) throw new AppError('Không tìm thấy tài sản.', 404, 'ASSET_NOT_FOUND');
    broadcastRealtime('assets', 'UPDATE', updated.id);
    res.json({ data: updated });
  } catch (err) {
    next(err);
  }
});
