export type DepartmentCode = string;
export type AgentStatus = 'active' | 'paused';
export type AgentCreator = 'ceo' | 'director';
export type ProjectStatus = 'active' | 'paused' | 'done';
export type AutonomyLevel = 'green' | 'yellow' | 'red';
export type ApprovalLevel = 'yellow' | 'red';
export type ApprovalStatus = 'pending' | 'approved' | 'rejected' | 'changes_requested';
export type MessageSender = 'director' | 'ceo';
export type MessageStatus = 'new' | 'read' | 'done';
export type KnowledgeLayer = 'ceo' | 'company' | 'project' | 'agent' | 'task' | 'shared' | 'process';
export type WorkerStatus = 'online' | 'offline' | 'paused';
export type TaskRunStatus = 'running' | 'succeeded' | 'failed';

export const TASK_STATUSES = [
  'NEW',
  'PLANNING',
  'PENDING_APPROVAL',
  'QUEUED',
  'IN_PROGRESS',
  'REVIEWING',
  'CEO_REVIEW',
  'REWORK',
  'WAITING_ANTIGRAVITY',
  'WAITING_CHATGPT',
  'COMPLETED',
  'BLOCKED',
  'FAILED',
] as const;

export type TaskStatus = (typeof TASK_STATUSES)[number];

export interface Company {
  id: string;
  name: string;
  created_at: string;
}

export interface Department {
  id: string;
  company_id: string;
  code: DepartmentCode;
  name: string;
  description?: string;
  color?: string;
  status?: 'active' | 'inactive';
  created_at?: string;
}

export interface Agent {
  id: string;
  company_id: string;
  department_id: string | null;
  name: string;
  role: string;
  skills: string[];
  tools: string[];
  status: AgentStatus;
  manager_agent_id: string | null;
  created_by: AgentCreator;
  created_at: string;
}

export interface Project {
  id: string;
  company_id: string;
  code: string;
  name: string;
  goal: string;
  status: ProjectStatus;
  pm_agent_id: string | null;
  start_date: string | null;
  due_date: string | null;
  created_at: string;
}

export interface TaskStatusHistoryEntry {
  status: string;
  at: string;
  approx?: boolean;
}

export type TaskOutputMode = 'draft_only' | 'schedule_only' | 'publish_real';

export interface Task {
  id: string;
  company_id: string;
  code: string;
  project_id: string;
  parent_task_id: string | null;
  title: string;
  goal: string;
  assignee_agent_id: string | null;
  inputs: string;
  expected_output: string;
  acceptance_criteria: string;
  tools: string[];
  due_date: string | null;
  autonomy: AutonomyLevel;
  depends_on: string[];
  status: TaskStatus;
  rework_count: number;
  output_text: string;
  output_files: string[];
  output_mode?: TaskOutputMode | '' | null;
  executor?: string | null;
  plan_code?: string | null;
  ceo_rework_count?: number;
  ceo_review_note?: string;
  antigravity_doc_path?: string | null;
  task_category?: string | null;
  status_changed_at?: string | null;
  completed_at?: string | null;
  status_history?: TaskStatusHistoryEntry[] | null;
  input_files?: string[] | null;
  created_at: string;
  updated_at: string;
}

export interface TaskLog {
  id: string;
  company_id: string;
  task_id: string;
  actor: string;
  action: string;
  note: string;
  created_at: string;
}

export interface Approval {
  id: string;
  company_id: string;
  project_id: string | null;
  task_id: string | null;
  title: string;
  content: string;
  plan_version: number;
  level: ApprovalLevel;
  status: ApprovalStatus;
  director_note: string;
  decided_at: string | null;
  created_at: string;
}

export interface PlanAllocation {
  department: string;
  summary: string;
  timeline?: string;
  color?: string;
}

export interface PlanTaskSpec {
  title: string;
  goal?: string;
  department?: string;
  assignee_name?: string;
  inputs?: string;
  expected_output?: string;
  acceptance_criteria?: string;
  autonomy?: AutonomyLevel;
  depends_on_index?: number[];
  executor?: string;
  tools?: string[];
  output_mode?: TaskOutputMode;
  due_date?: string | null;
}

export interface PlanPayload {
  code?: string;
  title: string;
  goal?: string;
  level?: ApprovalLevel;
  allocations?: PlanAllocation[];
  tasks?: PlanTaskSpec[];
  summary?: string;
  content?: string;
  /** Việc nhanh: tự duyệt, kết quả đầy đủ gửi thẳng vào chat CEO */
  quick?: boolean;
  /** Hạn chót cả kế hoạch (YYYY-MM-DD) → ghi vào ô Hạn của dự án */
  due_date?: string | null;
  /** Tin nhắn nối tiếp về dự án đang chạy (vd PRJ-012) → cập nhật dự án đó, không tạo mới */
  project_code?: string | null;
  /** CEO xác nhận đây là việc mới riêng dù tên giống dự án đang chạy */
  separate?: boolean;
}

export interface CeoMessage {
  id: string;
  company_id: string;
  project_id: string | null;
  sender: MessageSender;
  content: string;
  attachments: string[];
  status: MessageStatus;
  plan_data: PlanPayload | null;
  approval_id: string | null;
  created_at: string;
}

export interface KnowledgeItem {
  id: string;
  company_id: string;
  project_id: string | null;
  layer: KnowledgeLayer;
  title: string;
  content: string;
  tags: string[];
  version: number;
  verified: boolean;
  department_code?: string | null;
  task_category?: string | null;
  usage_score?: number;
  source_plan_code?: string | null;
  created_at: string;
  updated_at: string;
}

export interface SkillItem {
  id: string;
  company_id: string;
  name: string;
  description: string;
  steps: string;
  tools: string[];
  quality_standard: string;
  output_template: string;
  version: number;
  department_code: DepartmentCode | null;
  usage_count: number;
  created_at: string;
}

export interface ScheduleItem {
  id: string;
  name: string;
  cron: string;
  owner: string;
  enabled: boolean;
}

export interface CompanySettings {
  id: string;
  company_id: string;
  workspace_name: string;
  timezone: string;
  language: string;
  allow_ceo_hire: boolean;
  auto_learning: boolean;
  monthly_budget: number;
  alert_threshold: number;
  schedules: ScheduleItem[];
  worker_enabled: boolean;
  max_rework: number;
  auto_ceo: boolean;
  max_concurrency: number;
  monitor_interval_minutes?: number;
  last_monitor_run_at?: string | null;
  last_monitor_status?: string;
  auto_approve_all?: boolean;
  auto_approve_delay_minutes?: number;
  auto_approve_scope?: 'all' | 'yellow_only' | 'full';
  ai_gateway_limits?: Record<string, number> | null;
  ai_concurrency_limits?: Record<string, number> | null;
  gemini_api_key_enc?: string;
  gemini_enabled?: boolean;
  gemini_mode?: 'auto' | 'browser' | 'api';
  gemini_url?: string;
  gemini_text_model?: string;
  gemini_image_model?: string;
  gemini_video_model?: string;
  openai_api_key_enc?: string;
  openai_enabled?: boolean;
  openai_model?: string;
  openai_base_url?: string;
  happywan_api_key_enc?: string;
  happywan_enabled?: boolean;
  happywan_model?: string;
  happywan_base_url?: string;
  flow_enabled?: boolean;
  flow_url?: string;
  flow_mode?: 'auto' | 'browser' | 'veo_fallback';
  flow_last_seen_at?: string | null;
  flow_worker_name?: string;
  flow_need_login?: boolean;
  flow_last_error?: string;
  updated_at: string;
}

export type MonitorLogStatus = 'ok' | 'incident' | 'resolved' | 'escalated';

export interface CeoMonitorLog {
  id: string;
  company_id: string;
  status: MonitorLogStatus;
  incidents_count: number;
  used_llm: boolean;
  summary: string;
  action_taken: string;
  raw_findings: unknown[];
  created_at: string;
}

export type ProcessUpgradeCategory = 'prompt' | 'criteria' | 'routing' | 'process' | 'executor';
export type ProcessUpgradeStatus = 'pending' | 'approved' | 'rejected';

export interface ProcessUpgrade {
  id: string;
  company_id: string;
  knowledge_id: string | null;
  plan_code: string | null;
  title: string;
  category: ProcessUpgradeCategory;
  department_code: string | null;
  current_behavior: string;
  proposed_change: string;
  expected_impact: string;
  status: ProcessUpgradeStatus;
  director_note: string;
  decided_at: string | null;
  created_at: string;
}

export interface WorkerRecord {
  id: string;
  company_id: string;
  name: string;
  status: WorkerStatus;
  tools: string[];
  current_task_id: string | null;
  current_task_ids?: string[];
  last_seen_at: string;
  created_at: string;
}

export interface TaskRun {
  id: string;
  company_id: string;
  task_id: string;
  worker_id: string | null;
  executor: string;
  attempt: number;
  status: TaskRunStatus;
  prompt: string;
  output: string;
  error: string;
  started_at: string;
  finished_at: string | null;
}

export interface AuthUser {
  id: string;
  email: string;
  role: 'director';
  name: string;
  companyId?: string;
}
