import { Router } from 'express';
import { z } from 'zod';
import {
  getEmergencyStatus,
  resumeEmergencyStop,
  triggerEmergencyStop,
} from './emergencyService.js';

export const emergencyRouter = Router();

const stopSchema = z.object({
  ly_do: z.string().max(300).optional(),
  reason: z.string().max(300).optional(),
});

const resumeSchema = z.object({
  ids: z.array(z.string().uuid()).optional(),
  resume_all: z.boolean().optional(),
  dismiss_all: z.boolean().optional(),
});

// GET /api/emergency/status
emergencyRouter.get('/status', async (_req, res, next) => {
  try {
    const status = await getEmergencyStatus();
    res.json({ data: status });
  } catch (err) {
    next(err);
  }
});

// POST /api/emergency/stop { ly_do }
emergencyRouter.post('/stop', async (req, res, next) => {
  try {
    const body = stopSchema.parse(req.body || {});
    const reason = (body.ly_do || body.reason || 'Giám đốc bấm nút Dừng khẩn cấp').trim();
    const status = await triggerEmergencyStop('Giám đốc', reason);
    res.json({ data: status });
  } catch (err) {
    next(err);
  }
});

// POST /api/emergency/resume { ids?, resume_all? }
emergencyRouter.post('/resume', async (req, res, next) => {
  try {
    const body = resumeSchema.parse(req.body || {});
    const result = await resumeEmergencyStop('Giám đốc', {
      ids: body.ids,
      resumeAll: Boolean(body.resume_all),
      dismissAll: Boolean(body.dismiss_all),
    });
    res.json({ data: result });
  } catch (err) {
    next(err);
  }
});
