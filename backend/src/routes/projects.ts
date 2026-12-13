import { Router } from 'express';
import { z } from 'zod';
import { repo } from '../db/index.js';
import { zaloRepo } from '../zalo/zaloRepo.js';
import { AppError } from '../utils/errors.js';
import { broadcastRealtime } from '../utils/realtime.js';

export const projectsRouter = Router();

const createProjectSchema = z.object({
  code: z.string().trim().min(1).optional(),
  name: z.string().trim().min(1, 'Tên dự án không được để trống.'),
  goal: z.string().optional().default(''),
  status: z.enum(['active', 'paused', 'done']).optional().default('active'),
  pm_agent_id: z.string().uuid().nullable().optional(),
  pmAgentId: z.string().uuid().nullable().optional(),
  start_date: z.string().nullable().optional(),
  startDate: z.string().nullable().optional(),
  due_date: z.string().nullable().optional(),
  dueDate: z.string().nullable().optional(),
});

const updateProjectSchema = createProjectSchema.partial();

function computeProjectProgress(total: number, completed: number): number {
  if (total <= 0) return 0;
  if (completed >= total) return 100;
  return Math.min(99, Math.round((completed / total) * 100));
}

projectsRouter.get('/', async (_req, res, next) => {
  try {
    const [projects, tasks, agents, approvals, zaloCampaigns] = await Promise.all([
      repo.listProjects(),
      repo.listTasks(),
      repo.listAgents(),
      repo.listApprovals(),
      zaloRepo.listCampaigns().catch(() => []),
    ]);
    const agentMap = new Map(agents.map((a) => [a.id, a]));
    const zaloByTaskId = new Map(
      zaloCampaigns.filter((c) => c.source_task_id).map((c) => [c.source_task_id as string, c])
    );

    const enriched = await Promise.all(
      projects.map(async (p) => {
        const pTasks = tasks.filter((t) => t.project_id === p.id);
        let completed = pTasks.filter((t) => t.status === 'COMPLETED').length;
        let totalUnits = pTasks.length;
        let completedUnits = completed;

        // Nếu dự án chỉ có 1 phiếu chạy chiến dịch Zalo nhiều người nhận (vd 2 người, 15 người)
        // → hiển thị đúng tiến độ từng lượt gửi (0/2, 1/2, 2/2) thay vì 0/1!
        if (pTasks.length === 1) {
          const zc = zaloByTaskId.get(pTasks[0].id);
          if (zc && (zc.target_count || 0) > 1) {
            totalUnits = zc.target_count;
            completedUnits = Math.min(zc.target_count, zc.sent_count || 0);
          }
        }

        const progress = computeProjectProgress(totalUnits, completedUnits);
        let status = p.status;
        if (pTasks.length > 0 && p.status !== 'paused') {
          const desiredStatus = completed === pTasks.length ? 'done' : 'active';
          if (status !== desiredStatus) {
            status = desiredStatus;
            await repo.updateProject(p.id, { status: desiredStatus }).catch(() => {});
          }
        }
        const pendingApprovals = approvals.filter((a) => a.project_id === p.id && a.status === 'pending').length;
        const assigneeIds = new Set(pTasks.map((t) => t.assignee_agent_id).filter(Boolean));
        return {
          ...p,
          status,
          pm_agent: p.pm_agent_id ? agentMap.get(p.pm_agent_id) || null : null,
          task_count: totalUnits,
          completed_count: completedUnits,
          progress,
          pending_approvals: pendingApprovals,
          agent_count: assigneeIds.size,
        };
      })
    );

    res.json({ data: enriched });
  } catch (err) {
    next(err);
  }
});

projectsRouter.get('/:id', async (req, res, next) => {
  try {
    const project = await repo.getProject(req.params.id);
    if (!project) throw new AppError('Không tìm thấy dự án.', 404, 'NOT_FOUND');

    const [tasks, agents, approvals, knowledge, messages] = await Promise.all([
      repo.listTasks({ projectId: project.id }),
      repo.listAgents(),
      repo.listApprovals({ projectId: project.id }),
      repo.listKnowledge({ projectId: project.id }),
      repo.listCeoMessages(project.id),
    ]);

    const agentMap = new Map(agents.map((a) => [a.id, a]));
    const completed = tasks.filter((t) => t.status === 'COMPLETED').length;
    const progress = computeProjectProgress(tasks.length, completed);
    let status = project.status;
    if (tasks.length > 0 && project.status !== 'paused') {
      const desiredStatus = completed === tasks.length ? 'done' : 'active';
      if (status !== desiredStatus) {
        status = desiredStatus;
        await repo.updateProject(project.id, { status: desiredStatus }).catch(() => {});
      }
    }
    const involvedIds = new Set<string>();
    if (project.pm_agent_id) involvedIds.add(project.pm_agent_id);
    tasks.forEach((t) => {
      if (t.assignee_agent_id) involvedIds.add(t.assignee_agent_id);
    });

    const documents = [
      ...tasks.flatMap((t) =>
        t.output_files.map((file) => ({
          name: file,
          source: `${t.code} · ${t.title}`,
          status: t.status === 'COMPLETED' ? 'Đã duyệt' : 'Bản nháp',
        }))
      ),
      ...messages.flatMap((m) =>
        m.attachments.map((file) => ({
          name: file,
          source: m.sender === 'director' ? 'Giám đốc đính kèm' : 'AI CEO đính kèm',
          status: 'Tài liệu chat',
        }))
      ),
    ];

    res.json({
      data: {
        ...project,
        status,
        pm_agent: project.pm_agent_id ? agentMap.get(project.pm_agent_id) || null : null,
        task_count: tasks.length,
        completed_count: completed,
        progress,
        pending_approvals: approvals.filter((a) => a.status === 'pending').length,
        tasks: tasks.map((t) => ({
          ...t,
          assignee: t.assignee_agent_id ? agentMap.get(t.assignee_agent_id) || null : null,
        })),
        agents: agents.filter((a) => involvedIds.has(a.id)),
        approvals,
        knowledge,
        documents,
        messages,
      },
    });
  } catch (err) {
    next(err);
  }
});

projectsRouter.post('/', async (req, res, next) => {
  try {
    const body = createProjectSchema.parse(req.body);
    const project = await repo.createProject({
      code: body.code || '',
      name: body.name,
      goal: body.goal,
      status: body.status,
      pm_agent_id: body.pm_agent_id ?? body.pmAgentId ?? null,
      start_date: body.start_date ?? body.startDate ?? new Date().toISOString().slice(0, 10),
      due_date: body.due_date ?? body.dueDate ?? null,
    });
    broadcastRealtime('projects', 'INSERT', project.id);
    res.status(201).json({ data: project });
  } catch (err) {
    next(err);
  }
});

projectsRouter.patch('/:id', async (req, res, next) => {
  try {
    const existing = await repo.getProject(req.params.id);
    if (!existing) throw new AppError('Không tìm thấy dự án.', 404, 'NOT_FOUND');

    const body = updateProjectSchema.parse(req.body);
    const patch: Record<string, unknown> = {};
    if (body.code !== undefined) patch.code = body.code;
    if (body.name !== undefined) patch.name = body.name;
    if (body.goal !== undefined) patch.goal = body.goal;
    if (body.status !== undefined) patch.status = body.status;
    if (body.pm_agent_id !== undefined || body.pmAgentId !== undefined) {
      patch.pm_agent_id = body.pm_agent_id ?? body.pmAgentId ?? null;
    }
    if (body.start_date !== undefined || body.startDate !== undefined) {
      patch.start_date = body.start_date ?? body.startDate ?? null;
    }
    if (body.due_date !== undefined || body.dueDate !== undefined) {
      patch.due_date = body.due_date ?? body.dueDate ?? null;
    }
    const project = await repo.updateProject(req.params.id, patch);

    // Khi tiếp tục dự án đang tạm dừng -> tự động đưa các phiếu REWORK / BLOCKED vào hàng đợi chạy tiếp
    if (existing.status === 'paused' && body.status === 'active') {
      const pTasks = await repo.listTasks({ projectId: project.id });
      let requeued = 0;
      for (const t of pTasks) {
        if (t.status === 'REWORK' || t.status === 'BLOCKED') {
          const isCodeTask = t.task_category === 'code' || (t.executor || '').toLowerCase() === 'antigravity';
          const targetStatus = isCodeTask ? 'WAITING_ANTIGRAVITY' : 'QUEUED';
          await repo.updateTask(t.id, { status: targetStatus });
          await repo.addTaskLog({
            task_id: t.id,
            actor: 'director',
            action: 'PROJECT_RESUME_REQUEUE',
            note: `Tiếp tục dự án ${project.code} → đưa phiếu ${t.code} từ ${t.status} sang ${targetStatus}.`,
          });
          requeued++;
        }
      }
      if (requeued > 0) {
        broadcastRealtime('tasks', 'UPDATE');
      }
    }

    broadcastRealtime('projects', 'UPDATE', project.id);
    res.json({ data: project });
  } catch (err) {
    next(err);
  }
});

projectsRouter.delete('/:id', async (req, res, next) => {
  try {
    await repo.deleteProject(req.params.id);
    broadcastRealtime('projects', 'DELETE', req.params.id);
    broadcastRealtime('tasks', 'UPDATE');
    broadcastRealtime('approvals', 'UPDATE');
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});
