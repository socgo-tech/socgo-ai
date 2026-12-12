import { Router } from 'express';
import { businessRepo } from './businessRepo.js';
import { AppError } from '../utils/errors.js';

export const businessRouter = Router();

businessRouter.get('/', async (_req, res, next) => {
  try {
    const items = await businessRepo.list();
    res.json({ data: items });
  } catch (err) {
    next(err);
  }
});

businessRouter.post('/', async (req, res, next) => {
  try {
    const created = await businessRepo.create(req.body || {});
    res.status(201).json({ data: created });
  } catch (err) {
    next(err);
  }
});

businessRouter.patch('/:id', async (req, res, next) => {
  try {
    const body = req.body || {};
    const updated = await businessRepo.update(req.params.id, {
      business_name: body.business_name,
      industry: body.industry,
      category: body.category,
      address: body.address,
      province: body.province,
      phone: body.phone,
      email: body.email,
      website: body.website,
      facebook_url: body.facebook_url,
      zalo_url: body.zalo_url,
      instagram_url: body.instagram_url,
      tiktok_url: body.tiktok_url,
      youtube_url: body.youtube_url,
      google_maps_url: body.google_maps_url,
    });
    res.json({ data: updated });
  } catch (err) {
    next(err);
  }
});

businessRouter.delete('/:id', async (req, res, next) => {
  try {
    await businessRepo.delete(req.params.id);
    res.json({ data: { ok: true } });
  } catch (err) {
    next(err);
  }
});

businessRouter.post('/bulk-delete', async (req, res, next) => {
  try {
    const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(String) : [];
    const deleted = await businessRepo.bulkDelete(ids);
    res.json({ data: { deleted } });
  } catch (err) {
    next(err);
  }
});

businessRouter.post('/:id/enrich', async (req, res, next) => {
  try {
    const result = await businessRepo.enrichOne(req.params.id);
    res.json({ data: result });
  } catch (err) {
    next(err);
  }
});

businessRouter.post('/bulk-enrich', async (req, res, next) => {
  try {
    const rawIds: string[] = Array.isArray(req.body?.ids) ? req.body.ids.map(String) : [];
    if (rawIds.length === 0) {
      throw new AppError('Vui lòng chọn ít nhất 1 doanh nghiệp để quét Website.', 400, 'BAD_REQUEST');
    }
    const ids = rawIds.slice(0, 25);
    const results: Array<{ id: string; record: unknown; found_any: boolean; pages_scanned: number }> = [];
    // Process in chunks of 3 concurrently so it stays fast and polite
    for (let i = 0; i < ids.length; i += 3) {
      const batch = ids.slice(i, i + 3);
      const batchRes = await Promise.all(
        batch.map(async (id: string) => {
          const r = await businessRepo.enrichOne(id);
          return { id, ...r };
        })
      );
      results.push(...batchRes);
    }
    res.json({ data: { processed: results.length, results } });
  } catch (err) {
    next(err);
  }
});

businessRouter.post('/:id/import-crm', async (req, res, next) => {
  try {
    const result = await businessRepo.importToCrm(req.params.id);
    res.json({ data: result });
  } catch (err) {
    next(err);
  }
});

businessRouter.post('/bulk-import-crm', async (req, res, next) => {
  try {
    const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(String) : [];
    if (ids.length === 0) {
      throw new AppError('Vui lòng chọn ít nhất 1 doanh nghiệp để nhập CRM.', 400, 'BAD_REQUEST');
    }
    const imported: unknown[] = [];
    for (const id of ids.slice(0, 100)) {
      const r = await businessRepo.importToCrm(id);
      imported.push(r.record);
    }
    res.json({ data: { imported: imported.length, records: imported } });
  } catch (err) {
    next(err);
  }
});
