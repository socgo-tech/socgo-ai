import { Router } from 'express';
import {
  getFullAiHealth,
  getTestRun,
  listTestRuns,
  runSystemSelfTest,
} from './healthService.js';
import { AppError } from '../utils/errors.js';

export const systemTestsRouter = Router();

// GET /api/health/full (also exposed via app.get('/api/health/full', ...))
export async function handleGetFullHealth(_req: unknown, res: { json: (v: unknown) => void }, next: (e?: unknown) => void) {
  try {
    const data = await getFullAiHealth();
    res.json({ data });
  } catch (err) {
    next(err);
  }
}

// GET /api/system-tests/runs
systemTestsRouter.get('/runs', async (req, res, next) => {
  try {
    const limit = req.query.limit ? Number(req.query.limit) : 30;
    const data = await listTestRuns(limit);
    res.json({ data });
  } catch (err) {
    next(err);
  }
});

// GET /api/system-tests/runs/:id
systemTestsRouter.get('/runs/:id', async (req, res, next) => {
  try {
    const item = await getTestRun(req.params.id);
    if (!item) throw new AppError('Không tìm thấy lần kiểm tra.', 404, 'TEST_RUN_NOT_FOUND');
    res.json({ data: item });
  } catch (err) {
    next(err);
  }
});

// POST /api/system-tests/run
systemTestsRouter.post('/run', async (_req, res, next) => {
  try {
    const record = await runSystemSelfTest('manual', 'Giám đốc');
    res.status(201).json({ data: record });
  } catch (err) {
    next(err);
  }
});
