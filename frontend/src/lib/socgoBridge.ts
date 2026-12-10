import { api } from './api';
import type { ApprovalLevel, PlanPayload, TaskStatus } from '@/types';

export interface SocgoWindowBridge {
  inbox: () => ReturnType<typeof api.ceoInbox>;
  reply: (text: string, opts?: { projectId?: string | null; plan?: PlanPayload | string | null }) => ReturnType<typeof api.ceoReply>;
  listProjects: () => ReturnType<typeof api.listProjects>;
  createProject: (data: Parameters<typeof api.createProject>[0]) => ReturnType<typeof api.createProject>;
  updateProject: (id: string, data: Parameters<typeof api.updateProject>[1]) => ReturnType<typeof api.updateProject>;
  listAgents: () => Promise<Awaited<ReturnType<typeof api.listAgents>>['data']>;
  createAgent: (data: Record<string, unknown>) => ReturnType<typeof api.createAgent>;
  updateAgent: (id: string, data: Record<string, unknown>) => ReturnType<typeof api.updateAgent>;
  listTasks: (filter?: Record<string, string | undefined>) => ReturnType<typeof api.listTasks>;
  createTask: (data: Record<string, unknown>) => ReturnType<typeof api.createTask>;
  updateTask: (id: string, data: Record<string, unknown>) => ReturnType<typeof api.updateTask>;
  setStatus: (id: string, status: TaskStatus, note?: string) => ReturnType<typeof api.setTaskStatus>;
  submitOutput: (id: string, payload: { text: string; files?: string[] }) => ReturnType<typeof api.submitTaskOutput>;
  review: (id: string, payload: { pass: boolean; note?: string }) => ReturnType<typeof api.reviewTask>;
  requestApproval: (payload: {
    title: string;
    content: string;
    level?: ApprovalLevel;
    projectId?: string | null;
    taskId?: string | null;
  }) => ReturnType<typeof api.createApproval>;
  pendingApprovals: () => ReturnType<typeof api.listApprovals>;
  addKnowledge: (data: Record<string, unknown>) => ReturnType<typeof api.createKnowledge>;
  searchKnowledge: (text: string) => ReturnType<typeof api.listKnowledge>;
  summary: () => ReturnType<typeof api.summary>;
  // Phase 3: Kênh Zalo đa tài khoản
  zaloAccounts: () => Promise<Awaited<ReturnType<typeof api.zaloListAccounts>>['data']>;
  zaloCreateCampaign: (data: Record<string, unknown>) => ReturnType<typeof api.zaloCreateCampaign>;
  zaloCampaignStats: (id: string) => ReturnType<typeof api.zaloGetCampaign>;
  zaloInbox: (filter?: { accountId?: string; campaignId?: string; leadLabel?: string; q?: string }) => ReturnType<typeof api.zaloInbox>;
  zaloSuggestReply: (conversationId: string, text?: string) => ReturnType<typeof api.zaloSuggestReply>;
}

declare global {
  interface Window {
    socgo?: SocgoWindowBridge;
  }
}

export function attachSocgoBridge() {
  window.socgo = {
    inbox: () => api.ceoInbox(),
    reply: (text, opts) => api.ceoReply(text, opts),
    listProjects: () => api.listProjects(),
    createProject: (data) => api.createProject(data),
    updateProject: (id, data) => api.updateProject(id, data),
    listAgents: async () => (await api.listAgents()).data,
    createAgent: (data) => api.createAgent(data),
    updateAgent: (id, data) => api.updateAgent(id, data),
    listTasks: (filter) => api.listTasks(filter),
    createTask: (data) => api.createTask(data),
    updateTask: (id, data) => api.updateTask(id, data),
    setStatus: (id, status, note) => api.setTaskStatus(id, status, note),
    submitOutput: (id, payload) => api.submitTaskOutput(id, payload),
    review: (id, payload) => api.reviewTask(id, payload),
    requestApproval: (payload) => api.createApproval(payload),
    pendingApprovals: () => api.listApprovals('pending'),
    addKnowledge: (data) => api.createKnowledge(data),
    searchKnowledge: (text) => api.listKnowledge({ q: text }),
    summary: () => api.summary(),
    zaloAccounts: async () => (await api.zaloListAccounts()).data,
    zaloCreateCampaign: (data) => api.zaloCreateCampaign({ ...data, draft: false }),
    zaloCampaignStats: (id) => api.zaloGetCampaign(id),
    zaloInbox: (filter) => api.zaloInbox(filter),
    zaloSuggestReply: (conversationId, text) => api.zaloSuggestReply(conversationId, text),
  };
}

export function detachSocgoBridge() {
  delete window.socgo;
}
