import { Router } from 'express';
import { recurringRepo } from './recurringRepo.js';

export const recurringRouter = Router();

recurringRouter.get('/', async (_req, res, next) => {
  try {
    const items = await recurringRepo.list();
    res.json({ data: items });
  } catch (err) {
    next(err);
  }
});

recurringRouter.post('/', async (req, res, next) => {
  try {
    const created = await recurringRepo.create(req.body || {});
    res.status(201).json({ data: created });
  } catch (err) {
    next(err);
  }
});

recurringRouter.patch('/:id', async (req, res, next) => {
  try {
    const updated = await recurringRepo.update(req.params.id, req.body || {});
    res.json({ data: updated });
  } catch (err) {
    next(err);
  }
});

recurringRouter.delete('/:id', async (req, res, next) => {
  try {
    await recurringRepo.delete(req.params.id);
    res.json({ data: { ok: true } });
  } catch (err) {
    next(err);
  }
});

recurringRouter.get('/:id/runs', async (req, res, next) => {
  try {
    const runs = await recurringRepo.listRuns(req.params.id);
    res.json({ data: runs });
  } catch (err) {
    next(err);
  }
});

recurringRouter.post('/:id/run-now', async (req, res, next) => {
  try {
    const rt = await recurringRepo.getById(req.params.id);
    const result = await recurringRepo.executeRecurringTask(rt, { manual: true });
    res.json({ data: result });
  } catch (err) {
    next(err);
  }
});
