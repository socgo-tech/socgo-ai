import fs from 'node:fs';
import path from 'node:path';
import { workerConfig } from './config.js';

export interface WorkerSettings {
  worker_enabled: boolean;
  auto_ceo: boolean;
  max_rework: number;
  max_concurrency: number;
  monitor_interval_minutes?: number;
}

async function req<T>(endpoint: string, init?: RequestInit): Promise<T> {
  const headers: Record<string, string> = {
    'x-worker-token': workerConfig.workerToken,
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

  claimTask(workerId: string, autoExternal = false, canCode = false, codeOnly = false) {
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
      } | null;
    }>('/worker/claim', {
      method: 'POST',
      body: JSON.stringify({ workerId, autoExternal, canCode, codeOnly }),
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
    return req(`/worker/tasks/${taskId}/submit`, {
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
      lesson?: { title: string; content: string; tags?: string[] };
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
        message: { id: string; project_id: string | null; content: string; attachments: string[] };
        context: {
          company: { name: string };
          departments: { code: string; name: string }[];
          agents: { name: string; role: string; department_id: string | null; status: string }[];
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
        };
      } | null;
    }>('/worker/ceo/claim', {
      method: 'POST',
      body: JSON.stringify({}),
    });
  },

  replyCeo(payload: { text: string; projectId?: string | null; plan?: Record<string, unknown> | null }) {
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
    decisions: { task_id: string; decision: 'approve' | 'rework'; reason?: string }[];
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
};
