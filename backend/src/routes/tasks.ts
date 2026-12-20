import { Router } from 'express';
import { z } from 'zod';
import { config } from '../config.js';
import { repo } from '../db/index.js';
import { zaloRepo } from '../zalo/zaloRepo.js';
import { getPool } from '../db/pgClient.js';
import { TASK_STATUSES, type AutonomyLevel, type TaskStatus } from '../types.js';
import { AppError } from '../utils/errors.js';
import { classifyTaskRouting, writeAntigravityTaskFile, writeChatgptTaskFile } from '../utils/orchestration.js';
import { isFullAutoApproveEnabled } from '../utils/autoApprove.js';
import { broadcastRealtime } from '../utils/realtime.js';
import { invalidateAgentScoreCache } from '../utils/agentScoring.js';
import { isEmergencyStopActive } from '../emergency/emergencyService.js';
import { evaluateExecutionPolicy } from '../policy/policyEngine.js';
import { outputModeRank, resolveTaskOutputMode, verifyTaskCompletionEvidence } from '../policy/taskVerification.js';
import {
  loadTaskChannelEvidencesForGate,
  loadTaskExecutionManifests,
} from '../policy/taskEvidenceLoader.js';
import { resolveStoredApprovalRecord } from '../policy/approvalBinding.js';

export const tasksRouter = Router();

const taskStatusEnum = z.enum(TASK_STATUSES);
const autonomyEnum = z.enum(['green', 'yellow', 'red']);

const createTaskSchema = z.object({
  code: z.string().trim().optional(),
  project_id: z.string().uuid().optional(),
  projectId: z.string().uuid().optional(),
  parent_task_id: z.string().uuid().nullable().optional(),
  parentTaskId: z.string().uuid().nullable().optional(),
  title: z.string().trim().min(1, 'Tiêu đề phiếu công việc không được để trống.'),
  goal: z.string().optional().default(''),
  assignee_agent_id: z.string().uuid().nullable().optional(),
  assigneeAgentId: z.string().uuid().nullable().optional(),
  inputs: z.string().optional().default(''),
  expected_output: z.string().optional().default(''),
  expectedOutput: z.string().optional(),
  acceptance_criteria: z.string().optional().default(''),
  acceptanceCriteria: z.string().optional(),
  tools: z.array(z.string()).optional().default([]),
  output_mode: z.enum(['draft_only', 'schedule_only', 'publish_real']).optional(),
  due_date: z.string().nullable().optional(),
  dueDate: z.string().nullable().optional(),
  autonomy: autonomyEnum.optional().default('green'),
  depends_on: z.array(z.string().uuid()).optional().default([]),
  dependsOn: z.array(z.string().uuid()).optional(),
  executor: z.string().nullable().optional(),
  status: taskStatusEnum.optional().default('NEW'),
  actor: z.string().optional().default('ceo'),
});

const updateTaskSchema = createTaskSchema.partial().extend({
  output_text: z.string().optional(),
  output_files: z.array(z.string()).optional(),
  input_files: z.array(z.string().regex(/^[0-9a-fA-F-]{36}\/[^/\\]+$/)).max(20).optional(),
  task_category: z.string().trim().max(40).nullable().optional(),
  executor: z.string().trim().max(60).nullable().optional(),
});

const setStatusSchema = z.object({
  status: taskStatusEnum,
  note: z.string().optional().default(''),
  actor: z.string().optional().default('ceo'),
});

const submitOutputSchema = z.object({
  text: z.string().trim().min(1, 'Nội dung kết quả không được để trống.'),
  files: z.array(z.string()).optional().default([]),
  actor: z.string().optional(),
});

const reviewSchema = z.object({
  pass: z.boolean(),
  note: z.string().optional().default(''),
  actor: z.string().optional().default('ceo'),
});

async function enforceRedAutonomyRule(
  taskId: string,
  autonomy: AutonomyLevel,
  nextStatus: TaskStatus,
  ctx?: { projectId?: string | null; userId?: string | null; clientActor?: string | null },
) {
  if (autonomy === 'red' && nextStatus === 'QUEUED') {
    const [approvals, settings, emergencyActive] = await Promise.all([
      repo.listApprovals({ taskId }),
      repo.getSettings(),
      isEmergencyStopActive(),
    ]);
    const approvedRec = approvals.find((a) => a.status === 'approved') || null;
    const latestRec = approvals[0] || null;
    const policy = evaluateExecutionPolicy({
      entryPoint: 'manual_api',
      action: 'internal.task_queue',
      subject: {
        actorType: 'director',
        actorId: ctx?.userId || 'director',
        companyId: config.defaultCompanyId,
        verifiedRole: 'director',
        allowedTools: ['*'],
      },
      resource: {
        companyId: config.defaultCompanyId,
        projectId: ctx?.projectId || undefined,
        taskId,
        serverAutonomy: autonomy,
      },
      approval: {
        requiresApproval: true,
        approvalStatus: approvedRec ? 'approved' : (latestRec?.status || 'none'),
        approvalId: approvedRec?.id || latestRec?.id || null,
        fullAutoApproveEnabled: isFullAutoApproveEnabled(settings),
      },
      emergencyStopActive: emergencyActive,
      untrustedClaims: { actor: ctx?.clientActor },
    });
    if (policy.decision === 'DENY') {
      throw new AppError(
        `Chặn chuyển phiếu sang QUEUED (${policy.reason_code}): ${policy.message}`,
        403,
        policy.reason_code,
      );
    }
    if (policy.decision === 'REQUIRE_APPROVAL') {
      throw new AppError(
        'Quy tắc phê duyệt: Công việc mức đỏ (autonomy = red) không được chuyển sang QUEUED khi yêu cầu phê duyệt liên quan chưa được Giám đốc duyệt (approved).',
        400,
        'RED_APPROVAL_REQUIRED',
      );
    }
  }
}

tasksRouter.get('/', async (req, res, next) => {
  try {
    const projectId = typeof req.query.projectId === 'string' && req.query.projectId ? req.query.projectId : undefined;
    const departmentId =
      typeof req.query.departmentId === 'string' && req.query.departmentId ? req.query.departmentId : undefined;
    const assigneeAgentId =
      typeof req.query.assigneeAgentId === 'string' && req.query.assigneeAgentId
        ? req.query.assigneeAgentId
        : undefined;
    const status =
      typeof req.query.status === 'string' && (TASK_STATUSES as readonly string[]).includes(req.query.status)
        ? (req.query.status as TaskStatus)
        : undefined;
    const autonomy =
      typeof req.query.autonomy === 'string' && ['green', 'yellow', 'red'].includes(req.query.autonomy)
        ? (req.query.autonomy as AutonomyLevel)
        : undefined;
    const q = typeof req.query.q === 'string' && req.query.q ? req.query.q : undefined;

    const [tasks, agents, projects, departments] = await Promise.all([
      repo.listTasks({ projectId, departmentId, assigneeAgentId, status, autonomy, q }),
      repo.listAgents(),
      repo.listProjects(),
      repo.listDepartments(),
    ]);

    const agentMap = new Map(agents.map((a) => [a.id, a]));
    const projectMap = new Map(projects.map((p) => [p.id, p]));
    const deptMap = new Map(departments.map((d) => [d.id, d]));

    const enriched = tasks.map((t) => {
      const assignee = t.assignee_agent_id ? agentMap.get(t.assignee_agent_id) || null : null;
      const department = assignee?.department_id ? deptMap.get(assignee.department_id) || null : null;
      return {
        ...t,
        assignee,
        department,
        project: projectMap.get(t.project_id) || null,
      };
    });

    res.json({ data: enriched });
  } catch (err) {
    next(err);
  }
});

// Báo cáo tiến độ hàng đợi 3 làn (Nhanh / Code-Sâu / Media) + AI đang chạy: "còn X việc đang chờ, dự kiến xong lúc Y"
tasksRouter.get('/queue-eta', async (_req, res, next) => {
  try {
    const pool = getPool();
    const [countsRes, avgRes, runningRunsRes, settings] = await Promise.all([
      pool.query<{
        queued: number;
        in_progress: number;
        lane_code: number;
        lane_media: number;
      }>(
        `SELECT
           COUNT(*) FILTER (WHERE status IN ('QUEUED', 'NEW', 'REWORK'))::int AS queued,
           COUNT(*) FILTER (WHERE status IN ('IN_PROGRESS', 'REVIEWING'))::int AS in_progress,
           COUNT(*) FILTER (WHERE status IN ('QUEUED', 'NEW', 'REWORK', 'IN_PROGRESS', 'REVIEWING') AND task_category = 'code')::int AS lane_code,
           COUNT(*) FILTER (WHERE status IN ('QUEUED', 'NEW', 'REWORK', 'IN_PROGRESS', 'REVIEWING') AND task_category IN ('video', 'image'))::int AS lane_media
         FROM public.tasks
         WHERE company_id = $1`,
        [config.defaultCompanyId]
      ),
      pool.query<{ avg_sec: number | null }>(
        `SELECT AVG(EXTRACT(EPOCH FROM (finished_at - started_at)))::float AS avg_sec
           FROM public.task_runs
          WHERE company_id = $1
            AND status = 'succeeded'
            AND finished_at IS NOT NULL
            AND started_at >= NOW() - INTERVAL '7 days'`,
        [config.defaultCompanyId]
      ),
      pool
        .query<{ executor: string }>(
          `SELECT LOWER(COALESCE(executor, '')) AS executor
             FROM public.task_runs
            WHERE company_id = $1
              AND status = 'running'
              AND started_at >= NOW() - INTERVAL '15 minutes'`,
          [config.defaultCompanyId]
        )
        .catch(() => ({ rows: [] as { executor: string }[] })),
      repo.getSettings().catch(() => null),
    ]);

    const queued = countsRes.rows[0]?.queued ?? 0;
    const inProgress = countsRes.rows[0]?.in_progress ?? 0;
    const totalPending = queued + inProgress;
    const laneCode = countsRes.rows[0]?.lane_code ?? 0;
    const laneMedia = countsRes.rows[0]?.lane_media ?? 0;
    const laneFast = Math.max(0, totalPending - laneCode - laneMedia);

    const activeByAi: Record<string, number> = {
      claude: 0,
      codex: 0,
      gemini: 0,
      happywan: 0,
      flow: 0,
      antigravity: 0,
    };
    for (const r of runningRunsRes.rows) {
      const e = r.executor;
      if (e.includes('antigravity')) activeByAi.antigravity++;
      else if (e.includes('happywan') || e.includes('wan2')) activeByAi.happywan++;
      else if (e.includes('flow') || e.includes('veo')) activeByAi.flow++;
      else if (e.includes('gemini')) activeByAi.gemini++;
      else if (e.includes('codex') || e.includes('gpt') || e.includes('openai')) activeByAi.codex++;
      else if (e.includes('claude')) activeByAi.claude++;
    }

    const avgSec = Math.max(6, Math.min(180, Math.round(Number(avgRes.rows[0]?.avg_sec || 20))));
    const conc = Math.max(1, Math.min(10, Number(settings?.max_concurrency) || 4));
    const etaSec = totalPending > 0 ? Math.ceil((totalPending * avgSec) / conc) : 0;
    const etaMinutes = Math.ceil(etaSec / 60);
    const etaDate = new Date(Date.now() + etaSec * 1000);
    const etaVn = new Date(etaDate.getTime() + 7 * 3600_000);
    const etaVnTime = `${String(etaVn.getUTCHours()).padStart(2, '0')}:${String(etaVn.getUTCMinutes()).padStart(2, '0')}`;

    const message =
      totalPending === 0
        ? 'Hiện không còn việc nào đang chờ trong hàng đợi.'
        : `Còn ${queued} việc đang chờ (${inProgress} việc đang chạy), dự kiến xong lúc ${etaVnTime} (~${etaMinutes} phút).`;

    res.json({
      data: {
        queued,
        in_progress: inProgress,
        total_pending: totalPending,
        lanes: { fast: laneFast, deep: laneCode, media: laneMedia },
        active_by_ai: activeByAi,
        avg_sec_per_task: avgSec,
        concurrency: conc,
        eta_minutes: etaMinutes,
        eta_vn_time: etaVnTime,
        message,
      },
    });
  } catch (err) {
    next(err);
  }
});

tasksRouter.get('/:id', async (req, res, next) => {
  try {
    const task = await repo.getTask(req.params.id);
    if (!task) throw new AppError('Không tìm thấy phiếu công việc.', 404, 'NOT_FOUND');

    const [logs, runs, approvals, agents, projects, allTasks, zaloCampaigns] = await Promise.all([
      repo.listTaskLogs(task.id),
      repo.listTaskRuns(task.id),
      repo.listApprovals({ taskId: task.id }),
      repo.listAgents(),
      repo.listProjects(),
      repo.listTasks({ projectId: task.project_id }),
      zaloRepo.listCampaigns().catch(() => []),
    ]);

    const linkedZalo = zaloCampaigns.find((c) => c.source_task_id === task.id) || null;
    const zalo_campaign = linkedZalo
      ? {
          id: linkedZalo.id,
          code: linkedZalo.code,
          title: linkedZalo.title,
          status: linkedZalo.status,
          sent_count: linkedZalo.sent_count,
          target_count: linkedZalo.target_count,
          target_source: linkedZalo.target_source,
        }
      : null;

    const assignee = task.assignee_agent_id ? agents.find((a) => a.id === task.assignee_agent_id) || null : null;
    const project = projects.find((p) => p.id === task.project_id) || null;
    const dependencies = task.depends_on
      .map((depId) => allTasks.find((x) => x.id === depId))
      .filter((x): x is NonNullable<typeof x> => Boolean(x))
      .map((x) => ({ id: x.id, code: x.code, title: x.title, status: x.status }));

    res.json({
      data: {
        ...task,
        assignee,
        project,
        dependencies,
        zalo_campaign,
        approvals,
        logs,
        runs,
      },
    });
  } catch (err) {
    next(err);
  }
});

tasksRouter.post('/', async (req, res, next) => {
  try {
    const body = createTaskSchema.parse(req.body);
    let projectId = body.project_id || body.projectId;
    if (!projectId) {
      const projects = await repo.listProjects();
      if (projects.length === 0) {
        throw new AppError('Chưa có dự án nào để gán công việc.', 400, 'PROJECT_REQUIRED');
      }
      projectId = projects[0].id;
    }

    const assigneeId = body.assignee_agent_id ?? body.assigneeAgentId ?? null;
    const [agents, departments, projects] = await Promise.all([
      repo.listAgents(),
      repo.listDepartments(),
      repo.listProjects(),
    ]);
    const assignee = assigneeId ? agents.find((a) => a.id === assigneeId) || null : null;
    const dept = assignee?.department_id
      ? departments.find((d) => d.id === assignee.department_id) || null
      : null;
    const project = projects.find((p) => p.id === projectId) || null;
    const routing = classifyTaskRouting({
      title: body.title,
      goal: body.goal,
      expected_output: body.expectedOutput ?? body.expected_output,
      executor: body.executor ?? null,
      departmentCode: dept?.code,
    });

    const settings = await repo.getSettings();
    const fullAuto = isFullAutoApproveEnabled(settings);
    let initialStatus: TaskStatus =
      body.autonomy === 'red' && body.status === 'QUEUED' && !fullAuto ? 'PENDING_APPROVAL' : body.status;
    if (
      routing.shouldWaitAntigravity &&
      (body.autonomy !== 'red' || fullAuto) &&
      (initialStatus === 'NEW' || initialStatus === 'QUEUED')
    ) {
      initialStatus = 'WAITING_ANTIGRAVITY';
    }
    if (
      routing.shouldWaitChatgpt &&
      (body.autonomy !== 'red' || fullAuto) &&
      (initialStatus === 'NEW' || initialStatus === 'QUEUED')
    ) {
      initialStatus = 'WAITING_CHATGPT';
    }

    const resolvedOutputMode = resolveTaskOutputMode(
      {
        title: body.title,
        goal: body.goal,
        expected_output: body.expectedOutput ?? body.expected_output,
        acceptance_criteria: body.acceptanceCriteria ?? body.acceptance_criteria,
        tools: body.tools,
        output_mode: body.output_mode,
      },
      body.output_mode,
    );

    let task = await repo.createTask({
      code: body.code,
      project_id: projectId,
      parent_task_id: body.parent_task_id ?? body.parentTaskId ?? null,
      title: body.title,
      goal: body.goal,
      assignee_agent_id: assigneeId,
      inputs: body.inputs,
      expected_output: body.expectedOutput ?? body.expected_output,
      acceptance_criteria: body.acceptanceCriteria ?? body.acceptance_criteria,
      tools: body.tools,
      output_mode: resolvedOutputMode,
      due_date: body.due_date ?? body.dueDate ?? null,
      autonomy: body.autonomy,
      depends_on: body.dependsOn ?? body.depends_on,
      executor: routing.executor ?? body.executor ?? null,
      task_category: routing.category,
      status: initialStatus,
    });

    if (routing.shouldWaitAntigravity || initialStatus === 'WAITING_ANTIGRAVITY') {
      const docPath = writeAntigravityTaskFile(task, {
        projectName: project?.name,
        projectCode: project?.code,
        departmentName: dept?.name,
        assigneeName: assignee?.name,
      });
      task = await repo.updateTask(task.id, { antigravity_doc_path: docPath });
    }

    if (initialStatus === 'WAITING_CHATGPT') {
      const gptDoc = writeChatgptTaskFile(task, {
        projectName: project?.name,
        departmentName: dept?.name,
        assigneeName: assignee?.name,
        isImage: routing.category === 'image',
      });
      task = await repo.updateTask(task.id, { antigravity_doc_path: gptDoc });
    }

    await repo.addTaskLog({
      task_id: task.id,
      actor: body.actor || 'ceo',
      action: 'CREATE_TASK',
      note: task.antigravity_doc_path
        ? `Tạo phiếu công việc ${task.code}: ${task.title} → Chờ Antigravity (${task.antigravity_doc_path})`
        : `Tạo phiếu công việc ${task.code}: ${task.title}`,
    });

    broadcastRealtime('tasks', 'INSERT', task.id);
    res.status(201).json({ data: task });
  } catch (err) {
    next(err);
  }
});

tasksRouter.patch('/:id', async (req, res, next) => {
  try {
    const current = await repo.getTask(req.params.id);
    if (!current) throw new AppError('Không tìm thấy phiếu công việc.', 404, 'NOT_FOUND');

    const body = updateTaskSchema.parse(req.body);
    const nextAutonomy = body.autonomy ?? current.autonomy;
    const nextStatus = body.status ?? current.status;
    await enforceRedAutonomyRule(current.id, nextAutonomy, nextStatus);

    const patch: Record<string, unknown> = {};
    if (body.title !== undefined) patch.title = body.title;
    if (body.goal !== undefined) patch.goal = body.goal;
    if (body.inputs !== undefined) patch.inputs = body.inputs;
    if (body.expected_output !== undefined || body.expectedOutput !== undefined) {
      patch.expected_output = body.expectedOutput ?? body.expected_output;
    }
    if (body.acceptance_criteria !== undefined || body.acceptanceCriteria !== undefined) {
      patch.acceptance_criteria = body.acceptanceCriteria ?? body.acceptance_criteria;
    }
    if (body.tools !== undefined) patch.tools = body.tools;
    if (body.due_date !== undefined || body.dueDate !== undefined) {
      patch.due_date = body.due_date ?? body.dueDate ?? null;
    }
    if (body.autonomy !== undefined) patch.autonomy = body.autonomy;
    if (body.status !== undefined) patch.status = body.status;
    if (body.assignee_agent_id !== undefined || body.assigneeAgentId !== undefined) {
      patch.assignee_agent_id = body.assignee_agent_id ?? body.assigneeAgentId ?? null;
    }
    if (body.output_text !== undefined) patch.output_text = body.output_text;
    if (body.output_files !== undefined) patch.output_files = body.output_files;
    if (body.output_mode !== undefined) {
      // Hotfix B07.4a (H02): Forbid changing output_mode to weaken/bypass approved verification conditions!
      const currentMode = resolveTaskOutputMode(current);
      const isDowngrade = outputModeRank(body.output_mode) < outputModeRank(currentMode);
      const manifests = await loadTaskExecutionManifests(current.id);
      let hasApprovedManifest = false;
      for (const m of manifests) {
        const appr = await resolveStoredApprovalRecord(m.approval_id);
        if (appr?.status === 'approved') {
          hasApprovedManifest = true;
          if (outputModeRank(body.output_mode) < outputModeRank(m.output_mode)) {
            throw new AppError(
              `Không được hạ output_mode ("${m.output_mode}" -> "${body.output_mode}") để bỏ qua điều kiện nghiệm thu đã được phê duyệt.`,
              409,
              'OUTPUT_MODE_LOCKED_BY_APPROVAL',
            );
          }
        }
      }
      if (isDowngrade) {
        if (hasApprovedManifest) {
          throw new AppError(
            'Không được thay đổi output_mode để bỏ qua điều kiện nghiệm thu đã được phê duyệt.',
            409,
            'OUTPUT_MODE_LOCKED_BY_APPROVAL',
          );
        }
        let taskApprovals: Awaited<ReturnType<typeof repo.listApprovals>> = [];
        try {
          taskApprovals = await repo.listApprovals({ taskId: current.id });
        } catch (err) {
          if (config.databaseUrl) throw err;
        }
        if (taskApprovals.some((a) => a.status === 'approved')) {
          throw new AppError(
            'Không được thay đổi output_mode để hạ điều kiện nghiệm thu của phiếu đã được phê duyệt.',
            409,
            'OUTPUT_MODE_LOCKED_BY_APPROVAL',
          );
        }
      }
      patch.output_mode = body.output_mode;
    }
    if (body.input_files !== undefined) patch.input_files = body.input_files;
    if (body.task_category !== undefined) patch.task_category = body.task_category;
    if (body.executor !== undefined) patch.executor = body.executor;
    if (body.depends_on !== undefined || body.dependsOn !== undefined) {
      const deps = Array.from(new Set(body.dependsOn ?? body.depends_on ?? [])).filter((id) => id !== current.id);
      patch.depends_on = deps;
    }

    const updated = await repo.updateTask(current.id, patch);
    await repo.addTaskLog({
      task_id: current.id,
      actor: body.actor || 'ceo',
      action: 'UPDATE_TASK',
      note: `Cập nhật phiếu ${current.code}.`,
    });

    broadcastRealtime('tasks', 'UPDATE', updated.id);
    if (patch.status && ['FAILED', 'CANCELLED', 'COMPLETED'].includes(String(patch.status).toUpperCase())) {
      broadcastRealtime('approvals', 'UPDATE');
    }
    res.json({ data: updated });
  } catch (err) {
    next(err);
  }
});

// window.socgo.setStatus(id, status, note)
tasksRouter.post('/:id/status', async (req, res, next) => {
  try {
    const current = await repo.getTask(req.params.id);
    if (!current) throw new AppError('Không tìm thấy phiếu công việc.', 404, 'NOT_FOUND');

    const body = setStatusSchema.parse(req.body);
    await enforceRedAutonomyRule(current.id, current.autonomy, body.status);

    let docPath = current.antigravity_doc_path ?? null;
    if ((body.status === 'WAITING_ANTIGRAVITY' || body.status === 'WAITING_CHATGPT') && !docPath) {
      const [agents, departments, projects] = await Promise.all([
        repo.listAgents(),
        repo.listDepartments(),
        repo.listProjects(),
      ]);
      const assignee = current.assignee_agent_id
        ? agents.find((a) => a.id === current.assignee_agent_id) || null
        : null;
      const dept = assignee?.department_id
        ? departments.find((d) => d.id === assignee.department_id) || null
        : null;
      const project = projects.find((p) => p.id === current.project_id) || null;
      docPath =
        body.status === 'WAITING_CHATGPT'
          ? writeChatgptTaskFile(current, {
              projectName: project?.name,
              departmentName: dept?.name,
              assigneeName: assignee?.name,
            })
          : writeAntigravityTaskFile(current, {
              projectName: project?.name,
              projectCode: project?.code,
              departmentName: dept?.name,
              assigneeName: assignee?.name,
            });
    }

    const updated = await repo.updateTask(current.id, {
      status: body.status,
      ...(docPath ? { antigravity_doc_path: docPath } : {}),
    });
    if (body.status === 'COMPLETED' || current.status === 'COMPLETED') {
      invalidateAgentScoreCache();
    }
    const log = await repo.addTaskLog({
      task_id: current.id,
      actor: body.actor || 'ceo',
      action: 'STATUS_CHANGE',
      note: body.note || `Chuyển trạng thái từ ${current.status} sang ${body.status}.`,
    });

    broadcastRealtime('tasks', 'UPDATE', updated.id);
    if (['FAILED', 'CANCELLED', 'COMPLETED'].includes(String(body.status).toUpperCase())) {
      broadcastRealtime('approvals', 'UPDATE');
    }
    res.json({ data: updated, log });
  } catch (err) {
    next(err);
  }
});

// window.socgo.submitOutput(id, { text, files })
tasksRouter.post('/:id/submit', async (req, res, next) => {
  try {
    const current = await repo.getTask(req.params.id);
    if (!current) throw new AppError('Không tìm thấy phiếu công việc.', 404, 'NOT_FOUND');

    const body = submitOutputSchema.parse(req.body);
    let actorName = body.actor || 'ceo';
    if (!body.actor && current.assignee_agent_id) {
      const assignee = await repo.getAgent(current.assignee_agent_id);
      if (assignee) actorName = assignee.name;
    }

    const updated = await repo.updateTask(current.id, {
      output_text: body.text,
      output_files: body.files.length > 0 ? body.files : current.output_files,
      status: 'REVIEWING',
    });

    const log = await repo.addTaskLog({
      task_id: current.id,
      actor: actorName,
      action: 'SUBMIT_OUTPUT',
      note: `Nộp kết quả và chuyển sang REVIEWING: ${body.text.slice(0, 140)}`,
    });

    broadcastRealtime('tasks', 'UPDATE', updated.id);
    res.json({ data: updated, log });
  } catch (err) {
    next(err);
  }
});

// window.socgo.review(id, { pass, note })
tasksRouter.post('/:id/review', async (req, res, next) => {
  try {
    const current = await repo.getTask(req.params.id);
    if (!current) throw new AppError('Không tìm thấy phiếu công việc.', 404, 'NOT_FOUND');

    const body = reviewSchema.parse(req.body);

    if (body.pass) {
      // Guardrail 1: All depends_on must be COMPLETED before a task can pass review
      if (current.depends_on && current.depends_on.length > 0) {
        const projectTasks = await repo.listTasks({ projectId: current.project_id });
        const incompleteDeps = current.depends_on
          .map((depId) => projectTasks.find((t) => t.id === depId))
          .filter((dep) => !dep || dep.status !== 'COMPLETED');
        if (incompleteDeps.length > 0) {
          throw new AppError(
            `Không thể nghiệm thu ĐẠT khi phiếu phụ thuộc chưa hoàn thành (${incompleteDeps
              .map((d) => d?.code || 'unknown')
              .join(', ')}).`,
            400,
            'DEPENDENCIES_NOT_COMPLETED'
          );
        }
      }

      // Guardrail 2: Cannot pass review on a task that has not been submitted / has empty output
      if (
        ['NEW', 'PLANNING', 'PENDING_APPROVAL', 'QUEUED'].includes(current.status) ||
        (!current.output_text.trim() && current.output_files.length === 0)
      ) {
        throw new AppError(
          'Không thể nghiệm thu ĐẠT khi phiếu chưa thực hiện hoặc chưa có kết quả nộp (output).',
          400,
          'REVIEW_PRECONDITION_FAILED'
        );
      }

      // Step 07.2, 07.3 & 07.4a (R03, R04, C01, H02): Always check approved task manifests even if task.output_mode was tampered!
      const outputMode = resolveTaskOutputMode(current);
      const channelCheck = await loadTaskChannelEvidencesForGate(current.id, outputMode);
      const evidence = verifyTaskCompletionEvidence(current, {
        channelEvidences: channelCheck.evidences,
        expectedTargets: channelCheck.expectedTargets,
        expectedTargetCount: channelCheck.expectedTargetCount,
        evidenceLookupError: channelCheck.lookupError,
        missingApprovalManifest: channelCheck.missingApprovalManifest,
        manifestOutputMode: channelCheck.manifestOutputMode,
      });
      if (!evidence.passed) {
        throw new AppError(
          `Không thể nghiệm thu ĐẠT (${evidence.reason_code}): ${evidence.message}`,
          400,
          evidence.reason_code,
        );
      }
    }

    const nextReworkCount = body.pass ? current.rework_count : current.rework_count + 1;
    const isCodeTask =
      current.task_category === 'code' || (current.executor || '').toLowerCase() === 'antigravity';
    const nextStatus: TaskStatus = body.pass
      ? 'COMPLETED'
      : isCodeTask
        ? 'WAITING_ANTIGRAVITY'
        : 'QUEUED';

    const updated = await repo.updateTask(current.id, {
      status: nextStatus,
      rework_count: nextReworkCount,
    });
    invalidateAgentScoreCache();

    const log = await repo.addTaskLog({
      task_id: current.id,
      actor: body.actor || 'ceo',
      action: body.pass ? 'REVIEW_PASS' : 'REVIEW_REWORK',
      note:
        body.note ||
        (body.pass
          ? 'Nghiệm thu đạt yêu cầu → COMPLETED.'
          : `Yêu cầu triển khai lại (lần #${nextReworkCount}) → đưa lại vào ${nextStatus}.`),
    });

    broadcastRealtime('tasks', 'UPDATE', updated.id);
    if (body.pass) {
      broadcastRealtime('approvals', 'UPDATE');
    }
    res.json({ data: updated, log });
  } catch (err) {
    next(err);
  }
});
