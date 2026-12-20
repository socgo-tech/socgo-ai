import fs from 'node:fs';
import path from 'node:path';
import { workerConfig } from './config.js';
import { resolveEnvironmentPolicy } from './sandbox/envPolicy.js';

export interface DirectApiSettings {
  openai?: { api_key: string; model: string; base_url: string } | null;
  gemini?: { api_key: string; model: string } | null;
}

export interface WorkerSettings {
  worker_enabled: boolean;
  auto_ceo: boolean;
  max_rework: number;
  max_concurrency: number;
  ai_concurrency_limits?: Record<string, number>;
  monitor_interval_minutes?: number;
  /** SG-019: AI đã hết hạn mức hôm nay (AI Gateway) — không dùng nữa cho tới 0h. */
  gateway_blocked?: string[];
  /** Bước A: Gọi trực tiếp OpenAI / Gemini HTTP API không cần spawn CLI nặng RAM */
  direct_apis?: DirectApiSettings;
}

export interface DependencyOutput {
  id?: string;
  code: string;
  title: string;
  status: string;
  output_text: string;
  output_files: string[];
  local_files?: string[];
}

export interface ProjectTaskSummary {
  id?: string;
  code: string;
  title: string;
  status: string;
  assignee_name: string | null;
  due_date: string | null;
  rework_count: number;
  blocked_reason: string | null;
}

async function req<T>(endpoint: string, init?: RequestInit): Promise<T> {
  const envPolicy = resolveEnvironmentPolicy();
  const headers: Record<string, string> = {
    'x-worker-token': workerConfig.workerToken,
    'x-socgo-env': envPolicy.env,
    ...(init?.headers as Record<string, string>),
  };
  if (!(init?.body instanceof FormData) && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }
  const res = await fetch(`${workerConfig.apiUrl}${endpoint}`, {
    ...init,
    headers,
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(body?.error?.message || `Worker API ${endpoint} lỗi HTTP ${res.status}`);
  }
  return body as T;
}

export interface ZaloAccountSummary {
  id: string;
  name: string;
  phone: string | null;
  zalo_uid?: string | null;
  status: string;
  enabled: boolean;
  daily_limit: number;
  sent_today: number;
  friend_count: number;
}

export interface AiConnectionsPayload {
  gemini_enabled: boolean;
  gemini_api_key: string;
  gemini_mode: 'auto' | 'browser' | 'api';
  gemini_url: string;
  gemini_text_model: string;
  gemini_image_model: string;
  gemini_video_model: string;
  openai_api_key?: string;
  openai_model?: string;
  openai_base_url?: string;
  flow_enabled: boolean;
  flow_url: string;
  flow_mode: 'auto' | 'browser' | 'veo_fallback';
  flow_online: boolean;
  flow_worker_name: string;
  flow_need_login: boolean;
}

export interface CeoAiConnectionsSummary {
  geminiConnected: boolean;
  geminiApiConfigured?: boolean;
  geminiMode?: string;
  geminiUrl?: string;
  geminiTextModel: string;
  geminiImageModel: string;
  geminiVideoModel: string;
  flowEnabled: boolean;
  flowOnline: boolean;
  flowConnected: boolean;
  flowMode: string;
  flowUrl: string;
}

export interface ZaloContextPayload {
  accounts: ZaloAccountSummary[];
  friends: {
    account_id: string;
    account_name: string;
    uid: string;
    phone: string | null;
    display_name: string;
    zalo_name: string;
  }[];
  total_friends: number;
  global_paused: boolean;
  campaigns: {
    id: string;
    code: string;
    title: string;
    status: string;
    task_type: string;
    target_count: number;
    sent_count: number;
    error_count: number;
    source_task_id: string | null;
    created_at: string;
  }[];
}

export const workerApi = {
  register(name: string, tools: string[]) {
    return req<{ data: { id: string; name: string }; settings: WorkerSettings }>('/worker/register', {
      method: 'POST',
      body: JSON.stringify({ name, tools }),
    });
  },

  heartbeat(
    workerId: string,
    payload: {
      tools?: string[];
      currentTaskId?: string | null;
      currentTaskIds?: string[];
      status?: string;
    }
  ) {
    return req<{ data: unknown; settings: WorkerSettings }>('/worker/heartbeat', {
      method: 'POST',
      body: JSON.stringify({ workerId, ...payload }),
    });
  },

  claimTask(workerId: string, autoExternal = false, canCode = false, codeOnly = false, codeFallback = false) {
    return req<{
      data: {
        task: {
          id: string;
          code: string;
          project_id: string;
          title: string;
          goal: string;
          inputs: string;
          expected_output: string;
          acceptance_criteria: string;
          tools: string[];
          autonomy: string;
          rework_count: number;
          executor: string | null;
          task_category?: string | null;
          assignee?: { name: string; role: string } | null;
          department?: { code: string; name: string } | null;
          project?: { code: string; name: string; goal: string } | null;
        };
        run: { id: string; attempt: number; executor: string };
        logs: { actor: string; action: string; note: string; created_at: string }[];
        knowledge: { layer: string; title: string; content: string }[];
        dependency_outputs?: DependencyOutput[];
        project_tasks?: ProjectTaskSummary[];
        relevant_assets?: {
          id: string;
          kind: string;
          title: string;
          tags: string[];
          file_path: string;
          channel?: string;
          tool_used?: string;
          is_prompt_template?: boolean;
        }[];
      } | null;
    }>('/worker/claim', {
      method: 'POST',
      body: JSON.stringify({ workerId, autoExternal, canCode, codeOnly, codeFallback }),
    });
  },

  updateRun(runId: string, patch: { executor?: string; prompt?: string }) {
    return req(`/worker/runs/${runId}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
  },

  finishRun(runId: string, payload: { status: 'succeeded' | 'failed'; output: string; error?: string }) {
    return req(`/worker/runs/${runId}/finish`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  submitTaskOutput(taskId: string, payload: { text: string; files?: string[]; actor?: string; workerId?: string }) {
    return req<{ data: unknown; output_hash?: string; run_id?: string; attempt?: number }>(`/worker/tasks/${taskId}/submit`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  reviewTask(
    taskId: string,
    payload: {
      pass: boolean;
      note: string;
      actor?: string;
      requeueOnRework?: boolean;
      output_hash?: string;
      run_id?: string;
      attempt?: number;
      runOk?: boolean;
      timedOut?: boolean;
      lesson?: { title: string; content: string; tags?: string[]; kind?: 'success' | 'error' | 'speed' };
    }
  ) {
    return req(`/worker/tasks/${taskId}/review`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  blockTask(
    taskId: string,
    payload: {
      reason: string;
      actor?: string;
      createApproval?: boolean;
      approvalTitle?: string;
      workerId?: string;
    }
  ) {
    return req(`/worker/tasks/${taskId}/block`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  releaseTask(taskId: string, payload: { reason?: string; workerId?: string }) {
    return req(`/worker/tasks/${taskId}/release`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  claimCeoMessage() {
    return req<{
      data: {
        message: {
          id: string;
          project_id: string | null;
          content: string;
          attachments: string[];
          attachment_files?: { name: string; url: string; size: number }[];
        };
        context: {
          company: { name: string };
          departments: { code: string; name: string }[];
          agents: { name: string; role: string; department_id: string | null; status: string }[];
          agentScores?: {
            agent_name: string;
            department_name: string;
            total_score: number | null;
            tier: string;
            first_pass_rate: number | null;
            speed_score: number | null;
            avg_rework: number;
            completed_count: number;
          }[];
          recurringTasks?: {
            id: string;
            title: string;
            assignee_label: string;
            frequency: string;
            days_of_week: number[];
            day_of_month: number | null;
            run_time: string;
            enabled: boolean;
            next_run_at: string | null;
          }[];
          templates?: {
            id: string;
            code: string;
            name: string;
            category: string;
            required_vars: string[];
          }[];
          relevantAssets?: {
            id: string;
            kind: string;
            title: string;
            tags: string[];
            file_path: string;
            channel: string;
            tool_used: string;
            is_prompt_template: boolean;
            reuse_count: number;
          }[];
          emergencyStatus?: {
            active: boolean;
            reason: string;
            paused_count: number;
          };
          projects: { id: string; code: string; name: string; goal: string }[];
          knowledge: { layer: string; title: string; content: string }[];
          crmCategories?: {
            category: string;
            count: number;
            hot_count?: number;
            warm_count?: number;
            cool_count?: number;
            won_count?: number;
          }[];
          zaloAccounts?: ZaloAccountSummary[];
          zaloGroups?: { group_id: string; group_name: string; total_members: number; account_name: string }[];
          directoryEmailFacets?: {
            total_unique_emails: number;
            by_industry: { name: string; count: number }[];
            by_province: { name: string; region: string; count: number }[];
          } | null;
          directoryPhoneFacets?: {
            total_businesses_with_mobile: number;
            by_industry: { name: string; count: number }[];
            by_province: { name: string; region: string; count: number }[];
          } | null;
          socialChannels?: { platform: string; name: string; url: string }[];
          aiConnections?: CeoAiConnectionsSummary;
          ceoMemory?: {
            coreRules: { id: string; category: string; title: string; content: string; pinned: boolean }[];
            relevantMemories: { id: string; category: string; title: string; content: string; importance: number; pinned: boolean }[];
            threadSummary: { summary: string; open_commitments: string; key_decisions: string; message_count: number; updated_at: string } | null;
            companySummary: { summary: string; open_commitments: string; key_decisions: string } | null;
          } | null;
          recentMessages?: { sender: string; content: string; created_at: string }[];
          today?: string;
        };
      } | null;
    }>('/worker/ceo/claim', {
      method: 'POST',
      body: JSON.stringify({}),
    });
  },

  /** Trả tin nhắn Giám đốc về hàng chờ (status new) khi chưa xử lý xong */
  releaseCeoMessage(messageId: string) {
    return req('/worker/ceo/release', {
      method: 'POST',
      body: JSON.stringify({ messageId }),
    });
  },

  replyCeo(payload: {
    text: string;
    projectId?: string | null;
    plan?: Record<string, unknown> | null;
    recurring_action?: Record<string, unknown> | null;
    improvement_lesson?: { agent_name: string; title: string; content: string } | null;
    template_action?: Record<string, unknown> | null;
    emergency_action?: { action: 'stop' | 'resume'; reason?: string; resume_all?: boolean } | null;
    /** Tin nhắn Giám đốc được trả lời -> đánh dấu đã xong */
    messageId?: string;
  }) {
    return req('/worker/ceo/reply', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  async uploadWorkspaceFiles(filePaths: string[]): Promise<{ name: string; url: string }[]> {
    if (filePaths.length === 0) return [];
    const fd = new FormData();
    for (const fp of filePaths) {
      const buf = fs.readFileSync(fp);
      const blob = new Blob([buf]);
      fd.append('files', blob, path.basename(fp));
    }
    const res = await req<{ data: { name: string; url: string }[] }>('/worker/uploads', {
      method: 'POST',
      body: fd,
    });
    return res.data;
  },

  async downloadUploadFile(fileUrl: string): Promise<Buffer> {
    const clean = (fileUrl || '').trim().replace(/\\/g, '/');
    if (!clean.startsWith('/uploads/') || clean.includes('..')) {
      throw new Error(`URL tệp không hợp lệ: ${fileUrl}`);
    }
    const targetUrl = `${workerConfig.apiUrl}/worker${clean}`;
    const res = await fetch(targetUrl, {
      method: 'GET',
      headers: {
        'x-worker-token': workerConfig.workerToken,
      },
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) {
      throw new Error(`Tải tệp ${clean} lỗi HTTP ${res.status}`);
    }
    const maxBytes = 20 * 1024 * 1024;
    const contentLength = Number(res.headers.get('content-length') || 0);
    if (contentLength > maxBytes) {
      throw new Error(`Tệp ${clean} vượt giới hạn 20MB (${contentLength} bytes)`);
    }
    const arrBuf = await res.arrayBuffer();
    if (arrBuf.byteLength > maxBytes) {
      throw new Error(`Tệp ${clean} vượt giới hạn 20MB (${arrBuf.byteLength} bytes)`);
    }
    return Buffer.from(arrBuf);
  },

  claimCeoBatchReview() {
    return req<{
      data: {
        groupKey: string;
        planCode: string | null;
        project: { id: string; code?: string; name: string; goal: string } | null;
        tasks: {
          id: string;
          code: string;
          title: string;
          assignee_name: string;
          department_code: string | null;
          acceptance_criteria: string;
          expected_output: string;
          rework_count: number;
          ceo_rework_count?: number;
          output_text: string;
          output_files: string[];
          output_hash?: string;
          latest_run_id?: string;
          latest_attempt?: number;
        }[];
        siblingTasks: {
          id: string;
          code: string;
          title: string;
          status: string;
          antigravity_doc_path?: string | null;
          output_text?: string;
        }[];
      } | null;
    }>('/worker/ceo-review/claim', {
      method: 'POST',
      body: JSON.stringify({}),
    });
  },

  submitCeoBatchReview(payload: {
    groupKey: string;
    planCode: string | null;
    projectId: string | null;
    runOk?: boolean;
    timedOut?: boolean;
    decisions: { task_id: string; decision: 'approve' | 'rework'; reason?: string; output_hash?: string; run_id?: string; attempt?: number }[];
    director_report: string;
    retrospective?: {
      title: string;
      summary: string;
      department_code?: string | null;
      tags?: string[];
      upgrades?: {
        title: string;
        category?: 'prompt' | 'criteria' | 'routing' | 'process' | 'executor';
        department_code?: string | null;
        current_behavior?: string;
        proposed_change: string;
        expected_impact?: string;
      }[];
    } | null;
  }) {
    return req<{ ok: boolean; approvedCount: number; reworkCount: number }>('/worker/ceo-review/submit', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  checkMonitor(force = false) {
    return req<{
      data: {
        due: boolean;
        interval_minutes: number;
        last_run_at: string | null;
        check: {
          status: 'ok' | 'incident';
          shouldInvokeLlm: boolean;
          incidents: {
            type: string;
            severity: string;
            task_id?: string;
            task_code?: string;
            executor?: string;
            message: string;
          }[];
          summary: string;
        } | null;
      };
    }>(`/worker/monitor/check${force ? '?force=true' : ''}`);
  },

  submitMonitorLog(payload: {
    status: 'ok' | 'incident' | 'resolved' | 'escalated';
    incidents_count: number;
    used_llm: boolean;
    summary: string;
    action_taken?: string;
    raw_findings?: unknown[];
    actions?: {
      type: 'requeue_task' | 'switch_executor' | 'escalate_director';
      task_id?: string;
      executor?: string;
      note?: string;
    }[];
  }) {
    return req('/worker/monitor/log', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  getZaloContext() {
    return req<{ data: ZaloContextPayload }>('/worker/zalo/context');
  },

  getAiConnections() {
    return req<{ data: AiConnectionsPayload }>('/worker/ai-connections');
  },

  createFacebookPost(payload: {
    source_task_id: string;
    title: string;
    caption: string;
    hashtags?: string[];
    media_urls?: string[];
    scheduled_at?: string | null;
  }) {
    return req<{
      data: {
        post: { id: string; code: string; status: string };
        approval_id?: string | null;
        account_name: string;
        already_exists?: boolean;
      };
    }>('/worker/social/create-facebook-post', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  launchEmailCampaign(payload: {
    source_task_id: string;
    title: string;
    recipients: { email: string; name?: string }[];
    subject: string;
    body_html: string;
  }) {
    return req<{
      data: {
        campaign: { id: string; code: string; title: string; status: string; target_count: number };
        account_email: string;
        already_exists?: boolean;
        needs_approval?: boolean;
        approval_id?: string | null;
      };
    }>('/worker/email/launch-campaign', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  launchZaloCampaign(payload: {
    source_task_id: string;
    content_task_id?: string | null;
    title: string;
    task_type?: 'message' | 'friend' | 'group' | 'post';
    account_query?: string;
    target_mode?: 'friends' | 'crm' | 'explicit' | 'group_members' | 'business_directory';
    targets?: { uid?: string; phone?: string; name?: string; basis?: string }[];
    message_content: string;
    min_delay_sec?: number;
    max_delay_sec?: number;
    daily_limit?: number;
    start_time?: string;
    end_time?: string;
  }) {
    return req<{
      data: {
        campaign: {
          id: string;
          code: string;
          title: string;
          status: string;
          target_count: number;
          min_delay_sec: number;
          max_delay_sec: number;
          start_time: string;
          end_time: string;
          daily_limit: number;
        };
        selected_accounts: { id: string; name: string; status: string }[];
        already_exists?: boolean;
        needs_approval?: boolean;
        approval_id?: string | null;
      };
    }>('/worker/zalo/launch-campaign', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
};
