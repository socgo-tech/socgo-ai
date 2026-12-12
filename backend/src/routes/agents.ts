import { Router } from 'express';
import { z } from 'zod';
import { repo } from '../db/index.js';
import { AppError } from '../utils/errors.js';
import { broadcastRealtime } from '../utils/realtime.js';
import { getAgentScoreById, getAllAgentScores } from '../utils/agentScoring.js';

export const agentsRouter = Router();

const createAgentSchema = z.object({
  department_id: z.string().uuid().nullable().optional(),
  departmentId: z.string().uuid().nullable().optional(),
  departmentCode: z.string().trim().min(1).optional(),
  name: z.string().trim().min(1, 'Tên nhân sự AI không được để trống.'),
  role: z.string().trim().min(1, 'Vai trò không được để trống.'),
  skills: z.array(z.string()).optional().default([]),
  tools: z.array(z.string()).optional().default([]),
  status: z.enum(['active', 'paused']).optional().default('active'),
  manager_agent_id: z.string().uuid().nullable().optional(),
  managerAgentId: z.string().uuid().nullable().optional(),
  created_by: z.enum(['ceo', 'director']).optional().default('ceo'),
  createdBy: z.enum(['ceo', 'director']).optional(),
});

const createDepartmentSchema = z.object({
  name: z.string().trim().min(1, 'Tên phòng ban không được để trống.').max(80),
  code: z.string().trim().max(40).optional(),
  description: z.string().trim().max(200).optional().default(''),
  color: z.string().trim().max(32).optional().default(''),
});

function slugifyDeptCode(input: string): string {
  const cleaned = input
    .toLocaleLowerCase('vi')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/^ai[\s_-]+/i, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 36);
  return cleaned.length >= 2 ? cleaned : `dept_${Date.now().toString(36).slice(-4)}`;
}

const updateAgentSchema = createAgentSchema.partial();

agentsRouter.get('/departments', async (_req, res, next) => {
  try {
    const departments = await repo.listDepartments();
    res.json({ data: departments });
  } catch (err) {
    next(err);
  }
});

agentsRouter.post('/departments', async (req, res, next) => {
  try {
    const body = createDepartmentSchema.parse(req.body);
    const code = slugifyDeptCode(body.code && body.code.length > 0 ? body.code : body.name);
    if (!/^[a-z0-9][a-z0-9_-]{1,39}$/.test(code)) {
      throw new AppError(
        'Mã phòng ban chỉ gồm chữ thường không dấu, số, dấu gạch dưới hoặc gạch ngang (2-40 ký tự).',
        400,
        'INVALID_DEPARTMENT_CODE'
      );
    }
    const department = await repo.createDepartment({
      name: body.name,
      code,
      description: body.description,
      color: body.color,
    });
    broadcastRealtime('agents', 'INSERT', department.id);
    broadcastRealtime('settings', 'UPDATE', department.id);
    res.status(201).json({ data: department });
  } catch (err) {
    next(err);
  }
});

const updateDepartmentSchema = z.object({
  name: z.string().trim().min(1, 'Tên phòng ban không được để trống.').max(80).optional(),
  description: z.string().trim().max(200).optional(),
  color: z.string().trim().max(32).optional(),
  status: z.enum(['active', 'inactive']).optional(),
});

agentsRouter.patch('/departments/:id', async (req, res, next) => {
  try {
    const body = updateDepartmentSchema.parse(req.body);
    const patch: {
      name?: string;
      description?: string;
      color?: string;
      status?: 'active' | 'inactive';
    } = {};
    if (body.name !== undefined) patch.name = body.name;
    if (body.description !== undefined) patch.description = body.description;
    if (body.color !== undefined) patch.color = body.color;
    if (body.status !== undefined) patch.status = body.status;
    const updated = await repo.updateDepartment(req.params.id, patch);
    broadcastRealtime('agents', 'UPDATE', updated.id);
    broadcastRealtime('settings', 'UPDATE', updated.id);
    res.json({ data: updated });
  } catch (err) {
    next(err);
  }
});

agentsRouter.get('/', async (_req, res, next) => {
  try {
    const [agents, departments, tasks] = await Promise.all([
      repo.listAgents(),
      repo.listDepartments(),
      repo.listTasks(),
    ]);
    const deptMap = new Map(departments.map((d) => [d.id, d]));

    const enriched = agents.map((a) => {
      const aTasks = tasks.filter((t) => t.assignee_agent_id === a.id);
      const completed = aTasks.filter((t) => t.status === 'COMPLETED');
      const firstPass = completed.filter((t) => t.rework_count === 0).length;
      const activeTasks = aTasks.filter((t) =>
        ['QUEUED', 'IN_PROGRESS', 'REVIEWING', 'REWORK'].includes(t.status)
      );
      const evaluated = aTasks.filter(
        (t) => t.status === 'COMPLETED' || t.status === 'REWORK' || t.rework_count > 0
      );
      return {
        ...a,
        department: a.department_id ? deptMap.get(a.department_id) || null : null,
        completed_count: completed.length,
        active_count: activeTasks.length,
        first_pass_rate: evaluated.length > 0 ? Math.round((firstPass / evaluated.length) * 100) : null,
      };
    });

    res.json({ data: enriched, departments });
  } catch (err) {
    next(err);
  }
});

agentsRouter.get('/scores', async (req, res, next) => {
  try {
    const refresh = req.query.refresh === '1';
    const scores = await getAllAgentScores(refresh);
    res.json({ data: scores });
  } catch (err) {
    next(err);
  }
});

agentsRouter.get('/:id/score', async (req, res, next) => {
  try {
    const refresh = req.query.refresh === '1';
    const score = await getAgentScoreById(req.params.id, refresh);
    if (!score) throw new AppError('Không tìm thấy bảng điểm nhân sự AI.', 404, 'NOT_FOUND');
    res.json({ data: score });
  } catch (err) {
    next(err);
  }
});

agentsRouter.get('/:id', async (req, res, next) => {
  try {
    const agent = await repo.getAgent(req.params.id);
    if (!agent) throw new AppError('Không tìm thấy nhân sự AI.', 404, 'NOT_FOUND');

    const [departments, agents, tasks] = await Promise.all([
      repo.listDepartments(),
      repo.listAgents(),
      repo.listTasks({ assigneeAgentId: agent.id }),
    ]);

    const department = departments.find((d) => d.id === agent.department_id) || null;
    const manager = agents.find((a) => a.id === agent.manager_agent_id) || null;
    const completed = tasks.filter((t) => t.status === 'COMPLETED');
    const firstPass = completed.filter((t) => t.rework_count === 0).length;
    const activeTasks = tasks.filter((t) =>
      ['NEW', 'PLANNING', 'PENDING_APPROVAL', 'QUEUED', 'IN_PROGRESS', 'REVIEWING', 'REWORK'].includes(t.status)
    );

    const evaluated = tasks.filter(
      (t) => t.status === 'COMPLETED' || t.status === 'REWORK' || t.rework_count > 0
    );

    res.json({
      data: {
        ...agent,
        department,
        manager,
        completed_count: completed.length,
        active_count: activeTasks.length,
        first_pass_rate: evaluated.length > 0 ? Math.round((firstPass / evaluated.length) * 100) : null,
        tasks,
      },
    });
  } catch (err) {
    next(err);
  }
});

agentsRouter.post('/', async (req, res, next) => {
  try {
    const body = createAgentSchema.parse(req.body);
    let departmentId = body.department_id ?? body.departmentId ?? null;
    if (!departmentId && body.departmentCode) {
      const depts = await repo.listDepartments();
      const found = depts.find((d) => d.code === body.departmentCode);
      if (found) departmentId = found.id;
    }

    const agent = await repo.createAgent({
      department_id: departmentId,
      name: body.name,
      role: body.role,
      skills: body.skills,
      tools: body.tools,
      status: body.status,
      manager_agent_id: body.manager_agent_id ?? body.managerAgentId ?? null,
      created_by: body.createdBy ?? body.created_by ?? 'ceo',
    });
    broadcastRealtime('agents', 'INSERT', agent.id);
    res.status(201).json({ data: agent });
  } catch (err) {
    next(err);
  }
});

agentsRouter.patch('/:id', async (req, res, next) => {
  try {
    const body = updateAgentSchema.parse(req.body);
    const patch: Record<string, unknown> = {};
    if (body.name !== undefined) patch.name = body.name;
    if (body.role !== undefined) patch.role = body.role;
    if (body.skills !== undefined) patch.skills = body.skills;
    if (body.tools !== undefined) patch.tools = body.tools;
    if (body.status !== undefined) patch.status = body.status;
    if (body.department_id !== undefined || body.departmentId !== undefined) {
      patch.department_id = body.department_id ?? body.departmentId ?? null;
    }
    if (body.manager_agent_id !== undefined || body.managerAgentId !== undefined) {
      patch.manager_agent_id = body.manager_agent_id ?? body.managerAgentId ?? null;
    }
    const updated = await repo.updateAgent(req.params.id, patch);
    broadcastRealtime('agents', 'UPDATE', updated.id);
    res.json({ data: updated });
  } catch (err) {
    next(err);
  }
});
