export type DepartmentCode = string;
export type AgentStatus = 'active' | 'paused';
export type ProjectStatus = 'active' | 'paused' | 'done';
export type AutonomyLevel = 'green' | 'yellow' | 'red';
export type ApprovalLevel = 'yellow' | 'red';
export type ApprovalStatus = 'pending' | 'approved' | 'rejected' | 'changes_requested';
export type KnowledgeLayer = 'ceo' | 'company' | 'project' | 'agent' | 'task' | 'shared' | 'process';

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

export interface AuthUser {
  id: string;
  email: string;
  role: 'director';
  name: string;
}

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
  created_by: 'ceo' | 'director';
  created_at: string;
  department?: Department | null;
  manager?: Agent | null;
  completed_count?: number;
  active_count?: number;
  first_pass_rate?: number | null;
  tasks?: Task[];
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
  pm_agent?: Agent | null;
  task_count?: number;
  completed_count?: number;
  progress?: number;
  pending_approvals?: number;
  agent_count?: number;
}

export interface ProjectDetail extends Project {
  tasks: Task[];
  agents: Agent[];
  approvals: Approval[];
  knowledge: KnowledgeItem[];
  documents: { name: string; source: string; status: string }[];
  messages: CeoMessage[];
}

export interface TaskLog {
  id: string;
  task_id: string;
  actor: string;
  action: string;
  note: string;
  created_at: string;
}

export interface TaskStatusHistoryEntry {
  status: string;
  at: string;
  approx?: boolean;
}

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
  zalo_campaign?: {
    id: string;
    code: string;
    title: string;
    status: string;
    sent_count: number;
    target_count: number;
    target_source?: string;
  } | null;
  rework_count: number;
  output_text: string;
  input_files?: string[] | null;
  output_files: string[];
  executor?: string | null;
  plan_code?: string | null;
  ceo_rework_count?: number;
  ceo_review_note?: string;
  antigravity_doc_path?: string | null;
  task_category?: string | null;
  status_changed_at?: string | null;
  completed_at?: string | null;
  status_history?: TaskStatusHistoryEntry[] | null;
  created_at: string;
  updated_at: string;
  assignee?: Agent | null;
  department?: Department | null;
  project?: Project | null;
  dependencies?: { id: string; code: string; title: string; status: TaskStatus }[];
  approvals?: Approval[];
  logs?: TaskLog[];
  runs?: TaskRun[];
}

export interface TaskRun {
  id: string;
  task_id: string;
  worker_id: string | null;
  executor: string;
  attempt: number;
  status: 'running' | 'succeeded' | 'failed';
  prompt: string;
  output: string;
  error: string;
  started_at: string;
  finished_at: string | null;
}

export interface WorkerActiveTask {
  id: string;
  code: string;
  title: string;
  status: TaskStatus;
}

export interface WorkerMetrics {
  active_task_count: number;
  avg_duration_sec: number | null;
  completed_runs_count: number;
}

export interface WorkerRecord {
  id: string;
  company_id: string;
  name: string;
  status: 'online' | 'offline' | 'paused';
  computed_status?: 'online' | 'offline' | 'paused';
  tools: string[];
  current_task_id: string | null;
  current_task_ids?: string[];
  current_task?: WorkerActiveTask | null;
  active_tasks?: WorkerActiveTask[];
  active_count?: number;
  last_seen_at: string;
  created_at: string;
}

export interface ApprovalMediaSnapshotItem {
  ref: string;
  sha256: string;
  order: number;
}

export interface ApprovalExecutionSnapshotData {
  schema_version: string;
  action: string;
  channel: string;
  entity_type?: string;
  entity_id?: string;
  sender_account_id: string;
  target_ids: string[];
  content_text: string;
  email_subject?: string;
  email_text?: string;
  email_html?: string;
  title?: string;
  caption?: string;
  hashtags?: string[];
  publish_options?: Record<string, string | number | boolean | null>;
  media_refs: string[];
  media_items?: ApprovalMediaSnapshotItem[];
  scheduled_at: string | null;
}

export interface ApprovalExecutionSnapshotRecord {
  approval_id: string;
  company_id: string;
  kind: 'execution' | 'plan' | 'legacy';
  entity_type?: string;
  entity_id?: string;
  version?: number;
  status: ApprovalStatus;
  snapshot: ApprovalExecutionSnapshotData | null;
  digest: string;
  previous_digest?: string;
  previous_snapshot?: ApprovalExecutionSnapshotData | null;
  changed_fields?: string[];
  approved_by_id?: string;
  approved_by_name?: string;
  approved_at?: string;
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
  project?: Project | null;
  task?: Task | null;
  zalo_campaign?: ZaloCampaign | null;
  zalo_reply?: ZaloConversation | null;
  execution_snapshot?: ApprovalExecutionSnapshotRecord | null;
}

export interface PlanAllocation {
  department: string;
  summary: string;
  timeline?: string;
  color?: string;
}

export interface PlanPayload {
  code?: string;
  title: string;
  goal?: string;
  content?: string;
  level?: ApprovalLevel;
  allocations?: PlanAllocation[];
}

export interface CeoMessage {
  id: string;
  company_id: string;
  project_id: string | null;
  sender: 'director' | 'ceo';
  content: string;
  attachments: string[];
  status: 'new' | 'read' | 'done';
  plan_data: PlanPayload | null;
  approval_id: string | null;
  approval?: Approval | null;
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
  worker_enabled?: boolean;
  max_rework?: number;
  auto_ceo?: boolean;
  max_concurrency?: number;
  monitor_interval_minutes?: number;
  last_monitor_run_at?: string | null;
  last_monitor_status?: string;
  auto_approve_all?: boolean;
  auto_approve_delay_minutes?: number;
  auto_approve_scope?: 'all' | 'yellow_only' | 'full';
  ai_gateway_limits?: Record<string, number> | null;
  updated_at: string;
}

export interface ReportSummary {
  generated_at: string;
  today: string;
  kpis: {
    active_projects: number;
    total_projects: number;
    total_agents: number;
    active_agents: number;
    in_progress_tasks: number;
    completed_tasks: number;
    total_tasks: number;
    pending_approvals: number;
    pending_red_approvals: number;
    pending_yellow_approvals: number;
    first_pass_rate: number | null;
    on_time_rate: number | null;
    avg_rework_rounds: number | null;
    knowledge_count: number;
    skills_count: number;
  };
  by_department: {
    department_id: string;
    code: DepartmentCode;
    name: string;
    agent_count: number;
    total_tasks: number;
    completed_count: number;
    active_count: number;
    first_pass_rate: number | null;
    on_time_rate: number | null;
    avg_rework_rounds: number | null;
  }[];
  zalo?: ZaloSummary | null;
}

// ---- Phase 3: Kênh Zalo đa tài khoản ----
export type ZaloAccountStatus = 'active' | 'disconnected' | 'restricted' | 'QR_WAITING' | 'EXPIRED';
export type ZaloTaskType = 'friend' | 'message' | 'group' | 'post' | 'join_group';

export interface ZaloRadarSession {
  id: string;
  company_id: string;
  account_id: string | null;
  group_ids: string[];
  keywords: string[];
  time_search: string;
  auto_connect: boolean;
  auto_message: boolean;
  auto_reply: boolean;
  script_connect: string;
  script_message: string;
  script_reply: string;
  status: 'running' | 'stopped';
  leads_count: number;
  started_at: string;
  stopped_at: string | null;
  created_at: string;
}

export interface ZaloRadarLead {
  id: string;
  company_id: string;
  session_id: string;
  account_id: string | null;
  group_id: string;
  group_name: string;
  sender_uid: string;
  sender_name: string;
  sender_avatar: string | null;
  message_text: string;
  matched_keywords: string[];
  msg_timestamp: string;
  friend_sent: boolean;
  message_sent: boolean;
  saved_crm: boolean;
  action_note: string;
  created_at: string;
}
export type ZaloCampaignStatus =
  | 'draft'
  | 'pending_approval'
  | 'running'
  | 'paused'
  | 'completed'
  | 'rejected';
export type ZaloGroupPermission = 'allowed' | 'confirm' | 'readonly';

export interface ZaloAccount {
  id: string;
  company_id: string;
  name: string;
  phone: string;
  avatar: string | null;
  status: ZaloAccountStatus;
  enabled: boolean;
  is_default: boolean;
  account_group: string;
  health_score: number;
  daily_friend_limit: number;
  daily_stranger_limit: number;
  daily_group_post_limit: number;
  sent_today: number;
  friends_sent_today: number;
  posts_sent_today: number;
  last_sent_date: string | null;
  groups_count: number;
  friends_count: number;
  zalo_id: string | null;
  restricted_reason: string;
  has_session: boolean;
  created_at: string;
  updated_at: string;
}

export interface ZaloCampaignTarget {
  id?: string;
  phone?: string;
  uid?: string;
  group_id?: string;
  group_link?: string;
  account_id?: string;
  name?: string;
  basis?: string;
  is_self?: boolean;
  /** Chiến dịch Tương tác nhóm: việc làm với thành viên nhóm (nhắn tin hoặc kết bạn) */
  action?: 'message' | 'friend';
}

export interface ZaloCampaignMedia {
  ref: string;
  name: string;
  kind: 'image' | 'video' | 'file';
  url: string | null;
  thumb_url: string | null;
  duration?: number;
  width?: number;
  height?: number;
  missing?: boolean;
}

export interface ZaloCampaign {
  id: string;
  company_id: string;
  code: string;
  title: string;
  task_type: ZaloTaskType;
  status: ZaloCampaignStatus;
  approval_id: string | null;
  source_task_id: string | null;
  content_task_id: string | null;
  account_ids: string[];
  target_source: string;
  targets: ZaloCampaignTarget[];
  message_content: string;
  variant_content: string;
  attachments: string[];
  start_time: string;
  end_time: string;
  daily_limit: number;
  min_delay_sec: number;
  max_delay_sec: number;
  distribution_mode: string;
  target_count: number;
  sent_count: number;
  success_count: number;
  error_count: number;
  reply_count: number;
  sent_today: number;
  last_run_at: string | null;
  approved_version: number;
  media?: ZaloCampaignMedia[];
  created_by: string;
  created_at: string;
  updated_at: string;
  approval?: Approval | null;
}

export interface ZaloCampaignLog {
  id: string;
  campaign_id: string;
  account_id: string | null;
  sender_name: string | null;
  sender_phone: string | null;
  recipient_phone: string | null;
  recipient_zalo_id: string | null;
  recipient_name: string | null;
  recipient_avatar?: string | null;
  conversation_id?: string | null;
  reply_text?: string | null;
  reply_at?: string | null;
  status: 'success' | 'error' | 'blocked' | 'already_friends' | 'pending';
  error_msg: string;
  sent_at: string;
  has_replied: boolean;
  replied_at: string | null;
  message_content: string;
}

export interface ZaloCampaignDetail extends ZaloCampaign {
  by_account: {
    account_id: string;
    name: string;
    avatar?: string | null;
    status: string;
    processed: number;
    success: number;
    error: number;
    sent_today: number;
    daily_limit: number;
  }[];
  logs: ZaloCampaignLog[];
}

export interface ZaloConversation {
  id: string;
  account_id: string;
  campaign_id: string | null;
  peer_id: string;
  peer_name: string;
  peer_avatar: string | null;
  peer_phone: string | null;
  conversation_type: 'DIRECT' | 'GROUP' | 'SELF';
  lead_label: string;
  contact_basis: string;
  pipeline_stage?: number;
  last_message: string;
  last_message_at: string;
  unread_count: number;
  is_pinned: boolean;
  is_muted: boolean;
  ai_suggested_reply: string;
  ai_reply_status: string;
  ai_reply_approval_id: string | null;
  account_name?: string;
  campaign_title?: string | null;
}

export interface ZaloChatMessage {
  id: string;
  conversation_id: string;
  sender_id: string | null;
  sender_type: string;
  sender_name: string | null;
  sender_avatar?: string | null;
  is_self: boolean;
  message_type: string;
  content: string;
  attachment_url: string | null;
  attachment_name?: string | null;
  created_at: string;
}

export interface ZaloGroupMembersMeta {
  total_member: number;
  from_info: number;
  from_link: number;
  from_chat: number;
  from_history?: number;
  lock_view_member: boolean;
  link_enabled: boolean;
}

export interface ZaloGroupMember {
  uid: string;
  name: string;
  avatar: string | null;
  is_admin: boolean;
  is_friend: boolean;
}

export interface ZaloGroup {
  id: string;
  account_id: string;
  group_id: string;
  group_name: string;
  avatar: string | null;
  total_members: number;
  is_joined: boolean;
  post_permission: ZaloGroupPermission;
  last_posted_at: string | null;
  account_name?: string;
}

export interface ZaloLead {
  id: string;
  uid: string;
  name: string;
  zalo_name?: string | null;
  avatar?: string | null;
  phone: string;
  gender?: number;
  account_id: string;
  account_name: string;
  lead_label: string;
  contact_basis: string;
  source: 'conversation' | 'friend';
}

export interface ZaloAiSource {
  id: string;
  code: string;
  title: string;
  output_text: string;
  output_files: string[];
  extracted_phones: string[];
  updated_at: string;
}

export interface ZaloSummary {
  global_paused: boolean;
  online_accounts: number;
  offline_accounts: number;
  restricted_accounts: number;
  total_accounts: number;
  online_daily_cap: number;
  sent_today: number;
  running_campaigns: number;
  pending_campaigns: number;
  completed_campaigns: number;
  draft_campaigns: number;
  total_campaigns: number;
  sent_total: number;
  success_total: number;
  error_total: number;
  reply_total: number;
  reply_rate: number | null;
  daily_chart: { date: string; label: string; count: number }[];
  restricted_list: { id: string; name: string; reason: string }[];
  recent_campaigns?: ZaloCampaign[];
  accounts?: ZaloAccount[];
}

// ---- Phase 4: Kênh Email đa tài khoản (Gmail + Tracking + AI Auto-Reply 100%) ----
export type EmailAccountStatus = 'active' | 'disconnected' | 'restricted' | 'error';
export type EmailProvider = 'gmail' | 'smtp';
export type EmailCampaignStatus =
  | 'draft'
  | 'pending_approval'
  | 'running'
  | 'paused'
  | 'completed'
  | 'rejected';
export type EmailStepCondition =
  | 'all'
  | 'if_not_replied'
  | 'if_not_opened'
  | 'if_opened_not_replied';

export interface EmailAccount {
  id: string;
  company_id: string;
  email: string;
  display_name: string;
  provider: EmailProvider;
  smtp_host: string;
  smtp_port: number;
  smtp_secure: boolean;
  imap_host: string;
  imap_port: number;
  imap_secure: boolean;
  status: EmailAccountStatus;
  enabled: boolean;
  is_default: boolean;
  health_score: number;
  daily_limit: number;
  sent_today: number;
  last_sent_date: string | null;
  last_synced_at: string | null;
  signature_html: string;
  auto_reply_enabled: boolean;
  last_error: string;
  has_credentials: boolean;
  created_at: string;
  updated_at: string;
}

export interface EmailContact {
  id: string;
  company_id: string;
  email: string;
  full_name: string;
  company_name: string;
  phone: string;
  tags: string[];
  custom_vars: Record<string, string>;
  source: string;
  is_unsubscribed: boolean;
  unsubscribed_at: string | null;
  bounce_status: 'valid' | 'bounced' | 'complained';
  created_at: string;
  updated_at: string;
}

export interface EmailCampaignStep {
  id: string;
  campaign_id: string;
  step_order: number;
  delay_days: number;
  delay_hours: number;
  condition: EmailStepCondition;
  subject: string;
  variant_subject: string;
  body_html: string;
}

export interface EmailCampaignTarget {
  email: string;
  name?: string;
  company?: string;
  phone?: string;
}

export interface EmailCampaign {
  id: string;
  company_id: string;
  code: string;
  title: string;
  status: EmailCampaignStatus;
  approval_id: string | null;
  account_ids: string[];
  targets: EmailCampaignTarget[];
  stop_on_reply: boolean;
  track_opens: boolean;
  track_clicks: boolean;
  auto_reply_enabled: boolean;
  auto_reply_instructions: string;
  start_time: string;
  end_time: string;
  daily_limit: number;
  min_delay_sec: number;
  max_delay_sec: number;
  target_count: number;
  sent_count: number;
  open_count: number;
  click_count: number;
  reply_count: number;
  bounce_count: number;
  sent_today: number;
  last_run_at: string | null;
  created_at: string;
  updated_at: string;
  steps?: EmailCampaignStep[];
}

export interface EmailCampaignLog {
  id: string;
  campaign_id: string | null;
  step_order: number;
  sender_email: string;
  recipient_email: string;
  recipient_name: string;
  subject: string;
  status: 'queued' | 'sent' | 'opened' | 'clicked' | 'replied' | 'bounced' | 'failed';
  error_msg: string;
  sent_at: string;
  opened_at: string | null;
  last_opened_at: string | null;
  open_count: number;
  clicked_at: string | null;
  click_count: number;
  replied_at: string | null;
}

export interface EmailCampaignEnrollment {
  id: string;
  campaign_id: string;
  contact_email: string;
  contact_name: string;
  current_step: number;
  status: 'active' | 'replied' | 'completed' | 'bounced' | 'unsubscribed' | 'skipped';
  has_opened: boolean;
  has_clicked: boolean;
  has_replied: boolean;
  next_send_at: string;
  last_sent_at: string | null;
}

export interface EmailCampaignDetail extends EmailCampaign {
  logs: EmailCampaignLog[];
  enrollments: EmailCampaignEnrollment[];
}

export interface EmailThread {
  id: string;
  account_id: string;
  campaign_id: string | null;
  contact_email: string;
  contact_name: string;
  subject: string;
  last_snippet: string;
  last_message_at: string;
  unread_count: number;
  has_opened: boolean;
  open_count: number;
  has_clicked: boolean;
  has_replied: boolean;
  ai_intent: string;
  ai_auto_replied: boolean;
  ai_reply_status: string;
  account_email?: string;
  account_name?: string;
  campaign_title?: string | null;
}

export interface EmailMessage {
  id: string;
  thread_id: string;
  direction: 'outbound' | 'inbound' | 'ai_auto';
  sender_email: string;
  sender_name: string;
  recipient_email: string;
  subject: string;
  body_html: string;
  body_text: string;
  opened_at: string | null;
  open_count: number;
  clicked_at: string | null;
  created_at: string;
}

export interface EmailSummary {
  global_paused: boolean;
  tracking_base_url: string;
  online_accounts: number;
  total_accounts: number;
  daily_cap: number;
  sent_today: number;
  total_contacts: number;
  running_campaigns: number;
  pending_campaigns: number;
  completed_campaigns: number;
  total_campaigns: number;
  total_sent: number;
  total_opened: number;
  total_clicked: number;
  total_replied: number;
  open_rate: number | null;
  click_rate: number | null;
  reply_rate: number | null;
  daily_chart: { date: string; label: string; sent: number; opened: number; replied: number }[];
  accounts: EmailAccount[];
  recent_campaigns: EmailCampaign[];
}

// ---- Phase 5: Kênh Mạng xã hội (Facebook, TikTok, YouTube) ----
export type SocialPlatform = 'facebook' | 'tiktok' | 'youtube';
export type SocialAccountType = 'page' | 'profile' | 'group' | 'channel';
export type SocialConnectionMode = 'api_token' | 'browser_ready' | 'manual';
export type SocialAccountStatus = 'active' | 'disconnected' | 'restricted' | 'needs_auth';
export type SocialContentType = 'post' | 'reel' | 'short' | 'video' | 'carousel';
export type FacebookConnectionStatus =
  | 'DISCONNECTED'
  | 'CONNECTED'
  | 'TOKEN_INVALID'
  | 'TOKEN_EXPIRED'
  | 'PERMISSION_MISSING'
  | 'RATE_LIMITED'
  | 'CONNECTION_ERROR'
  | 'PAUSED';

export type SocialPostStatus =
  | 'draft'
  | 'pending_approval'
  | 'approved'
  | 'scheduled'
  | 'publishing'
  | 'published'
  | 'failed'
  | 'rejected'
  | 'cancelled'
  | 'unknown_result';

export interface FacebookCapabilityItem {
  enabled: boolean;
  required_scopes: string[];
  missing_scopes: string[];
  status_label: string;
}

export interface FacebookCapabilities {
  publishing: FacebookCapabilityItem;
  post_sync: FacebookCapabilityItem;
  comments_moderation: FacebookCapabilityItem;
  messenger: FacebookCapabilityItem;
  insights: FacebookCapabilityItem;
  webhook: FacebookCapabilityItem;
}

export interface SocialAccount {
  id: string;
  platform: SocialPlatform;
  account_type: SocialAccountType;
  name: string;
  handle: string;
  profile_url: string;
  platform_account_id: string;
  avatar: string | null;
  followers_count: number;
  connection_mode: SocialConnectionMode;
  status: SocialAccountStatus;
  connection_status?: FacebookConnectionStatus;
  meta_app_id?: string;
  graph_api_version?: string;
  timezone?: string;
  auto_publish_enabled?: boolean;
  require_approval?: boolean;
  granted_scopes?: string[];
  token_type?: string;
  token_expires_at?: string | null;
  data_access_expires_at?: string | null;
  last_verified_at?: string | null;
  last_synced_at?: string | null;
  last_error_code?: string;
  last_error_subcode?: string;
  last_error_message?: string;
  last_fbtrace_id?: string;
  verification_flags?: {
    is_valid?: boolean | null;
    debug_token_checked?: boolean;
    token_never_expires?: boolean;
    scopes_verified?: boolean;
    profile_id?: string;
    granular_scopes?: Array<{ scope: string; target_ids?: string[] }>;
    debug_token_error?: string;
    debug_token_error_code?: string;
  };
  expiry_warnings?: string[];
  capabilities?: FacebookCapabilities;
  enabled: boolean;
  daily_post_limit: number;
  posted_today: number;
  last_posted_date?: string | null;
  notes: string;
  has_credentials: boolean;
  has_app_secret?: boolean;
  created_at: string;
}

export interface SocialTarget {
  id: string;
  account_id: string | null;
  platform: SocialPlatform;
  target_type: 'group' | 'playlist' | 'hashtag_set';
  name: string;
  external_id: string;
  target_url: string;
  members_count: number;
  post_permission: 'allowed' | 'confirm' | 'readonly';
  notes: string;
  last_posted_at: string | null;
  created_at: string;
}

export interface SocialPost {
  id: string;
  code: string;
  platform: SocialPlatform;
  account_id: string | null;
  target_ids: string[];
  content_type: SocialContentType;
  title: string;
  caption: string;
  hashtags: string[];
  media_urls: string[];
  privacy: 'public' | 'unlisted' | 'private';
  scheduled_at: string | null;
  published_at: string | null;
  published_url: string;
  permalink_url?: string;
  visibility_verified?: boolean;
  status: SocialPostStatus;
  content_version?: number;
  approval_id: string | null;
  approved_by?: string | null;
  approved_at?: string | null;
  source_task_id: string | null;
  attempt_count?: number;
  last_error_code?: string;
  last_fbtrace_id?: string;
  is_synced_from_facebook?: boolean;
  views_count: number;
  likes_count: number;
  comments_count: number;
  shares_count: number;
  error_msg: string;
  external_id?: string;
  created_at: string;
  account_name?: string;
}

export interface SocialPublishAttempt {
  id: string;
  post_id: string;
  account_id: string | null;
  attempt_no: number;
  status: 'started' | 'published' | 'failed' | 'rate_limited' | 'unknown_result';
  request_summary: Record<string, unknown>;
  response_post_id: string;
  permalink_url: string;
  error_code: string;
  error_subcode: string;
  error_message: string;
  fbtrace_id: string;
  duration_ms: number;
  created_at: string;
}

export interface SocialAuditLog {
  id: string;
  actor_name: string;
  actor_role: string;
  action: string;
  resource_type: string;
  resource_id: string;
  summary: string;
  metadata: Record<string, unknown>;
  created_at: string;
}

export interface SocialBrandProfile {
  id: string;
  brand_name: string;
  slogan: string;
  primary_colors: string[];
  industry: string;
  customer_website: string;
  driver_website: string;
  fanpage_url: string;
  primary_language: string;
  tone_of_voice: string;
  content_pillars: string[];
  hard_rules: string;
  updated_at: string;
}

export interface FacebookTestConnectionResult {
  ok: boolean;
  connection_status: FacebookConnectionStatus;
  page_id: string;
  page_name: string;
  page_url: string;
  avatar: string | null;
  followers_count: number | null;
  graph_api_version: string;
  meta_app_id: string;
  token_type: string;
  is_valid: boolean | null;
  token_never_expires: boolean;
  scopes_verified: boolean;
  granted_scopes: string[];
  token_expires_at: string | null;
  data_access_expires_at: string | null;
  debug_token_checked: boolean;
  warnings: string[];
  error_code?: string;
  error_message?: string;
  fbtrace_id?: string;
}

export interface SocialSummary {
  total_accounts: number;
  active_accounts: number;
  total_targets: number;
  total_posts: number;
  scheduled_posts: number;
  pending_posts: number;
  published_posts: number;
  total_views: number;
  total_engagement: number;
  by_platform: {
    platform: SocialPlatform;
    accounts_count: number;
    active_accounts: number;
    targets_count: number;
    followers_total: number;
    total_posts: number;
    scheduled_posts: number;
    published_posts: number;
    views_total: number;
    likes_total: number;
  }[];
  accounts: SocialAccount[];
  upcoming_posts: SocialPost[];
}

export interface SocialAiAsset {
  id: string;
  code: string;
  title: string;
  output_text: string;
  output_files: string[];
  updated_at: string;
}

// ---- Phase 6: Quản lý Khách hàng & Hành trình Khách hàng (CRM 360°) ----
export type CrmCustomerType = 'driver' | 'passenger' | 'partner' | 'enterprise' | 'lead';
export type CrmSourceChannel = 'zalo' | 'email' | 'facebook' | 'tiktok' | 'youtube' | 'manual';
export type CrmCustomerStatus = 'active' | 'won' | 'lost';
export type CrmActivityType = 'stage_change' | 'call' | 'zalo' | 'email' | 'social' | 'note' | 'task';

export interface CrmPipelineStage {
  id: string;
  stage_number: number;
  name: string;
  short_name: string | null;
  color: string;
  sort_order: number;
}

export interface CrmCustomer {
  avatar_url?: string | null;
  id: string;
  code: string;
  full_name: string;
  phone: string;
  email: string;
  company_name: string;
  customer_type: CrmCustomerType;
  source_channel: CrmSourceChannel;
  stage_number: number;
  assigned_agent_id: string | null;
  zalo_uid: string;
  social_url: string;
  estimated_value: number;
  tags: string[];
  category?: string;
  address?: string;
  industry?: string;
  notes: string;
  status: CrmCustomerStatus;
  last_contacted_at: string | null;
  next_follow_up_at: string | null;
  created_at: string;
  updated_at: string;
  assigned_agent_name?: string;
}

export interface CrmActivity {
  id: string;
  customer_id: string;
  activity_type: CrmActivityType;
  channel: string;
  title: string;
  content: string;
  actor: string;
  from_stage: number | null;
  to_stage: number | null;
  created_at: string;
}

export interface CrmCustomerDetail extends CrmCustomer {
  activities: CrmActivity[];
  stages: CrmPipelineStage[];
}

export interface CrmSummary {
  total: number;
  active: number;
  won: number;
  lost: number;
  conversion_rate: number | null;
  total_value: number;
  won_value: number;
  by_stage: (CrmPipelineStage & { count: number; pct: number; value_sum: number })[];
  by_channel: { channel: CrmSourceChannel; count: number }[];
  by_category?: {
    category: string;
    count: number;
    hot_count: number;
    warm_count: number;
    cool_count: number;
    won_count: number;
  }[];
  stages: CrmPipelineStage[];
}

// SG-018/019 · AI Gateway
export interface AiGatewayConnections {
  gemini_configured: boolean;
  gemini_key_source: 'settings' | 'env' | 'none';
  gemini_key_hint: string;
  gemini_enabled: boolean;
  gemini_mode: 'auto' | 'browser' | 'api';
  gemini_url: string;
  gemini_text_model: string;
  gemini_image_model: string;
  gemini_video_model: string;
  openai_configured?: boolean;
  openai_key_source?: 'settings' | 'env' | 'none';
  openai_key_hint?: string;
  openai_enabled?: boolean;
  openai_model?: string;
  openai_base_url?: string;
  happywan_configured?: boolean;
  happywan_key_source?: 'settings' | 'env' | 'none';
  happywan_key_hint?: string;
  happywan_enabled?: boolean;
  happywan_model?: string;
  happywan_base_url?: string;
  flow_enabled: boolean;
  flow_url: string;
  flow_mode: 'auto' | 'browser' | 'veo_fallback';
  flow_online: boolean;
  flow_worker_name: string;
  flow_last_seen_at: string | null;
  flow_need_login: boolean;
  flow_last_error: string;
}

export interface AiGatewayUsage {
  ai: 'claude' | 'codex' | 'gemini' | 'flow' | 'happywan' | 'antigravity';
  label: string;
  runs_today: number;
  runs_7d: number;
  succeeded_7d: number;
  failed_7d: number;
  avg_duration_sec_7d: number | null;
  last_run_at: string | null;
  limit_per_day: number | null;
  blocked: boolean;
  connected: boolean;
  machines: { name: string; online: boolean }[];
}

export interface AiGatewayData {
  usage: AiGatewayUsage[];
  machines: { id: string; name: string; tools: string[]; online: boolean; last_seen_at: string }[];
  limits: Record<string, number>;
  concurrency_limits?: Record<string, number>;
  connections?: AiGatewayConnections;
  generated_at: string;
}

export interface SocialBrowserJob {
  id: string;
  post_id: string;
  account_id: string | null;
  target_id: string | null;
  target_name: string;
  target_url: string;
  status: 'queued' | 'running' | 'done' | 'failed' | 'pending_review';
  result_url: string;
  screenshot_url: string;
  error_msg: string;
  attempts: number;
  started_at: string | null;
  finished_at: string | null;
  created_at: string;
  post_code: string;
  post_title: string;
  account_name: string;
}

export interface SocialBrowserStatus {
  online: boolean;
  worker_name: string;
  last_seen: string | null;
  next_allowed_at: string | null;
  working_hours: string;
  in_working_hours: boolean;
  last_need_login: string;
  jobs: SocialBrowserJob[];
}

export type BusinessEnrichStatus = 'pending' | 'enriched' | 'no_data' | 'error';

export interface BusinessRecord {
  id: string;
  company_id: string;
  source_crawl_id: number | null;
  place_id: string;
  business_name: string;
  industry: string;
  category: string;
  address: string;
  province: string;
  district: string;
  ward: string;
  phone: string;
  email: string;
  website: string;
  facebook_url: string;
  zalo_url: string;
  instagram_url: string;
  tiktok_url: string;
  youtube_url: string;
  google_maps_url: string;
  rating: number;
  total_reviews: number;
  source: string;
  enrich_status: BusinessEnrichStatus;
  enriched_at: string | null;
  enrich_note: string;
  is_imported_to_crm: boolean;
  imported_crm_id: string | null;
  created_at: string;
  updated_at: string;
}

export type AgentScoreTier = 'green' | 'yellow' | 'red' | 'unrated';

export interface AgentScoreDayPoint {
  date: string;
  label: string;
  score: number | null;
  completed: number;
}

export interface AgentScoreSummary {
  agent_id: string;
  agent_name: string;
  agent_role: string;
  department_id: string | null;
  department_name: string;
  department_code: string;
  status: string;
  window_days: number;
  completed_count: number;
  first_pass_count: number;
  first_pass_rate: number | null;
  avg_duration_sec: number | null;
  dept_avg_duration_sec: number | null;
  speed_score: number | null;
  avg_rework: number;
  rework_score: number | null;
  total_score: number | null;
  tier: AgentScoreTier;
  updated_at: string;
}

export interface AgentScoreDetail extends AgentScoreSummary {
  daily_series: AgentScoreDayPoint[];
}

export type RecurringFrequency = 'daily' | 'weekly' | 'monthly';

export interface RecurringTask {
  id: string;
  company_id: string;
  title: string;
  description: string;
  department_id: string | null;
  agent_id: string | null;
  assignee_label: string;
  frequency: RecurringFrequency;
  days_of_week: number[];
  day_of_month: number | null;
  run_time: string;
  start_date: string;
  end_date: string | null;
  enabled: boolean;
  last_run_at: string | null;
  last_run_period: string;
  next_run_at: string | null;
  runs_count?: number;
  created_by: string;
  created_at: string;
  updated_at: string;
}

export interface RecurringTaskRun {
  id: string;
  recurring_task_id: string;
  period_key: string;
  project_id: string | null;
  task_id: string | null;
  project_code?: string | null;
  task_code?: string | null;
  task_status?: string | null;
  status: string;
  note: string;
  ran_at: string;
}

export type TemplateCategory = 'video' | 'bai_fanpage' | 'zalo_campaign' | 'email' | 'khac';

export interface TaskTemplateStep {
  title: string;
  department?: string;
  assignee_name?: string;
  executor?: string;
  tools?: string[];
  autonomy?: 'green' | 'yellow' | 'red';
  prompt_template: string;
  expected_output?: string;
  acceptance_criteria?: string;
  depends_on_index?: number[];
}

export interface TaskTemplate {
  id: string;
  company_id: string;
  code: string;
  name: string;
  description: string;
  category: TemplateCategory;
  steps: TaskTemplateStep[];
  estimated_minutes: number;
  required_vars: string[];
  enabled: boolean;
  usage_count: number;
  last_used_at: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
}


export type AssetKind = 'video' | 'anh' | 'bai_viet' | 'kich_ban' | 'prompt';

export interface AssetItem {
  id: string;
  company_id: string;
  kind: AssetKind;
  title: string;
  description: string;
  file_path: string;
  content_text: string;
  duration_sec: number | null;
  size_bytes: number | null;
  channel: string;
  tags: string[];
  source_task_id: string | null;
  source_project_id: string | null;
  source_task_code?: string | null;
  source_project_code?: string | null;
  source_project_name?: string | null;
  created_by_agent: string;
  tool_used: string;
  approved: boolean;
  is_prompt_template: boolean;
  reuse_count: number;
  content_hash: string;
  created_at: string;
  updated_at: string;
}

export type EmergencyItemKind =
  | 'zalo_campaign'
  | 'email_campaign'
  | 'social_post'
  | 'browser_job'
  | 'recurring_task';

export interface EmergencyPausedItem {
  id: string;
  kind: EmergencyItemKind;
  title: string;
  detail: string;
  prev_status: string;
  paused_at: string;
}

export interface EmergencyStatus {
  active: boolean;
  stopped_by: string;
  stopped_at: string | null;
  reason: string;
  paused_items: EmergencyPausedItem[];
  recent_logs: {
    id: string;
    action: 'stop' | 'resume';
    actor: string;
    reason: string;
    affected_items: EmergencyPausedItem[];
    created_at: string;
  }[];
}

export interface SubsystemHealth {
  key: 'worker_vps' | 'worker_antigravity_pc' | 'chatgpt' | 'gemini' | 'flow' | 'zalo' | 'email';
  label: string;
  status: 'online' | 'offline' | 'degraded';
  last_active_at: string | null;
  detail: string;
  fallback_target: string | null;
  fallback_confirmed: boolean;
}

export interface FullHealthReport {
  overall: 'ok' | 'degraded' | 'down';
  checked_at: string;
  emergency_stop: boolean;
  subsystems: SubsystemHealth[];
}

export interface TestCheckItem {
  group: 'api' | 'ai_health' | 'ceo_flow' | 'safety' | 'ui';
  name: string;
  ok: boolean;
  duration_ms: number;
  detail: string;
  screenshot_url?: string | null;
}

export interface TestRunRecord {
  id: string;
  trigger_type: 'manual' | 'scheduled' | 'ci';
  status: 'running' | 'passed' | 'failed';
  total_checks: number;
  passed_checks: number;
  failed_checks: number;
  duration_ms: number;
  summary: string;
  details: TestCheckItem[];
  error_screenshots: string[];
  started_at: string;
  finished_at: string | null;
}

export type CeoMemoryCategory =
  | 'hard_rule'
  | 'director_preference'
  | 'entity_fact'
  | 'decision_log'
  | 'lesson_learned';

export interface CeoMemory {
  id: string;
  company_id: string;
  project_id: string | null;
  category: CeoMemoryCategory;
  title: string;
  content: string;
  tags: string[];
  importance: number;
  pinned: boolean;
  status: 'active' | 'superseded' | 'archived';
  superseded_by: string | null;
  source_message_id: string | null;
  hit_count: number;
  last_used_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface CeoMemorySummary {
  id: string;
  thread_key: string;
  project_id: string | null;
  summary: string;
  open_commitments: string;
  key_decisions: string;
  message_count: number;
  last_message_at: string | null;
  updated_at: string;
}

// ---- Step 08/48: Idempotency, Execution Control & Incident Reconciliation ----
export type ExecutionChannel = 'email' | 'zalo' | 'facebook' | 'youtube' | 'tiktok' | 'browser';

export type ExecutionLifecycleState =
  | 'not_executed'
  | 'executing'
  | 'succeeded'
  | 'failed_no_side_effect'
  | 'unknown_result'
  | 'pending_reconciliation';

export type ExecutionIncidentStatus =
  | 'open'
  | 'reconciled_sent'
  | 'reconciled_not_sent'
  | 'retry_approved'
  | 'resolved'
  | 'cancelled';

export type ReconciliationEvidenceType =
  | 'provider_delivery_log'
  | 'provider_message_id'
  | 'provider_dashboard_check'
  | 'provider_api_404'
  | 'provider_status_query'
  | 'smtp_dsn_bounce'
  | 'browser_page_audit';

export interface ReconciliationEvidencePayload {
  evidence_type: ReconciliationEvidenceType;
  provider_check_ref: string;
  checked_at: string;
  summary?: string;
  provider_status?: string;
}

export interface ExecutionIdempotencyRecord {
  id: string;
  company_id: string;
  idempotency_key: string;
  action: string;
  channel: ExecutionChannel;
  sender_account_id: string;
  target_id: string;
  approval_id: string | null;
  approval_digest: string;
  business_run_key: string;
  task_id: string | null;
  entity_type: string;
  entity_id: string;
  status: ExecutionLifecycleState;
  execution_generation?: number;
  is_cancelled?: boolean;
  attempt_no: number;
  worker_id: string;
  lease_expires_at: string | null;
  external_id: string;
  result_url: string;
  result_payload: Record<string, unknown>;
  error_code: string;
  error_message: string;
  quota_charged: boolean;
  reconciled_status: string;
  reconciled_by_id: string;
  reconciled_by_name: string;
  reconciled_at: string | null;
  reconciled_note: string;
  retry_authorized_by_id: string;
  retry_authorized_by_name: string;
  retry_authorized_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface ExecutionIncidentRecord {
  id: string;
  company_id: string;
  idempotency_id: string | null;
  idempotency_key: string;
  channel: ExecutionChannel;
  action: string;
  task_id: string | null;
  approval_id: string | null;
  entity_type: string;
  entity_id: string;
  sender_account_id: string;
  target_id: string;
  attempt_no: number;
  execution_state: ExecutionLifecycleState;
  incident_status: ExecutionIncidentStatus;
  severity: 'low' | 'medium' | 'high' | 'critical';
  reason_code: string;
  summary: string;
  evidence_json: Record<string, unknown>;
  reconciled_by_id: string;
  reconciled_by_name: string;
  reconciled_at: string | null;
  reconciled_note: string;
  retry_authorized_by_id: string;
  retry_authorized_by_name: string;
  retry_authorized_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface ExecutionIncidentAuditRecord {
  id: string;
  company_id: string;
  incident_id: string;
  actor_id: string;
  actor_name: string;
  actor_role: string;
  action: string;
  previous_status: string;
  next_status: string;
  note: string;
  metadata: Record<string, unknown>;
  created_at: string;
}

export interface ExecutionIncidentSummary {
  total: number;
  open: number;
  reconciled_not_sent: number;
  retry_approved: number;
  reconciled_sent: number;
  cancelled: number;
}

export interface ExecutionIncidentDetail {
  incident: ExecutionIncidentRecord;
  idempotency_record: ExecutionIdempotencyRecord | null;
  audit_logs: ExecutionIncidentAuditRecord[];
}
