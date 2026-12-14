import { Router } from 'express';
import { businessRepo, type BulkUpsertRow } from './businessRepo.js';
import { batchEnricher } from './batchEnricher.js';
import { autoSyncBusinessRowsToEmail } from './directoryEmailSync.js';
import { AppError } from '../utils/errors.js';

export const businessRouter = Router();

businessRouter.get('/', async (req, res, next) => {
  try {
    const data = await businessRepo.listPaginated({
      page: Number(req.query.page) || 1,
      pageSize: Number(req.query.pageSize) || 20,
      search: typeof req.query.search === 'string' ? req.query.search : '',
      province: typeof req.query.province === 'string' ? req.query.province : '',
      filter: typeof req.query.filter === 'string' ? req.query.filter : '',
    });
    res.json({ data });
  } catch (err) {
    next(err);
  }
});

businessRouter.get('/deduplicate/preview', async (_req, res, next) => {
  try {
    const data = await businessRepo.previewDeduplicate();
    res.json({ data });
  } catch (err) {
    next(err);
  }
});

businessRouter.get('/deduplicate/status', (_req, res) => {
  res.json({ data: businessRepo.getDeduplicateStatus() });
});

businessRouter.post('/deduplicate/run', (_req, res) => {
  const status = businessRepo.startDeduplicateAsync();
  res.status(202).json({ data: status });
});

// Quét Website hàng loạt (ưu tiên dữ liệu mới thêm gần nhất, 10s/web, lưu tiến độ PostgreSQL)
businessRouter.get('/batch-enrich/status', async (req, res, next) => {
  try {
    const province = typeof req.query.province === 'string' ? req.query.province : undefined;
    const data = await batchEnricher.getStatus(province);
    res.json({ data });
  } catch (err) {
    next(err);
  }
});

businessRouter.post('/batch-enrich/start', async (req, res, next) => {
  try {
    const body = req.body || {};
    const data = await batchEnricher.start({
      province: typeof body.province === 'string' ? body.province : '',
      scope: body.scope === 'newest_only' ? 'newest_only' : 'all_pending',
      concurrency: body.concurrency ? Number(body.concurrency) : 16,
      timeout_ms: body.timeout_ms ? Number(body.timeout_ms) : 10_000,
    });
    res.status(202).json({ data });
  } catch (err) {
    next(err);
  }
});

businessRouter.post('/batch-enrich/stop', async (_req, res, next) => {
  try {
    const data = await batchEnricher.stop();
    res.json({ data });
  } catch (err) {
    next(err);
  }
});

businessRouter.post('/bulk-upsert', async (req, res, next) => {
  try {
    const rows = Array.isArray(req.body?.rows) ? (req.body.rows as BulkUpsertRow[]) : [];
    if (rows.length === 0) {
      throw new AppError('Danh sách rows trống.', 400, 'BAD_REQUEST');
    }
    if (rows.length > 5000) {
      throw new AppError('Tối đa 5.000 bản ghi mỗi lần đẩy.', 400, 'BAD_REQUEST');
    }
    const result = await businessRepo.bulkUpsert(rows);
    void autoSyncBusinessRowsToEmail(rows).catch(() => {});
    res.json({ data: result });
  } catch (err) {
    next(err);
  }
});

businessRouter.post('/', async (req, res, next) => {
  try {
    const created = await businessRepo.create(req.body || {});
    if (created.email) void autoSyncBusinessRowsToEmail([created]).catch(() => {});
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
    if (updated.email) void autoSyncBusinessRowsToEmail([updated]).catch(() => {});
    res.json({ data: updated });
  } catch (err) {
    next(err);
  }
});

// Anh Hải (2026-12-13): dữ liệu Danh bạ Đối Tác KHÔNG được phép xóa.
const DELETE_FORBIDDEN = 'Không được phép xóa dữ liệu Danh bạ Đối Tác.';
businessRouter.delete('/:id', (_req, res) => {
  res.status(403).json({ error: { code: 'FORBIDDEN', message: DELETE_FORBIDDEN } });
});

businessRouter.post('/bulk-delete', (_req, res) => {
  res.status(403).json({ error: { code: 'FORBIDDEN', message: DELETE_FORBIDDEN } });
});

businessRouter.post('/:id/enrich', async (req, res, next) => {
  try {
    const result = await businessRepo.enrichOne(req.params.id);
    if (result.record?.email) void autoSyncBusinessRowsToEmail([result.record]).catch(() => {});
    res.json({ data: result });
  } catch (err) {
    next(err);
  }
});

businessRouter.post('/bulk-enrich', async (req, res, next) => {
  try {
    const rawIds: string[] = Array.isArray(req.body?.ids) ? req.body.ids.map(String) : [];
    if (rawIds.length === 0) {
      throw new AppError('Vui lòng chọn ít nhất 1 đối tác để cập nhật Website.', 400, 'BAD_REQUEST');
    }
    const ids = rawIds.slice(0, 25);
    const results: Array<{ id: string; record: unknown; found_any: boolean; pages_scanned: number }> = [];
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
      throw new AppError('Vui lòng chọn ít nhất 1 đối tác để nhập CRM.', 400, 'BAD_REQUEST');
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
