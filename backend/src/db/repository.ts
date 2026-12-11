import type {
  Company,
  Department,
  Agent,
  Project,
  Task,
  TaskLog,
  TaskRun,
  WorkerRecord,
  Approval,
  CeoMessage,
  KnowledgeItem,
  SkillItem,
  CompanySettings,
  CeoMonitorLog,
  ProcessUpgrade,
  ProcessUpgradeStatus,
  TaskStatus,
  ApprovalStatus,
  ApprovalLevel,
  AutonomyLevel,
  KnowledgeLayer,
  DepartmentCode,
  PlanPayload,
} from '../types.js';

export interface TaskFilter {
  projectId?: string;
  departmentId?: string;
  assigneeAgentId?: string;
  status?: TaskStatus;
  autonomy?: AutonomyLevel;
  q?: string;
}

export interface Repository {
  mode: 'postgres';

  // Companies & Departments
  getCompany(): Promise<Company>;
  updateCompany(name: string): Promise<Company>;
  listDepartments(): Promise<Department[]>;
  createDepartment(data: { name: string; code: string; description?: string; color?: string }): Promise<Department>;
  updateDepartment(
    id: string,
    data: { name?: string; description?: string; color?: string; status?: 'active' | 'inactive' }
  ): Promise<Department>;

  // Agents
  listAgents(): Promise<Agent[]>;
  getAgent(id: string): Promise<Agent | null>;
  createAgent(data: Omit<Agent, 'id' | 'company_id' | 'created_at'>): Promise<Agent>;
  updateAgent(id: string, data: Partial<Omit<Agent, 'id' | 'company_id' | 'created_at'>>): Promise<Agent>;

  // Projects
  listProjects(): Promise<Project[]>;
  getProject(id: string): Promise<Project | null>;
  createProject(data: Omit<Project, 'id' | 'company_id' | 'created_at'>): Promise<Project>;
  updateProject(id: string, data: Partial<Omit<Project, 'id' | 'company_id' | 'created_at'>>): Promise<Project>;
  deleteProject(id: string): Promise<void>;

  // Tasks & Logs
  listTasks(filter?: TaskFilter): Promise<Task[]>;
  getTask(id: string): Promise<Task | null>;
  createTask(data: Partial<Task> & { project_id: string; title: string }): Promise<Task>;
  updateTask(id: string, data: Partial<Task>): Promise<Task>;
  listTaskLogs(taskId: string): Promise<TaskLog[]>;
  addTaskLog(data: Omit<TaskLog, 'id' | 'company_id' | 'created_at'>): Promise<TaskLog>;

  // Approvals
  listApprovals(filter?: { status?: ApprovalStatus; projectId?: string; taskId?: string }): Promise<Approval[]>;
  getApproval(id: string): Promise<Approval | null>;
  createApproval(data: {
    project_id?: string | null;
    task_id?: string | null;
    title: string;
    content: string;
    plan_version?: number;
    level: ApprovalLevel;
  }): Promise<Approval>;
  updateApproval(id: string, data: Partial<Approval>): Promise<Approval>;

  // CEO Messages
  listCeoMessages(projectId?: string): Promise<CeoMessage[]>;
  getInboxAndMarkRead(): Promise<CeoMessage[]>;
  findCeoMessageByApprovalId(approvalId: string): Promise<CeoMessage | null>;
  claimNextCeoMessage(): Promise<CeoMessage | null>;
  createCeoMessage(data: {
    project_id?: string | null;
    sender: 'director' | 'ceo';
    content: string;
    attachments?: string[];
    status?: 'new' | 'read' | 'done';
    plan_data?: PlanPayload | null;
    approval_id?: string | null;
  }): Promise<CeoMessage>;

  // Workers & Task Runs
  listWorkers(): Promise<WorkerRecord[]>;
  getWorker(id: string): Promise<WorkerRecord | null>;
  upsertWorker(data: { name: string; tools: string[]; status?: WorkerRecord['status'] }): Promise<WorkerRecord>;
  updateWorker(id: string, data: Partial<WorkerRecord>): Promise<WorkerRecord>;
  claimNextTask(workerId: string, status?: string): Promise<Task | null>;
  listTaskRuns(taskId: string): Promise<TaskRun[]>;
  listAllTaskRuns(): Promise<TaskRun[]>;
  listTaskRunsSince(sinceIso: string): Promise<TaskRun[]>;
  getTaskRun(id: string): Promise<TaskRun | null>;
  createTaskRun(data: Omit<TaskRun, 'id' | 'company_id' | 'started_at' | 'finished_at'>): Promise<TaskRun>;
  updateTaskRun(id: string, data: Partial<TaskRun>): Promise<TaskRun>;

  // Knowledge & Skills
  listKnowledge(filter?: { layer?: KnowledgeLayer; projectId?: string; q?: string }): Promise<KnowledgeItem[]>;
  createKnowledge(data: Omit<KnowledgeItem, 'id' | 'company_id' | 'created_at' | 'updated_at'>): Promise<KnowledgeItem>;
  updateKnowledge(id: string, data: Partial<KnowledgeItem>): Promise<KnowledgeItem>;

  listSkills(): Promise<SkillItem[]>;
  createSkill(data: Omit<SkillItem, 'id' | 'company_id' | 'created_at'>): Promise<SkillItem>;
  updateSkill(id: string, data: Partial<SkillItem>): Promise<SkillItem>;

  // Settings
  getSettings(): Promise<CompanySettings>;
  updateSettings(data: Partial<CompanySettings>): Promise<CompanySettings>;

  // CEO Monitor Logs & Process Upgrades
  listMonitorLogs(limit?: number): Promise<CeoMonitorLog[]>;
  createMonitorLog(
    data: Omit<CeoMonitorLog, 'id' | 'company_id' | 'created_at'>
  ): Promise<CeoMonitorLog>;
  listProcessUpgrades(status?: ProcessUpgradeStatus): Promise<ProcessUpgrade[]>;
  getProcessUpgrade(id: string): Promise<ProcessUpgrade | null>;
  createProcessUpgrade(
    data: Omit<ProcessUpgrade, 'id' | 'company_id' | 'director_note' | 'decided_at' | 'created_at'>
  ): Promise<ProcessUpgrade>;
  updateProcessUpgrade(id: string, data: Partial<ProcessUpgrade>): Promise<ProcessUpgrade>;

  // Storage
  uploadFile(filename: string, buffer: Buffer, mimeType: string): Promise<{ name: string; url: string }>;
}
