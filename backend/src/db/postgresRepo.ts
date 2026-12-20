import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';
import { getPool, pgDb, type PgClient } from './pgClient.js';
import type {
  Agent,
  Approval,
  ApprovalLevel,
  ApprovalStatus,
  CeoMessage,
  CeoMonitorLog,
  Company,
  CompanySettings,
  Department,
  KnowledgeItem,
  KnowledgeLayer,
  PlanPayload,
  ProcessUpgrade,
  ProcessUpgradeStatus,
  Project,
  SkillItem,
  Task,
  TaskLog,
  TaskRun,
  WorkerRecord,
} from '../types.js';
import { AppError } from '../utils/errors.js';
import { broadcastRealtime } from '../utils/realtime.js';
import { resolveTaskOutputMode } from '../policy/taskVerification.js';
import type { Repository, TaskFilter } from './repository.js';

function normalizeVi(text: string): string {
  return text
    .toLocaleLowerCase('vi')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd');
}

export class PostgresRepository implements Repository {
  readonly mode = 'postgres' as const;
  private client: PgClient = pgDb;
  private companyId: string = config.defaultCompanyId;

  private assertOk<T>(result: { data: T | null; error: { message: string } | null }, notFoundMsg?: string): T {
    if (result.error) {
      throw new AppError(`Lỗi PostgreSQL: ${result.error.message}`, 500, 'DB_ERROR');
    }
    if (result.data === null) {
      throw new AppError(notFoundMsg || 'Không tìm thấy dữ liệu.', 404, 'NOT_FOUND');
    }
    return result.data;
  }

  async getCompany(): Promise<Company> {
    const res = await this.client.from('companies').select('*').limit(1).single();
    const company = this.assertOk<Company>(res, 'Chưa có công ty SocGO trong database.');
    this.companyId = company.id;
    return company;
  }

  async updateCompany(name: string): Promise<Company> {
    const current = await this.getCompany();
    const res = await this.client.from('companies').update({ name }).eq('id', current.id).select('*').single();
    return this.assertOk<Company>(res);
  }

  async listDepartments(): Promise<Department[]> {
    const res = await this.client.from('departments').select('*').eq('company_id', this.companyId).order('created_at');
    return this.assertOk<Department[]>(res);
  }

  async createDepartment(data: {
    name: string;
    code: string;
    description?: string;
    color?: string;
  }): Promise<Department> {
    const payload: Record<string, unknown> = {
      company_id: this.companyId,
      code: data.code,
      name: data.name,
      description: data.description ?? '',
      color: data.color ?? '',
    };
    const res = await this.client.from('departments').insert(payload).select('*').single();
    if (res.error) {
      if (res.error.message.includes('duplicate key') || res.error.message.includes('unique')) {
        throw new AppError(`Mã phòng ban "${data.code}" đã tồn tại.`, 409, 'DUPLICATE_DEPARTMENT');
      }
      throw new AppError(`Lỗi Supabase: ${res.error.message}`, 500, 'SUPABASE_ERROR');
    }
    return this.assertOk<Department>(res);
  }

  async updateDepartment(
    id: string,
    data: { name?: string; description?: string; color?: string; status?: 'active' | 'inactive' }
  ): Promise<Department> {
    const res = await this.client.from('departments').update(data).eq('id', id).select('*').single();
    return this.assertOk<Department>(res, 'Không tìm thấy phòng ban.');
  }

  async listAgents(): Promise<Agent[]> {
    const res = await this.client.from('agents').select('*').eq('company_id', this.companyId).order('created_at');
    return this.assertOk<Agent[]>(res);
  }

  async getAgent(id: string): Promise<Agent | null> {
    const res = await this.client.from('agents').select('*').eq('id', id).maybeSingle();
    if (res.error) throw new AppError(res.error.message, 500, 'SUPABASE_ERROR');
    return res.data as Agent | null;
  }

  async createAgent(data: Omit<Agent, 'id' | 'company_id' | 'created_at'>): Promise<Agent> {
    const res = await this.client
      .from('agents')
      .insert({ ...data, company_id: this.companyId })
      .select('*')
      .single();
    return this.assertOk<Agent>(res);
  }

  async updateAgent(id: string, data: Partial<Omit<Agent, 'id' | 'company_id' | 'created_at'>>): Promise<Agent> {
    const res = await this.client.from('agents').update(data).eq('id', id).select('*').single();
    return this.assertOk<Agent>(res, 'Không tìm thấy nhân sự AI.');
  }

  async listProjects(): Promise<Project[]> {
    const res = await this.client
      .from('projects')
      .select('*')
      .eq('company_id', this.companyId)
      .order('created_at', { ascending: false });
    return this.assertOk<Project[]>(res);
  }

  async getProject(id: string): Promise<Project | null> {
    const res = await this.client.from('projects').select('*').eq('id', id).maybeSingle();
    if (res.error) throw new AppError(res.error.message, 500, 'SUPABASE_ERROR');
    return res.data as Project | null;
  }

  async createProject(data: Omit<Project, 'id' | 'company_id' | 'created_at'>): Promise<Project> {
    const existing = await this.listProjects();
    const maxNum = existing.reduce((max, p) => {
      const m = /^PRJ-(\d+)$/i.exec(p.code || '');
      return m ? Math.max(max, Number(m[1])) : max;
    }, 0);
    const code = data.code || `PRJ-${String(maxNum + 1).padStart(3, '0')}`;
    const res = await this.client
      .from('projects')
      .insert({ ...data, code, company_id: this.companyId })
      .select('*')
      .single();
    return this.assertOk<Project>(res);
  }

  async updateProject(id: string, data: Partial<Omit<Project, 'id' | 'company_id' | 'created_at'>>): Promise<Project> {
    const res = await this.client.from('projects').update(data).eq('id', id).select('*').single();
    return this.assertOk<Project>(res, 'Không tìm thấy dự án.');
  }

  async deleteProject(id: string): Promise<void> {
    const project = await this.getProject(id);
    if (!project) throw new AppError('Không tìm thấy dự án.', 404, 'NOT_FOUND');

    const tasks = await this.listTasks({ projectId: project.id });
    const taskIds = tasks.map((t) => t.id);

    // Close/remove pending approvals tied to this project or its tasks
    await this.client
      .from('approvals')
      .delete()
      .eq('project_id', project.id)
      .eq('status', 'pending');

    if (taskIds.length > 0) {
      await this.client
        .from('approvals')
        .delete()
        .in('task_id', taskIds)
        .eq('status', 'pending');
    }

    const res = await this.client.from('projects').delete().eq('id', project.id);
    if (res.error) throw new AppError(res.error.message, 500, 'SUPABASE_ERROR');
  }

  async listTasks(filter?: TaskFilter): Promise<Task[]> {
    let query = this.client.from('tasks').select('*').eq('company_id', this.companyId);
    if (filter?.projectId) query = query.eq('project_id', filter.projectId);
    if (filter?.assigneeAgentId) query = query.eq('assignee_agent_id', filter.assigneeAgentId);
    if (filter?.status) query = query.eq('status', filter.status);
    if (filter?.autonomy) query = query.eq('autonomy', filter.autonomy);
    if (filter?.departmentId) {
      const agentsRes = await this.client
        .from('agents')
        .select('id')
        .eq('department_id', filter.departmentId);
      const ids = (agentsRes.data || []).map((a: { id: string }) => a.id);
      if (ids.length === 0) return [];
      query = query.in('assignee_agent_id', ids);
    }
    const res = await query
      .order('updated_at', { ascending: false })
      .limit(filter?.projectId ? 500 : 300);
    let items = this.assertOk<Task[]>(res);
    if (filter?.q) {
      const q = normalizeVi(filter.q);
      items = items.filter(
        (t) =>
          normalizeVi(t.code).includes(q) ||
          normalizeVi(t.title).includes(q) ||
          normalizeVi(t.goal).includes(q)
      );
    }
    return items;
  }

  async getTask(id: string): Promise<Task | null> {
    const isUuid = /^[0-9a-f-]{36}$/i.test(id);
    const res = await this.client
      .from('tasks')
      .select('*')
      .eq(isUuid ? 'id' : 'code', id)
      .maybeSingle();
    if (res.error) throw new AppError(res.error.message, 500, 'SUPABASE_ERROR');
    return res.data as Task | null;
  }

  private async syncProjectCompletionStatus(projectId: string | null | undefined): Promise<void> {
    if (!projectId) return;
    const project = await this.getProject(projectId);
    if (!project || project.status === 'paused') return;

    const tasks = await this.listTasks({ projectId });
    if (tasks.length === 0) return;

    const allCompleted = tasks.every((t) => t.status === 'COMPLETED');
    const desiredStatus: Project['status'] = allCompleted ? 'done' : 'active';
    if (project.status !== desiredStatus) {
      await this.updateProject(project.id, { status: desiredStatus });
      broadcastRealtime('projects', 'UPDATE', project.id);
    }
  }

  async createTask(data: Partial<Task> & { project_id: string; title: string }): Promise<Task> {
    const explicitCode = data.code?.trim() || '';
    const pgClient = await getPool().connect();
    let created: Task;
    try {
      await pgClient.query('BEGIN');
      if (!explicitCode) {
        // Khóa tuần tự theo company_id trong suốt transaction sinh mã SG-xxx: bắn 100–500 phiếu đồng loạt cũng 0 trùng mã
        await pgClient.query(`SELECT pg_advisory_xact_lock(hashtext('tasks_code_' || $1))`, [this.companyId]);
      }

      let code = explicitCode;
      if (!code) {
        const maxRes = await pgClient.query<{ max_num: number }>(
          `SELECT COALESCE(
             MAX(CASE WHEN code ~ '^SG-[0-9]+$' THEN SUBSTRING(code FROM 4)::int ELSE 0 END),
             0
           )::int AS max_num
           FROM public.tasks
           WHERE company_id = $1`,
          [this.companyId]
        );
        const nextNum = Number(maxRes.rows[0]?.max_num || 0) + 1;
        code = `SG-${String(nextNum).padStart(3, '0')}`;
      }

      const row: Record<string, unknown> = {
        company_id: this.companyId,
        code,
        project_id: data.project_id,
        parent_task_id: data.parent_task_id ?? null,
        title: data.title,
        goal: data.goal ?? '',
        assignee_agent_id: data.assignee_agent_id ?? null,
        inputs: data.inputs ?? '',
        expected_output: data.expected_output ?? '',
        acceptance_criteria: data.acceptance_criteria ?? '',
        tools: data.tools ?? [],
        due_date: data.due_date ?? null,
        autonomy: data.autonomy ?? 'green',
        depends_on: data.depends_on ?? [],
        status: data.status ?? 'NEW',
        rework_count: data.rework_count ?? 0,
        output_text: data.output_text ?? '',
        output_files: data.output_files ?? [],
        executor: data.executor ?? null,
        plan_code: data.plan_code ?? null,
        ceo_rework_count: data.ceo_rework_count ?? 0,
        ceo_review_note: data.ceo_review_note ?? '',
        antigravity_doc_path: data.antigravity_doc_path ?? null,
        task_category: data.task_category ?? null,
        output_mode: resolveTaskOutputMode({
          title: data.title,
          goal: data.goal ?? '',
          expected_output: data.expected_output ?? '',
          acceptance_criteria: data.acceptance_criteria ?? '',
          task_category: data.task_category ?? null,
          tools: data.tools ?? [],
          output_mode: data.output_mode,
        }),
      };
      if (data.input_files && data.input_files.length > 0) {
        row.input_files = JSON.stringify(data.input_files);
      }

      const cols = Object.keys(row);
      const placeholders = cols.map((_, idx) => `$${idx + 1}`).join(', ');
      const ins = await pgClient.query<Task>(
        `INSERT INTO public.tasks (${cols.join(', ')}) VALUES (${placeholders}) RETURNING *`,
        cols.map((c) => row[c])
      );
      await pgClient.query('COMMIT');
      created = ins.rows[0];
    } catch (err) {
      await pgClient.query('ROLLBACK').catch(() => {});
      const errMsg = err instanceof Error ? err.message : String(err);
      throw new AppError(errMsg || 'Không thể tạo phiếu công việc.', 500, 'SUPABASE_ERROR');
    } finally {
      pgClient.release();
    }

    await this.syncProjectCompletionStatus(created.project_id).catch(() => {});
    return created;
  }

  async updateTask(id: string, data: Partial<Task>): Promise<Task> {
    const current = await this.getTask(id);
    if (!current) throw new AppError('Không tìm thấy phiếu công việc.', 404, 'NOT_FOUND');
    const { id: _i, company_id: _c, created_at: _cr, ...patch } = data;
    const res = await this.client.from('tasks').update(patch).eq('id', current.id).select('*').single();
    const updated = this.assertOk<Task>(res);
    if (patch.status && ['FAILED', 'CANCELLED', 'COMPLETED'].includes(String(patch.status).toUpperCase())) {
      await this.client
        .from('approvals')
        .update({
          status: 'rejected',
          director_note: `Tự động đóng vì công việc ${current.code} đã chuyển sang ${patch.status}.`,
          decided_at: new Date().toISOString(),
        })
        .eq('task_id', current.id)
        .eq('status', 'pending');
    }
    if (patch.status !== undefined || patch.project_id !== undefined) {
      const projectIds = new Set<string>([updated.project_id, current.project_id].filter(Boolean));
      for (const pid of projectIds) {
        await this.syncProjectCompletionStatus(pid).catch(() => {});
      }
    }
    return updated;
  }

  async listTaskLogs(taskId: string): Promise<TaskLog[]> {
    const res = await this.client
      .from('task_logs')
      .select('*')
      .eq('task_id', taskId)
      .order('created_at', { ascending: true })
      .limit(200);
    return this.assertOk<TaskLog[]>(res);
  }

  async addTaskLog(data: Omit<TaskLog, 'id' | 'company_id' | 'created_at'>): Promise<TaskLog> {
    const res = await this.client
      .from('task_logs')
      .insert({ ...data, company_id: this.companyId })
      .select('*')
      .single();
    return this.assertOk<TaskLog>(res);
  }

  async listApprovals(filter?: {
    status?: ApprovalStatus;
    projectId?: string;
    taskId?: string;
  }): Promise<Approval[]> {
    let query = this.client.from('approvals').select('*').eq('company_id', this.companyId);
    if (filter?.status) query = query.eq('status', filter.status);
    if (filter?.projectId) query = query.eq('project_id', filter.projectId);
    if (filter?.taskId) query = query.eq('task_id', filter.taskId);
    const res = await query.order('created_at', { ascending: false }).limit(200);
    return this.assertOk<Approval[]>(res);
  }

  async getApproval(id: string): Promise<Approval | null> {
    const res = await this.client.from('approvals').select('*').eq('id', id).maybeSingle();
    if (res.error) throw new AppError(res.error.message, 500, 'SUPABASE_ERROR');
    return res.data as Approval | null;
  }

  async createApproval(data: {
    project_id?: string | null;
    task_id?: string | null;
    title: string;
    content: string;
    plan_version?: number;
    level: ApprovalLevel;
  }): Promise<Approval> {
    const res = await this.client
      .from('approvals')
      .insert({
        company_id: this.companyId,
        project_id: data.project_id ?? null,
        task_id: data.task_id ?? null,
        title: data.title,
        content: data.content,
        plan_version: data.plan_version ?? 1,
        level: data.level,
        status: 'pending',
        director_note: '',
      })
      .select('*')
      .single();
    return this.assertOk<Approval>(res);
  }

  async updateApproval(id: string, data: Partial<Approval>): Promise<Approval> {
    const { id: _i, company_id: _c, created_at: _cr, ...patch } = data;
    const res = await this.client.from('approvals').update(patch).eq('id', id).select('*').single();
    return this.assertOk<Approval>(res, 'Không tìm thấy yêu cầu phê duyệt.');
  }

  async listCeoMessages(projectId?: string): Promise<CeoMessage[]> {
    let query = this.client.from('ceo_messages').select('*').eq('company_id', this.companyId);
    if (projectId) query = query.eq('project_id', projectId);
    const res = await query.order('created_at', { ascending: false }).limit(250);
    return this.assertOk<CeoMessage[]>(res).reverse();
  }

  async getInboxAndMarkRead(): Promise<CeoMessage[]> {
    const res = await this.client
      .from('ceo_messages')
      .select('*')
      .eq('company_id', this.companyId)
      .eq('sender', 'director')
      .eq('status', 'new')
      .order('created_at', { ascending: true });
    const unread = this.assertOk<CeoMessage[]>(res);
    if (unread.length > 0) {
      const ids = unread.map((m) => m.id);
      await this.client.from('ceo_messages').update({ status: 'read' }).in('id', ids);
    }
    return unread;
  }

  async findCeoMessageByApprovalId(approvalId: string): Promise<CeoMessage | null> {
    const res = await this.client
      .from('ceo_messages')
      .select('*')
      .eq('approval_id', approvalId)
      .maybeSingle();
    if (res.error) throw new AppError(res.error.message, 500, 'SUPABASE_ERROR');
    return res.data as CeoMessage | null;
  }

  async claimNextCeoMessage(): Promise<CeoMessage | null> {
    const res = await this.client.rpc('claim_next_ceo_message', {
      p_company_id: this.companyId,
    });
    if (res.error) throw new AppError(`Lỗi Supabase RPC: ${res.error.message}`, 500, 'SUPABASE_ERROR');
    const rows = (res.data as CeoMessage[] | null) || [];
    return rows[0] || null;
  }

  async listWorkers(): Promise<WorkerRecord[]> {
    const res = await this.client
      .from('workers')
      .select('*')
      .eq('company_id', this.companyId)
      .order('created_at', { ascending: false });
    return this.assertOk<WorkerRecord[]>(res);
  }

  async getWorker(id: string): Promise<WorkerRecord | null> {
    const res = await this.client.from('workers').select('*').eq('id', id).maybeSingle();
    if (res.error) throw new AppError(res.error.message, 500, 'SUPABASE_ERROR');
    return res.data as WorkerRecord | null;
  }

  async upsertWorker(data: { name: string; tools: string[]; status?: WorkerRecord['status'] }): Promise<WorkerRecord> {
    const res = await this.client
      .from('workers')
      .upsert(
        {
          company_id: this.companyId,
          name: data.name,
          tools: data.tools,
          status: data.status || 'online',
          last_seen_at: new Date().toISOString(),
        },
        { onConflict: 'company_id,name' }
      )
      .select('*')
      .single();
    return this.assertOk<WorkerRecord>(res);
  }

  async updateWorker(id: string, data: Partial<WorkerRecord>): Promise<WorkerRecord> {
    const { id: _i, company_id: _c, created_at: _cr, ...patch } = data;
    const res = await this.client.from('workers').update(patch).eq('id', id).select('*').single();
    return this.assertOk<WorkerRecord>(res, 'Không tìm thấy Worker.');
  }

  async claimNextTask(workerId: string, status?: string): Promise<Task | null> {
    const res = status
      ? await this.client.rpc('claim_next_task_by_status', {
          p_company_id: this.companyId,
          p_worker_id: workerId,
          p_status: status,
        })
      : await this.client.rpc('claim_next_task', {
          p_company_id: this.companyId,
          p_worker_id: workerId,
        });
    if (res.error) throw new AppError(`Lỗi Supabase RPC: ${res.error.message}`, 500, 'SUPABASE_ERROR');
    const rows = (res.data as Task[] | null) || [];
    return rows[0] || null;
  }

  async listTaskRuns(taskId: string): Promise<TaskRun[]> {
    const res = await this.client
      .from('task_runs')
      .select('*')
      .eq('task_id', taskId)
      .order('started_at', { ascending: true })
      .limit(100);
    return this.assertOk<TaskRun[]>(res);
  }

  async listTaskRunsSince(sinceIso: string): Promise<TaskRun[]> {
    const res = await this.client
      .from('task_runs')
      .select('id,company_id,task_id,worker_id,executor,attempt,status,started_at,finished_at')
      .eq('company_id', this.companyId)
      .gte('started_at', sinceIso)
      .order('started_at', { ascending: false })
      .limit(5000);
    return this.assertOk<TaskRun[]>(res);
  }

  async listAllTaskRuns(): Promise<TaskRun[]> {
    const res = await this.client
      .from('task_runs')
      .select('*')
      .eq('company_id', this.companyId)
      .order('started_at', { ascending: false })
      .limit(100);
    return this.assertOk<TaskRun[]>(res);
  }

  async getTaskRun(id: string): Promise<TaskRun | null> {
    const res = await this.client.from('task_runs').select('*').eq('id', id).maybeSingle();
    if (res.error) throw new AppError(res.error.message, 500, 'SUPABASE_ERROR');
    return res.data as TaskRun | null;
  }

  async createTaskRun(
    data: Omit<TaskRun, 'id' | 'company_id' | 'started_at' | 'finished_at'>
  ): Promise<TaskRun> {
    const res = await this.client
      .from('task_runs')
      .insert({ ...data, company_id: this.companyId })
      .select('*')
      .single();
    return this.assertOk<TaskRun>(res);
  }

  async updateTaskRun(id: string, data: Partial<TaskRun>): Promise<TaskRun> {
    const { id: _i, company_id: _c, started_at: _s, ...patch } = data;
    const res = await this.client.from('task_runs').update(patch).eq('id', id).select('*').single();
    return this.assertOk<TaskRun>(res, 'Không tìm thấy lần chạy (task_run).');
  }

  async createCeoMessage(data: {
    project_id?: string | null;
    sender: 'director' | 'ceo';
    content: string;
    attachments?: string[];
    status?: 'new' | 'read' | 'done';
    plan_data?: PlanPayload | null;
    approval_id?: string | null;
  }): Promise<CeoMessage> {
    const res = await this.client
      .from('ceo_messages')
      .insert({
        company_id: this.companyId,
        project_id: data.project_id ?? null,
        sender: data.sender,
        content: data.content,
        attachments: data.attachments ?? [],
        status: data.status ?? (data.sender === 'director' ? 'new' : 'done'),
        plan_data: data.plan_data ?? null,
        approval_id: data.approval_id ?? null,
      })
      .select('*')
      .single();
    return this.assertOk<CeoMessage>(res);
  }

  async listKnowledge(filter?: {
    layer?: KnowledgeLayer;
    projectId?: string;
    q?: string;
  }): Promise<KnowledgeItem[]> {
    let query = this.client.from('knowledge').select('*').eq('company_id', this.companyId);
    if (filter?.layer) query = query.eq('layer', filter.layer);
    if (filter?.projectId) query = query.eq('project_id', filter.projectId);
    const res = await query
      .order('updated_at', { ascending: false })
      .limit(filter?.projectId ? 500 : 300);
    let items = this.assertOk<KnowledgeItem[]>(res);
    if (filter?.q) {
      const q = normalizeVi(filter.q);
      items = items.filter(
        (k) =>
          normalizeVi(k.title).includes(q) ||
          normalizeVi(k.content).includes(q) ||
          k.tags.some((tag) => normalizeVi(tag).includes(q))
      );
    }
    return items;
  }

  async createKnowledge(
    data: Omit<KnowledgeItem, 'id' | 'company_id' | 'created_at' | 'updated_at'>
  ): Promise<KnowledgeItem> {
    const res = await this.client
      .from('knowledge')
      .insert({ ...data, company_id: this.companyId })
      .select('*')
      .single();
    return this.assertOk<KnowledgeItem>(res);
  }

  async updateKnowledge(id: string, data: Partial<KnowledgeItem>): Promise<KnowledgeItem> {
    const { id: _i, company_id: _c, created_at: _cr, ...patch } = data;
    const res = await this.client.from('knowledge').update(patch).eq('id', id).select('*').single();
    return this.assertOk<KnowledgeItem>(res, 'Không tìm thấy mục tri thức.');
  }

  async listSkills(): Promise<SkillItem[]> {
    const res = await this.client
      .from('skills')
      .select('*')
      .eq('company_id', this.companyId)
      .order('created_at', { ascending: false });
    return this.assertOk<SkillItem[]>(res);
  }

  async createSkill(data: Omit<SkillItem, 'id' | 'company_id' | 'created_at'>): Promise<SkillItem> {
    const res = await this.client
      .from('skills')
      .insert({ ...data, company_id: this.companyId })
      .select('*')
      .single();
    return this.assertOk<SkillItem>(res);
  }

  async updateSkill(id: string, data: Partial<SkillItem>): Promise<SkillItem> {
    const { id: _i, company_id: _c, created_at: _cr, ...patch } = data;
    const res = await this.client.from('skills').update(patch).eq('id', id).select('*').single();
    return this.assertOk<SkillItem>(res, 'Không tìm thấy kỹ năng.');
  }

  async getSettings(): Promise<CompanySettings> {
    const res = await this.client
      .from('company_settings')
      .select('*')
      .eq('company_id', this.companyId)
      .single();
    return this.assertOk<CompanySettings>(res);
  }

  async updateSettings(data: Partial<CompanySettings>): Promise<CompanySettings> {
    const current = await this.getSettings();
    const { id: _i, company_id: _c, ...patch } = data;
    const res = await this.client
      .from('company_settings')
      .update(patch)
      .eq('id', current.id)
      .select('*')
      .single();
    return this.assertOk<CompanySettings>(res);
  }

  async listMonitorLogs(limit = 30): Promise<CeoMonitorLog[]> {
    const res = await this.client
      .from('ceo_monitor_logs')
      .select('*')
      .eq('company_id', this.companyId)
      .order('created_at', { ascending: false })
      .limit(limit);
    return this.assertOk<CeoMonitorLog[]>(res);
  }

  async createMonitorLog(
    data: Omit<CeoMonitorLog, 'id' | 'company_id' | 'created_at'>
  ): Promise<CeoMonitorLog> {
    const res = await this.client
      .from('ceo_monitor_logs')
      .insert({ ...data, company_id: this.companyId })
      .select('*')
      .single();
    return this.assertOk<CeoMonitorLog>(res);
  }

  async listProcessUpgrades(status?: ProcessUpgradeStatus): Promise<ProcessUpgrade[]> {
    let query = this.client
      .from('process_upgrades')
      .select('*')
      .eq('company_id', this.companyId);
    if (status) query = query.eq('status', status);
    const res = await query.order('created_at', { ascending: false }).limit(200);
    return this.assertOk<ProcessUpgrade[]>(res);
  }

  async getProcessUpgrade(id: string): Promise<ProcessUpgrade | null> {
    const res = await this.client.from('process_upgrades').select('*').eq('id', id).maybeSingle();
    if (res.error) throw new AppError(res.error.message, 500, 'SUPABASE_ERROR');
    return res.data as ProcessUpgrade | null;
  }

  async createProcessUpgrade(
    data: Omit<ProcessUpgrade, 'id' | 'company_id' | 'director_note' | 'decided_at' | 'created_at'>
  ): Promise<ProcessUpgrade> {
    const res = await this.client
      .from('process_upgrades')
      .insert({ ...data, company_id: this.companyId })
      .select('*')
      .single();
    return this.assertOk<ProcessUpgrade>(res);
  }

  async updateProcessUpgrade(id: string, data: Partial<ProcessUpgrade>): Promise<ProcessUpgrade> {
    const { id: _i, company_id: _c, created_at: _cr, ...patch } = data;
    const res = await this.client
      .from('process_upgrades')
      .update(patch)
      .eq('id', id)
      .select('*')
      .single();
    return this.assertOk<ProcessUpgrade>(res, 'Không tìm thấy đề xuất nâng cấp quy trình.');
  }

  async uploadFile(filename: string, buffer: Buffer, _mimeType: string): Promise<{ name: string; url: string }> {
    const safeName = `${Date.now()}-${filename.replace(/[^a-zA-Z0-9._-]/g, '_')}`;
    const companyDir = path.join(config.uploadsDir, this.companyId);
    fs.mkdirSync(companyDir, { recursive: true });
    fs.writeFileSync(path.join(companyDir, safeName), buffer);
    return {
      name: filename,
      url: `/uploads/${this.companyId}/${safeName}`,
    };
  }
}
