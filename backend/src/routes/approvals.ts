import { Router } from 'express';
import { z } from 'zod';
import { config } from '../config.js';
import { repo } from '../db/index.js';
import { getPool } from '../db/pgClient.js';
import type { ApprovalStatus, Project, Task } from '../types.js';
import { AppError } from '../utils/errors.js';
import { broadcastRealtime } from '../utils/realtime.js';
import { zaloPersonalService } from '../zalo/zaloPersonalService.js';
import { zaloRepo } from '../zalo/zaloRepo.js';
import { triggerZaloSchedulerTick } from '../zalo/zaloScheduler.js';
import { emailRepo } from '../email/emailRepo.js';
import { triggerEmailSchedulerTick } from '../email/emailScheduler.js';
import { socialRepo } from '../social/socialRepo.js';
import { resolveUploadRefs } from '../utils/uploadRefs.js';
import { classifyTaskRouting, writeAntigravityTaskFile, writeChatgptTaskFile } from '../utils/orchestration.js';
import { findDuplicateProject, findProjectByCode, findSimilarTask, planDueDate } from '../utils/projectMerge.js';
import { buildScheduledDelegationSubject } from '../policy/policyEngine.js';
import {
  approvalSnapshotStore,
  approveAndPersistApprovalSnapshot,
  buildExecutionSnapshot,
  decideApprovalAndSnapshotInDb,
  detectInternalInstructionsInSnapshot,
  formatApprovalExecutionPreview,
  loadApprovalSnapshotsBatchFromDb,
  resolveStoredApprovalRecord,
  revokeApprovalAndSnapshotInDb,
  saveAndPersistApprovalSnapshot,
} from '../policy/approvalBinding.js';
import type { SideEffectChannel } from '../sandbox/executionGuard.js';
import {
  buildExpectedTargetsFromExecutionSnapshot,
  extractScheduleProofForPost,
  saveAndPersistTaskExecutionManifest,
} from '../policy/taskEvidenceLoader.js';
import { computeTaskOutputHash, resolveTaskOutputMode } from '../policy/taskVerification.js';

function normalizeVi(text: string): string {
  return text
    .toLocaleLowerCase('vi')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd');
}

export const approvalsRouter = Router();

const executionSnapshotSchema = z.object({
  action: z.string().min(1),
  channel: z.enum(['zalo', 'email', 'facebook', 'tiktok', 'youtube', 'browser', 'ai']),
  sender_account_id: z.string().min(1),
  target_ids: z.array(z.string()).default([]),
  content_text: z.string().optional().default(''),
  email_subject: z.string().optional(),
  email_text: z.string().optional(),
  email_html: z.string().optional(),
  title: z.string().optional(),
  caption: z.string().optional(),
  hashtags: z.array(z.string()).optional(),
  publish_options: z.record(z.union([z.string(), z.number(), z.boolean(), z.null()])).optional(),
  media_refs: z.array(z.string()).optional().default([]),
  scheduled_at: z.string().nullable().optional().default(null),
  entity_type: z.string().optional(),
  entity_id: z.string().optional(),
  previous_approval_id: z.string().optional(),
});

const createApprovalSchema = z.object({
  title: z.string().trim().min(1, 'Tiêu đề yêu cầu phê duyệt không được để trống.'),
  content: z.string().optional().default(''),
  level: z.enum(['yellow', 'red']).optional().default('yellow'),
  plan_version: z.number().int().min(1).optional().default(1),
  project_id: z.string().uuid().nullable().optional(),
  projectId: z.string().uuid().nullable().optional(),
  task_id: z.string().uuid().nullable().optional(),
  taskId: z.string().uuid().nullable().optional(),
  execution_snapshot: executionSnapshotSchema.optional(),
});

const decideSchema = z.object({
  status: z.enum(['approved', 'rejected', 'changes_requested']),
  director_note: z.string().optional(),
  note: z.string().optional(),
});

approvalsRouter.get('/', async (req, res, next) => {
  try {
    const status =
      typeof req.query.status === 'string' &&
      ['pending', 'approved', 'rejected', 'changes_requested'].includes(req.query.status)
        ? (req.query.status as ApprovalStatus)
        : undefined;
    const projectId =
      typeof req.query.projectId === 'string' && req.query.projectId ? req.query.projectId : undefined;
    const taskId = typeof req.query.taskId === 'string' && req.query.taskId ? req.query.taskId : undefined;

    const approvals = await repo.listApprovals({ status, projectId, taskId });
    if (approvals.length === 0) {
      res.json({ data: [] });
      return;
    }

    const approvalIds = approvals.map((a) => a.id);
    const projectIds = Array.from(new Set(approvals.map((a) => a.project_id).filter((x): x is string => Boolean(x))));
    const taskIds = Array.from(new Set(approvals.map((a) => a.task_id).filter((x): x is string => Boolean(x))));
    const pool = getPool();

    const [projectsRes, tasksRes, zaloCampRes, zaloConvRes, dbSnapshotsMap] = await Promise.all([
      projectIds.length > 0
        ? pool
            .query<Project>(`SELECT * FROM public.projects WHERE id = ANY($1::uuid[])`, [projectIds])
            .then((r) => r.rows)
            .catch(() => [] as Project[])
        : Promise.resolve([] as Project[]),
      taskIds.length > 0
        ? pool
            .query<Task>(`SELECT * FROM public.tasks WHERE id = ANY($1::uuid[])`, [taskIds])
            .then((r) => r.rows)
            .catch(() => [] as Task[])
        : Promise.resolve([] as Task[]),
      pool
        .query<{ approval_id: string | null } & Record<string, unknown>>(
          `SELECT * FROM public.zalo_campaigns WHERE approval_id = ANY($1::uuid[])`,
          [approvalIds]
        )
        .then((r) => r.rows)
        .catch(() => []),
      pool
        .query<{ ai_reply_approval_id: string | null } & Record<string, unknown>>(
          `SELECT * FROM public.zalo_conversations WHERE ai_reply_approval_id = ANY($1::uuid[])`,
          [approvalIds]
        )
        .then((r) => r.rows)
        .catch(() => []),
      config.databaseUrl
        ? loadApprovalSnapshotsBatchFromDb(approvalIds)
        : Promise.resolve(new Map()),
    ]);

    const projectMap = new Map(projectsRes.map((p) => [p.id, p]));
    const taskMap = new Map(tasksRes.map((t) => [t.id, t]));
    const zaloCampByApproval = new Map(
      zaloCampRes.filter((c) => c.approval_id).map((c) => [c.approval_id!, c])
    );
    const zaloConvByApproval = new Map(
      zaloConvRes.filter((c) => c.ai_reply_approval_id).map((c) => [c.ai_reply_approval_id!, c])
    );

    const enriched = approvals.map((a) => ({
      ...a,
      project: a.project_id ? projectMap.get(a.project_id) || null : null,
      task: a.task_id ? taskMap.get(a.task_id) || null : null,
      zalo_campaign: zaloCampByApproval.get(a.id) || null,
      zalo_reply: zaloConvByApproval.get(a.id) || null,
      // R02: When PostgreSQL is configured, NEVER fall back to RAM cache!
      execution_snapshot: config.databaseUrl
        ? dbSnapshotsMap.get(a.id) ?? null
        : approvalSnapshotStore.get(a.id) ?? null,
    }));

    res.json({ data: enriched });
  } catch (err) {
    next(err);
  }
});

approvalsRouter.post('/', async (req, res, next) => {
  try {
    const body = createApprovalSchema.parse(req.body);
    const taskId = body.task_id ?? body.taskId ?? null;

    let finalContent = body.content;
    let builtSnapshot = null;
    let previousSnapshot = null;
    if (body.execution_snapshot) {
      builtSnapshot = buildExecutionSnapshot({
        action: body.execution_snapshot.action,
        channel: body.execution_snapshot.channel as SideEffectChannel,
        senderAccountId: body.execution_snapshot.sender_account_id,
        targetIds: body.execution_snapshot.target_ids,
        contentText: body.execution_snapshot.content_text,
        emailSubject: body.execution_snapshot.email_subject,
        emailText: body.execution_snapshot.email_text,
        emailHtml: body.execution_snapshot.email_html,
        title: body.execution_snapshot.title,
        caption: body.execution_snapshot.caption,
        hashtags: body.execution_snapshot.hashtags,
        publishOptions: body.execution_snapshot.publish_options,
        mediaRefs: body.execution_snapshot.media_refs,
        scheduledAt: body.execution_snapshot.scheduled_at,
      });
      const leak = detectInternalInstructionsInSnapshot(builtSnapshot);
      if (!leak.clean) {
        throw new AppError(
          `Không thể trình duyệt nội dung có lẫn chỉ dẫn làm việc nội bộ (${leak.matchedSignals.join(', ')}).`,
          400,
          'INTERNAL_INSTRUCTIONS_LEAKED',
        );
      }
      if (body.execution_snapshot.previous_approval_id) {
        const prevRec = await resolveStoredApprovalRecord(body.execution_snapshot.previous_approval_id).catch(() => null);
        previousSnapshot = prevRec?.snapshot ?? null;
      }
      const preview = formatApprovalExecutionPreview(builtSnapshot, {
        previousSnapshot,
        version: body.plan_version,
      });
      finalContent = body.content ? `${body.content}\n\n${preview}` : preview;
    }

    const approval = await repo.createApproval({
      project_id: body.project_id ?? body.projectId ?? null,
      task_id: taskId,
      title: body.title,
      content: finalContent,
      plan_version: body.plan_version,
      level: body.level,
    });

    if (builtSnapshot) {
      await saveAndPersistApprovalSnapshot({
        approval_id: approval.id,
        company_id: config.defaultCompanyId,
        kind: 'execution',
        entity_type: body.execution_snapshot?.entity_type || '',
        entity_id: body.execution_snapshot?.entity_id || taskId || '',
        version: body.plan_version,
        status: 'pending',
        snapshot: builtSnapshot,
        previous_snapshot: previousSnapshot,
      });
      if (taskId) {
        const sourceTask = await repo.getTask(taskId).catch(() => null);
        await saveAndPersistTaskExecutionManifest({
          company_id: config.defaultCompanyId,
          task_id: taskId,
          approval_id: approval.id,
          output_mode: sourceTask
            ? resolveTaskOutputMode(sourceTask)
            : builtSnapshot.scheduled_at
              ? 'schedule_only'
              : 'publish_real',
          task_output_hash: sourceTask ? computeTaskOutputHash(sourceTask) : '',
          expected_targets: buildExpectedTargetsFromExecutionSnapshot({
            approvalId: approval.id,
            taskId,
            defaultPostId: body.execution_snapshot?.entity_id || null,
            snapshot: builtSnapshot,
          }),
        });
      }
    }

    if (taskId) {
      await repo.addTaskLog({
        task_id: taskId,
        actor: 'ceo',
        action: 'REQUEST_APPROVAL',
        note: `Gửi yêu cầu phê duyệt mức ${body.level}: ${body.title}`,
      });
    }

    broadcastRealtime('approvals', 'INSERT', approval.id);
    res.status(201).json({ data: approval });
  } catch (err) {
    next(err);
  }
});

/**
 * Áp dụng quyết định của Giám đốc lên một phê duyệt (dùng chung cho nút Duyệt và chế độ tự duyệt).
 */
export async function decideApproval(
  approvalId: string,
  status: 'approved' | 'rejected' | 'changes_requested',
  rawNote?: string,
  actor?: { id: string; name: string },
): Promise<{ updated: Awaited<ReturnType<typeof repo.updateApproval>>; createdTasks: Task[] }> {
  // R02: Remove default 'director_verified' actor — real authenticated actor identity is MANDATORY!
  if (!actor || !String(actor.id || '').trim() || !String(actor.name || '').trim()) {
    throw new AppError(
      'Thiếu danh tính người phê duyệt thực tế đã xác thực (actor.id, actor.name).',
      401,
      'ACTOR_UNVERIFIED',
    );
  }
  const resolvedActor = {
    id: String(actor.id).trim(),
    name: String(actor.name).trim(),
  };

  const existing = await repo.getApproval(approvalId);
  if (!existing) throw new AppError('Không tìm thấy yêu cầu phê duyệt.', 404, 'NOT_FOUND');
  const body = { status };
  const note = (rawNote ?? '').trim();
  if (existing.status === status) {
    // Đã quyết định rồi — không chạy lại (tránh tạo phiếu trùng).
    return { updated: existing, createdTasks: [] as Task[] };
  }

  if ((body.status === 'changes_requested' || body.status === 'rejected') && !note) {
    throw new AppError(
      'Vui lòng nhập ghi chú/lý do khi Yêu cầu sửa hoặc Từ chối.',
      400,
      'DIRECTOR_NOTE_REQUIRED'
    );
  }

  // R02: Single atomic transaction updating BOTH `approvals` AND `approval_execution_snapshots` when PostgreSQL is configured!
  let updated: Awaited<ReturnType<typeof repo.updateApproval>>;
  if (config.databaseUrl) {
    const txRes = await decideApprovalAndSnapshotInDb({
      approvalId: existing.id,
      status: body.status,
      directorNote: note,
      actor: resolvedActor,
    });
    updated = txRes.approvalRow as unknown as Awaited<ReturnType<typeof repo.updateApproval>>;
  } else {
    updated = await repo.updateApproval(existing.id, {
      status: body.status,
      director_note: note,
      decided_at: new Date().toISOString(),
    });
    const existingSnap = await resolveStoredApprovalRecord(existing.id);
    if (existingSnap) {
      if (body.status === 'approved') {
        await approveAndPersistApprovalSnapshot(existing.id, resolvedActor);
      } else {
        await saveAndPersistApprovalSnapshot({
          ...existingSnap,
          status: body.status,
        });
      }
    }
  }

  if (existing.task_id) {
    await repo.addTaskLog({
      task_id: existing.task_id,
      actor: 'director',
      action: `APPROVAL_${body.status.toUpperCase()}`,
      note: note || `Giám đốc quyết định ${body.status} cho "${existing.title}".`,
    });

    // Approving a red/yellow task approval only UNLOCKS it: PENDING_APPROVAL -> WAITING_ANTIGRAVITY (code) or QUEUED (still waits for depends_on!)
    if (body.status === 'approved') {
      const linkedTask = await repo.getTask(existing.task_id);
      if (linkedTask && linkedTask.status === 'PENDING_APPROVAL') {
        const [agents, departments, projects] = await Promise.all([
          repo.listAgents(),
          repo.listDepartments(),
          repo.listProjects(),
        ]);
        const assignee = linkedTask.assignee_agent_id
          ? agents.find((a) => a.id === linkedTask.assignee_agent_id) || null
          : null;
        const dept = assignee?.department_id
          ? departments.find((d) => d.id === assignee.department_id) || null
          : null;
        const proj = projects.find((p) => p.id === linkedTask.project_id) || null;
        const routing = classifyTaskRouting({
          title: linkedTask.title,
          goal: linkedTask.goal,
          expected_output: linkedTask.expected_output,
          executor: linkedTask.executor,
          departmentCode: dept?.code,
        });
        if (routing.shouldWaitChatgpt) {
          const gptDoc = writeChatgptTaskFile(linkedTask, {
            projectName: proj?.name,
            departmentName: dept?.name,
            assigneeName: assignee?.name,
            isImage: routing.category === 'image',
          });
          await repo.updateTask(linkedTask.id, {
            status: 'WAITING_CHATGPT',
            executor: 'chatgpt',
            task_category: routing.category,
            antigravity_doc_path: gptDoc,
          });
          await repo.addTaskLog({
            task_id: linkedTask.id,
            actor: 'director',
            action: 'APPROVAL_UNLOCK_CHATGPT',
            note: `Đã duyệt — phiếu content/hình ảnh chuyển sang Chờ ChatGPT (${gptDoc}).`,
          });
        } else if (routing.shouldWaitAntigravity) {
          const docPath = writeAntigravityTaskFile(linkedTask, {
            projectName: proj?.name,
            projectCode: proj?.code,
            departmentName: dept?.name,
            assigneeName: assignee?.name,
          });
          await repo.updateTask(linkedTask.id, {
            status: 'WAITING_ANTIGRAVITY',
            executor: 'antigravity',
            task_category: 'code',
            antigravity_doc_path: docPath,
          });
          await repo.addTaskLog({
            task_id: linkedTask.id,
            actor: 'director',
            action: 'APPROVAL_UNLOCK_ANTIGRAVITY',
            note: `Đã duyệt mức đỏ — phiếu code/giao diện chuyển sang Chờ Antigravity (${docPath}).`,
          });
        } else {
          await repo.updateTask(linkedTask.id, { status: 'QUEUED' });
          await repo.addTaskLog({
            task_id: linkedTask.id,
            actor: 'director',
            action: 'APPROVAL_UNLOCK_QUEUED',
            note: 'Đã duyệt phê duyệt — mở khóa phiếu sang QUEUED (vẫn chờ các phiếu phụ thuộc depends_on hoàn thành).',
          });
        }
        broadcastRealtime('tasks', 'UPDATE', linkedTask.id);
      }
    }
  }

  // Phase 2: When Director approves a plan with plan_data.tasks, auto-create all tasks!
  const createdTasks: Task[] = [];
  if (body.status === 'approved' && existing.status !== 'approved') {
    const linkedMsg = await repo.findCeoMessageByApprovalId(existing.id);
    const planTasks = linkedMsg?.plan_data?.tasks;
    if (Array.isArray(planTasks) && planTasks.length > 0) {
      // Tệp đính kèm nằm ở tin nhắn của Giám đốc ngay trước kế hoạch (cùng dự án).
      let sourceAttachments: string[] = [...(linkedMsg?.attachments || [])];
      let sourceAt: string | null = linkedMsg?.created_at || null;
      if (linkedMsg) {
        const msgs = await repo.listCeoMessages(linkedMsg.project_id || undefined).catch(() => []);
        const planAt = new Date(linkedMsg.created_at).getTime();
        // Tin Giám đốc gần nhất có đính kèm, trong 24h trước kế hoạch và sau kế hoạch trước đó
        // (vd: anh gửi việc kèm ảnh → CEO hỏi deadline → anh trả lời → ảnh vẫn đi theo phiếu).
        const prior = msgs
          .filter((m) => new Date(m.created_at).getTime() <= planAt && m.id !== linkedMsg.id)
          .filter((m) => planAt - new Date(m.created_at).getTime() <= 24 * 3600_000)
          .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
        let director: (typeof prior)[number] | undefined;
        for (const m of prior) {
          if (m.sender === 'ceo' && m.plan_data) break;
          if (m.sender === 'director' && Array.isArray(m.attachments) && m.attachments.length > 0) {
            director = m;
            break;
          }
        }
        if (director && Array.isArray(director.attachments) && director.attachments.length > 0) {
          sourceAttachments = [...director.attachments, ...sourceAttachments];
          sourceAt = director.created_at;
        }
      }
      const [projects, agents, departments, settings] = await Promise.all([
        repo.listProjects(),
        repo.listAgents(),
        repo.listDepartments(),
        repo.getSettings(),
      ]);
      const fullAutoApprove =
        settings.auto_approve_all !== false && settings.auto_approve_scope === 'full';
      let targetProjectId: string | undefined = existing.project_id || linkedMsg?.project_id || undefined;
      const planData = linkedMsg?.plan_data;
      const planTitle = String(planData?.title || existing.title || 'Kế hoạch CEO');
      const dueDate = planDueDate(planData);
      // Lấy tin nhắn gốc của Giám đốc ngay trước kế hoạch để biết chính xác Giám đốc muốn TẠO DỰ ÁN MỚI hay GỘP VÀO DỰ ÁN CŨ
      let directorText = '';
      if (linkedMsg) {
        directorText = await getPool()
          .query<{ content: string }>(
            `SELECT content
               FROM public.ceo_messages
              WHERE company_id = $1
                AND sender = 'director'
                AND created_at <= $2::timestamptz
                AND created_at >= $2::timestamptz - interval '10 minutes'
              ORDER BY created_at DESC
              LIMIT 1`,
            [linkedMsg.company_id, linkedMsg.created_at]
          )
          .then((r) => r.rows[0]?.content || '')
          .catch(() => '');
      }

      // LUẬT CỨNG CỦA GIÁM ĐỐC (13/12):
      // Mặc định lệnh giao việc mới ở "Toàn công ty" PHẢI TẠO DỰ ÁN MỚI.
      // CHỈ gộp vào dự án cũ khi: (1) đang nhắn trong phòng chat của dự án đó (targetProjectId != null),
      // HOẶC (2) Giám đốc nhắc rõ mã PRJ-xxx trong tin nhắn,
      // HOẶC (3) Giám đốc nói rõ ý định gộp / sửa dự án / đổi deadline.
      const directorMentionedCode = /\b(PRJ-\d+)\b/i.exec(directorText)?.[1] || null;
      const directorAskedMergeOrEdit =
        /\b(gộp vào|gop vao|cập nhật dự án|cap nhat du an|sửa lại dự án|sua lai du an|đổi deadline|doi deadline|đổi hạn|doi han|gia hạn|gia han)\b/i.test(
          directorText
        );
      let mergeInto: Project | null = null;
      if (targetProjectId) {
        mergeInto = projects.find((p) => p.id === targetProjectId) || null;
      } else if (directorMentionedCode) {
        mergeInto = findProjectByCode(projects, directorMentionedCode);
      } else if (directorAskedMergeOrEdit && !planData?.separate) {
        const candidate =
          findProjectByCode(projects, planData?.project_code) || findDuplicateProject(projects, planTitle);
        if (candidate && candidate.status !== 'done') {
          mergeInto = candidate;
        }
      }
      if (mergeInto) {
        targetProjectId = mergeInto.id;
        const patch: Record<string, unknown> = {};
        if (dueDate && dueDate !== mergeInto.due_date) patch.due_date = dueDate;
        if (mergeInto.status !== 'active') patch.status = 'active';
        if (Object.keys(patch).length > 0) {
          mergeInto = await repo.updateProject(mergeInto.id, patch as Parameters<typeof repo.updateProject>[1]);
          broadcastRealtime('projects', 'UPDATE', mergeInto.id);
        }
      } else if (!targetProjectId) {
        // Kế hoạch không gắn dự án: tự tạo một dự án mới từ kế hoạch để phiếu việc có nơi ở.
        const newProject = await repo.createProject({
          name: planTitle.slice(0, 120),
          goal: String(planData?.goal || existing.content || '').slice(0, 1000),
          status: 'active',
          pm_agent_id: null,
          start_date: new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10),
          due_date: dueDate,
        } as Parameters<typeof repo.createProject>[0]);
        projects.push(newProject);
        targetProjectId = newProject.id;
        broadcastRealtime('projects', 'INSERT', newProject.id);
      } else if (dueDate) {
        const proj = projects.find((p) => p.id === targetProjectId);
        if (proj && !proj.due_date) {
          await repo.updateProject(proj.id, { due_date: dueDate }).catch(() => null);
          broadcastRealtime('projects', 'UPDATE', proj.id);
        }
      }
      if (targetProjectId && linkedMsg) {
        // Gắn cả tin kế hoạch của CEO lẫn tin giao việc gốc của Giám đốc vào dự án để khi mở dự án luôn thấy đủ lời giao việc
        await getPool()
          .query(
            `UPDATE public.ceo_messages
                SET project_id = $1
              WHERE project_id IS NULL
                AND (
                  id = $2
                  OR (
                    sender = 'director'
                    AND company_id = $3
                    AND created_at <= $4::timestamptz
                    AND created_at >= $4::timestamptz - interval '10 minutes'
                  )
                )`,
            [targetProjectId, linkedMsg.id, linkedMsg.company_id, linkedMsg.created_at]
          )
          .catch(() => {});
        broadcastRealtime('ceo_messages', 'UPDATE', linkedMsg.id);
      }
      const mergeExisting = mergeInto ? await repo.listTasks({ projectId: mergeInto.id }) : [];
      const reusedIds = new Set<string>();
      const mergeNotes: string[] = [];

      if (targetProjectId) {
        for (const spec of planTasks) {
          if (mergeInto) {
            // Chỉ bỏ qua nếu phiếu ĐANG MỞ (chưa hoàn thành) trùng tên; phiếu cũ đã COMPLETED thì luôn tạo phiếu mới để chạy thật!
            const openTasks = mergeExisting.filter((t) => t.status !== 'COMPLETED');
            const same = findSimilarTask(openTasks, spec.title, reusedIds);
            if (same) {
              reusedIds.add(same.id);
              let kept = same;
              if (spec.due_date && spec.due_date.slice(0, 10) !== (same.due_date || '').slice(0, 10)) {
                kept = await repo.updateTask(same.id, { due_date: spec.due_date.slice(0, 10) });
                broadcastRealtime('tasks', 'UPDATE', same.id);
              }
              await repo.addTaskLog({
                task_id: same.id,
                actor: 'ceo',
                action: 'PLAN_MERGED',
                note: `Giám đốc nhắn tiếp về việc này — gộp vào phiếu ${same.code}, không tạo phiếu mới${
                  spec.due_date ? ` (hạn mới ${spec.due_date.slice(0, 10)})` : ''
                }.`,
              });
              mergeNotes.push(same.code);
              createdTasks.push(kept);
              continue;
            }
          }
          // Resolve assignee by assignee_name or department lead
          let assigneeId: string | null = null;
          if (spec.assignee_name) {
            const target = normalizeVi(spec.assignee_name);
            const matched = agents.find(
              (a) =>
                normalizeVi(a.name) === target ||
                normalizeVi(a.name).includes(target) ||
                target.includes(normalizeVi(a.name))
            );
            if (matched) assigneeId = matched.id;
          }
          if (!assigneeId && spec.department) {
            const targetDept = normalizeVi(spec.department);
            const dept = departments.find(
              (d) =>
                normalizeVi(d.name).includes(targetDept) ||
                targetDept.includes(normalizeVi(d.code))
            );
            if (dept) {
              const lead = agents.find((a) => a.department_id === dept.id);
              if (lead) assigneeId = lead.id;
            }
          }

          const depIds: string[] = [];
          for (const depIdx of spec.depends_on_index || []) {
            if (depIdx >= 0 && depIdx < createdTasks.length) {
              depIds.push(createdTasks[depIdx].id);
            }
          }

          const autonomy = spec.autonomy || 'green';
          const assigneeObj = assigneeId ? agents.find((a) => a.id === assigneeId) || null : null;
          const deptObj = assigneeObj?.department_id
            ? departments.find((d) => d.id === assigneeObj.department_id) || null
            : departments.find(
                (d) =>
                  spec.department &&
                  (normalizeVi(d.name).includes(normalizeVi(spec.department)) ||
                    normalizeVi(spec.department).includes(normalizeVi(d.code)))
              ) || null;
          const projObj = projects.find((p) => p.id === targetProjectId) || null;

          const routing = classifyTaskRouting({
            title: spec.title,
            goal: spec.goal,
            expected_output: spec.expected_output,
            executor: spec.executor,
            departmentCode: deptObj?.code,
          });
          const initialStatus =
            autonomy === 'red' && !fullAutoApprove
              ? 'PENDING_APPROVAL'
              : routing.shouldWaitAntigravity
              ? 'WAITING_ANTIGRAVITY'
              : routing.shouldWaitChatgpt
              ? 'WAITING_CHATGPT'
              : 'QUEUED';
          const planCode = linkedMsg?.plan_data?.code || null;
          // SG-023: ảnh/tệp Giám đốc đính kèm ở tin nhắn gốc đi theo mọi phiếu của kế hoạch.
          const inputFiles = linkedMsg
            ? resolveUploadRefs(linkedMsg.company_id, sourceAttachments, sourceAt).map((f) => f.ref)
            : [];

          let created = await repo.createTask({
            project_id: targetProjectId,
            title: spec.title,
            goal: spec.goal || '',
            assignee_agent_id: assigneeId,
            inputs: spec.inputs || '',
            expected_output: spec.expected_output || '',
            acceptance_criteria: spec.acceptance_criteria || '',
            tools: spec.tools || [],
            ...(spec.output_mode ? { output_mode: spec.output_mode } : {}),
            due_date: spec.due_date ?? null,
            autonomy,
            depends_on: depIds,
            status: initialStatus,
            executor: routing.executor ?? spec.executor ?? null,
            plan_code: planCode,
            task_category: routing.category,
            ...(inputFiles.length > 0 ? { input_files: inputFiles } : {}),
          });

          if (routing.shouldWaitAntigravity) {
            const docPath = writeAntigravityTaskFile(created, {
              projectName: projObj?.name,
              projectCode: projObj?.code,
              departmentName: deptObj?.name,
              assigneeName: assigneeObj?.name,
            });
            created = await repo.updateTask(created.id, { antigravity_doc_path: docPath });
          }
          if (routing.shouldWaitChatgpt && (autonomy !== 'red' || fullAutoApprove)) {
            const docPath = writeChatgptTaskFile(created, {
              projectName: projObj?.name,
              departmentName: deptObj?.name,
              assigneeName: assigneeObj?.name,
              isImage: routing.category === 'image',
            });
            created = await repo.updateTask(created.id, { antigravity_doc_path: docPath });
          }
          createdTasks.push(created);

          await repo.addTaskLog({
            task_id: created.id,
            actor: 'ceo',
            action: 'CREATE_TASK',
            note: routing.shouldWaitAntigravity
              ? `Tự động tạo phiếu ${created.code} (${initialStatus}) · Tạo prompt Antigravity tại ${created.antigravity_doc_path}.`
              : `Tự động tạo phiếu ${created.code} từ kế hoạch đã duyệt "${existing.title}" (${initialStatus}).`,
          });

          // Red tasks get a dedicated red approval record; if Tự duyệt toàn bộ is on, mark it approved immediately without popping up
          if (autonomy === 'red') {
            const redApp = await repo.createApproval({
              project_id: targetProjectId,
              task_id: created.id,
              title: `Duyệt thực thi mức đỏ: ${created.code} – ${created.title}`,
              content: `${spec.goal || spec.title}\nĐầu ra kỳ vọng: ${spec.expected_output || 'Theo phiếu giao việc'}`,
              plan_version: 1,
              level: 'red',
            });
            if (fullAutoApprove) {
              await repo.updateApproval(redApp.id, {
                status: 'approved',
                director_note: 'Tự duyệt toàn bộ đang bật — duyệt thẳng khi tạo phiếu, không cần duyệt lại.',
                decided_at: new Date().toISOString(),
              });
            } else {
              broadcastRealtime('approvals', 'INSERT', redApp.id);
            }
          }
        }
        broadcastRealtime('tasks', 'INSERT');
        if (mergeInto && linkedMsg) {
          const added = createdTasks.filter((t) => !reusedIds.has(t.id)).map((t) => t.code);
          await repo
            .createCeoMessage({
              project_id: mergeInto.id,
              sender: 'ceo',
              content:
                `Dạ, việc này đang chạy ở dự án ${mergeInto.code} nên em cập nhật luôn vào đó, không tạo dự án mới.` +
                (dueDate ? ` Hạn chót: ${dueDate.split('-').reverse().join('/')}.` : '') +
                (mergeNotes.length ? ` Giữ phiếu ${mergeNotes.join(', ')}.` : '') +
                (added.length ? ` Thêm phiếu ${added.join(', ')}.` : ''),
              attachments: [],
              status: 'done',
              plan_data: null,
              approval_id: null,
            })
            .then((m) => broadcastRealtime('ceo_messages', 'INSERT', m.id))
            .catch(() => {});
        }
      }
    }
  }

  // Phase 3: Link Director decision to Zalo Campaign / Email Campaign / AI CSKH Reply Approval
  {
    const linkedSocialPosts = await socialRepo.findPostByApprovalId(existing.id).catch(() => []);
    if (linkedSocialPosts.length > 0) {
      const nextPostStatus =
        body.status === 'approved'
          ? 'scheduled'
          : body.status === 'changes_requested'
          ? 'draft'
          : 'rejected';
      const approvedSnapRec =
        body.status === 'approved'
          ? await resolveStoredApprovalRecord(existing.id).catch(() => null)
          : null;
      const socialAccounts =
        body.status === 'approved'
          ? await socialRepo.listAccounts().catch(() => [])
          : [];
      const accountsById = new Map(socialAccounts.map((a) => [a.id, a]));
      for (const sp of linkedSocialPosts) {
        if (body.status === 'approved') {
          const proof = extractScheduleProofForPost({
            post: sp,
            approvedRecord: approvedSnapRec,
            account: sp.account_id ? accountsById.get(sp.account_id) : undefined,
          });
          await socialRepo.updatePost(sp.id, {
            status: nextPostStatus,
            scheduled_digest: proof.scheduled_digest,
            scheduled_approval_id: proof.scheduled_approval_id,
            scheduled_account_id: proof.scheduled_account_id,
            scheduled_target_id: proof.scheduled_target_id,
          });
        } else {
          await socialRepo.updatePost(sp.id, {
            status: nextPostStatus,
            scheduled_digest: '',
            scheduled_approval_id: null,
            scheduled_account_id: null,
            scheduled_target_id: '',
          });
        }
      }
      broadcastRealtime('social_posts', 'UPDATE');
    }

    const linkedEmailCamp = await emailRepo.findCampaignByApprovalId(existing.id).catch(() => null);
    if (linkedEmailCamp) {
      if (body.status === 'approved') {
        await emailRepo.updateCampaign(linkedEmailCamp.id, { status: 'running' });
        broadcastRealtime('email_campaigns', 'UPDATE', linkedEmailCamp.id);
        void triggerEmailSchedulerTick();
      } else {
        await emailRepo.updateCampaign(linkedEmailCamp.id, {
          status: body.status === 'changes_requested' ? 'draft' : 'rejected',
        });
        broadcastRealtime('email_campaigns', 'UPDATE', linkedEmailCamp.id);
      }
    }

    const linkedZaloCamp = await zaloRepo.findCampaignByApprovalId(existing.id).catch(() => null);
    if (linkedZaloCamp) {
      if (body.status === 'approved') {
        await zaloRepo.updateCampaign(linkedZaloCamp.id, { status: 'running' });
        broadcastRealtime('zalo_campaigns', 'UPDATE', linkedZaloCamp.id);
        void triggerZaloSchedulerTick();
      } else {
        await zaloRepo.updateCampaign(linkedZaloCamp.id, {
          status: body.status === 'changes_requested' ? 'draft' : 'rejected',
        });
        broadcastRealtime('zalo_campaigns', 'UPDATE', linkedZaloCamp.id);
      }
    }

    const linkedZaloConv = await zaloRepo.findConversationByApprovalId(existing.id).catch(() => null);
    if (linkedZaloConv && linkedZaloConv.ai_reply_status === 'pending_approval') {
      if (body.status === 'approved' && linkedZaloConv.ai_suggested_reply) {
        try {
          const acc = await zaloRepo.getAccount(linkedZaloConv.account_id);
          if (acc) {
            await zaloPersonalService.sendMessage(acc.id, linkedZaloConv.peer_id, {
              content: linkedZaloConv.ai_suggested_reply,
              isGroup: linkedZaloConv.conversation_type === 'GROUP',
              policyContext: {
                entryPoint: 'manual_api',
                subject:
                  buildScheduledDelegationSubject({
                    serviceId: 'approvals_director_reply',
                    companyId: config.defaultCompanyId,
                    tool: 'zalo',
                    delegationRecordId: existing.id,
                    allowedSenderAccountIds: [acc.id],
                    allowedTargetIds: [linkedZaloConv.peer_id],
                    active: true,
                  }) ?? undefined,
                approvalStatus: 'approved',
                approvalId: existing.id,
              },
            });
            await zaloRepo.addChatMessage({
              conversation_id: linkedZaloConv.id,
              sender_id: acc.zalo_id || null,
              sender_type: 'ai_cskh',
              sender_name: `${acc.name} (AI CSKH · Đã duyệt)`,
              is_self: true,
              content: linkedZaloConv.ai_suggested_reply,
            });
            await zaloRepo.updateConversation(linkedZaloConv.id, {
              last_message: linkedZaloConv.ai_suggested_reply,
              last_message_at: new Date().toISOString(),
              ai_reply_status: 'sent',
            });
            broadcastRealtime('zalo_inbox', 'INSERT', linkedZaloConv.id);
          }
        } catch (zErr) {
          await zaloRepo.updateConversation(linkedZaloConv.id, {
            ai_reply_status: 'error',
          });
          throw new AppError(
            `Đã duyệt nhưng gửi Zalo thất bại: ${zErr instanceof Error ? zErr.message : String(zErr)}`,
            500,
            'ZALO_SEND_FAILED'
          );
        }
      } else if (body.status !== 'approved') {
        await zaloRepo.updateConversation(linkedZaloConv.id, {
          ai_reply_status: 'rejected',
        });
        broadcastRealtime('zalo_inbox', 'UPDATE', linkedZaloConv.id);
      }
    }
  }

  broadcastRealtime('approvals', 'UPDATE', updated.id);
  broadcastRealtime('ceo_messages', 'UPDATE');
  return { updated, createdTasks };
}

approvalsRouter.post('/:id/decide', async (req, res, next) => {
  try {
    const body = decideSchema.parse(req.body);
    const note = (body.director_note ?? body.note ?? '').trim();
    if (!req.user?.id) {
      throw new AppError('Cần đăng nhập hợp lệ để phê duyệt.', 401, 'UNAUTHORIZED');
    }
    const actor = {
      id: req.user.id,
      name: req.user.name || req.user.email || req.user.id,
    };
    const { updated, createdTasks } = await decideApproval(req.params.id, body.status, note, actor);
    res.json({ data: updated, created_tasks: createdTasks });
  } catch (err) {
    next(err);
  }
});

approvalsRouter.post('/:id/revoke', async (req, res, next) => {
  try {
    if (!req.user?.id) {
      throw new AppError('Cần đăng nhập hợp lệ để thu hồi phê duyệt.', 401, 'UNAUTHORIZED');
    }
    const reason = String(req.body?.reason || req.body?.note || 'Thu hồi phê duyệt bởi Giám đốc').trim();
    const actor = {
      id: req.user.id,
      name: req.user.name || req.user.email || req.user.id,
    };
    const revoked = await revokeApprovalAndSnapshotInDb({
      approvalId: req.params.id,
      actor,
      reason,
    });
    broadcastRealtime('approvals', 'UPDATE', req.params.id);
    res.json({ data: { approval_id: req.params.id, status: 'revoked', snapshot: revoked } });
  } catch (err) {
    next(err);
  }
});
