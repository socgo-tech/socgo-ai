import { Router } from 'express';
import { z } from 'zod';
import { repo } from '../db/index.js';
import { broadcastRealtime } from '../utils/realtime.js';
import { computeUsage, normalizeLimits } from '../utils/aiGateway.js';
import { runAutoApproveTick } from '../utils/autoApprove.js';

export const settingsRouter = Router();

const scheduleSchema = z.object({
  id: z.string().min(1),
  name: z.string().trim().min(1),
  cron: z.string().trim().min(1),
  owner: z.string().trim().min(1),
  enabled: z.boolean(),
});

const updateSettingsSchema = z.object({
  company_name: z.string().trim().min(1).optional(),
  workspace_name: z.string().trim().min(1).optional(),
  timezone: z.string().trim().min(1).optional(),
  language: z.string().trim().min(1).optional(),
  allow_ceo_hire: z.boolean().optional(),
  auto_learning: z.boolean().optional(),
  monthly_budget: z.number().min(0).optional(),
  alert_threshold: z.number().min(1).max(100).optional(),
  schedules: z.array(scheduleSchema).optional(),
  worker_enabled: z.boolean().optional(),
  max_rework: z.number().int().min(0).max(10).optional(),
  auto_ceo: z.boolean().optional(),
  max_concurrency: z.number().int().min(1).max(10).optional(),
  monitor_interval_minutes: z.number().int().min(1).max(1440).optional(),
  auto_approve_all: z.boolean().optional(),
  auto_approve_delay_minutes: z.number().int().min(0).max(10080).optional(),
  auto_approve_scope: z.enum(['all', 'yellow_only', 'full']).optional(),
  ai_gateway_limits: z.record(z.string(), z.number().int().min(0).max(100000)).optional(),
});

const updateDeptSchema = z.object({
  name: z.string().trim().min(1, 'Tên phòng ban không được để trống.').optional(),
  description: z.string().trim().max(200).optional(),
  color: z.string().trim().max(32).optional(),
});

settingsRouter.get('/', async (_req, res, next) => {
  try {
    const [company, departments, settings] = await Promise.all([
      repo.getCompany(),
      repo.listDepartments(),
      repo.getSettings(),
    ]);
    res.json({
      data: {
        company,
        departments,
        settings,
        mode: repo.mode,
      },
    });
  } catch (err) {
    next(err);
  }
});

settingsRouter.patch('/', async (req, res, next) => {
  try {
    const body = updateSettingsSchema.parse(req.body);
    let company = await repo.getCompany();
    if (body.company_name) {
      company = await repo.updateCompany(body.company_name);
    }

    const { company_name: _cn, ...settingsPatch } = body;
    const settings = await repo.updateSettings(settingsPatch);
    broadcastRealtime('settings', 'UPDATE', settings.id);
    if (
      body.auto_approve_all !== undefined ||
      body.auto_approve_delay_minutes !== undefined ||
      body.auto_approve_scope !== undefined
    ) {
      if (settings.auto_approve_all !== false) {
        void runAutoApproveTick();
      }
    }
    res.json({ data: { company, settings } });
  } catch (err) {
    next(err);
  }
});

settingsRouter.get('/workers', async (_req, res, next) => {
  try {
    const [workers, tasks, runs, settings] = await Promise.all([
      repo.listWorkers(),
      repo.listTasks(),
      repo.listAllTaskRuns(),
      repo.getSettings(),
    ]);
    const taskMap = new Map(tasks.map((t) => [t.id, t]));
    const now = Date.now();
    const enriched = workers.map((w) => {
      const lastMs = new Date(w.last_seen_at).getTime();
      const stale = Number.isNaN(lastMs) || now - lastMs > 90_000;
      const computedStatus =
        stale || w.status === 'offline'
          ? 'offline'
          : settings.worker_enabled === false
          ? 'paused'
          : w.status;

      const rawIds =
        Array.isArray(w.current_task_ids) && w.current_task_ids.length > 0
          ? w.current_task_ids
          : w.current_task_id
          ? [w.current_task_id]
          : [];
      const activeTasks = rawIds
        .map((id) => taskMap.get(id))
        .filter((t): t is NonNullable<typeof t> => Boolean(t && t.status === 'IN_PROGRESS'))
        .map((t) => ({ id: t.id, code: t.code, title: t.title, status: t.status }));
      const currentTask = activeTasks[0] || null;

      return {
        ...w,
        computed_status: computedStatus,
        current_task: currentTask,
        active_tasks: activeTasks,
        active_count: activeTasks.length,
      };
    });

    // Compute average duration of finished runs (in seconds)
    const finishedRuns = runs.filter(
      (r) =>
        r.started_at &&
        r.finished_at &&
        r.status === 'succeeded' &&
        r.executor !== 'manual-guard' &&
        r.executor !== 'browser-guard'
    );
    const durationsSec = finishedRuns
      .map((r) => (new Date(r.finished_at!).getTime() - new Date(r.started_at).getTime()) / 1000)
      .filter((s) => Number.isFinite(s) && s >= 0);
    const avgDurationSec =
      durationsSec.length > 0
        ? Math.round(durationsSec.reduce((a, b) => a + b, 0) / durationsSec.length)
        : null;
    const activeTaskCount = tasks.filter((t) => t.status === 'IN_PROGRESS').length;

    res.json({
      data: enriched,
      settings: {
        worker_enabled: settings.worker_enabled ?? true,
        max_rework: settings.max_rework ?? 2,
        auto_ceo: settings.auto_ceo ?? true,
        max_concurrency: settings.max_concurrency ?? 3,
        monitor_interval_minutes: settings.monitor_interval_minutes ?? 15,
        last_monitor_run_at: settings.last_monitor_run_at ?? null,
        last_monitor_status: settings.last_monitor_status ?? 'ok',
      },
      metrics: {
        active_task_count: activeTaskCount,
        avg_duration_sec: avgDurationSec,
        completed_runs_count: durationsSec.length,
      },
    });
  } catch (err) {
    next(err);
  }
});

settingsRouter.patch('/departments/:id', async (req, res, next) => {
  try {
    const body = updateDeptSchema.parse(req.body);
    const department = await repo.updateDepartment(req.params.id, body);
    broadcastRealtime('settings', 'UPDATE', department.id);
    res.json({ data: department });
  } catch (err) {
    next(err);
  }
});

// SG-019 · AI Gateway: tình trạng kết nối từng AI, lượt chạy, hạn mức
settingsRouter.get('/gateway', async (_req, res, next) => {
  try {
    const since = new Date(Date.now() - 7 * 86400_000).toISOString();
    const [workers, runs, settings] = await Promise.all([
      repo.listWorkers(),
      repo.listTaskRunsSince(since),
      repo.getSettings(),
    ]);
    const now = Date.now();
    const machines = workers.map((w) => {
      const lastMs = new Date(w.last_seen_at).getTime();
      const online = !Number.isNaN(lastMs) && now - lastMs <= 90_000 && w.status !== 'offline';
      return { id: w.id, name: w.name, tools: w.tools || [], online, last_seen_at: w.last_seen_at };
    });
    const usage = computeUsage(runs, settings.ai_gateway_limits).map((u) => {
      const key = u.ai === 'antigravity' ? 'antigravity' : u.ai;
      const connected = machines.filter((m) =>
        (m.tools || []).some((t: string) => {
          const tl = String(t).toLowerCase();
          return tl.includes(key) && !tl.includes('chưa đăng nhập');
        })
      );
      return {
        ...u,
        machines: connected.map((m) => ({ name: m.name, online: m.online })),
        connected: connected.some((m) => m.online),
      };
    });
    res.json({
      data: {
        usage,
        machines,
        limits: normalizeLimits(settings.ai_gateway_limits),
        generated_at: new Date().toISOString(),
      },
    });
  } catch (err) {
    next(err);
  }
});
