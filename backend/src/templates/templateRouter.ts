import { Router } from 'express';
import { templateRepo } from './templateRepo.js';

export const templateRouter = Router();

templateRouter.get('/', async (_req, res, next) => {
  try {
    const items = await templateRepo.list();
    res.json({ data: items });
  } catch (err) {
    next(err);
  }
});

templateRouter.post('/', async (req, res, next) => {
  try {
    const created = await templateRepo.create(req.body || {});
    res.status(201).json({ data: created });
  } catch (err) {
    next(err);
  }
});

templateRouter.put('/:id', async (req, res, next) => {
  try {
    const updated = await templateRepo.update(req.params.id, req.body || {});
    res.json({ data: updated });
  } catch (err) {
    next(err);
  }
});

templateRouter.patch('/:id', async (req, res, next) => {
  try {
    const updated = await templateRepo.update(req.params.id, req.body || {});
    res.json({ data: updated });
  } catch (err) {
    next(err);
  }
});

templateRouter.post('/:id/duplicate', async (req, res, next) => {
  try {
    const copy = await templateRepo.duplicate(req.params.id);
    res.status(201).json({ data: copy });
  } catch (err) {
    next(err);
  }
});

templateRouter.delete('/:id', async (req, res, next) => {
  try {
    await templateRepo.delete(req.params.id);
    res.json({ data: { ok: true } });
  } catch (err) {
    next(err);
  }
});

templateRouter.post('/:id/run', async (req, res, next) => {
  try {
    const body = req.body || {};
    const result = await templateRepo.runTemplate(req.params.id, {
      bien: body.bien || body.vars || {},
      han_chot: body.han_chot ?? body.due_date ?? null,
      deadline_label: body.deadline_label ?? null,
    });
    res.status(201).json({ data: result });
  } catch (err) {
    next(err);
  }
});
