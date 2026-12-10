import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';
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
import { COMPANY_ID, createSeedData, type LocalDbSchema } from './seedData.js';
import type { Repository, TaskFilter } from './repository.js';

function normalizeVi(text: string): string {
  return text
    .toLocaleLowerCase('vi')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd');
}

export class LocalRepository implements Repository {
  readonly mode = 'local' as const;
  private db: LocalDbSchema;

  constructor() {
    this.db = this.load();
  }

  private load(): LocalDbSchema {
    try {
      if (fs.existsSync(config.localDbPath)) {
        const raw = fs.readFileSync(config.localDbPath, 'utf8');
        const parsed = JSON.parse(raw) as LocalDbSchema;
        if (parsed && Array.isArray(parsed.companies) && parsed.companies.length > 0) {
          return parsed;
        }
      }
    } catch {
      // Fallback to fresh seed if corrupted
    }
    const seed = createSeedData();
    this.saveData(seed);
    return seed;
  }

  private saveData(data: LocalDbSchema) {
    fs.mkdirSync(path.dirname(config.localDbPath), { recursive: true });
    fs.writeFileSync(config.localDbPath, JSON.stringify(data, null, 2), 'utf8');
  }

  private save() {
    this.saveData(this.db);
  }

  async getCompany(): Promise<Company> {
    return this.db.companies[0];
  }

  async updateCompany(name: string): Promise<Company> {
    this.db.companies[0].name = name;
    this.save();
    return this.db.companies[0];
  }

  async listDepartments(): Promise<Department[]> {
    return [...this.db.departments];
  }

  async createDepartment(data: {
    name: string;
    code: string;
    description?: string;
    color?: string;
  }): Promise<Department> {
    if (this.db.departments.some((d) => d.code.toLowerCase() === data.code.toLowerCase())) {
      throw new AppError(`Mã phòng ban "${data.code}" đã tồn tại.`, 409, 'DUPLICATE_DEPARTMENT');
    }
    const dept: Department = {
      id: crypto.randomUUID(),
      company_id: COMPANY_ID,
      code: data.code,
      name: data.name,
      description: data.description ?? '',
      color: data.color ?? '',
      created_at: new Date().toISOString(),
    };
    this.db.departments.push(dept);
    this.save();
    return dept;
  }

  async updateDepartment(
    id: string,
    data: { name?: string; description?: string; color?: string; status?: 'active' | 'inactive' }
  ): Promise<Department> {
    const dept = this.db.departments.find((d) => d.id === id);
    if (!dept) throw new AppError('Không tìm thấy phòng ban.', 404, 'NOT_FOUND');
    if (data.name !== undefined) dept.name = data.name;
    if (data.description !== undefined) dept.description = data.description;
    if (data.color !== undefined) dept.color = data.color;
    if (data.status !== undefined) dept.status = data.status;
    this.save();
    return dept;
  }

  async listAgents(): Promise<Agent[]> {
    return [...this.db.agents];
  }

  async getAgent(id: string): Promise<Agent | null> {
    return this.db.agents.find((a) => a.id === id) || null;
  }

  async createAgent(data: Omit<Agent, 'id' | 'company_id' | 'created_at'>): Promise<Agent> {
    const agent: Agent = {
      id: crypto.randomUUID(),
      company_id: COMPANY_ID,
      ...data,
      created_at: new Date().toISOString(),
    };
    this.db.agents.push(agent);
    this.save();
    return agent;
  }

  async updateAgent(id: string, data: Partial<Omit<Agent, 'id' | 'company_id' | 'created_at'>>): Promise<Agent> {
    const idx = this.db.agents.findIndex((a) => a.id === id);
    if (idx === -1) throw new AppError('Không tìm thấy nhân sự AI.', 404, 'NOT_FOUND');
    this.db.agents[idx] = { ...this.db.agents[idx], ...data };
    this.save();
    return this.db.agents[idx];
  }

  async listProjects(): Promise<Project[]> {
    return [...this.db.projects].sort((a, b) => b.created_at.localeCompare(a.created_at));
  }

  async getProject(id: string): Promise<Project | null> {
    return this.db.projects.find((p) => p.id === id) || null;
  }

  async createProject(data: Omit<Project, 'id' | 'company_id' | 'created_at'>): Promise<Project> {
    const code = data.code || `PRJ-${String(this.db.projects.length + 1).padStart(3, '0')}`;
    const project: Project = {
      id: crypto.randomUUID(),
      company_id: COMPANY_ID,
      ...data,
      code,
      created_at: new Date().toISOString(),
    };
    this.db.projects.push(project);
    this.save();
    return project;
  }

  async updateProject(id: string, data: Partial<Omit<Project, 'id' | 'company_id' | 'created_at'>>): Promise<Project> {
    const idx = this.db.projects.findIndex((p) => p.id === id);
    if (idx === -1) throw new AppError('Không tìm thấy dự án.', 404, 'NOT_FOUND');
    this.db.projects[idx] = { ...this.db.projects[idx], ...data };
    this.save();
    return this.db.projects[idx];
  }

  async deleteProject(id: string): Promise<void> {
    const idx = this.db.projects.findIndex((p) => p.id === id);
    if (idx === -1) throw new AppError('Không tìm thấy dự án.', 404, 'NOT_FOUND');
    const deletedTaskIds = new Set(this.db.tasks.filter((t) => t.project_id === id).map((t) => t.id));
    this.db.projects.splice(idx, 1);
    this.db.tasks = this.db.tasks.filter((t) => t.project_id !== id);
    this.db.task_logs = this.db.task_logs.filter((l) => !deletedTaskIds.has(l.task_id));
    this.db.approvals = this.db.approvals.filter(
      (a) => !(a.status === 'pending' && (a.project_id === id || (a.task_id && deletedTaskIds.has(a.task_id))))
    );
    this.save();
  }

  async listTasks(filter?: TaskFilter): Promise<Task[]> {
    let items = [...this.db.tasks];
    if (filter?.projectId) {
      items = items.filter((t) => t.project_id === filter.projectId);
    }
    if (filter?.assigneeAgentId) {
      items = items.filter((t) => t.assignee_agent_id === filter.assigneeAgentId);
    }
    if (filter?.departmentId) {
      const deptAgentIds = new Set(
        this.db.agents.filter((a) => a.department_id === filter.departmentId).map((a) => a.id)
      );
      items = items.filter((t) => t.assignee_agent_id && deptAgentIds.has(t.assignee_agent_id));
    }
    if (filter?.status) {
      items = items.filter((t) => t.status === filter.status);
    }
    if (filter?.autonomy) {
      items = items.filter((t) => t.autonomy === filter.autonomy);
    }
    if (filter?.q) {
      const needle = normalizeVi(filter.q);
      items = items.filter(
        (t) =>
          normalizeVi(t.code).includes(needle) ||
          normalizeVi(t.title).includes(needle) ||
          normalizeVi(t.goal).includes(needle)
      );
    }
    return items.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  }

  async getTask(id: string): Promise<Task | null> {
    return this.db.tasks.find((t) => t.id === id || t.code === id) || null;
  }

  async createTask(data: Partial<Task> & { project_id: string; title: string }): Promise<Task> {
    const now = new Date().toISOString();
    const maxNum = this.db.tasks.reduce((max, t) => {
      const m = /^SG-(\d+)$/.exec(t.code);
      return m ? Math.max(max, Number(m[1])) : max;
    }, 0);
    const code = data.code || `SG-${String(maxNum + 1).padStart(3, '0')}`;
    const task: Task = {
      id: crypto.randomUUID(),
      company_id: COMPANY_ID,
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
      created_at: now,
      updated_at: now,
    };
    this.db.tasks.push(task);
    this.save();
    return task;
  }

  async updateTask(id: string, data: Partial<Task>): Promise<Task> {
    const idx = this.db.tasks.findIndex((t) => t.id === id || t.code === id);
    if (idx === -1) throw new AppError('Không tìm thấy phiếu công việc.', 404, 'NOT_FOUND');
    this.db.tasks[idx] = {
      ...this.db.tasks[idx],
      ...data,
      id: this.db.tasks[idx].id,
      company_id: this.db.tasks[idx].company_id,
      updated_at: new Date().toISOString(),
    };
    const updated = this.db.tasks[idx];
    if (data.status && ['FAILED', 'CANCELLED', 'COMPLETED'].includes(String(data.status).toUpperCase())) {
      const now = new Date().toISOString();
      for (let i = 0; i < this.db.approvals.length; i += 1) {
        if (this.db.approvals[i].task_id === updated.id && this.db.approvals[i].status === 'pending') {
          this.db.approvals[i] = {
            ...this.db.approvals[i],
            status: 'rejected',
            director_note: `Tự động đóng vì công việc ${updated.code} đã chuyển sang ${data.status}.`,
            decided_at: now,
          };
        }
      }
    }
    this.save();
    return updated;
  }

  async listTaskLogs(taskId: string): Promise<TaskLog[]> {
    return this.db.task_logs
      .filter((l) => l.task_id === taskId)
      .sort((a, b) => a.created_at.localeCompare(b.created_at));
  }

  async addTaskLog(data: Omit<TaskLog, 'id' | 'company_id' | 'created_at'>): Promise<TaskLog> {
    const log: TaskLog = {
      id: crypto.randomUUID(),
      company_id: COMPANY_ID,
      ...data,
      created_at: new Date().toISOString(),
    };
    this.db.task_logs.push(log);
    this.save();
    return log;
  }

  async listApprovals(filter?: {
    status?: ApprovalStatus;
    projectId?: string;
    taskId?: string;
  }): Promise<Approval[]> {
    let items = [...this.db.approvals];
    if (filter?.status) items = items.filter((a) => a.status === filter.status);
    if (filter?.projectId) items = items.filter((a) => a.project_id === filter.projectId);
    if (filter?.taskId) items = items.filter((a) => a.task_id === filter.taskId);
    return items.sort((a, b) => b.created_at.localeCompare(a.created_at));
  }

  async getApproval(id: string): Promise<Approval | null> {
    return this.db.approvals.find((a) => a.id === id) || null;
  }

  async createApproval(data: {
    project_id?: string | null;
    task_id?: string | null;
    title: string;
    content: string;
    plan_version?: number;
    level: ApprovalLevel;
  }): Promise<Approval> {
    const item: Approval = {
      id: crypto.randomUUID(),
      company_id: COMPANY_ID,
      project_id: data.project_id ?? null,
      task_id: data.task_id ?? null,
      title: data.title,
      content: data.content,
      plan_version: data.plan_version ?? 1,
      level: data.level,
      status: 'pending',
      director_note: '',
      decided_at: null,
      created_at: new Date().toISOString(),
    };
    this.db.approvals.push(item);
    this.save();
    return item;
  }

  async updateApproval(id: string, data: Partial<Approval>): Promise<Approval> {
    const idx = this.db.approvals.findIndex((a) => a.id === id);
    if (idx === -1) throw new AppError('Không tìm thấy yêu cầu phê duyệt.', 404, 'NOT_FOUND');
    this.db.approvals[idx] = { ...this.db.approvals[idx], ...data };
    this.save();
    return this.db.approvals[idx];
  }

  async listCeoMessages(projectId?: string): Promise<CeoMessage[]> {
    let items = [...this.db.ceo_messages];
    if (projectId) items = items.filter((m) => m.project_id === projectId);
    return items.sort((a, b) => a.created_at.localeCompare(b.created_at));
  }

  async getInboxAndMarkRead(): Promise<CeoMessage[]> {
    const unread = this.db.ceo_messages.filter((m) => m.sender === 'director' && m.status === 'new');
    const result = unread.map((m) => ({ ...m }));
    for (const m of unread) {
      m.status = 'read';
    }
    if (unread.length > 0) this.save();
    return result.sort((a, b) => a.created_at.localeCompare(b.created_at));
  }

  async findCeoMessageByApprovalId(approvalId: string): Promise<CeoMessage | null> {
    return this.db.ceo_messages.find((m) => m.approval_id === approvalId) || null;
  }

  async claimNextCeoMessage(): Promise<CeoMessage | null> {
    const settings = this.db.company_settings[0];
    if (settings && (!settings.worker_enabled || !settings.auto_ceo)) return null;
    const msg = this.db.ceo_messages
      .filter((m) => m.sender === 'director' && m.status === 'new')
      .sort((a, b) => a.created_at.localeCompare(b.created_at))[0];
    if (!msg) return null;
    msg.status = 'read';
    this.save();
    return { ...msg };
  }

  async listWorkers(): Promise<WorkerRecord[]> {
    this.db.workers = this.db.workers || [];
    return [...this.db.workers];
  }

  async getWorker(id: string): Promise<WorkerRecord | null> {
    this.db.workers = this.db.workers || [];
    return this.db.workers.find((w) => w.id === id) || null;
  }

  async upsertWorker(data: { name: string; tools: string[]; status?: WorkerRecord['status'] }): Promise<WorkerRecord> {
    this.db.workers = this.db.workers || [];
    const now = new Date().toISOString();
    const existing = this.db.workers.find((w) => w.name === data.name);
    if (existing) {
      existing.tools = data.tools;
      existing.status = data.status || 'online';
      existing.last_seen_at = now;
      this.save();
      return { ...existing };
    }
    const created: WorkerRecord = {
      id: crypto.randomUUID(),
      company_id: COMPANY_ID,
      name: data.name,
      status: data.status || 'online',
      tools: data.tools,
      current_task_id: null,
      current_task_ids: [],
      last_seen_at: now,
      created_at: now,
    };
    this.db.workers.push(created);
    this.save();
    return created;
  }

  async updateWorker(id: string, data: Partial<WorkerRecord>): Promise<WorkerRecord> {
    this.db.workers = this.db.workers || [];
    const idx = this.db.workers.findIndex((w) => w.id === id);
    if (idx === -1) throw new AppError('Không tìm thấy Worker.', 404, 'NOT_FOUND');
    this.db.workers[idx] = { ...this.db.workers[idx], ...data };
    this.save();
    return this.db.workers[idx];
  }

  async claimNextTask(workerId: string): Promise<Task | null> {
    const settings = this.db.company_settings[0];
    if (settings && !settings.worker_enabled) return null;

    const queued = this.db.tasks
      .filter((t) => t.status === 'QUEUED')
      .sort((a, b) => a.created_at.localeCompare(b.created_at));

    for (const task of queued) {
      const depsMet = task.depends_on.every((depId) => {
        const dep = this.db.tasks.find((x) => x.id === depId);
        return dep && dep.status === 'COMPLETED';
      });
      if (!depsMet) continue;

      if (task.autonomy === 'red') {
        const hasApproved = this.db.approvals.some(
          (a) => a.task_id === task.id && a.status === 'approved'
        );
        if (!hasApproved) continue;
      }

      task.status = 'IN_PROGRESS';
      task.updated_at = new Date().toISOString();
      const worker = (this.db.workers || []).find((w) => w.id === workerId);
      if (worker) {
        worker.current_task_id = task.id;
        worker.current_task_ids = Array.from(new Set([...(worker.current_task_ids || []), task.id]));
        worker.last_seen_at = new Date().toISOString();
        worker.status = 'online';
      }
      this.save();
      return { ...task };
    }
    return null;
  }

  async listTaskRuns(taskId: string): Promise<TaskRun[]> {
    this.db.task_runs = this.db.task_runs || [];
    return this.db.task_runs
      .filter((r) => r.task_id === taskId)
      .sort((a, b) => a.started_at.localeCompare(b.started_at));
  }

  async listAllTaskRuns(): Promise<TaskRun[]> {
    this.db.task_runs = this.db.task_runs || [];
    return [...this.db.task_runs].sort((a, b) => b.started_at.localeCompare(a.started_at));
  }

  async getTaskRun(id: string): Promise<TaskRun | null> {
    this.db.task_runs = this.db.task_runs || [];
    return this.db.task_runs.find((r) => r.id === id) || null;
  }

  async createTaskRun(
    data: Omit<TaskRun, 'id' | 'company_id' | 'started_at' | 'finished_at'>
  ): Promise<TaskRun> {
    this.db.task_runs = this.db.task_runs || [];
    const run: TaskRun = {
      id: crypto.randomUUID(),
      company_id: COMPANY_ID,
      ...data,
      started_at: new Date().toISOString(),
      finished_at: null,
    };
    this.db.task_runs.push(run);
    this.save();
    return run;
  }

  async updateTaskRun(id: string, data: Partial<TaskRun>): Promise<TaskRun> {
    this.db.task_runs = this.db.task_runs || [];
    const idx = this.db.task_runs.findIndex((r) => r.id === id);
    if (idx === -1) throw new AppError('Không tìm thấy lần chạy (task_run).', 404, 'NOT_FOUND');
    this.db.task_runs[idx] = { ...this.db.task_runs[idx], ...data };
    this.save();
    return this.db.task_runs[idx];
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
    const msg: CeoMessage = {
      id: crypto.randomUUID(),
      company_id: COMPANY_ID,
      project_id: data.project_id ?? null,
      sender: data.sender,
      content: data.content,
      attachments: data.attachments ?? [],
      status: data.status ?? (data.sender === 'director' ? 'new' : 'done'),
      plan_data: data.plan_data ?? null,
      approval_id: data.approval_id ?? null,
      created_at: new Date().toISOString(),
    };
    this.db.ceo_messages.push(msg);
    this.save();
    return msg;
  }

  async listKnowledge(filter?: {
    layer?: KnowledgeLayer;
    projectId?: string;
    q?: string;
  }): Promise<KnowledgeItem[]> {
    let items = [...this.db.knowledge];
    if (filter?.layer) items = items.filter((k) => k.layer === filter.layer);
    if (filter?.projectId) items = items.filter((k) => k.project_id === filter.projectId);
    if (filter?.q) {
      const needle = normalizeVi(filter.q);
      items = items.filter(
        (k) =>
          normalizeVi(k.title).includes(needle) ||
          normalizeVi(k.content).includes(needle) ||
          k.tags.some((tag) => normalizeVi(tag).includes(needle))
      );
    }
    return items.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  }

  async createKnowledge(
    data: Omit<KnowledgeItem, 'id' | 'company_id' | 'created_at' | 'updated_at'>
  ): Promise<KnowledgeItem> {
    const now = new Date().toISOString();
    const item: KnowledgeItem = {
      id: crypto.randomUUID(),
      company_id: COMPANY_ID,
      ...data,
      created_at: now,
      updated_at: now,
    };
    this.db.knowledge.push(item);
    this.save();
    return item;
  }

  async updateKnowledge(id: string, data: Partial<KnowledgeItem>): Promise<KnowledgeItem> {
    const idx = this.db.knowledge.findIndex((k) => k.id === id);
    if (idx === -1) throw new AppError('Không tìm thấy mục tri thức.', 404, 'NOT_FOUND');
    this.db.knowledge[idx] = {
      ...this.db.knowledge[idx],
      ...data,
      version: data.version ?? this.db.knowledge[idx].version + 1,
      updated_at: new Date().toISOString(),
    };
    this.save();
    return this.db.knowledge[idx];
  }

  async listSkills(): Promise<SkillItem[]> {
    return [...this.db.skills].sort((a, b) => b.created_at.localeCompare(a.created_at));
  }

  async createSkill(data: Omit<SkillItem, 'id' | 'company_id' | 'created_at'>): Promise<SkillItem> {
    const item: SkillItem = {
      id: crypto.randomUUID(),
      company_id: COMPANY_ID,
      ...data,
      created_at: new Date().toISOString(),
    };
    this.db.skills.push(item);
    this.save();
    return item;
  }

  async updateSkill(id: string, data: Partial<SkillItem>): Promise<SkillItem> {
    const idx = this.db.skills.findIndex((s) => s.id === id);
    if (idx === -1) throw new AppError('Không tìm thấy kỹ năng.', 404, 'NOT_FOUND');
    this.db.skills[idx] = {
      ...this.db.skills[idx],
      ...data,
      version: data.version ?? this.db.skills[idx].version + 1,
    };
    this.save();
    return this.db.skills[idx];
  }

  async getSettings(): Promise<CompanySettings> {
    return this.db.company_settings[0];
  }

  async updateSettings(data: Partial<CompanySettings>): Promise<CompanySettings> {
    this.db.company_settings[0] = {
      ...this.db.company_settings[0],
      ...data,
      updated_at: new Date().toISOString(),
    };
    this.save();
    return this.db.company_settings[0];
  }

  async listMonitorLogs(limit = 30): Promise<CeoMonitorLog[]> {
    const list = this.db.ceo_monitor_logs || [];
    return [...list].sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, limit);
  }

  async createMonitorLog(
    data: Omit<CeoMonitorLog, 'id' | 'company_id' | 'created_at'>
  ): Promise<CeoMonitorLog> {
    if (!this.db.ceo_monitor_logs) this.db.ceo_monitor_logs = [];
    const item: CeoMonitorLog = {
      id: crypto.randomUUID(),
      company_id: COMPANY_ID,
      ...data,
      created_at: new Date().toISOString(),
    };
    this.db.ceo_monitor_logs.push(item);
    this.save();
    return item;
  }

  async listProcessUpgrades(status?: ProcessUpgradeStatus): Promise<ProcessUpgrade[]> {
    const list = this.db.process_upgrades || [];
    return list
      .filter((u) => !status || u.status === status)
      .sort((a, b) => b.created_at.localeCompare(a.created_at));
  }

  async getProcessUpgrade(id: string): Promise<ProcessUpgrade | null> {
    return (this.db.process_upgrades || []).find((u) => u.id === id) || null;
  }

  async createProcessUpgrade(
    data: Omit<ProcessUpgrade, 'id' | 'company_id' | 'director_note' | 'decided_at' | 'created_at'>
  ): Promise<ProcessUpgrade> {
    if (!this.db.process_upgrades) this.db.process_upgrades = [];
    const item: ProcessUpgrade = {
      id: crypto.randomUUID(),
      company_id: COMPANY_ID,
      ...data,
      director_note: '',
      decided_at: null,
      created_at: new Date().toISOString(),
    };
    this.db.process_upgrades.push(item);
    this.save();
    return item;
  }

  async updateProcessUpgrade(id: string, data: Partial<ProcessUpgrade>): Promise<ProcessUpgrade> {
    const list = this.db.process_upgrades || [];
    const idx = list.findIndex((u) => u.id === id);
    if (idx === -1) throw new AppError('Không tìm thấy đề xuất nâng cấp quy trình.', 404, 'NOT_FOUND');
    list[idx] = { ...list[idx], ...data };
    this.save();
    return list[idx];
  }

  async uploadFile(filename: string, buffer: Buffer): Promise<{ name: string; url: string }> {
    fs.mkdirSync(config.uploadsDir, { recursive: true });
    const safeName = `${Date.now()}-${filename.replace(/[^a-zA-Z0-9._-]/g, '_')}`;
    const fullPath = path.join(config.uploadsDir, safeName);
    fs.writeFileSync(fullPath, buffer);
    return {
      name: filename,
      url: `/uploads/${safeName}`,
    };
  }
}
