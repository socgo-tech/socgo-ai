import type {
  AiGatewayData,
  Agent,
  AgentScoreDetail,
  AgentScoreSummary,
  Approval,
  ApprovalLevel,
  ApprovalStatus,
  AssetItem,
  AuthUser,
  BusinessRecord,
  CeoMemory,
  CeoMemoryCategory,
  CeoMemorySummary,
  CeoMessage,
  CeoMonitorLog,
  Company,
  CompanySettings,
  Department,
  KnowledgeItem,
  PlanPayload,
  ProcessUpgrade,
  ProcessUpgradeStatus,
  Project,
  ProjectDetail,
  RecurringTask,
  RecurringTaskRun,
  ReportSummary,
  SkillItem,
  Task,
  TaskStatus,
  TaskTemplate,
  WorkerMetrics,
  WorkerRecord,
  ZaloAccount,
  ZaloAiSource,
  ZaloCampaign,
  ZaloCampaignDetail,
  ZaloCampaignMedia,
  ZaloGroupMember,
  ZaloGroupMembersMeta,
  ZaloChatMessage,
  ZaloConversation,
  ZaloGroup,
  ZaloGroupPermission,
  ZaloLead,
  ZaloRadarLead,
  ZaloRadarSession,
  ZaloSummary,
  EmailAccount,
  EmailCampaign,
  EmailCampaignDetail,
  EmailContact,
  EmailMessage,
  EmailSummary,
  EmailThread,
  EmergencyPausedItem,
  EmergencyStatus,
  ExecutionIncidentAuditRecord,
  ExecutionIncidentDetail,
  ExecutionIncidentRecord,
  ExecutionIncidentSummary,
  ReconciliationEvidencePayload,
  SocialAccount,
  SocialAiAsset,
  SocialPlatform,
  SocialPost,
  SocialBrowserStatus,
  SocialSummary,
  SocialTarget,
  CrmActivity,
  CrmCustomer,
  CrmCustomerDetail,
  CrmPipelineStage,
  CrmSummary,
  FullHealthReport,
  TestRunRecord,
} from '@/types';

export const API_BASE = (import.meta.env.VITE_API_URL || '/api').replace(/\/$/, '');

const TOKEN_KEY = 'socgo.access_token';
const USER_KEY = 'socgo.user';

export function getStoredToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setStoredAuth(token: string, user: AuthUser) {
  localStorage.setItem(TOKEN_KEY, token);
  localStorage.setItem(USER_KEY, JSON.stringify(user));
}

export function getStoredUser(): AuthUser | null {
  try {
    const raw = localStorage.getItem(USER_KEY);
    return raw ? (JSON.parse(raw) as AuthUser) : null;
  } catch {
    return null;
  }
}

export function clearStoredAuth() {
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(USER_KEY);
}

export function withMediaToken(url?: string | null): string {
  if (!url) return '';
  const clean = url.trim();
  const isLocalMedia =
    clean.startsWith('/api/zalo-media/') ||
    clean.startsWith('/api/social-media/') ||
    clean.startsWith('/api/ceo/tts') ||
    clean.startsWith('/uploads/');
  if (!isLocalMedia) return clean;
  const token = getStoredToken();
  if (!token) return clean;
  if (/[?&]token=/.test(clean)) return clean;
  return `${clean}${clean.includes('?') ? '&' : '?'}token=${encodeURIComponent(token)}`;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
// Khi máy chủ đang khởi động lại (mỗi lần cập nhật), Nginx trả 502/503/504 vài giây.
// Tự thử lại trong ~40 giây thay vì báo lỗi ngay cho anh.
const RETRY_DELAYS_MS = [1000, 2000, 3000, 4000, 5000, 7000, 8000, 10000];
const GATEWAY_STATUSES = new Set([502, 503, 504]);

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const token = getStoredToken();
  const headers: Record<string, string> = {
    ...(init?.headers as Record<string, string>),
  };

  if (!(init?.body instanceof FormData) && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const method = (init?.method || 'GET').toUpperCase();
  const isRead = method === 'GET' || method === 'HEAD';

  for (let attempt = 0; ; attempt++) {
    let res: Response;
    try {
      res = await fetch(`${API_BASE}${path}`, { ...init, headers });
    } catch (err) {
      // Mất mạng / máy chủ chưa lên: chỉ tự thử lại với yêu cầu đọc (không sợ tạo trùng)
      if (isRead && attempt < RETRY_DELAYS_MS.length) {
        await sleep(RETRY_DELAYS_MS[attempt]);
        continue;
      }
      throw err instanceof Error && err.message && !/fetch/i.test(err.message)
        ? err
        : new Error('Không kết nối được máy chủ. Anh kiểm tra mạng rồi thử lại nhé.');
    }

    const payload = await res.json().catch(() => null);
    // 502/503/504 do Nginx trả (trang HTML, không phải JSON của backend) = backend đang khởi động lại
    const fromProxy = GATEWAY_STATUSES.has(res.status) && !payload?.error?.message;
    if (fromProxy && attempt < RETRY_DELAYS_MS.length) {
      await sleep(RETRY_DELAYS_MS[attempt]);
      continue;
    }
    if (!res.ok) {
      const msg = fromProxy
        ? 'Máy chủ đang cập nhật, chưa trả lời kịp. Anh đợi 1 phút rồi thử lại nhé.'
        : payload?.error?.message || `Yêu cầu thất bại (HTTP ${res.status})`;
      const err = new Error(msg) as Error & { status?: number };
      err.status = res.status;
      throw err;
    }
    return (payload ?? {}) as T;
  }
}

function newClientRequestId(): string {
  try {
    return crypto.randomUUID();
  } catch {
    return `${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
  }
}

export const api = {
  // Auth
  async getAuthMode() {
    return request<{ mode: 'postgres'; demoHint: { email: string; password: string } | null }>('/auth/mode');
  },
  async login(email: string, password: string) {
    return request<{ access_token: string; user: AuthUser }>('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    });
  },
  async me() {
    return request<{ user: AuthUser }>('/auth/me');
  },

  // CEO Chat
  async listCeoMessages(projectId?: string) {
    const qs = projectId ? `?projectId=${encodeURIComponent(projectId)}` : '';
    const res = await request<{ data: CeoMessage[] }>(`/ceo/messages${qs}`);
    return res.data;
  },
  async listCeoMessagesPaged(opts: {
    projectId?: string;
    limit?: number;
    before?: string;
    q?: string;
    filter?: 'all' | 'chat' | 'reports';
  } = {}) {
    const params = new URLSearchParams();
    if (opts.projectId) params.set('projectId', opts.projectId);
    params.set('limit', String(opts.limit ?? 25));
    if (opts.before) params.set('before', opts.before);
    if (opts.q?.trim()) params.set('q', opts.q.trim());
    if (opts.filter && opts.filter !== 'all') params.set('filter', opts.filter);
    return request<{
      data: CeoMessage[];
      meta: { has_more: boolean; next_before: string | null; total: number };
    }>(`/ceo/messages?${params.toString()}`);
  },
  async listCeoMemories(opts: { category?: string; status?: string; q?: string } = {}) {
    const params = new URLSearchParams();
    if (opts.category) params.set('category', opts.category);
    if (opts.status) params.set('status', opts.status);
    if (opts.q?.trim()) params.set('q', opts.q.trim());
    const qs = params.toString();
    return request<{ data: CeoMemory[]; summaries: CeoMemorySummary[] }>(
      `/ceo/memories${qs ? `?${qs}` : ''}`
    );
  },
  async createCeoMemory(payload: {
    category: CeoMemoryCategory;
    title: string;
    content: string;
    importance?: number;
    pinned?: boolean;
  }) {
    const res = await request<{ data: CeoMemory; superseded_count: number }>('/ceo/memories', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    return res.data;
  },
  async updateCeoMemory(
    id: string,
    patch: Partial<Pick<CeoMemory, 'category' | 'title' | 'content' | 'importance' | 'pinned' | 'status'>>
  ) {
    const res = await request<{ data: CeoMemory }>(`/ceo/memories/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
    return res.data;
  },
  async deleteCeoMemory(id: string) {
    return request<{ ok: boolean }>(`/ceo/memories/${id}`, { method: 'DELETE' });
  },
  async backfillCeoMemories() {
    const res = await request<{
      data: {
        scanned_messages: number;
        created_memories: number;
        superseded_memories: number;
        updated_summaries: number;
      };
    }>('/ceo/memories/backfill', { method: 'POST' });
    return res.data;
  },
  async sendCeoMessage(data: { content: string; projectId?: string | null; attachments?: string[] }) {
    // clientRequestId: nếu phải gửi lại do máy chủ khởi động lại, backend không tạo tin trùng
    const res = await request<{ data: CeoMessage }>('/ceo/messages', {
      method: 'POST',
      body: JSON.stringify({ ...data, clientRequestId: newClientRequestId() }),
    });
    return res.data;
  },
  async transcribeAudio(audio: string, mimeType: string) {
    const res = await request<{ data: { text: string } }>('/ceo/transcribe', {
      method: 'POST',
      body: JSON.stringify({ audio, mimeType }),
    });
    return res.data.text;
  },
  async asrStatus() {
    const res = await request<{ data: { available: boolean } }>('/ceo/asr-status');
    return res.data.available;
  },
  async ceoInbox() {
    const res = await request<{ data: CeoMessage[] }>('/ceo/inbox');
    return res.data;
  },
  async ceoReply(text: string, opts?: { projectId?: string | null; plan?: PlanPayload | string | null }) {
    const res = await request<{ data: CeoMessage; approval: Approval | null }>('/ceo/reply', {
      method: 'POST',
      body: JSON.stringify({ text, projectId: opts?.projectId ?? null, plan: opts?.plan ?? null }),
    });
    return res.data;
  },
  async listCeoMonitorLogs(limit = 25) {
    return request<{
      data: CeoMonitorLog[];
      meta: {
        monitor_interval_minutes: number;
        last_monitor_run_at: string | null;
        last_monitor_status: string;
      };
    }>(`/ceo/monitor-logs?limit=${limit}`);
  },
  async runCeoMonitorCheck() {
    return request<{
      data: CeoMonitorLog;
      check: { status: string; shouldInvokeLlm: boolean; incidents: unknown[]; summary: string };
    }>('/ceo/monitor/run', { method: 'POST', body: JSON.stringify({}) });
  },

  // Projects
  async listProjects() {
    const res = await request<{ data: Project[] }>('/projects');
    return res.data;
  },
  async getProject(id: string) {
    const res = await request<{ data: ProjectDetail }>(`/projects/${encodeURIComponent(id)}`);
    return res.data;
  },
  async createProject(data: Partial<Project> & { name: string }) {
    const res = await request<{ data: Project }>('/projects', {
      method: 'POST',
      body: JSON.stringify(data),
    });
    return res.data;
  },
  async updateProject(id: string, data: Partial<Project>) {
    const res = await request<{ data: Project }>(`/projects/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    });
    return res.data;
  },
  async deleteProject(id: string) {
    return request<{ ok: boolean }>(`/projects/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },

  // Agents & Departments
  async listAgents() {
    return request<{ data: Agent[]; departments: Department[] }>('/agents');
  },
  async createDepartment(data: { name: string; code?: string; description?: string; color?: string }) {
    const res = await request<{ data: Department }>('/agents/departments', {
      method: 'POST',
      body: JSON.stringify(data),
    });
    return res.data;
  },
  async updateDepartment(
    id: string,
    data: string | { name?: string; description?: string; color?: string; status?: 'active' | 'inactive' }
  ) {
    const payload = typeof data === 'string' ? { name: data } : data;
    const res = await request<{ data: Department }>(`/agents/departments/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
    return res.data;
  },
  async getAgent(id: string) {
    const res = await request<{ data: Agent }>(`/agents/${encodeURIComponent(id)}`);
    return res.data;
  },
  async getAgentScores(refresh = false) {
    const res = await request<{ data: AgentScoreSummary[] }>(`/agents/scores${refresh ? '?refresh=1' : ''}`);
    return res.data;
  },
  async getAgentScore(id: string, refresh = false) {
    const res = await request<{ data: AgentScoreDetail }>(
      `/agents/${encodeURIComponent(id)}/score${refresh ? '?refresh=1' : ''}`
    );
    return res.data;
  },
  async createAgent(data: Record<string, unknown>) {
    const res = await request<{ data: Agent }>('/agents', {
      method: 'POST',
      body: JSON.stringify(data),
    });
    return res.data;
  },
  async updateAgent(id: string, data: Record<string, unknown>) {
    const res = await request<{ data: Agent }>(`/agents/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    });
    return res.data;
  },

  // Tasks
  async listTasks(filter?: Record<string, string | undefined>) {
    const params = new URLSearchParams();
    if (filter) {
      for (const [k, v] of Object.entries(filter)) {
        if (v) params.set(k, v);
      }
    }
    const qs = params.toString() ? `?${params.toString()}` : '';
    const res = await request<{ data: Task[] }>(`/tasks${qs}`);
    return res.data;
  },
  async getTask(id: string) {
    const res = await request<{ data: Task }>(`/tasks/${encodeURIComponent(id)}`);
    return res.data;
  },
  async createTask(data: Record<string, unknown>) {
    const res = await request<{ data: Task }>('/tasks', {
      method: 'POST',
      body: JSON.stringify(data),
    });
    return res.data;
  },
  async updateTask(id: string, data: Record<string, unknown>) {
    const res = await request<{ data: Task }>(`/tasks/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    });
    return res.data;
  },
  async setTaskStatus(id: string, status: TaskStatus, note?: string, actor?: string) {
    const res = await request<{ data: Task }>(`/tasks/${encodeURIComponent(id)}/status`, {
      method: 'POST',
      body: JSON.stringify({ status, note: note || '', actor: actor || 'ceo' }),
    });
    return res.data;
  },
  async submitTaskOutput(id: string, data: { text: string; files?: string[]; actor?: string }) {
    const res = await request<{ data: Task }>(`/tasks/${encodeURIComponent(id)}/submit`, {
      method: 'POST',
      body: JSON.stringify(data),
    });
    return res.data;
  },
  async reviewTask(id: string, data: { pass: boolean; note?: string; actor?: string }) {
    const res = await request<{ data: Task }>(`/tasks/${encodeURIComponent(id)}/review`, {
      method: 'POST',
      body: JSON.stringify(data),
    });
    return res.data;
  },

  // Approvals
  async listApprovals(status?: ApprovalStatus) {
    const qs = status ? `?status=${encodeURIComponent(status)}` : '';
    const res = await request<{ data: Approval[] }>(`/approvals${qs}`);
    return res.data;
  },
  async createApproval(data: {
    title: string;
    content: string;
    level?: ApprovalLevel;
    projectId?: string | null;
    taskId?: string | null;
  }) {
    const res = await request<{ data: Approval }>('/approvals', {
      method: 'POST',
      body: JSON.stringify(data),
    });
    return res.data;
  },
  async decideApproval(id: string, status: Exclude<ApprovalStatus, 'pending'>, note: string) {
    const res = await request<{ data: Approval }>(`/approvals/${encodeURIComponent(id)}/decide`, {
      method: 'POST',
      body: JSON.stringify({ status, director_note: note }),
    });
    return res.data;
  },

  // Knowledge & Skills
  async listKnowledge(filter?: { layer?: string; q?: string; projectId?: string }) {
    const params = new URLSearchParams();
    if (filter?.layer) params.set('layer', filter.layer);
    if (filter?.q) params.set('q', filter.q);
    if (filter?.projectId) params.set('projectId', filter.projectId);
    const qs = params.toString() ? `?${params.toString()}` : '';
    const res = await request<{ data: KnowledgeItem[] }>(`/knowledge${qs}`);
    return res.data;
  },
  async createKnowledge(data: Record<string, unknown>) {
    const res = await request<{ data: KnowledgeItem }>('/knowledge', {
      method: 'POST',
      body: JSON.stringify(data),
    });
    return res.data;
  },
  async updateKnowledge(id: string, data: Record<string, unknown>) {
    const res = await request<{ data: KnowledgeItem }>(`/knowledge/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    });
    return res.data;
  },
  async listSkills() {
    const res = await request<{ data: SkillItem[] }>('/skills');
    return res.data;
  },
  async createSkill(data: Record<string, unknown>) {
    const res = await request<{ data: SkillItem }>('/skills', {
      method: 'POST',
      body: JSON.stringify(data),
    });
    return res.data;
  },
  async updateSkill(id: string, data: Record<string, unknown>) {
    const res = await request<{ data: SkillItem }>(`/skills/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    });
    return res.data;
  },
  async listProcessUpgrades(status?: ProcessUpgradeStatus) {
    const qs = status ? `?status=${encodeURIComponent(status)}` : '';
    const res = await request<{ data: ProcessUpgrade[] }>(`/upgrades${qs}`);
    return res.data;
  },
  async decideProcessUpgrade(
    id: string,
    status: 'approved' | 'rejected',
    director_note = ''
  ) {
    const res = await request<{ data: ProcessUpgrade }>(
      `/upgrades/${encodeURIComponent(id)}/decide`,
      {
        method: 'POST',
        body: JSON.stringify({ status, director_note }),
      }
    );
    return res.data;
  },

  // Reports
  async summary() {
    const res = await request<{ data: ReportSummary }>('/reports/summary');
    return res.data;
  },

  // Settings
  async getSettings() {
    const res = await request<{
      data: { company: Company; departments: Department[]; settings: CompanySettings; mode: 'postgres' };
    }>('/settings');
    return res.data;
  },
  async getAiGateway() {
    const res = await request<{ data: AiGatewayData }>('/settings/gateway');
    return res.data;
  },
  async testGeminiGateway(apiKey?: string) {
    const res = await request<{
      data: {
        ok: boolean;
        model_count: number;
        capabilities: { text: boolean; image: boolean; video: boolean };
        sample_models: string[];
      };
    }>('/settings/gateway/test-gemini', {
      method: 'POST',
      body: JSON.stringify(apiKey ? { api_key: apiKey } : {}),
    });
    return res.data;
  },
  async testOpenAiGateway(apiKey?: string, baseUrl?: string) {
    const res = await request<{
      data: {
        ok: boolean;
        model_count: number;
        sample_models: string[];
      };
    }>('/settings/gateway/test-openai', {
      method: 'POST',
      body: JSON.stringify({
        ...(apiKey ? { api_key: apiKey } : {}),
        ...(baseUrl ? { base_url: baseUrl } : {}),
      }),
    });
    return res.data;
  },
  async testHappyWanGateway(apiKey?: string, baseUrl?: string) {
    const res = await request<{
      data: {
        ok: boolean;
        model_count: number;
        sample_models: string[];
      };
    }>('/settings/gateway/test-happywan', {
      method: 'POST',
      body: JSON.stringify({
        ...(apiKey ? { api_key: apiKey } : {}),
        ...(baseUrl ? { base_url: baseUrl } : {}),
      }),
    });
    return res.data;
  },
  async flowReloginDone() {
    const res = await request<{ data: { ok: boolean } }>('/settings/gateway/flow-relogin-done', {
      method: 'POST',
    });
    return res.data;
  },
  async updateSettings(data: Record<string, unknown>) {
    const res = await request<{ data: { company: Company; settings: CompanySettings } }>('/settings', {
      method: 'PATCH',
      body: JSON.stringify(data),
    });
    return res.data;
  },
  async listWorkers() {
    return request<{
      data: WorkerRecord[];
      settings: {
        worker_enabled: boolean;
        max_rework: number;
        auto_ceo: boolean;
        max_concurrency: number;
        monitor_interval_minutes?: number;
        last_monitor_run_at?: string | null;
        last_monitor_status?: string;
      };
      metrics: WorkerMetrics;
    }>('/settings/workers');
  },

  // File Uploads
  async uploadFiles(files: File[]) {
    const fd = new FormData();
    files.forEach((f) => fd.append('files', f));
    const res = await request<{ data: { name: string; url: string }[] }>('/uploads', {
      method: 'POST',
      body: fd,
    });
    return res.data;
  },

  // ---- Phase 3: Kênh Zalo đa tài khoản ----
  async zaloOverview() {
    const res = await request<{ data: ZaloSummary }>('/zalo/overview');
    return res.data;
  },
  async zaloGlobalPause(paused: boolean) {
    const res = await request<{ data: { global_paused: boolean } }>('/zalo/global-pause', {
      method: 'POST',
      body: JSON.stringify({ paused }),
    });
    return res.data;
  },
  async zaloListAccounts() {
    return request<{ data: ZaloAccount[]; global_paused: boolean }>('/zalo/accounts');
  },
  async zaloStartQr(payload?: { accountId?: string; name?: string; phone?: string; account_group?: string }) {
    const res = await request<{
      data: { account: ZaloAccount; id: string; status: string; qr_image: string | null; expires_in: number };
    }>('/zalo/accounts/qr', {
      method: 'POST',
      body: JSON.stringify(payload || {}),
    });
    return res.data;
  },
  async zaloQrStatus(accountId: string) {
    const res = await request<{
      data: {
        hasQR: boolean;
        qrImage?: string | null;
        status: string;
        accountName?: string;
        avatarUrl?: string | null;
        recognized_name?: string | null;
        expires_in?: number;
        groups_count?: number;
        friends_count?: number;
      };
    }>(`/zalo/accounts/${encodeURIComponent(accountId)}/qr-status`);
    return res.data;
  },
  async zaloUpdateAccount(id: string, data: Record<string, unknown>) {
    const res = await request<{ data: ZaloAccount }>(`/zalo/accounts/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    });
    return res.data;
  },
  async zaloSyncAccount(id: string) {
    const res = await request<{ data: { friends_count: number; groups_count: number; account: ZaloAccount } }>(
      `/zalo/accounts/${encodeURIComponent(id)}/sync`,
      { method: 'POST' }
    );
    return res.data;
  },
  async zaloCheckAccount(id: string) {
    const res = await request<{ data: { connected: boolean; status: string; message: string } }>(
      `/zalo/accounts/${encodeURIComponent(id)}/check`,
      { method: 'POST' }
    );
    return res.data;
  },
  async zaloDeleteAccount(id: string) {
    return request<{ ok: boolean }>(`/zalo/accounts/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },
  async zaloAiSources() {
    const res = await request<{ data: ZaloAiSource[] }>('/zalo/ai-sources');
    return res.data;
  },
  async zaloListCampaigns(filter?: { status?: string; type?: string }) {
    const p = new URLSearchParams();
    if (filter?.status) p.set('status', filter.status);
    if (filter?.type) p.set('type', filter.type);
    const qs = p.toString() ? `?${p.toString()}` : '';
    const res = await request<{ data: ZaloCampaign[] }>(`/zalo/campaigns${qs}`);
    return res.data;
  },
  async zaloCreateCampaign(data: Record<string, unknown>) {
    const res = await request<{ data: ZaloCampaign }>('/zalo/campaigns', {
      method: 'POST',
      body: JSON.stringify(data),
    });
    return res.data;
  },
  async zaloPreviewGroupLinks(links: string[], accountId?: string | null) {
    const res = await request<{
      data: Array<{
        link: string;
        valid: boolean;
        group_id: string | null;
        name: string;
        total_member: number;
        avatar: string | null;
        already_member: boolean;
        error?: string;
      }>;
    }>('/zalo/groups/preview-links', {
      method: 'POST',
      body: JSON.stringify({ links, account_id: accountId || undefined }),
    });
    return res.data;
  },
  async zaloFetchGroupInviteLinks(accountId: string, groupIds: string[]) {
    const res = await request<{
      data: Array<{ group_id: string; link: string | null; enabled: boolean; error?: string }>;
    }>('/zalo/groups/invite-links', {
      method: 'POST',
      body: JSON.stringify({ account_id: accountId, group_ids: groupIds }),
    });
    return res.data;
  },
  async zaloRadarSummary(sessionId?: string | null) {
    const qs = sessionId ? `?sessionId=${encodeURIComponent(sessionId)}` : '';
    const res = await request<{
      data: {
        total_sessions: number;
        total_leads: number;
        running_count: number;
        active_session: ZaloRadarSession | null;
        sessions: ZaloRadarSession[];
        leads: ZaloRadarLead[];
      };
    }>(`/zalo/radar/summary${qs}`);
    return res.data;
  },
  async zaloRadarStart(payload: {
    account_id: string;
    group_ids: string[];
    keywords: string[];
    time_search: string;
    auto_connect: boolean;
    auto_message: boolean;
    auto_reply: boolean;
    script_connect: string;
    script_message: string;
    script_reply: string;
  }) {
    const res = await request<{
      data: { session: ZaloRadarSession; leads: ZaloRadarLead[]; scanned_initial: number };
    }>('/zalo/radar/start', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    return res.data;
  },
  async zaloRadarStop(sessionId: string) {
    const res = await request<{ data: ZaloRadarSession | null }>(
      `/zalo/radar/${encodeURIComponent(sessionId)}/stop`,
      { method: 'POST' }
    );
    return res.data;
  },
  async zaloRadarClearLeads(sessionId: string) {
    await request(`/zalo/radar/${encodeURIComponent(sessionId)}/leads`, { method: 'DELETE' });
  },
  async zaloRadarLeadFriend(leadId: string, message: string) {
    const res = await request<{ data: ZaloRadarLead }>(
      `/zalo/radar/leads/${encodeURIComponent(leadId)}/friend`,
      { method: 'POST', body: JSON.stringify({ message }) }
    );
    return res.data;
  },
  async zaloRadarLeadMessage(leadId: string, message: string) {
    const res = await request<{ data: ZaloRadarLead }>(
      `/zalo/radar/leads/${encodeURIComponent(leadId)}/message`,
      { method: 'POST', body: JSON.stringify({ message }) }
    );
    return res.data;
  },
  async zaloRadarLeadSaveCrm(leadId: string) {
    const res = await request<{ data: { lead: ZaloRadarLead } }>(
      `/zalo/radar/leads/${encodeURIComponent(leadId)}/save-crm`,
      { method: 'POST' }
    );
    return res.data;
  },
  async zaloGetCampaign(id: string) {
    const res = await request<{ data: ZaloCampaignDetail }>(`/zalo/campaigns/${encodeURIComponent(id)}`);
    return res.data;
  },
  async zaloPauseCampaign(id: string) {
    const res = await request<{ data: ZaloCampaign }>(`/zalo/campaigns/${encodeURIComponent(id)}/pause`, {
      method: 'POST',
    });
    return res.data;
  },
  async zaloResumeCampaign(id: string) {
    const res = await request<{ data: ZaloCampaign }>(`/zalo/campaigns/${encodeURIComponent(id)}/resume`, {
      method: 'POST',
    });
    return res.data;
  },
  async zaloUpdateCampaign(id: string, data: Record<string, unknown>) {
    return request<{ data: ZaloCampaign; needs_approval: boolean }>(`/zalo/campaigns/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    });
  },
  async zaloUploadCampaignMedia(
    file: File,
    extra?: { thumb?: Blob | null; duration?: number; width?: number; height?: number }
  ) {
    const fd = new FormData();
    fd.append('file', file);
    if (extra?.thumb) fd.append('thumb', extra.thumb, 'thumb.jpg');
    if (extra?.duration) fd.append('duration', String(Math.round(extra.duration)));
    if (extra?.width) fd.append('width', String(extra.width));
    if (extra?.height) fd.append('height', String(extra.height));
    const res = await request<{ data: ZaloCampaignMedia }>('/zalo/campaign-media', { method: 'POST', body: fd });
    return res.data;
  },
  async zaloDeleteCampaign(id: string) {
    return request<{ ok: boolean }>(`/zalo/campaigns/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },
  async zaloInbox(filter?: { accountId?: string; campaignId?: string; leadLabel?: string; q?: string }) {
    const p = new URLSearchParams();
    if (filter?.accountId) p.set('accountId', filter.accountId);
    if (filter?.campaignId) p.set('campaignId', filter.campaignId);
    if (filter?.leadLabel) p.set('leadLabel', filter.leadLabel);
    if (filter?.q) p.set('q', filter.q);
    const qs = p.toString() ? `?${p.toString()}` : '';
    const res = await request<{ data: ZaloConversation[] }>(`/zalo/inbox${qs}`);
    return res.data;
  },
  async zaloInboxMessages(
    conversationId: string,
    opts?: { limit?: number; before?: string; signal?: AbortSignal }
  ) {
    const p = new URLSearchParams();
    if (opts?.limit) p.set('limit', String(opts.limit));
    if (opts?.before) p.set('before', opts.before);
    const qs = p.toString() ? `?${p.toString()}` : '';
    const res = await request<{
      data: {
        conversation: ZaloConversation;
        messages: ZaloChatMessage[];
        has_more?: boolean;
        crm_customer?: CrmCustomer | null;
      };
    }>(`/zalo/inbox/${encodeURIComponent(conversationId)}/messages${qs}`, {
      signal: opts?.signal,
    });
    return res.data;
  },
  async zaloInboxMembers(conversationId: string, signal?: AbortSignal) {
    const res = await request<{
      data: { uid: string; name: string; avatar: string | null; is_all: boolean }[];
    }>(`/zalo/inbox/${encodeURIComponent(conversationId)}/members`, { signal });
    return res.data;
  },
  async zaloSuggestReply(conversationId: string, text?: string) {
    const res = await request<{ data: ZaloConversation }>(
      `/zalo/inbox/${encodeURIComponent(conversationId)}/suggest`,
      { method: 'POST', body: JSON.stringify({ text }) }
    );
    return res.data;
  },
  async zaloUploadInboxFiles(files: File[]) {
    const fd = new FormData();
    for (const f of files) {
      fd.append('files', f);
    }
    const res = await request<{
      data: {
        stored_name: string;
        original_name: string;
        url: string;
        mimetype: string;
        size: number;
        is_image: boolean;
      }[];
    }>('/zalo/inbox/upload', {
      method: 'POST',
      body: fd,
    });
    return res.data;
  },
  async zaloSendReply(
    conversationId: string,
    text: string,
    mode: 'approve_and_send' | 'request_approval' = 'approve_and_send',
    attachments?: {
      stored_name: string;
      original_name: string;
      url: string;
      is_image: boolean;
    }[],
    mentions?: { uid: string; name: string }[]
  ) {
    const res = await request<{ data: { conversation: ZaloConversation; sent: boolean } }>(
      `/zalo/inbox/${encodeURIComponent(conversationId)}/send-reply`,
      {
        method: 'POST',
        body: JSON.stringify({
          text,
          mode,
          attachments: attachments || [],
          mentions: mentions || [],
        }),
      }
    );
    return res.data;
  },
  async zaloUpdateConversation(conversationId: string, patch: Record<string, unknown>) {
    const res = await request<{ data: ZaloConversation; crm_customer?: CrmCustomer | null }>(
      `/zalo/inbox/${encodeURIComponent(conversationId)}`,
      { method: 'PATCH', body: JSON.stringify(patch) }
    );
    return { ...res.data, crm_customer: res.crm_customer ?? null };
  },
  async zaloSaveInboxProfile(
    conversationId: string,
    data: { full_name: string; phone: string; email: string; address: string; industry: string; company_name: string; notes?: string }
  ) {
    const res = await request<{ data: ZaloConversation; crm_customer: CrmCustomer }>(
      `/zalo/inbox/${encodeURIComponent(conversationId)}/profile`,
      { method: 'PUT', body: JSON.stringify(data) }
    );
    return res;
  },
  async zaloGroupsMemberVisibility() {
    const res = await request<{ data: Record<string, { locked: boolean; total: number; visible: number }> }>(
      '/zalo/groups/member-visibility'
    );
    return res.data;
  },
  async zaloGroupMembers(accountId: string, groupId: string, refresh = false) {
    const res = await request<{ data: ZaloGroupMember[]; meta: ZaloGroupMembersMeta | null }>(
      `/zalo/groups/${encodeURIComponent(groupId)}/members?accountId=${encodeURIComponent(accountId)}${refresh ? '&refresh=1' : ''}`
    );
    return { members: res.data, meta: res.meta };
  },
  async zaloListGroups(accountId?: string) {
    const qs = accountId ? `?accountId=${encodeURIComponent(accountId)}` : '';
    const res = await request<{ data: ZaloGroup[] }>(`/zalo/groups${qs}`);
    return res.data;
  },
  async zaloDirectoryFacets() {
    const res = await request<{
      data: {
        total_businesses_with_mobile: number;
        by_industry: { name: string; count: number }[];
        by_province: { name: string; region: string; count: number }[];
        by_region: { name: string; count: number }[];
      };
    }>('/zalo/directory-facets');
    return res.data;
  },
  async zaloDirectoryTargets(params?: {
    industry?: string;
    province?: string;
    region?: string;
    search?: string;
    limit?: number;
    excludeFriends?: boolean;
    excludeRecentDays?: number;
  }) {
    const qs = new URLSearchParams();
    if (params?.industry) qs.set('industry', params.industry);
    if (params?.province) qs.set('province', params.province);
    if (params?.region) qs.set('region', params.region);
    if (params?.search) qs.set('search', params.search);
    if (params?.limit !== undefined) qs.set('limit', String(params.limit));
    if (params?.excludeFriends) qs.set('excludeFriends', '1');
    if (params?.excludeRecentDays) qs.set('excludeRecentDays', String(params.excludeRecentDays));
    const q = qs.toString() ? `?${qs.toString()}` : '';
    const res = await request<{
      data: {
        total_matched: number;
        targets: {
          phone: string;
          name: string;
          company: string;
          industry_group: string;
          raw_industry: string;
          province: string;
          region: string;
          has_zalo_url: boolean;
        }[];
      };
    }>(`/zalo/directory-targets${q}`);
    return res.data;
  },
  async zaloUpdateGroup(id: string, post_permission: ZaloGroupPermission) {
    const res = await request<{ data: ZaloGroup }>(`/zalo/groups/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ post_permission }),
    });
    return res.data;
  },
  async zaloBulkUpdateGroups(ids: string[], post_permission: ZaloGroupPermission) {
    const res = await request<{ data: { updated: number; post_permission: ZaloGroupPermission } }>(
      '/zalo/groups/bulk-permission',
      {
        method: 'POST',
        body: JSON.stringify({ ids, post_permission }),
      }
    );
    return res.data;
  },
  async zaloListLeads(accountId?: string) {
    const qs = accountId ? `?accountId=${encodeURIComponent(accountId)}` : '';
    const res = await request<{ data: ZaloLead[] }>(`/zalo/leads${qs}`);
    return res.data;
  },

  // ---- Kênh Email đa tài khoản ----
  async emailSummary() {
    const res = await request<{ data: EmailSummary }>('/email/summary');
    return res.data;
  },
  async emailGlobalPause(paused: boolean) {
    return request<{ ok: boolean; global_paused: boolean }>('/email/global-pause', {
      method: 'POST',
      body: JSON.stringify({ paused }),
    });
  },
  async emailSetTrackingUrl(url: string) {
    return request<{ ok: boolean; tracking_base_url: string }>('/email/tracking-url', {
      method: 'PATCH',
      body: JSON.stringify({ url }),
    });
  },
  async emailListAccounts() {
    const res = await request<{ data: EmailAccount[] }>('/email/accounts');
    return res.data;
  },
  async emailCreateAccount(data: Record<string, unknown>) {
    const res = await request<{ data: EmailAccount }>('/email/accounts', {
      method: 'POST',
      body: JSON.stringify(data),
    });
    return res.data;
  },
  async emailUpdateAccount(id: string, data: Record<string, unknown>) {
    const res = await request<{ data: EmailAccount }>(`/email/accounts/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    });
    return res.data;
  },
  async emailDeleteAccount(id: string) {
    return request<{ ok: boolean }>(`/email/accounts/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },
  async emailTestAccount(id: string) {
    const res = await request<{ data: { smtpOk: boolean; imapOk: boolean; message: string } }>(
      `/email/accounts/${encodeURIComponent(id)}/test`,
      { method: 'POST' }
    );
    return res.data;
  },
  async emailSyncAccount(id: string) {
    const res = await request<{ data: { checked: number; new_replies: number } }>(
      `/email/accounts/${encodeURIComponent(id)}/sync`,
      { method: 'POST' }
    );
    return res.data;
  },
  async emailListContacts() {
    const res = await request<{ data: EmailContact[] }>('/email/contacts');
    return res.data;
  },
  async emailDirectoryFacets() {
    const res = await request<{
      data: {
        total_businesses_with_email: number;
        total_unique_emails: number;
        by_industry: { name: string; count: number }[];
        by_province: { name: string; region: string; count: number }[];
        by_region: { name: string; count: number }[];
      };
    }>('/email/directory-facets');
    return res.data;
  },
  async emailDirectoryTargets(params?: {
    industry?: string;
    province?: string;
    region?: string;
    search?: string;
    limit?: number;
    excludeRecentDays?: number;
  }) {
    const qs = new URLSearchParams();
    if (params?.industry) qs.set('industry', params.industry);
    if (params?.province) qs.set('province', params.province);
    if (params?.region) qs.set('region', params.region);
    if (params?.search) qs.set('search', params.search);
    if (params?.limit !== undefined) qs.set('limit', String(params.limit));
    if (params?.excludeRecentDays) qs.set('excludeRecentDays', String(params.excludeRecentDays));
    const q = qs.toString() ? `?${qs.toString()}` : '';
    const res = await request<{
      data: {
        total_matched: number;
        targets: {
          email: string;
          name: string;
          company: string;
          phone: string;
          industry_group: string;
          raw_industry: string;
          province: string;
          region: string;
        }[];
      };
    }>(`/email/directory-targets${q}`);
    return res.data;
  },
  async emailSyncDirectory(body?: { industry?: string; province?: string; region?: string }) {
    const res = await request<{
      data: {
        scanned_businesses: number;
        synced_emails: number;
        by_industry: { name: string; count: number }[];
        by_province: { name: string; count: number }[];
      };
    }>('/email/contacts/sync-directory', {
      method: 'POST',
      body: JSON.stringify(body || {}),
    });
    return res.data;
  },
  async emailCreateContact(data: Record<string, unknown>) {
    const res = await request<{ data: EmailContact }>('/email/contacts', {
      method: 'POST',
      body: JSON.stringify(data),
    });
    return res.data;
  },
  async emailImportContacts(items: Record<string, unknown>[]) {
    const res = await request<{ data: { imported: number } }>('/email/contacts/import', {
      method: 'POST',
      body: JSON.stringify({ items }),
    });
    return res.data;
  },
  async emailUpdateContact(id: string, data: Record<string, unknown>) {
    const res = await request<{ data: EmailContact }>(`/email/contacts/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    });
    return res.data;
  },
  async emailDeleteContact(id: string) {
    return request<{ ok: boolean }>(`/email/contacts/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },
  async emailListCampaigns() {
    const res = await request<{ data: EmailCampaign[] }>('/email/campaigns');
    return res.data;
  },
  async emailGetCampaign(id: string) {
    const res = await request<{ data: EmailCampaignDetail }>(`/email/campaigns/${encodeURIComponent(id)}`);
    return res.data;
  },
  async emailCreateCampaign(data: Record<string, unknown>) {
    return request<{ data: EmailCampaign; approval: Approval }>('/email/campaigns', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },
  async emailPauseCampaign(id: string) {
    const res = await request<{ data: EmailCampaign }>(`/email/campaigns/${encodeURIComponent(id)}/pause`, {
      method: 'POST',
    });
    return res.data;
  },
  async emailResumeCampaign(id: string) {
    const res = await request<{ data: EmailCampaign }>(`/email/campaigns/${encodeURIComponent(id)}/resume`, {
      method: 'POST',
    });
    return res.data;
  },
  async emailListThreads(filter?: { accountId?: string; campaignId?: string }) {
    const params = new URLSearchParams();
    if (filter?.accountId) params.set('accountId', filter.accountId);
    if (filter?.campaignId) params.set('campaignId', filter.campaignId);
    const qs = params.toString() ? `?${params.toString()}` : '';
    const res = await request<{ data: EmailThread[] }>(`/email/inbox${qs}`);
    return res.data;
  },
  async emailGetThread(id: string) {
    const res = await request<{ data: { thread: EmailThread; messages: EmailMessage[] } }>(
      `/email/inbox/${encodeURIComponent(id)}`
    );
    return res.data;
  },
  async emailSendReply(threadId: string, content: string) {
    const res = await request<{ data: EmailMessage }>(
      `/email/inbox/${encodeURIComponent(threadId)}/send`,
      { method: 'POST', body: JSON.stringify({ content }) }
    );
    return res.data;
  },
  async emailAiDraft(threadId: string) {
    const res = await request<{
      data: { intent: string; shouldAutoReply: boolean; replyText: string };
    }>(`/email/inbox/${encodeURIComponent(threadId)}/ai-draft`, { method: 'POST' });
    return res.data;
  },

  // ---- Kênh Mạng xã hội (Facebook, TikTok, YouTube) ----
  async socialSummary() {
    const res = await request<{ data: SocialSummary }>('/social/summary');
    return res.data;
  },
  async socialAiAssets() {
    const res = await request<{ data: SocialAiAsset[] }>('/social/ai-assets');
    return res.data;
  },
  async socialUploadMedia(file: File) {
    const form = new FormData();
    form.append('file', file);
    const res = await request<{ data: { name: string; url: string; size: number } }>(
      '/social/upload',
      { method: 'POST', body: form }
    );
    return res.data;
  },
  async socialListAccounts(platform?: SocialPlatform) {
    const qs = platform ? `?platform=${platform}` : '';
    const res = await request<{ data: SocialAccount[] }>(`/social/accounts${qs}`);
    return res.data;
  },
  async socialCreateAccount(data: Record<string, unknown>) {
    const res = await request<{ data: SocialAccount }>('/social/accounts', {
      method: 'POST',
      body: JSON.stringify(data),
    });
    return res.data;
  },
  async socialUpdateAccount(id: string, data: Record<string, unknown>) {
    const res = await request<{ data: SocialAccount }>(`/social/accounts/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    });
    return res.data;
  },
  async socialDeleteAccount(id: string) {
    return request<{ ok: boolean }>(`/social/accounts/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },
  async socialListTargets(platform?: SocialPlatform) {
    const qs = platform ? `?platform=${platform}` : '';
    const res = await request<{ data: SocialTarget[] }>(`/social/targets${qs}`);
    return res.data;
  },
  async socialCreateTarget(data: Record<string, unknown>) {
    const res = await request<{ data: SocialTarget }>('/social/targets', {
      method: 'POST',
      body: JSON.stringify(data),
    });
    return res.data;
  },
  async socialUpdateTarget(id: string, data: Record<string, unknown>) {
    const res = await request<{ data: SocialTarget }>(`/social/targets/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    });
    return res.data;
  },
  async socialDeleteTarget(id: string) {
    return request<{ ok: boolean }>(`/social/targets/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },
  async socialListPosts(platform?: SocialPlatform) {
    const qs = platform ? `?platform=${platform}` : '';
    const res = await request<{ data: SocialPost[] }>(`/social/posts${qs}`);
    return res.data;
  },
  async socialCreatePosts(data: Record<string, unknown>) {
    const res = await request<{ data: SocialPost[] }>('/social/posts', {
      method: 'POST',
      body: JSON.stringify(data),
    });
    return res.data;
  },
  async socialUpdatePost(id: string, data: Record<string, unknown>) {
    const res = await request<{ data: SocialPost }>(`/social/posts/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    });
    return res.data;
  },
  async socialFacebookTestConnection(payload: {
    page_id: string;
    access_token: string;
    meta_app_id?: string;
    meta_app_secret?: string;
    graph_api_version?: string;
    granted_scopes?: string[];
  }) {
    const res = await request<{ data: import('@/types').FacebookTestConnectionResult }>(
      '/social/facebook/test-connection',
      { method: 'POST', body: JSON.stringify(payload) },
    );
    return res.data;
  },
  async socialFacebookConnect(
    payloadOrToken:
      | string
      | {
          account_id?: string;
          name?: string;
          page_id?: string;
          page_url?: string;
          access_token: string;
          meta_app_id?: string;
          meta_app_secret?: string;
          graph_api_version?: string;
          daily_post_limit?: number;
          timezone?: string;
          auto_publish_enabled?: boolean;
          require_approval?: boolean;
          granted_scopes?: string[];
        },
    daily_post_limit?: number,
  ) {
    const body =
      typeof payloadOrToken === 'string'
        ? { access_token: payloadOrToken, ...(daily_post_limit ? { daily_post_limit } : {}) }
        : payloadOrToken;
    const res = await request<{ data: SocialAccount[] }>('/social/facebook/connect', {
      method: 'POST',
      body: JSON.stringify(body),
    });
    return res.data;
  },
  async socialFacebookUpdateToken(
    accountId: string,
    payload: {
      access_token?: string;
      graph_api_version?: string;
      meta_app_id?: string;
      meta_app_secret?: string;
    },
  ) {
    const res = await request<{ data: SocialAccount }>(
      `/social/facebook/accounts/${encodeURIComponent(accountId)}/token`,
      { method: 'PATCH', body: JSON.stringify(payload) },
    );
    return res.data;
  },
  async socialFacebookDisconnect(accountId: string) {
    const res = await request<{ data: SocialAccount }>(
      `/social/facebook/accounts/${encodeURIComponent(accountId)}/disconnect`,
      { method: 'POST' },
    );
    return res.data;
  },
  async socialFacebookHealthCheck(accountId: string) {
    const res = await request<{ data: SocialAccount }>(
      `/social/facebook/accounts/${encodeURIComponent(accountId)}/health-check`,
      { method: 'POST' },
    );
    return res.data;
  },
  async socialFacebookSyncPosts(accountId: string) {
    const res = await request<{
      data: { total: number; inserted: number; updated: number; last_synced_at: string };
    }>(`/social/facebook/accounts/${encodeURIComponent(accountId)}/sync-posts`, {
      method: 'POST',
    });
    return res.data;
  },
  async socialFacebookWorkerStatus() {
    const res = await request<{
      data: {
        paused: boolean;
        pause_reason: string;
        ticking: boolean;
        last_tick_at: string | null;
        last_health_check_at: string | null;
        default_graph_api_version: string;
      };
    }>('/social/facebook/worker-status');
    return res.data;
  },
  async socialFacebookWorkerPause(reason?: string) {
    const res = await request<{ data: { paused: boolean } }>('/social/facebook/worker/pause', {
      method: 'POST',
      body: JSON.stringify({ reason }),
    });
    return res.data;
  },
  async socialFacebookWorkerResume() {
    const res = await request<{ data: { paused: boolean } }>('/social/facebook/worker/resume', {
      method: 'POST',
    });
    return res.data;
  },
  async socialApprovePost(id: string, scheduled_at?: string | null) {
    const res = await request<{ data: SocialPost }>(
      `/social/posts/${encodeURIComponent(id)}/approve`,
      { method: 'POST', body: JSON.stringify({ scheduled_at }) },
    );
    return res.data;
  },
  async socialRejectPost(id: string, reason?: string) {
    const res = await request<{ data: SocialPost }>(
      `/social/posts/${encodeURIComponent(id)}/reject`,
      { method: 'POST', body: JSON.stringify({ reason }) },
    );
    return res.data;
  },
  async socialSubmitApproval(id: string) {
    const res = await request<{ data: SocialPost }>(
      `/social/posts/${encodeURIComponent(id)}/submit-approval`,
      { method: 'POST' },
    );
    return res.data;
  },
  async socialCancelPost(id: string) {
    const res = await request<{ data: SocialPost }>(
      `/social/posts/${encodeURIComponent(id)}/cancel`,
      { method: 'POST' },
    );
    return res.data;
  },
  async socialPublishPostNow(id: string) {
    const res = await request<{ data: SocialPost }>(
      `/social/posts/${encodeURIComponent(id)}/publish-now`,
      { method: 'POST' },
    );
    return res.data;
  },
  async socialListPublishAttempts(postId: string) {
    const res = await request<{ data: import('@/types').SocialPublishAttempt[] }>(
      `/social/posts/${encodeURIComponent(postId)}/attempts`,
    );
    return res.data;
  },
  async socialListAuditLogs(limit = 40) {
    const res = await request<{ data: import('@/types').SocialAuditLog[] }>(
      `/social/audit-logs?limit=${limit}`,
    );
    return res.data;
  },
  async socialGetBrandProfile() {
    const res = await request<{ data: import('@/types').SocialBrandProfile }>(
      '/social/brand-profile',
    );
    return res.data;
  },
  async socialUpdateBrandProfile(patch: Partial<import('@/types').SocialBrandProfile>) {
    const res = await request<{ data: import('@/types').SocialBrandProfile }>(
      '/social/brand-profile',
      { method: 'PATCH', body: JSON.stringify(patch) },
    );
    return res.data;
  },
  async socialOAuthInfo(platform: 'youtube' | 'tiktok', origin: string) {
    const res = await request<{ data: { redirect_uri: string; has_saved_client: boolean } }>(
      `/social/${platform}/oauth/info?origin=${encodeURIComponent(origin)}`
    );
    return res.data;
  },
  async socialOAuthStart(
    platform: 'youtube' | 'tiktok',
    body: { origin: string; client_id?: string; client_secret?: string; daily_post_limit?: number }
  ) {
    const res = await request<{ data: { url: string; redirect_uri: string } }>(`/social/${platform}/oauth/start`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
    return res.data;
  },
  async socialBrowserStatus() {
    const res = await request<{ data: SocialBrowserStatus }>('/social/browser/status');
    return res.data;
  },
  async socialBrowserRetry(id: string) {
    await request(`/social/browser/jobs/${encodeURIComponent(id)}/retry`, { method: 'POST' });
  },
  async socialBrowserReloginDone() {
    await request('/social/browser/relogin-done', { method: 'POST' });
  },
  async socialRetryPost(id: string) {
    const res = await request<{ data: SocialPost }>(`/social/posts/${encodeURIComponent(id)}/retry`, { method: 'POST' });
    return res.data;
  },
  async socialMarkPublished(id: string, published_url: string) {
    const res = await request<{ data: SocialPost }>(
      `/social/posts/${encodeURIComponent(id)}/mark-published`,
      { method: 'POST', body: JSON.stringify({ published_url }) }
    );
    return res.data;
  },
  async socialDeletePost(id: string) {
    return request<{ ok: boolean }>(`/social/posts/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },

  // ---- CRM Khách hàng & Hành trình Khách hàng ----
  async crmSummary() {
    const res = await request<{ data: CrmSummary }>('/crm/summary');
    return res.data;
  },
  async crmListCustomers() {
    return request<{ data: CrmCustomer[]; stages: CrmPipelineStage[] }>('/crm/customers');
  },
  async crmGetCustomer(id: string) {
    const res = await request<{ data: CrmCustomerDetail }>(`/crm/customers/${encodeURIComponent(id)}`);
    return res.data;
  },
  async crmCreateCustomer(data: Record<string, unknown>) {
    const res = await request<{ data: CrmCustomer }>('/crm/customers', {
      method: 'POST',
      body: JSON.stringify(data),
    });
    return res.data;
  },
  async crmUpdateCustomer(id: string, data: Record<string, unknown>) {
    const res = await request<{ data: CrmCustomer }>(`/crm/customers/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    });
    return res.data;
  },
  async crmBulk(data: {
    ids: string[];
    action: 'set_label' | 'set_stage' | 'assign' | 'delete';
    label?: '' | 'Hot' | 'Warm' | 'Cool';
    stage_number?: number;
    assigned_agent_id?: string | null;
  }) {
    const res = await request<{ data: { affected: number; failed: number } }>('/crm/customers/bulk', {
      method: 'POST',
      body: JSON.stringify(data),
    });
    return res.data;
  },
  async crmDuplicates() {
    const res = await request<{
      data: { reasons: ('phone' | 'email' | 'zalo')[]; customers: CrmCustomer[] }[];
    }>('/crm/duplicates');
    return res.data;
  },
  async crmMerge(primaryId: string, duplicateIds: string[]) {
    const res = await request<{ data: CrmCustomer }>('/crm/customers/merge', {
      method: 'POST',
      body: JSON.stringify({ primary_id: primaryId, duplicate_ids: duplicateIds }),
    });
    return res.data;
  },
  async crmApplySuggestions(
    items: { code: string; label?: '' | 'Hot' | 'Warm' | 'Cool'; stage_number?: number; note?: string }[]
  ) {
    const res = await request<{ data: { applied: number; notFound: string[]; failed: string[] } }>(
      '/crm/apply-suggestions',
      { method: 'POST', body: JSON.stringify({ items }) }
    );
    return res.data;
  },
  async crmDeleteCustomer(id: string) {
    return request<{ ok: boolean }>(`/crm/customers/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },
  async crmAddActivity(customerId: string, data: Record<string, unknown>) {
    const res = await request<{ data: CrmActivity }>(
      `/crm/customers/${encodeURIComponent(customerId)}/activities`,
      { method: 'POST', body: JSON.stringify(data) }
    );
    return res.data;
  },
  async crmSync() {
    const res = await request<{ data: { added: number; total: number } }>('/crm/sync', {
      method: 'POST',
    });
    return res.data;
  },
  async crmUpdateStage(id: string, data: { name?: string; short_name?: string; color?: string }) {
    const res = await request<{ data: CrmPipelineStage }>(`/crm/stages/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    });
    return res.data;
  },
  async crmImportCustomers(data: {
    category: string;
    customer_type?: string;
    source_channel?: string;
    stage_number?: number;
    default_label?: '' | 'Hot' | 'Warm' | 'Cool';
    duplicate_mode?: 'skip' | 'update';
    assigned_agent_id?: string | null;
    rows: {
      full_name: string;
      phone?: string;
      email?: string;
      company_name?: string;
      customer_type?: string;
      stage_number?: number;
      estimated_value?: number;
      lead_label?: string;
      tags?: string[];
      notes?: string;
    }[];
  }) {
    const res = await request<{
      data: { added: number; updated: number; skipped: number; total: number; category: string };
    }>('/crm/import', {
      method: 'POST',
      body: JSON.stringify(data),
    });
    return res.data;
  },

  // ---- Danh bạ Đối Tác & Cập nhật Website ----
  async businessList(params?: {
    page?: number;
    pageSize?: number;
    search?: string;
    province?: string;
    filter?: string;
  }) {
    const qs = new URLSearchParams();
    if (params?.page) qs.set('page', String(params.page));
    if (params?.pageSize) qs.set('pageSize', String(params.pageSize));
    if (params?.search) qs.set('search', params.search);
    if (params?.province) qs.set('province', params.province);
    if (params?.filter) qs.set('filter', params.filter);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    const res = await request<{
      data: {
        items: BusinessRecord[];
        total: number;
        page: number;
        pageSize: number;
        stats: { total: number; withWebsite: number; withPhone: number; withEmail: number; imported: number };
        provinces: [string, number][];
      };
    }>(`/businesses${suffix}`);
    return res.data;
  },
  async businessCreate(data: Partial<BusinessRecord>) {
    const res = await request<{ data: BusinessRecord }>('/businesses', {
      method: 'POST',
      body: JSON.stringify(data),
    });
    return res.data;
  },
  async businessUpdate(id: string, data: Partial<BusinessRecord>) {
    const res = await request<{ data: BusinessRecord }>(`/businesses/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    });
    return res.data;
  },
  async businessDelete(id: string) {
    return request<{ data: { ok: boolean } }>(`/businesses/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },
  async businessBulkDelete(ids: string[]) {
    const res = await request<{ data: { deleted: number } }>('/businesses/bulk-delete', {
      method: 'POST',
      body: JSON.stringify({ ids }),
    });
    return res.data;
  },
  async businessEnrich(id: string) {
    const res = await request<{ data: { record: BusinessRecord; found_any: boolean; pages_scanned: number } }>(
      `/businesses/${encodeURIComponent(id)}/enrich`,
      { method: 'POST' }
    );
    return res.data;
  },
  async businessImportCrm(id: string) {
    const res = await request<{ data: { record: BusinessRecord; crm_customer_id: string } }>(
      `/businesses/${encodeURIComponent(id)}/import-crm`,
      { method: 'POST' }
    );
    return res.data;
  },
  async businessBulkImportCrm(ids: string[]) {
    const res = await request<{ data: { imported: number; records: BusinessRecord[] } }>(
      '/businesses/bulk-import-crm',
      {
        method: 'POST',
        body: JSON.stringify({ ids }),
      }
    );
    return res.data;
  },
  async businessDeduplicatePreview() {
    const res = await request<{
      data: {
        total_records: number;
        by_layer: { place_id: number; name_province_phone: number; name_domain: number };
        estimated_removable: number;
      };
    }>('/businesses/deduplicate/preview');
    return res.data;
  },
  async businessDeduplicateStatus() {
    const res = await request<{
      data: {
        running: boolean;
        stage: string;
        started_at: string | null;
        finished_at: string | null;
        error: string | null;
        result: {
          before_total: number;
          after_total: number;
          removed_total: number;
          by_layer: { place_id: number; name_province_phone: number; name_domain: number };
          duration_ms: number;
        } | null;
      };
    }>('/businesses/deduplicate/status');
    return res.data;
  },
  async businessDeduplicateRun() {
    const res = await request<{
      data: {
        running: boolean;
        stage: string;
      };
    }>('/businesses/deduplicate/run', { method: 'POST' });
    return res.data;
  },
  async businessBatchEnrichStatus(province?: string) {
    const qs = province ? `?province=${encodeURIComponent(province)}` : '';
    const res = await request<{
      data: {
        running: boolean;
        stopping: boolean;
        province: string;
        scope: 'all_pending' | 'newest_only';
        concurrency: number;
        timeout_ms: number;
        started_at: string | null;
        finished_at: string | null;
        processed: number;
        found_email: number;
        found_phone: number;
        found_social: number;
        no_data: number;
        errors: number;
        rate_per_min: number;
        eta_minutes: number | null;
        last_item: string;
        overview: {
          total_with_website: number;
          pending: number;
          newest_pending: number;
          last_enriched_at: string | null;
          enriched: number;
          no_data: number;
          error: number;
          with_email: number;
          with_phone: number;
        };
      };
    }>(`/businesses/batch-enrich/status${qs}`);
    return res.data;
  },
  async businessBatchEnrichStart(
    payload: {
      province?: string;
      scope?: 'all_pending' | 'newest_only';
      concurrency?: number;
      timeout_ms?: number;
    } = {}
  ) {
    const res = await request<{ data: Awaited<ReturnType<typeof api.businessBatchEnrichStatus>> }>(
      '/businesses/batch-enrich/start',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    );
    return res.data;
  },
  async businessBatchEnrichStop() {
    const res = await request<{ data: Awaited<ReturnType<typeof api.businessBatchEnrichStatus>> }>(
      '/businesses/batch-enrich/stop',
      { method: 'POST' }
    );
    return res.data;
  },

  // ---- Việc định kỳ ----
  async listRecurringTasks() {
    const res = await request<{ data: RecurringTask[] }>('/recurring-tasks');
    return res.data;
  },
  async createRecurringTask(data: Partial<RecurringTask>) {
    const res = await request<{ data: RecurringTask }>('/recurring-tasks', {
      method: 'POST',
      body: JSON.stringify(data),
    });
    return res.data;
  },
  async updateRecurringTask(id: string, data: Partial<RecurringTask>) {
    const res = await request<{ data: RecurringTask }>(`/recurring-tasks/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    });
    return res.data;
  },
  async deleteRecurringTask(id: string) {
    return request<{ data: { ok: boolean } }>(`/recurring-tasks/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },
  async getRecurringTaskRuns(id: string) {
    const res = await request<{ data: RecurringTaskRun[] }>(`/recurring-tasks/${encodeURIComponent(id)}/runs`);
    return res.data;
  },
  async runRecurringTaskNow(id: string) {
    const res = await request<{ data: { ok: boolean; project_id: string | null; task_id: string | null; note: string } }>(
      `/recurring-tasks/${encodeURIComponent(id)}/run-now`,
      { method: 'POST' }
    );
    return res.data;
  },

  // ---- Mẫu việc sẵn (Task Templates) ----
  async listTemplates(enabledOnly = false) {
    const qs = enabledOnly ? '?enabled=true' : '';
    const res = await request<{ data: TaskTemplate[] }>(`/templates${qs}`);
    return res.data;
  },
  async createTemplate(data: Partial<TaskTemplate>) {
    const res = await request<{ data: TaskTemplate }>('/templates', {
      method: 'POST',
      body: JSON.stringify(data),
    });
    return res.data;
  },
  async updateTemplate(id: string, data: Partial<TaskTemplate>) {
    const res = await request<{ data: TaskTemplate }>(`/templates/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    });
    return res.data;
  },
  async duplicateTemplate(id: string) {
    const res = await request<{ data: TaskTemplate }>(`/templates/${encodeURIComponent(id)}/duplicate`, {
      method: 'POST',
    });
    return res.data;
  },
  async deleteTemplate(id: string) {
    return request<{ data: { ok: boolean } }>(`/templates/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },
  async runTemplate(
    id: string,
    payload: { bien: Record<string, string>; han_chot?: string | null; deadline_label?: string | null }
  ) {
    const res = await request<{ data: { template: TaskTemplate; project: Project; tasks: Task[] } }>(
      `/templates/${encodeURIComponent(id)}/run`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    );
    return res.data;
  },

  // ---- Kho tài sản dùng chung (Asset Library) ----
  async listAssets(params: {
    kind?: string;
    tag?: string;
    channel?: string;
    q?: string;
    date_from?: string;
    date_to?: string;
    prompt_only?: boolean;
  } = {}) {
    const sp = new URLSearchParams();
    if (params.kind) sp.set('kind', params.kind);
    if (params.tag) sp.set('tag', params.tag);
    if (params.channel) sp.set('channel', params.channel);
    if (params.q) sp.set('q', params.q);
    if (params.date_from) sp.set('date_from', params.date_from);
    if (params.date_to) sp.set('date_to', params.date_to);
    if (params.prompt_only) sp.set('prompt_only', 'true');
    const qs = sp.toString() ? `?${sp.toString()}` : '';
    const res = await request<{ data: AssetItem[] }>(`/assets${qs}`);
    return res.data;
  },
  async getAsset(id: string) {
    const res = await request<{ data: AssetItem }>(`/assets/${encodeURIComponent(id)}`);
    return res.data;
  },
  async updateAsset(id: string, data: Partial<Pick<AssetItem, 'title' | 'description' | 'tags' | 'channel' | 'is_prompt_template'>>) {
    const res = await request<{ data: AssetItem }>(`/assets/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    });
    return res.data;
  },
  async deleteAsset(id: string) {
    return request<{ data: { ok: boolean } }>(`/assets/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },
  async reuseAsset(id: string) {
    const res = await request<{ data: AssetItem }>(`/assets/${encodeURIComponent(id)}/reuse`, {
      method: 'POST',
    });
    return res.data;
  },

  // ---- Chế độ khẩn cấp (Emergency Stop) ----
  async getEmergencyStatus() {
    const res = await request<{ data: EmergencyStatus }>('/emergency/status');
    return res.data;
  },
  async triggerEmergencyStop(ly_do?: string) {
    const res = await request<{ data: EmergencyStatus }>('/emergency/stop', {
      method: 'POST',
      body: JSON.stringify({ ly_do }),
    });
    return res.data;
  },
  async resumeEmergencyStop(payload: { ids?: string[]; resume_all?: boolean; dismiss_all?: boolean } = {}) {
    const res = await request<{ data: { status: EmergencyStatus; resumed: EmergencyPausedItem[] } }>('/emergency/resume', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    return res.data;
  },

  // ---- Kiểm tra sức khỏe AI & Tự kiểm tra hệ thống ----
  async getFullHealth() {
    const res = await request<{ data: FullHealthReport }>('/health/full');
    return res.data;
  },
  async listTestRuns(limit = 20) {
    const res = await request<{ data: TestRunRecord[] }>(`/system-tests/runs?limit=${limit}`);
    return res.data;
  },
  async runSystemTest() {
    const res = await request<{ data: TestRunRecord }>('/system-tests/run', {
      method: 'POST',
    });
    return res.data;
  },

  // ---- Step 08/48: Quản lý sự cố thực thi & Đối soát Giám đốc ----
  async listExecutionIncidents(params?: { status?: string; channel?: string; limit?: number }) {
    const qs = new URLSearchParams();
    if (params?.status) qs.set('status', params.status);
    if (params?.channel) qs.set('channel', params.channel);
    if (params?.limit) qs.set('limit', String(params.limit));
    const q = qs.toString() ? `?${qs.toString()}` : '';
    const res = await request<{ data: ExecutionIncidentRecord[]; summary: ExecutionIncidentSummary }>(
      `/incidents${q}`
    );
    return { incidents: res.data, summary: res.summary };
  },
  async getExecutionIncidentDetail(id: string) {
    const res = await request<{ data: ExecutionIncidentDetail }>(
      `/incidents/${encodeURIComponent(id)}`
    );
    return res.data;
  },
  async reconcileExecutionIncident(
    id: string,
    payload: {
      decision: 'confirmed_sent' | 'confirmed_not_sent' | 'cancel';
      note: string;
      evidence?: ReconciliationEvidencePayload;
      external_id?: string;
      result_url?: string;
    }
  ) {
    const res = await request<{
      data: { incident: ExecutionIncidentRecord; audit_log: ExecutionIncidentAuditRecord };
    }>(`/incidents/${encodeURIComponent(id)}/reconcile`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    return res.data;
  },
  async authorizeExecutionIncidentRetry(id: string, note?: string) {
    const res = await request<{
      data: { incident: ExecutionIncidentRecord; audit_log: ExecutionIncidentAuditRecord; retry_grant_id: string };
    }>(`/incidents/${encodeURIComponent(id)}/authorize-retry`, {
      method: 'POST',
      body: JSON.stringify({ note }),
    });
    return res.data;
  },
  async executeAuthorizedIncidentRetry(id: string, note?: string) {
    const res = await request<{
      data: {
        ok: boolean;
        incident_id: string;
        idempotency_key: string;
        attempt_no: number;
        status: string;
        external_id: string;
        result_url: string;
        simulated?: boolean;
      };
    }>(`/incidents/${encodeURIComponent(id)}/execute-retry`, {
      method: 'POST',
      body: JSON.stringify({ note }),
    });
    return res.data;
  },
  async getQueueEta() {
    const res = await request<{
      data: {
        queued: number;
        in_progress: number;
        total_pending: number;
        lanes: { fast: number; deep: number; media: number };
        active_by_ai: Record<string, number>;
        avg_sec_per_task: number;
        concurrency: number;
        eta_minutes: number;
        eta_vn_time: string;
        message: string;
      };
    }>('/tasks/queue-eta');
    return res.data;
  },
};
