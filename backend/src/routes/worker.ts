import express, { Router } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import multer from 'multer';
import { z } from 'zod';
import { config } from '../config.js';
import { crmRepo } from '../crm/crmRepo.js';
import { repo } from '../db/index.js';
import { getPool } from '../db/pgClient.js';
import type { Approval, KnowledgeItem, PlanPayload, Task, TaskLog, TaskStatus } from '../types.js';
import { AppError } from '../utils/errors.js';
import {
  classifyTaskRouting,
  isFacebookPagePostTask,
  detectSystemAnomalies,
  normalizeViText,
  rankAndFilterKnowledge,
  writeAntigravityTaskFile,
  writeChatgptTaskFile,
} from '../utils/orchestration.js';
import { broadcastRealtime } from '../utils/realtime.js';
import { resolveUploadRefs, uploadRefToPath } from '../utils/uploadRefs.js';
import { getBlockedExecutors } from '../utils/aiGateway.js';
import { autoApproveIfFullMode, isFullAutoApproveEnabled } from '../utils/autoApprove.js';
import { buildCeoMemoryContext } from '../memory/ceoMemoryService.js';
import { decideApproval } from './approvals.js';
import { authorizeBrowserJob, claimBrowserJob, finishBrowserJob } from '../social/browserJobs.js';
import {
  computeTaskOutputHash,
  resolveCeoTaskDecision,
  resolveReviewerVerdict,
  resolveTaskOutputMode,
  verifyTaskCompletionEvidence,
} from '../policy/taskVerification.js';
import {
  loadTaskChannelEvidencesForGate,
  resolveLatestTaskRunBinding,
} from '../policy/taskEvidenceLoader.js';
import { isFlowRunnerOnline, resolveGeminiApiKey, resolveOpenAiApiKey } from './settings.js';
import { getAllAgentScores, invalidateAgentScoreCache } from '../utils/agentScoring.js';
import { recurringRepo } from '../recurring/recurringRepo.js';
import { templateRepo } from '../templates/templateRepo.js';
import { assetRepo } from '../assets/assetRepo.js';
import {
  getEmergencyStatus,
  isEmergencyStopActive,
  resumeEmergencyStop,
  triggerEmergencyStop,
} from '../emergency/emergencyService.js';
import { zaloRepo } from '../zalo/zaloRepo.js';
import { zaloPersonalService } from '../zalo/zaloPersonalService.js';
import { triggerZaloSchedulerTick } from '../zalo/zaloScheduler.js';
import type { ZaloCampaignTarget } from '../zalo/types.js';
import { emailRepo } from '../email/emailRepo.js';
import { triggerEmailSchedulerTick } from '../email/emailScheduler.js';
import { socialRepo } from '../social/socialRepo.js';
import {
  classifyIndustryGroup,
  detectProvinceFromText,
  getDirectoryEmailFacets,
  normalizeProvinceAndRegion,
  queryDirectoryEmailTargets,
} from '../business/directoryEmailSync.js';
import { getDirectoryPhoneFacets, queryDirectoryPhoneTargets } from '../business/directoryZaloTargets.js';
import {
  extractCleanZaloMessageFromDraft,
  isInvalidZaloCampaignMessage,
  parseDirectoryTargetCap,
  parseZaloScheduleWindow,
} from '../zalo/personalize.js';

export const workerRouter = Router();

// ---- Đăng Facebook nhóm / cá nhân qua trình duyệt trên máy Giám đốc ----
workerRouter.post('/social/browser/claim', async (req, res, next) => {
  try {
    const name = String(req.body?.workerName || 'May-Anh-Hai').slice(0, 80);
    res.json({ data: await claimBrowserJob(name, req.workerScope) });
  } catch (err) {
    next(err);
  }
});

// Step 06 & 07/48: Pre-execute authorization re-check right before Browser Worker launches Playwright
// Uses server-proven req.workerScope, server-issued claim_token, and payload_digest (NEVER logs claim_token).
workerRouter.post('/social/browser/jobs/:id/authorize', async (req, res, next) => {
  try {
    const nameHint = String(req.body?.workerName || '').slice(0, 80);
    const claimToken = String(req.body?.claim_token || req.headers['x-claim-token'] || '').trim();
    const payloadDigest = String(req.body?.payload_digest || '').trim() || undefined;
    res.json({
      data: await authorizeBrowserJob(req.params.id, req.workerScope, {
        claimToken,
        payloadDigest,
        workerNameHint: nameHint,
      }),
    });
  } catch (err) {
    next(err);
  }
});

const browserResultSchema = z.object({
  ok: z.boolean(),
  claim_token: z.string().max(200).optional(),
  payload_digest: z.string().max(200).optional(),
  url: z.string().max(500).optional(),
  error: z.string().max(2000).optional(),
  need_login: z.boolean().optional(),
  pending_review: z.boolean().optional(),
  uncertain_side_effect: z.boolean().optional(),
  screenshot_url: z.string().max(500).optional(),
});

workerRouter.post('/social/browser/jobs/:id/result', async (req, res, next) => {
  try {
    const body = browserResultSchema.parse(req.body || {});
    if (body.url && !/^https:\/\/(www\.|m\.|web\.)?facebook\.com\//i.test(body.url)) body.url = '';
    if (body.screenshot_url && !body.screenshot_url.startsWith('/uploads/')) body.screenshot_url = '';
    const claimToken = String(body.claim_token || req.headers['x-claim-token'] || '').trim();
    const payloadDigest = String(body.payload_digest || '').trim() || undefined;
    const outcome = await finishBrowserJob(req.params.id, body, {
      workerScope: req.workerScope,
      claimToken,
      payloadDigest,
    });
    if (!outcome.accepted) {
      res.status(outcome.http_status).json({
        error: {
          code: outcome.reason_code,
          message: outcome.message,
          needs_reconciliation: Boolean(outcome.needs_reconciliation),
        },
      });
      return;
    }
    res.json({ data: { ok: true, reason_code: outcome.reason_code } });
  } catch (err) {
    next(err);
  }
});
const activeCeoReviewGroups = new Map<string, number>();

const DEPENDENCY_OUTPUT_MAX_CHARS = 3000;
const BLOCKED_REASON_MAX_CHARS = 200;

function truncateText(text: string, maxLen: number): string {
  const trimmed = (text || '').trim();
  if (trimmed.length <= maxLen) return trimmed;
  return `${trimmed.slice(0, Math.max(0, maxLen - 3))}...`;
}

function compactSingleLine(text: string, maxLen: number): string {
  const normalized = (text || '').replace(/\s+/g, ' ').trim();
  if (!normalized) return '';
  return truncateText(normalized, maxLen);
}

function compareTaskCode(a: string, b: string): number {
  return a.localeCompare(b, 'vi', { numeric: true, sensitivity: 'base' });
}

function listCompanyUploadFiles(companyId: string, cache: Map<string, string[]>): string[] {
  const cached = cache.get(companyId);
  if (cached) return cached;
  const companyDir = path.join(config.uploadsDir, companyId);
  let files: string[] = [];
  try {
    if (fs.existsSync(companyDir)) {
      files = fs.readdirSync(companyDir);
    }
  } catch {
    files = [];
  }
  cache.set(companyId, files);
  return files;
}

function resolveUploadFileUrl(
  rawEntry: string,
  companyId: string,
  uploadCache: Map<string, string[]>
): string | null {
  const trimmed = (rawEntry || '').trim();
  if (!trimmed) return null;

  const normalizedSlashes = trimmed.replace(/\\/g, '/');
  if (normalizedSlashes.includes('..')) return null;

  if (normalizedSlashes.startsWith('/uploads/')) {
    return normalizedSlashes;
  }
  if (normalizedSlashes.startsWith('uploads/')) {
    return `/${normalizedSlashes}`;
  }

  const baseName = path.basename(normalizedSlashes);
  if (!baseName || baseName === '.' || baseName === '..') return null;

  const sanitized = baseName.replace(/[^a-zA-Z0-9._-]/g, '_');
  const existingFiles = listCompanyUploadFiles(companyId, uploadCache);

  const exactMatch = existingFiles.find((f) => f === baseName || f === sanitized);
  if (exactMatch) {
    return `/uploads/${companyId}/${exactMatch}`;
  }

  const suffix = `-${sanitized}`;
  const timestampedMatches = existingFiles
    .filter((f) => f.endsWith(suffix))
    .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }));
  if (timestampedMatches.length > 0) {
    return `/uploads/${companyId}/${timestampedMatches[0]}`;
  }

  return `/uploads/${companyId}/${sanitized}`;
}

function extractShortBlockedReason(task: Task, logs: TaskLog[]): string | null {
  if (task.status !== 'BLOCKED' && task.status !== 'FAILED') return null;

  for (let i = logs.length - 1; i >= 0; i -= 1) {
    const entry = logs[i];
    if ((entry.action.includes('BLOCK') || entry.action.includes('FAIL')) && entry.note?.trim()) {
      return compactSingleLine(entry.note, BLOCKED_REASON_MAX_CHARS);
    }
  }
  for (let i = logs.length - 1; i >= 0; i -= 1) {
    const entry = logs[i];
    if ((entry.action.includes('STATUS_CHANGE') || entry.action.includes('REWORK')) && entry.note?.trim()) {
      return compactSingleLine(entry.note, BLOCKED_REASON_MAX_CHARS);
    }
  }
  const fallback = task.ceo_review_note?.trim() || task.output_text?.trim() || '';
  return fallback ? compactSingleLine(fallback, BLOCKED_REASON_MAX_CHARS) : null;
}

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 },
});

const registerSchema = z.object({
  name: z.string().trim().min(1),
  tools: z.array(z.string()).default([]),
});

const heartbeatSchema = z.object({
  workerId: z.string().uuid(),
  tools: z.array(z.string()).optional(),
  currentTaskId: z.string().uuid().nullable().optional(),
  currentTaskIds: z.array(z.string().uuid()).optional(),
  status: z.enum(['online', 'offline', 'paused']).optional(),
});

const claimSchema = z.object({
  workerId: z.string().uuid(),
  // Worker chạy 24/7 trên VPS tự thực thi luôn phiếu Antigravity/ChatGPT (qua Codex CLI, dự phòng Claude)
  // thay vì để chờ Giám đốc làm tay trên máy tính.
  autoExternal: z.boolean().optional().default(false),
  // Worker có quyền lấy/đẩy mã nguồn (GITHUB_TOKEN) -> mới nhận phiếu code
  canCode: z.boolean().optional().default(false),
  // Worker Antigravity trên máy Giám đốc: chỉ nhận phiếu "Chờ Antigravity"
  codeOnly: z.boolean().optional().default(false),
  // Worker VPS (Claude) có quyền đẩy code: nhận phiếu "Chờ Antigravity" khi Antigravity trên máy Giám đốc
  // không chạy (mất tín hiệu) hoặc phiếu đã chờ quá lâu — để việc không bao giờ nằm chờ.
  codeFallback: z.boolean().optional().default(false),
});

// Antigravity coi là "đang chạy" nếu có Worker báo tín hiệu trong 3 phút gần nhất và có CLI antigravity đã đăng nhập
const ANTIGRAVITY_OFFLINE_MS = 3 * 60_000;
// Antigravity đang chạy nhưng phiếu chờ quá lâu (máy bận/kẹt) -> vẫn giao Claude
const ANTIGRAVITY_MAX_WAIT_MS = 15 * 60_000;

async function antigravityFallbackReason(): Promise<string | null> {
  const workers = await repo.listWorkers();
  const now = Date.now();
  const antiOnline = workers.some((w) => {
    const tools = (Array.isArray(w.tools) ? w.tools : []).map((t) => String(t).toLowerCase().trim());
    const seen = w.last_seen_at ? new Date(w.last_seen_at).getTime() : 0;
    return tools.includes('antigravity') && w.status === 'online' && now - seen < ANTIGRAVITY_OFFLINE_MS;
  });
  if (!antiOnline) {
    return 'Antigravity trên máy anh Hải đang tắt (không có tín hiệu Worker Antigravity trong 3 phút)';
  }
  const waiting = await repo.listTasks({ status: 'WAITING_ANTIGRAVITY' });
  const stale = waiting.some((t) => now - new Date(t.updated_at).getTime() > ANTIGRAVITY_MAX_WAIT_MS);
  if (stale) return 'Phiếu đã chờ Antigravity quá 15 phút mà Antigravity chưa nhận';
  return null;
}

const finishRunSchema = z.object({
  status: z.enum(['succeeded', 'failed']),
  output: z.string().optional().default(''),
  error: z.string().optional().default(''),
});

const submitSchema = z.object({
  text: z.string().trim().min(1),
  files: z.array(z.string()).optional().default([]),
  actor: z.string().optional(),
  workerId: z.string().uuid().optional(),
});

const reviewSchema = z.object({
  pass: z.boolean(),
  note: z.string().optional().default(''),
  actor: z.string().optional().default('AI Reviewer'),
  requeueOnRework: z.boolean().optional().default(true),
  output_hash: z.string().optional(),
  run_id: z.string().optional(),
  attempt: z.number().int().min(1).optional(),
  runOk: z.boolean().optional(),
  timedOut: z.boolean().optional(),
  lesson: z
    .object({
      title: z.string().min(1),
      content: z.string().min(1),
      tags: z.array(z.string()).optional(),
      kind: z.enum(['success', 'error', 'speed']).optional(),
    })
    .optional(),
});

/**
 * Tự học (anh Hải 12/12): mỗi lỗi / mỗi lần chậm / mỗi kinh nghiệm tốt thành bài học của đúng AI + phòng + loại việc,
 * được nạp lại vào prompt các phiếu sau (xếp hạng theo phòng, loại việc, usage_score). Bài học trùng tiêu đề thì
 * cập nhật (tăng version, usage) thay vì tạo thêm → kho không phình.
 */
async function saveTaskLesson(
  task: Task,
  lesson: { title: string; content: string; tags?: string[]; kind?: 'success' | 'error' | 'speed' },
  kind: 'success' | 'error' | 'speed'
) {
  const [agents, departments] = await Promise.all([repo.listAgents(), repo.listDepartments()]);
  const assignee = task.assignee_agent_id ? agents.find((a) => a.id === task.assignee_agent_id) || null : null;
  const dept = assignee?.department_id ? departments.find((d) => d.id === assignee.department_id) || null : null;
  const prefix = kind === 'error' ? '[Bài học – tránh lỗi]' : kind === 'speed' ? '[Bài học – làm nhanh hơn]' : '[Kinh nghiệm]';
  const who = assignee?.name ? `${assignee.name}: ` : '';
  const title = `${prefix} ${who}${lesson.title}`.slice(0, 200);
  const content = lesson.content.slice(0, 600);
  const tags = Array.from(
    new Set(['bai-hoc', `bai-hoc-${kind}`, ...(assignee?.name ? [assignee.name] : []), ...(lesson.tags || [])])
  ).slice(0, 10);
  const usage = kind === 'error' ? 4 : kind === 'speed' ? 3 : 1;
  const key = normalizeViText(title).replace(/\s+/g, ' ').trim();
  const existing = (await repo.listKnowledge({ layer: 'agent' }).catch(() => [])).find(
    (k) => normalizeViText(k.title).replace(/\s+/g, ' ').trim() === key
  );
  const saved = existing
    ? await repo.updateKnowledge(existing.id, {
        content,
        tags,
        version: existing.version + 1,
        usage_score: Math.min(10, (existing.usage_score || 0) + usage),
      })
    : await repo.createKnowledge({
        project_id: null,
        layer: 'agent',
        title,
        content,
        tags,
        version: 1,
        verified: kind !== 'success',
        department_code: dept?.code ?? null,
        task_category: task.task_category ?? null,
        usage_score: usage,
        source_plan_code: task.plan_code ?? null,
      });
  broadcastRealtime('knowledge', existing ? 'UPDATE' : 'INSERT', saved.id);
  return saved;
}

const blockSchema = z.object({
  reason: z.string().trim().min(1),
  actor: z.string().optional().default('SocGO Worker'),
  createApproval: z.boolean().optional().default(true),
  approvalTitle: z.string().optional(),
  workerId: z.string().uuid().optional(),
});

const releaseSchema = z.object({
  reason: z.string().optional().default('Worker khởi động lại hoặc tạm dừng, đưa phiếu về hàng đợi.'),
  workerId: z.string().uuid().optional(),
});

const planTaskSchema = z.object({
  title: z.string().min(1),
  goal: z.string().optional(),
  department: z.string().optional(),
  assignee_name: z.string().optional(),
  inputs: z.string().optional(),
  expected_output: z.string().optional(),
  acceptance_criteria: z.string().optional(),
  autonomy: z.enum(['green', 'yellow', 'red']).optional().default('green'),
  depends_on_index: z.array(z.number().int().min(0)).optional().default([]),
  executor: z.string().optional(),
  tools: z.array(z.string()).optional(),
  output_mode: z.enum(['draft_only', 'schedule_only', 'publish_real']).optional(),
  due_date: z.string().nullable().optional(),
});

const ceoReplySchema = z.object({
  text: z.string().trim().min(1),
  messageId: z.string().uuid().optional(),
  projectId: z.string().uuid().nullable().optional(),
  plan: z
    .object({
      code: z.string().optional(),
      title: z.string().min(1),
      goal: z.string().optional(),
      level: z.enum(['green', 'yellow', 'red']).optional(),
      quick: z.boolean().optional(),
      due_date: z.string().nullable().optional(),
      project_code: z.string().nullable().optional(),
      separate: z.boolean().optional(),
      allocations: z
        .array(
          z.object({
            department: z.string(),
            summary: z.string(),
            timeline: z.string().optional(),
            color: z.string().optional(),
          })
        )
        .optional()
        .default([]),
      tasks: z.array(planTaskSchema).optional().default([]),
    })
    .nullable()
    .optional(),
  recurring_action: z
    .object({
      action: z.enum(['create', 'pause', 'resume', 'reschedule', 'delete']),
      id: z.string().uuid().optional(),
      match_title: z.string().optional(),
      title: z.string().optional(),
      description: z.string().optional(),
      department: z.string().optional(),
      assignee_name: z.string().optional(),
      frequency: z.enum(['daily', 'weekly', 'monthly']).optional(),
      days_of_week: z.array(z.number().int().min(1).max(7)).optional(),
      day_of_month: z.number().int().min(1).max(31).optional(),
      run_time: z.string().optional(),
      start_date: z.string().optional(),
      end_date: z.string().nullable().optional(),
    })
    .nullable()
    .optional(),
  improvement_lesson: z
    .object({
      agent_name: z.string(),
      title: z.string(),
      content: z.string(),
    })
    .nullable()
    .optional(),
  template_action: z
    .object({
      action: z.enum(['run', 'save']),
      template_id: z.string().uuid().optional(),
      code: z.string().optional(),
      variables: z.record(z.string(), z.union([z.string(), z.number()])).optional(),
      due_date: z.string().nullable().optional(),
      // For action = 'save'
      name: z.string().optional(),
      description: z.string().optional(),
      category: z.enum(['video', 'bai_fanpage', 'zalo_campaign', 'email', 'khac']).optional(),
      estimated_minutes: z.number().int().min(1).max(14400).optional(),
      required_vars: z.array(z.string()).optional(),
      steps: z.array(z.record(z.string(), z.unknown())).optional(),
    })
    .nullable()
    .optional(),
  emergency_action: z
    .object({
      action: z.enum(['stop', 'resume']),
      reason: z.string().optional(),
      resume_all: z.boolean().optional(),
    })
    .nullable()
    .optional(),
});

// Việc nhanh: đánh dấu phiếu bằng tool này để khi CEO nghiệm thu thì gửi nguyên nội dung vào chat CEO.
const QUICK_REPLY_TOOL = 'quick_reply';
// Phiếu việc nhanh chỉ được là việc viết nội bộ: không gửi/đăng/đọc giọng nói/thao tác trình duyệt/code.
const QUICK_UNSAFE_EXECUTORS = new Set(['browser', 'zalo', 'email', 'facebook', 'antigravity', 'flow', 'veo', 'manual', 'image']);
const QUICK_UNSAFE_TITLE_RE =
  /(nh[aắ]n tin|g[uử]i (tin|email|cho)|đ[aă]ng b[aà]i|đọc (lại|to|cho)|chuyển (thành )?giọng|text.?to.?speech|tts|ghi âm|gọi điện)/i;
function isQuickSafeTask(t: { title: string; executor?: string; autonomy?: string }): boolean {
  if (t.autonomy === 'red') return false;
  if (t.executor && QUICK_UNSAFE_EXECUTORS.has(t.executor.toLowerCase())) return false;
  // Phiếu viết ("Viết truyện vui gửi anh…") vẫn là việc viết; chỉ loại phiếu chỉ để gửi/đọc/đăng.
  if (/^\s*(viết|soạn|sáng tác|kể|trả lời|giải thích)/i.test(t.title)) return true;
  return !QUICK_UNSAFE_TITLE_RE.test(t.title);
}

// 1. Register worker & recover any stuck IN_PROGRESS task owned by this worker
workerRouter.post('/register', async (req, res, next) => {
  try {
    const body = registerSchema.parse(req.body);
    const existingList = await repo.listWorkers();
    const prev = existingList.find((w) => w.name === body.name);

    // Crash recovery: recover ALL orphaned IN_PROGRESS tasks owned by this worker
    const stuckIds = Array.from(
      new Set([
        ...(prev?.current_task_id ? [prev.current_task_id] : []),
        ...(Array.isArray(prev?.current_task_ids) ? prev.current_task_ids : []),
      ])
    );
    for (const stuckId of stuckIds) {
      const stuckTask = await repo.getTask(stuckId);
      if (stuckTask && stuckTask.status === 'IN_PROGRESS') {
        await repo.updateTask(stuckTask.id, { status: 'QUEUED' });
        await repo.addTaskLog({
          task_id: stuckTask.id,
          actor: body.name,
          action: 'WORKER_RECOVER',
          note: 'Worker khởi động lại — tự động trả phiếu đang dở về QUEUED để tránh mất việc hoặc chạy trùng.',
        });
        broadcastRealtime('tasks', 'UPDATE', stuckTask.id);
      }
    }

    const worker = await repo.upsertWorker({
      name: body.name,
      tools: body.tools,
      status: 'online',
    });
    await repo.updateWorker(worker.id, { current_task_id: null, current_task_ids: [] });

    // Bổ sung: khôi phục mọi phiếu IN_PROGRESS mồ côi (>12 phút không có worker online nào đang giữ)
    try {
      const onlineWorkers = existingList.filter(
        (w) =>
          w.id !== worker.id &&
          w.status !== 'offline' &&
          Date.now() - new Date(w.last_seen_at).getTime() <= 120_000
      );
      const heldIds = new Set<string>();
      for (const w of onlineWorkers) {
        if (w.current_task_id) heldIds.add(w.current_task_id);
        for (const tid of w.current_task_ids || []) heldIds.add(tid);
      }
      const orphanRes = await getPool().query<{ id: string }>(
        `SELECT id FROM public.tasks
          WHERE company_id = $1
            AND status = 'IN_PROGRESS'
            AND COALESCE(task_category, '') NOT IN ('zalo', 'email')
            AND LOWER(COALESCE(executor, '')) NOT IN ('zalo', 'email')
            AND updated_at < NOW() - INTERVAL '12 minutes'
          LIMIT 50`,
        [config.defaultCompanyId]
      );
      for (const row of orphanRes.rows) {
        if (heldIds.has(row.id)) continue;
        await repo.updateTask(row.id, { status: 'QUEUED' });
        await repo.addTaskLog({
          task_id: row.id,
          actor: body.name,
          action: 'WORKER_RECOVER_ORPHAN',
          note: 'Phát hiện phiếu chạy dở quá 12 phút sau deploy/restart — tự động trả về hàng đợi QUEUED.',
        });
        broadcastRealtime('tasks', 'UPDATE', row.id);
      }
    } catch {
      // bỏ qua nếu truy vấn phụ lỗi
    }

    const settings = await repo.getSettings();
    broadcastRealtime('workers', 'UPDATE', worker.id);

    const defaultAiConc = { claude: 4, codex: 4, gemini: 4, happywan: 2, flow: 1, antigravity: 1 };
    const openaiKey = settings.openai_enabled ? resolveOpenAiApiKey(settings) : '';
    const geminiKey = settings.gemini_enabled !== false ? resolveGeminiApiKey(settings) : '';
    res.json({
      data: { ...worker, current_task_id: null, current_task_ids: [] },
      settings: {
        worker_enabled: settings.worker_enabled ?? true,
        auto_ceo: settings.auto_ceo ?? true,
        max_rework: settings.max_rework ?? 2,
        max_concurrency: settings.max_concurrency ?? 4,
        ai_concurrency_limits: { ...defaultAiConc, ...(settings.ai_concurrency_limits || {}) },
        monitor_interval_minutes: settings.monitor_interval_minutes ?? 15,
        gateway_blocked: await getBlockedExecutors(settings.ai_gateway_limits).catch(() => []),
        direct_apis: {
          openai: openaiKey
            ? {
                api_key: openaiKey,
                model: settings.openai_model || 'gpt-4o-mini',
                base_url: settings.openai_base_url || 'https://api.openai.com/v1',
              }
            : null,
          gemini: geminiKey
            ? {
                api_key: geminiKey,
                model: settings.gemini_text_model || 'gemini-2.5-pro',
              }
            : null,
        },
      },
    });
  } catch (err) {
    next(err);
  }
});

// 2. Heartbeat every 30s
workerRouter.post('/heartbeat', async (req, res, next) => {
  try {
    const body = heartbeatSchema.parse(req.body);
    const settings = await repo.getSettings();
    const effectiveStatus =
      body.status ?? (settings.worker_enabled === false ? 'paused' : 'online');

    const patch: Record<string, unknown> = {
      last_seen_at: new Date().toISOString(),
      status: effectiveStatus,
    };
    if (body.tools !== undefined) patch.tools = body.tools;
    if (body.currentTaskId !== undefined) patch.current_task_id = body.currentTaskId;
    if (body.currentTaskIds !== undefined) {
      patch.current_task_ids = body.currentTaskIds;
      patch.current_task_id = body.currentTaskIds[0] ?? null;
    }

    const worker = await repo.updateWorker(body.workerId, patch);
    broadcastRealtime('workers', 'UPDATE', worker.id);
    const defaultAiConc = { claude: 4, codex: 4, gemini: 4, happywan: 2, flow: 1, antigravity: 1 };
    const openaiKey = settings.openai_enabled ? resolveOpenAiApiKey(settings) : '';
    const geminiKey = settings.gemini_enabled !== false ? resolveGeminiApiKey(settings) : '';
    res.json({
      data: worker,
      settings: {
        worker_enabled: settings.worker_enabled ?? true,
        auto_ceo: settings.auto_ceo ?? true,
        max_rework: settings.max_rework ?? 2,
        max_concurrency: settings.max_concurrency ?? 4,
        ai_concurrency_limits: { ...defaultAiConc, ...(settings.ai_concurrency_limits || {}) },
        monitor_interval_minutes: settings.monitor_interval_minutes ?? 15,
        gateway_blocked: await getBlockedExecutors(settings.ai_gateway_limits).catch(() => []),
        direct_apis: {
          openai: openaiKey
            ? {
                api_key: openaiKey,
                model: settings.openai_model || 'gpt-4o-mini',
                base_url: settings.openai_base_url || 'https://api.openai.com/v1',
              }
            : null,
          gemini: geminiKey
            ? {
                api_key: geminiKey,
                model: settings.gemini_text_model || 'gemini-2.5-pro',
              }
            : null,
        },
      },
    });
  } catch (err) {
    next(err);
  }
});

// 3. Atomic claim 1 QUEUED task (checks worker_enabled, depends_on COMPLETED, red approved, auto-routes code -> WAITING_ANTIGRAVITY)
workerRouter.post('/claim', async (req, res, next) => {
  try {
    const body = claimSchema.parse(req.body);
    const worker = await repo.getWorker(body.workerId);
    if (!worker) throw new AppError('Worker chưa đăng ký.', 404, 'WORKER_NOT_FOUND');

    const [agents, departments, knowledge, projects, upgrades] = await Promise.all([
      repo.listAgents(),
      repo.listDepartments(),
      repo.listKnowledge(),
      repo.listProjects(),
      repo.listProcessUpgrades('approved'),
    ]);

    let claimedTask: Task | null = null;
    if (body.codeOnly) {
      claimedTask = await repo.claimNextTask(worker.id, 'WAITING_ANTIGRAVITY');
      if (claimedTask && (claimedTask.executor !== 'antigravity' || claimedTask.task_category !== 'code')) {
        await repo.updateTask(claimedTask.id, { executor: 'antigravity', task_category: 'code' });
        claimedTask.executor = 'antigravity';
        claimedTask.task_category = 'code';
      }
    }

    // Luật Giám đốc (12/12): code giao Antigravity trước; Antigravity tắt/chờ quá lâu -> CEO giao ngược cho Claude trên VPS
    if (!claimedTask && !body.codeOnly && body.codeFallback) {
      const reason = await antigravityFallbackReason();
      if (reason) {
        const fb = await repo.claimNextTask(worker.id, 'WAITING_ANTIGRAVITY');
        if (fb) {
          await repo.updateTask(fb.id, { executor: 'claude', task_category: 'code' });
          fb.executor = 'claude';
          fb.task_category = 'code';
          await repo.addTaskLog({
            task_id: fb.id,
            actor: 'AI CEO',
            action: 'CODE_FALLBACK_CLAUDE',
            note: `${reason} → CEO chuyển phiếu code sang Claude trên VPS "${worker.name}" làm luôn (code, build, đẩy lên main như Antigravity) để việc không phải chờ.`,
          });
          broadcastRealtime('tasks', 'UPDATE', fb.id);
          claimedTask = fb;
        }
      }
    }

    if (body.autoExternal && !body.codeOnly) {
      const waiting = [
        ...(body.canCode ? await repo.listTasks({ status: 'WAITING_ANTIGRAVITY' }) : []),
        ...(await repo.listTasks({ status: 'WAITING_CHATGPT' })),
      ].filter((t) => t.task_category !== 'image');
      for (const t of waiting) {
        await repo.updateTask(t.id, { status: 'QUEUED' });
        await repo.addTaskLog({
          task_id: t.id,
          actor: worker.name,
          action: 'AUTO_EXTERNAL_REQUEUE',
          note: `Worker online "${worker.name}" tự nhận phiếu ${t.status === 'WAITING_ANTIGRAVITY' ? 'Antigravity' : 'ChatGPT'} để thực thi tự động.`,
        });
        broadcastRealtime('tasks', 'UPDATE', t.id);
      }
    }

    const emergencyActive = await isEmergencyStopActive();
    const skippedEmergencyIds: string[] = [];

    for (let guard = 0; guard < 5 && !body.codeOnly && !claimedTask; guard += 1) {
      const candidate = await repo.claimNextTask(worker.id);
      if (!candidate) break;
      if (skippedEmergencyIds.includes(candidate.id)) {
        await repo.updateTask(candidate.id, { status: 'QUEUED' });
        break;
      }

      const candAssignee = agents.find((a) => a.id === candidate.assignee_agent_id) || null;
      const candDept = candAssignee?.department_id
        ? departments.find((d) => d.id === candAssignee.department_id) || null
        : null;
      const candProj = projects.find((p) => p.id === candidate.project_id) || null;

      const routing = classifyTaskRouting({
        title: candidate.title,
        goal: candidate.goal,
        expected_output: candidate.expected_output,
        executor: candidate.executor,
        departmentCode: candDept?.code,
      });

      // Chế độ khẩn cấp: KHÔNG nhận thêm phiếu có hành động gửi/đăng ra ngoài; phiếu nội bộ vẫn chạy bình thường
      if (emergencyActive) {
        const ex = String(candidate.executor || '').toLowerCase();
        const cat = String(routing.category || '').toLowerCase();
        const isOutgoing =
          ex === 'zalo' ||
          ex === 'email' ||
          ex === 'facebook' ||
          ex === 'browser' ||
          cat === 'zalo' ||
          cat === 'email' ||
          cat === 'facebook' ||
          (candidate.autonomy === 'red' &&
            /(gui|dang|nhan|zalo|email|facebook|tiktok|youtube|quang cao)/i.test(
              normalizeViText(`${candidate.title} ${candidate.goal || ''}`)
            ));
        if (isOutgoing) {
          skippedEmergencyIds.push(candidate.id);
          await repo.updateTask(candidate.id, { status: 'QUEUED' });
          const freshWorker = await repo.getWorker(worker.id);
          const remaining = (freshWorker?.current_task_ids || []).filter((id) => id !== candidate.id);
          await repo.updateWorker(worker.id, {
            current_task_ids: remaining,
            current_task_id: remaining[0] ?? null,
          });
          broadcastRealtime('tasks', 'UPDATE', candidate.id);
          continue;
        }
      }

      if (
        body.autoExternal &&
        routing.category !== 'image' &&
        ((routing.shouldWaitAntigravity && body.canCode) || routing.shouldWaitChatgpt)
      ) {
        const autoExecutor = routing.shouldWaitAntigravity ? 'antigravity' : 'chatgpt';
        if (candidate.executor !== autoExecutor || candidate.task_category !== routing.category) {
          await repo.updateTask(candidate.id, { executor: autoExecutor, task_category: routing.category });
          candidate.executor = autoExecutor;
          candidate.task_category = routing.category;
        }
        claimedTask = candidate;
        break;
      }

      if (routing.shouldWaitAntigravity) {
        const docPath = writeAntigravityTaskFile(candidate, {
          projectName: candProj?.name,
          projectCode: candProj?.code,
          departmentName: candDept?.name,
          assigneeName: candAssignee?.name,
        });
        await repo.updateTask(candidate.id, {
          status: 'WAITING_ANTIGRAVITY',
          executor: 'antigravity',
          task_category: 'code',
          antigravity_doc_path: docPath,
        });
        await repo.addTaskLog({
          task_id: candidate.id,
          actor: worker.name,
          action: 'AUTO_ROUTE_ANTIGRAVITY',
          note: `Phiếu thuộc nhóm code/giao diện/backend → tự động chuyển Chờ Antigravity và tạo tệp ${docPath}.`,
        });
        const freshWorker = await repo.getWorker(worker.id);
        const remaining = (freshWorker?.current_task_ids || []).filter((id) => id !== candidate.id);
        await repo.updateWorker(worker.id, {
          current_task_ids: remaining,
          current_task_id: remaining[0] ?? null,
        });
        broadcastRealtime('tasks', 'UPDATE', candidate.id);
        continue;
      }

      if (routing.shouldWaitChatgpt) {
        const docPath = writeChatgptTaskFile(candidate, {
          projectName: candProj?.name,
          departmentName: candDept?.name,
          assigneeName: candAssignee?.name,
          isImage: routing.category === 'image',
        });
        await repo.updateTask(candidate.id, {
          status: 'WAITING_CHATGPT',
          executor: 'chatgpt',
          task_category: routing.category,
          antigravity_doc_path: docPath,
        });
        await repo.addTaskLog({
          task_id: candidate.id,
          actor: worker.name,
          action: 'AUTO_ROUTE_CHATGPT',
          note: `Phiếu content/hình ảnh → chuyển Chờ ChatGPT, tệp prompt ${docPath}.`,
        });
        const freshWorker2 = await repo.getWorker(worker.id);
        const remaining2 = (freshWorker2?.current_task_ids || []).filter((id) => id !== candidate.id);
        await repo.updateWorker(worker.id, {
          current_task_ids: remaining2,
          current_task_id: remaining2[0] ?? null,
        });
        broadcastRealtime('tasks', 'UPDATE', candidate.id);
        continue;
      }

      if (
        routing.category === 'zalo' &&
        (candidate.executor !== 'zalo' || candidate.task_category !== 'zalo')
      ) {
        await repo.updateTask(candidate.id, { executor: 'zalo', task_category: 'zalo' });
        candidate.executor = 'zalo';
        candidate.task_category = 'zalo';
      }

      if (
        routing.category === 'email' &&
        (candidate.executor !== 'email' || candidate.task_category !== 'email')
      ) {
        await repo.updateTask(candidate.id, { executor: 'email', task_category: 'email' });
        candidate.executor = 'email';
        candidate.task_category = 'email';
      }

      claimedTask = candidate;
      break;
    }

    if (!claimedTask) {
      res.json({ data: null });
      return;
    }

    const task = claimedTask;
    const [logs, prevRuns, projectTasksRaw] = await Promise.all([
      repo.listTaskLogs(task.id),
      repo.listTaskRuns(task.id),
      task.project_id ? repo.listTasks({ projectId: task.project_id }) : Promise.resolve([] as Task[]),
    ]);

    const assignee = agents.find((a) => a.id === task.assignee_agent_id) || null;
    const department = assignee?.department_id
      ? departments.find((d) => d.id === assignee.department_id) || null
      : null;
    const project = projects.find((p) => p.id === task.project_id) || null;

    const agentNameById = new Map(agents.map((a) => [a.id, a.name]));
    const projectTaskById = new Map(projectTasksRaw.map((t) => [t.id, t]));
    const projectTaskByCode = new Map(projectTasksRaw.map((t) => [t.code, t]));
    const uploadFilesCache = new Map<string, string[]>();

    // 1) Collect dependency_outputs for every task listed in task.depends_on
    const depRefs = Array.from(new Set((task.depends_on || []).filter(Boolean)));
    const depTasksResolved = await Promise.all(
      depRefs.map(async (depRef) => {
        const local = projectTaskById.get(depRef) || projectTaskByCode.get(depRef);
        if (local) return local;
        return repo.getTask(depRef);
      })
    );
    const dependency_outputs = depTasksResolved
      .filter((dep): dep is Task => Boolean(dep))
      .map((dep) => {
        const outputFiles = Array.from(
          new Set(
            (dep.output_files || [])
              .map((f) => resolveUploadFileUrl(f, dep.company_id || task.company_id, uploadFilesCache))
              .filter((url): url is string => Boolean(url))
          )
        );
        return {
          id: dep.id,
          code: dep.code,
          title: dep.title,
          status: dep.status,
          output_text: truncateText(dep.output_text || '', DEPENDENCY_OUTPUT_MAX_CHARS),
          output_files: outputFiles,
        };
      });

    // 1b) SG-023: ảnh/tệp Giám đốc đính kèm (tasks.input_files) — worker tải về inputs/ như tệp phụ thuộc.
    const inputRefs = Array.isArray(task.input_files) ? task.input_files.filter(Boolean) : [];
    if (inputRefs.length > 0) {
      dependency_outputs.unshift({
        id: `${task.id}-input`,
        code: 'DINH-KEM',
        title: 'Ảnh/tệp Giám đốc gửi kèm yêu cầu',
        status: 'COMPLETED' as TaskStatus,
        output_text:
          'Đây là ảnh/tệp gốc anh Hải đính kèm khi giao việc. BẮT BUỘC mở từng tệp trong thư mục inputs/ (ảnh: đọc bằng công cụ xem ảnh) và bám sát nội dung.',
        output_files: inputRefs.map((ref) => `/uploads/${ref}`),
      });
    }

    // 2) Collect compact project_tasks list for the same project (including short blocked reason)
    const blockedOrFailedTasks = projectTasksRaw.filter(
      (t) => t.status === 'BLOCKED' || t.status === 'FAILED'
    );
    const blockedLogsEntries = await Promise.all(
      blockedOrFailedTasks.map(async (t) => [t.id, await repo.listTaskLogs(t.id)] as const)
    );
    const blockedLogsByTaskId = new Map<string, TaskLog[]>(blockedLogsEntries);

    const project_tasks = [...projectTasksRaw]
      .sort((a, b) => compareTaskCode(a.code, b.code))
      .map((t) => ({
        id: t.id,
        code: t.code,
        title: t.title,
        status: t.status,
        assignee_name: t.assignee_agent_id ? agentNameById.get(t.assignee_agent_id) ?? null : null,
        due_date: t.due_date ?? null,
        rework_count: t.rework_count ?? 0,
        blocked_reason: extractShortBlockedReason(t, blockedLogsByTaskId.get(t.id) || []),
      }));

    const run = await repo.createTaskRun({
      task_id: task.id,
      worker_id: worker.id,
      executor: task.executor || 'auto',
      attempt: prevRuns.length + 1,
      status: 'running',
      prompt: '',
      output: '',
      error: '',
    });

    await repo.addTaskLog({
      task_id: task.id,
      actor: worker.name,
      action: 'WORKER_CLAIM',
      note: `Worker ${worker.name} nhận việc tự động (lần chạy #${run.attempt}) → IN_PROGRESS.`,
    });

    const rankedKnowledge = rankAndFilterKnowledge(knowledge, upgrades, {
      departmentCode: department?.code,
      taskCategory: task.task_category,
      projectId: task.project_id,
      limit: 8,
      queryText: `${task.title} ${task.goal ?? ''}`,
    });

    const relevantAssets = await assetRepo
      .findRelevant(`${task.title} ${task.goal ?? ''} ${project?.name ?? ''}`, 3)
      .catch(() => []);

    broadcastRealtime('tasks', 'UPDATE', task.id);
    broadcastRealtime('workers', 'UPDATE', worker.id);
    broadcastRealtime('task_runs', 'INSERT', run.id);

    res.json({
      data: {
        task: { ...task, assignee, department, project },
        run,
        logs,
        knowledge: rankedKnowledge,
        relevant_assets: relevantAssets,
        dependency_outputs,
        project_tasks,
      },
    });
  } catch (err) {
    next(err);
  }
});

// 4. Update task run prompt/executor or finish run
workerRouter.post('/runs/:id/finish', async (req, res, next) => {
  try {
    const body = finishRunSchema.parse(req.body);
    const updated = await repo.updateTaskRun(req.params.id, {
      status: body.status,
      output: body.output.slice(0, 8000),
      error: body.error.slice(0, 4000),
      finished_at: new Date().toISOString(),
    });
    broadcastRealtime('task_runs', 'UPDATE', updated.id);
    res.json({ data: updated });
  } catch (err) {
    next(err);
  }
});

workerRouter.patch('/runs/:id', async (req, res, next) => {
  try {
    const patchSchema = z.object({
      executor: z.string().optional(),
      prompt: z.string().optional(),
    });
    const body = patchSchema.parse(req.body);
    const updated = await repo.updateTaskRun(req.params.id, {
      ...(body.executor ? { executor: body.executor } : {}),
      ...(body.prompt ? { prompt: body.prompt.slice(0, 12000) } : {}),
    });
    res.json({ data: updated });
  } catch (err) {
    next(err);
  }
});

// 5. Submit output -> REVIEWING
workerRouter.post('/tasks/:id/submit', async (req, res, next) => {
  try {
    const task = await repo.getTask(req.params.id);
    if (!task) throw new AppError('Không tìm thấy phiếu công việc.', 404, 'NOT_FOUND');
    const body = submitSchema.parse(req.body);

    let actorName = body.actor || 'SocGO Worker';
    if (!body.actor && task.assignee_agent_id) {
      const a = await repo.getAgent(task.assignee_agent_id);
      if (a) actorName = a.name;
    }

    const updated = await repo.updateTask(task.id, {
      output_text: body.text,
      output_files: body.files.length > 0 ? [...new Set([...task.output_files, ...body.files])] : task.output_files,
      status: 'REVIEWING',
    });

    await repo.addTaskLog({
      task_id: task.id,
      actor: actorName,
      action: 'SUBMIT_OUTPUT',
      note: `Nộp kết quả và chuyển sang REVIEWING: ${body.text.slice(0, 160)}`,
    });

    broadcastRealtime('tasks', 'UPDATE', task.id);
    const output_hash = computeTaskOutputHash(updated);
    const runBinding = await resolveLatestTaskRunBinding(task.id);
    res.json({
      data: updated,
      output_hash,
      run_id: runBinding.latestRunId,
      attempt: runBinding.latestAttempt,
    });
  } catch (err) {
    next(err);
  }
});

// 6. Auto-review -> COMPLETED (+ lesson) OR REWORK (-> QUEUED) OR BLOCKED (+ yellow approval if > max_rework)
workerRouter.post('/tasks/:id/review', async (req, res, next) => {
  try {
    const task = await repo.getTask(req.params.id);
    if (!task) throw new AppError('Không tìm thấy phiếu công việc.', 404, 'NOT_FOUND');
    const body = reviewSchema.parse(req.body);
    const settings = await repo.getSettings();
    const maxRework = settings.max_rework ?? 2;

    if (body.pass) {
      // Step 07.3, 07.4 & 07.4a (C02, D02-5, H04): Fail-closed on DB error OR missing verified succeeded run_id/attempt!
      const expectedOutputHash = computeTaskOutputHash(task);
      const runBinding = await resolveLatestTaskRunBinding(task.id);
      if (!runBinding.ok) {
        const updated = await repo.updateTask(task.id, { status: 'BLOCKED' });
        await repo.addTaskLog({
          task_id: task.id,
          actor: body.actor,
          action: 'REVIEW_VERDICT_REJECTED',
          note: `Chặn nghiệm thu ĐẠT (${runBinding.reason_code || 'RUN_LOOKUP_ERROR'}): ${runBinding.message || 'Không xác minh được lượt thực thi hợp lệ.'}`,
        });
        broadcastRealtime('tasks', 'UPDATE', task.id);
        res.json({
          data: updated,
          verification: {
            passed: false,
            reason_code: runBinding.reason_code || 'RUN_LOOKUP_ERROR',
            recommended_status: 'BLOCKED',
            message: runBinding.message || 'Không xác minh được lượt thực thi hợp lệ.',
          },
        });
        return;
      }

      const verdictCheck = resolveReviewerVerdict(
        { pass: body.pass, note: body.note },
        {
          runOk: body.runOk,
          requireRunOk: true,
          timedOut: body.timedOut,
          outputHash: body.output_hash,
          expectedOutputHash,
          runId: body.run_id,
          expectedRunId: runBinding.latestRunId,
          attempt: body.attempt,
          expectedAttempt: runBinding.latestAttempt,
        },
      );
      if (!verdictCheck.pass) {
        const updated = await repo.updateTask(task.id, { status: 'BLOCKED' });
        await repo.addTaskLog({
          task_id: task.id,
          actor: body.actor,
          action: 'REVIEW_VERDICT_REJECTED',
          note: `Chặn nghiệm thu ĐẠT (${verdictCheck.reason_code}): ${verdictCheck.note}`,
        });
        broadcastRealtime('tasks', 'UPDATE', task.id);
        res.json({
          data: updated,
          verification: {
            passed: false,
            reason_code: verdictCheck.reason_code,
            recommended_status: 'BLOCKED',
            message: verdictCheck.note,
          },
        });
        return;
      }

      // Step 07.1, 07.3, 07.4 & 07.4a (H02): Shared authoritative evidence verification + approved manifest output_mode lock
      const outputMode = resolveTaskOutputMode(task);
      const channelCheck = await loadTaskChannelEvidencesForGate(task.id, outputMode);
      const evidence = verifyTaskCompletionEvidence(task, {
        channelEvidences: channelCheck.evidences,
        expectedTargets: channelCheck.expectedTargets,
        expectedTargetCount: channelCheck.expectedTargetCount,
        evidenceLookupError: channelCheck.lookupError,
        missingApprovalManifest: channelCheck.missingApprovalManifest,
        manifestOutputMode: channelCheck.manifestOutputMode,
      });
      if (!evidence.passed) {
        const nextStatus: TaskStatus = evidence.recommended_status === 'BLOCKED' ? 'BLOCKED' : 'REWORK';
        const updated = await repo.updateTask(task.id, { status: nextStatus });
        await repo.addTaskLog({
          task_id: task.id,
          actor: body.actor,
          action: 'REVIEW_EVIDENCE_FAILED',
          note: `Chặn nghiệm thu ĐẠT (${evidence.reason_code}): ${evidence.message}`,
        });
        broadcastRealtime('tasks', 'UPDATE', task.id);
        res.json({ data: updated, verification: evidence });
        return;
      }

      const updated = await repo.updateTask(task.id, { status: 'CEO_REVIEW' });
      await repo.addTaskLog({
        task_id: task.id,
        actor: body.actor,
        action: 'REVIEW_PASS',
        note: body.note
          ? `${body.note} → Chuyển sang Chờ CEO kiểm tra (CEO_REVIEW).`
          : 'AI Reviewer xác nhận đạt tiêu chí → Chờ CEO kiểm tra (CEO_REVIEW).',
      });

      let createdLesson = null;
      if (body.lesson && (settings.auto_learning ?? true)) {
        createdLesson = await saveTaskLesson(task, body.lesson, body.lesson.kind === 'speed' ? 'speed' : 'success').catch(
          () => null
        );
      }

      broadcastRealtime('tasks', 'UPDATE', task.id);
      broadcastRealtime('approvals', 'UPDATE');
      res.json({ data: updated, lesson: createdLesson });
      return;
    }

    // Fail review → luôn rút bài học tránh lỗi cho đúng AI/phòng/loại việc (tự học)
    if (settings.auto_learning ?? true) {
      const failLesson =
        body.lesson && body.lesson.kind !== 'success'
          ? body.lesson
          : body.note
          ? { title: `lỗi khi làm "${task.title.slice(0, 70)}"`, content: `Lần trước bị trả về vì: ${body.note.slice(0, 400)}. Lần sau kiểm tra kỹ điểm này trước khi nộp.` }
          : null;
      if (failLesson) await saveTaskLesson(task, failLesson, 'error').catch(() => null);
    }
    const nextReworkCount = task.rework_count + 1;
    let nextStatus: TaskStatus = 'REWORK';
    let createdApproval = null;

    if (nextReworkCount > maxRework) {
      nextStatus = 'BLOCKED';
      const updated = await repo.updateTask(task.id, {
        status: nextStatus,
        rework_count: nextReworkCount,
      });
      await repo.addTaskLog({
        task_id: task.id,
        actor: body.actor,
        action: 'REVIEW_MAX_REWORK_BLOCKED',
        note: `Vượt quá giới hạn làm lại (${nextReworkCount}/${maxRework}): ${body.note}`,
      });
      createdApproval = await repo.createApproval({
        project_id: task.project_id,
        task_id: task.id,
        title: `Cần anh xem: ${task.code} – ${task.title}`,
        content: `Phiếu ${task.code} đã làm lại ${nextReworkCount} lần (vượt mức tối đa ${maxRework}).\nLý do từ AI Reviewer: ${body.note}`,
        plan_version: nextReworkCount,
        level: 'yellow',
      });
      broadcastRealtime('tasks', 'UPDATE', task.id);
      broadcastRealtime('approvals', 'INSERT', createdApproval.id);
      res.json({ data: updated, approval: createdApproval });
      return;
    }

    // Within max_rework: record REWORK log, then re-queue if requested so Worker retries automatically
    await repo.updateTask(task.id, {
      status: 'REWORK',
      rework_count: nextReworkCount,
    });
    await repo.addTaskLog({
      task_id: task.id,
      actor: body.actor,
      action: 'REVIEW_REWORK',
      note: body.note || `Nghiệm thu chưa đạt (lần làm lại #${nextReworkCount}).`,
    });

    let finalTask = await repo.getTask(task.id);
    if (body.requeueOnRework) {
      const isCodeTask = task.task_category === 'code' || (task.executor || '').toLowerCase() === 'antigravity';
      const requeueStatus: TaskStatus = isCodeTask ? 'WAITING_ANTIGRAVITY' : 'QUEUED';
      finalTask = await repo.updateTask(task.id, { status: requeueStatus });
      await repo.addTaskLog({
        task_id: task.id,
        actor: 'SocGO Worker',
        action: 'REQUEUE_REWORK',
        note: `Đưa lại vào ${requeueStatus} để thực hiện sửa đổi lần #${nextReworkCount}.`,
      });
    }

    broadcastRealtime('tasks', 'UPDATE', task.id);
    res.json({ data: finalTask });
  } catch (err) {
    next(err);
  }
});

// 7. Block task (e.g. manual image generation required or unrecoverable error)
workerRouter.post('/tasks/:id/block', async (req, res, next) => {
  try {
    const task = await repo.getTask(req.params.id);
    if (!task) throw new AppError('Không tìm thấy phiếu công việc.', 404, 'NOT_FOUND');
    const body = blockSchema.parse(req.body);

    const updated = await repo.updateTask(task.id, {
      status: 'BLOCKED',
      output_text: body.reason,
    });
    await repo.addTaskLog({
      task_id: task.id,
      actor: body.actor,
      action: 'TASK_BLOCKED',
      note: body.reason,
    });

    let approval = null;
    if (body.createApproval) {
      approval = await repo.createApproval({
        project_id: task.project_id,
        task_id: task.id,
        title: body.approvalTitle || `Cần anh xem: ${task.code} – ${task.title}`,
        content: body.reason,
        plan_version: 1,
        level: 'yellow',
      });
      broadcastRealtime('approvals', 'INSERT', approval.id);
    }

    if (body.workerId) {
      const w = await repo.getWorker(body.workerId);
      const remaining = (w?.current_task_ids || []).filter((id) => id !== task.id);
      await repo.updateWorker(body.workerId, {
        current_task_ids: remaining,
        current_task_id: remaining[0] ?? null,
      });
      broadcastRealtime('workers', 'UPDATE', body.workerId);
    }

    broadcastRealtime('tasks', 'UPDATE', task.id);
    res.json({ data: updated, approval });
  } catch (err) {
    next(err);
  }
});

// 8. Release task back to QUEUED (graceful stop / timeout)
workerRouter.post('/tasks/:id/release', async (req, res, next) => {
  try {
    const task = await repo.getTask(req.params.id);
    if (!task) throw new AppError('Không tìm thấy phiếu công việc.', 404, 'NOT_FOUND');
    const body = releaseSchema.parse(req.body);

    if (task.status === 'IN_PROGRESS') {
      const isCodeTask = task.task_category === 'code' || (task.executor || '').toLowerCase() === 'antigravity';
      const releaseStatus: TaskStatus = isCodeTask ? 'WAITING_ANTIGRAVITY' : 'QUEUED';
      await repo.updateTask(task.id, { status: releaseStatus });
      await repo.addTaskLog({
        task_id: task.id,
        actor: 'SocGO Worker',
        action: 'WORKER_RELEASE',
        note: body.reason,
      });
      broadcastRealtime('tasks', 'UPDATE', task.id);
    }

    if (body.workerId) {
      const w = await repo.getWorker(body.workerId);
      const remaining = (w?.current_task_ids || []).filter((id) => id !== task.id);
      await repo.updateWorker(body.workerId, {
        current_task_ids: remaining,
        current_task_id: remaining[0] ?? null,
      });
      broadcastRealtime('workers', 'UPDATE', body.workerId);
    }

    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// 9a. Trả tin nhắn Giám đốc về hàng chờ (Worker dừng giữa chừng / AI hết hạn mức)
workerRouter.post('/ceo/release', async (req, res, next) => {
  try {
    const { messageId } = z.object({ messageId: z.string().uuid() }).parse(req.body);
    await getPool().query(
      `UPDATE public.ceo_messages SET status = 'new', claimed_at = NULL
       WHERE id = $1 AND sender = 'director' AND status = 'read'`,
      [messageId]
    );
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// 9. Claim next director message (status='new') for Auto-CEO planning
workerRouter.post('/ceo/claim', async (_req, res, next) => {
  try {
    // Tự hồi phục tin nhắn Giám đốc bị kẹt ở status='read' quá 90 giây (do worker restart/deploy giữa chừng)
    // mà chưa có tin CEO trả lời sau đó → trả về status='new' để AI CEO nhận lại và phản hồi ngay.
    await getPool()
      .query(
        `UPDATE public.ceo_messages m
            SET status = 'new', claimed_at = NULL
          WHERE m.sender = 'director'
            AND m.status = 'read'
            AND COALESCE(m.claimed_at, m.created_at) < NOW() - INTERVAL '90 seconds'
            AND m.created_at > NOW() - INTERVAL '2 hours'
            AND NOT EXISTS (
              SELECT 1 FROM public.ceo_messages r
               WHERE r.company_id = m.company_id
                 AND r.sender = 'ceo'
                 AND r.created_at >= m.created_at
            )`
      )
      .catch(() => {});

    const message = await repo.claimNextCeoMessage();
    if (!message) {
      res.json({ data: null });
      return;
    }

    // Gộp các tin nhắn Giám đốc gửi liên tiếp trong cùng luồng trong vòng 3 phút (vd: tin giao việc + "Làm ngay")
    // thành 1 yêu cầu duy nhất để tránh lệch mạch hoặc bốc nhầm đề xuất CEO cũ.
    try {
      const burstRes = await getPool().query<{ id: string; content: string; attachments: string[] | null }>(
        message.project_id
          ? `UPDATE public.ceo_messages
                SET status = 'read', claimed_at = NOW()
              WHERE id IN (
                SELECT id FROM public.ceo_messages
                 WHERE company_id = $1 AND sender = 'director' AND status = 'new'
                   AND id <> $2 AND project_id = $4
                   AND created_at >= $3::timestamptz - INTERVAL '3 minutes'
                   AND created_at <= $3::timestamptz + INTERVAL '3 minutes'
                 ORDER BY created_at ASC
                 LIMIT 5
              )
              RETURNING id, content, attachments`
          : `UPDATE public.ceo_messages
                SET status = 'read', claimed_at = NOW()
              WHERE id IN (
                SELECT id FROM public.ceo_messages
                 WHERE company_id = $1 AND sender = 'director' AND status = 'new'
                   AND id <> $2 AND project_id IS NULL
                   AND created_at >= $3::timestamptz - INTERVAL '3 minutes'
                   AND created_at <= $3::timestamptz + INTERVAL '3 minutes'
                 ORDER BY created_at ASC
                 LIMIT 5
              )
              RETURNING id, content, attachments`,
        message.project_id
          ? [message.company_id, message.id, message.created_at, message.project_id]
          : [message.company_id, message.id, message.created_at]
      );
      if (burstRes.rows.length > 0) {
        const extraTexts = burstRes.rows.map((r) => (r.content || '').trim()).filter(Boolean);
        if (extraTexts.length > 0) {
          message.content = [message.content, ...extraTexts].filter(Boolean).join('\n');
        }
        const extraAtts = burstRes.rows.flatMap((r) => (Array.isArray(r.attachments) ? r.attachments : []));
        if (extraAtts.length > 0) {
          message.attachments = [...(message.attachments || []), ...extraAtts];
        }
      }
    } catch {
      // Không để lỗi gộp tin phụ làm gián đoạn luồng chính
    }

    const [company, departments, agents, projects, knowledge, upgrades, crmSummary, zaloAccountsRaw, zaloFriendsRaw, zaloGroupsRaw, directoryEmailFacets, directoryPhoneFacets, socialAccountsRaw, settings] =
      await Promise.all([
        repo.getCompany(),
        repo.listDepartments(),
        repo.listAgents(),
        repo.listProjects(),
        repo.listKnowledge(),
        repo.listProcessUpgrades('approved'),
        crmRepo.getSummary().catch(() => null),
        zaloRepo.listAccounts().catch(() => []),
        zaloRepo.listFriends().catch(() => []),
        zaloRepo.listGroups().catch(() => []),
        getDirectoryEmailFacets().catch(() => null),
        getDirectoryPhoneFacets().catch(() => null),
        socialRepo.listAccounts().catch(() => []),
        repo.getSettings(),
      ]);

    const geminiKey = resolveGeminiApiKey(settings);
    const geminiConnected = Boolean(settings.gemini_enabled && geminiKey);
    const flowOnline = isFlowRunnerOnline(settings);
    const aiConnections = {
      geminiConnected: Boolean(settings.gemini_enabled && (geminiKey || flowOnline || settings.gemini_mode !== 'api')),
      geminiApiConfigured: geminiConnected,
      geminiMode: settings.gemini_mode || 'auto',
      geminiUrl: settings.gemini_url || 'https://gemini.google.com/app',
      geminiTextModel: settings.gemini_text_model || 'gemini-2.5-flash',
      geminiImageModel: settings.gemini_image_model || 'gemini-2.5-flash-image',
      geminiVideoModel: settings.gemini_video_model || 'veo-2.0-generate-001',
      flowEnabled: Boolean(settings.flow_enabled ?? true),
      flowOnline,
      flowConnected: Boolean(settings.flow_enabled || flowOnline || geminiConnected),
      flowMode: settings.flow_mode || 'auto',
      flowUrl: settings.flow_url || 'https://labs.google/fx/tools/flow',
    };

    const friendCountByAcc = new Map<string, number>();
    for (const f of zaloFriendsRaw) {
      friendCountByAcc.set(f.account_id, (friendCountByAcc.get(f.account_id) || 0) + 1);
    }
    const zaloAccounts = zaloAccountsRaw.map((a) => ({
      id: a.id,
      name: a.name,
      phone: a.phone || null,
      zalo_uid: a.zalo_id || null,
      status: a.status,
      enabled: a.enabled,
      daily_limit: a.daily_stranger_limit,
      sent_today: a.sent_today,
      friend_count: friendCountByAcc.get(a.id) ?? a.friends_count ?? 0,
    }));

    const accNameMap = new Map(zaloAccountsRaw.map((a) => [a.id, a.name]));
    const msgNorm = normalizeViText(message.content || '');
    const explicitGroupMatch = /nhom\s*(?:zalo\s*)?[:\-–]?\s*["'«“]?([^,.\n;?!'"»”]{2,80})/i.exec(msgNorm);
    const requestedGroupQuery = explicitGroupMatch
      ? explicitGroupMatch[1]
          .replace(/\b(noi dung|tin nhan|gui|nhan|cho|voi|truoc|tu|zalo)\b.*$/i, '')
          .trim()
      : '';
    const queryTokens = (requestedGroupQuery || msgNorm)
      .split(/\s+/)
      .filter((tok) => tok.length >= 2 && !['nhom', 'zalo', 'tuong', 'tac', 'chien', 'dich', 'cho', 'anh', 'dung', 'gui', 'tin', 'nhan', 'noi', 'dung'].includes(tok));

    const zaloGroups = zaloGroupsRaw
      .filter((g) => g.is_joined !== false && g.group_name)
      .map((g) => {
        const accName = accNameMap.get(g.account_id) || 'Zalo';
        const gn = normalizeViText(g.group_name || '').trim();
        const an = normalizeViText(accName).trim();
        let score = 0;
        if (requestedGroupQuery && gn === requestedGroupQuery) score += 200;
        else if (requestedGroupQuery && (gn.includes(requestedGroupQuery) || requestedGroupQuery.includes(gn))) score += 120;
        if (gn.length >= 3 && msgNorm.includes(gn)) score += 100;
        if (queryTokens.length > 0) {
          let hits = 0;
          for (const tok of queryTokens) {
            if (gn.includes(tok)) hits++;
          }
          if (hits > 0) score += hits * 25;
        }
        if (an.length >= 3 && msgNorm.includes(an)) score += 20;
        return {
          group_id: g.group_id,
          group_name: g.group_name,
          total_members: g.total_members || 0,
          account_name: accName,
          _score: score,
        };
      })
      .sort((a, b) => b._score - a._score || b.total_members - a.total_members)
      .slice(0, 30)
      .map(({ _score: _ignored, ...rest }) => rest);

    const rankedKnowledge = rankAndFilterKnowledge(knowledge, upgrades, {
      projectId: message.project_id,
      limit: 10,
      queryText: message.content,
    });

    // Tầng 1 (Working Memory): 12 tin gần nhất trong cùng luồng, lọc bỏ cảnh báo giám sát để giữ mạch hội thoại sạch
    const [recentMessages, ceoMemory] = await Promise.all([
      getPool()
        .query<{ sender: string; content: string; created_at: string; attachments: string[] | null; has_plan: boolean }>(
          message.project_id
            ? `SELECT sender, LEFT(content, 600) AS content, created_at, attachments, (plan_data IS NOT NULL) AS has_plan
                 FROM public.ceo_messages
                WHERE company_id = $1 AND id <> $2 AND project_id = $4
                  AND created_at <= $3
                  AND content NOT LIKE '⚠️%'
                ORDER BY created_at DESC
                LIMIT 12`
            : `SELECT sender, LEFT(content, 600) AS content, created_at, attachments, (plan_data IS NOT NULL) AS has_plan
                 FROM public.ceo_messages
                WHERE company_id = $1 AND id <> $2 AND project_id IS NULL
                  AND created_at <= $3
                  AND content NOT LIKE '⚠️%'
                ORDER BY created_at DESC
                LIMIT 12`,
          message.project_id
            ? [message.company_id, message.id, message.created_at, message.project_id]
            : [message.company_id, message.id, message.created_at]
        )
        .then((r) => r.rows.reverse())
        .catch(() => []),
      buildCeoMemoryContext({
        companyId: message.company_id,
        projectId: message.project_id,
        queryText: message.content || '',
      }).catch(() => null),
    ]);

    // Đính kèm danh sách tệp đầu ra gần nhất của từng dự án để AI CEO trả lời ngay khi Giám đốc hỏi "file PDF đâu?"
    const recentOutputsRes = await getPool()
      .query<{ project_id: string; output_files: string[] | null }>(
        `SELECT project_id, output_files
           FROM public.tasks
          WHERE company_id = $1
            AND output_files IS NOT NULL
            AND array_length(output_files, 1) > 0
          ORDER BY updated_at DESC
          LIMIT 80`,
        [message.company_id]
      )
      .then((r) => r.rows)
      .catch(() => []);
    const filesByProject = new Map<string, string[]>();
    for (const row of recentOutputsRes) {
      if (!row.project_id || !Array.isArray(row.output_files)) continue;
      const list = filesByProject.get(row.project_id) || [];
      for (const f of row.output_files) {
        if (f && !list.includes(f) && list.length < 4) list.push(f);
      }
      filesByProject.set(row.project_id, list);
    }
    const enrichedProjects = projects.map((p) => ({
      ...p,
      output_files: filesByProject.get(p.id) || [],
    }));

    broadcastRealtime('ceo_messages', 'UPDATE', message.id);
    // SG-023: đường dẫn tệp đính kèm thật để Worker CEO tải về và xem.
    // Tin hiện tại không có tệp (vd anh chỉ trả lời deadline) → lấy tệp của tin giao việc gốc ngay trước đó.
    let attSource: { attachments: string[]; created_at: string } = message;
    if (!message.attachments || message.attachments.length === 0) {
      for (const m of [...recentMessages].reverse()) {
        if (m.sender === 'ceo' && m.has_plan) break;
        if (m.sender === 'director' && Array.isArray(m.attachments) && m.attachments.length > 0) {
          attSource = { attachments: m.attachments, created_at: m.created_at };
          break;
        }
      }
    }
    const attachment_files = resolveUploadRefs(message.company_id, attSource.attachments, attSource.created_at).map(
      (f) => ({ name: f.name, url: f.url, size: f.size })
    );
    const [agentScores, recurringTasks, enabledTemplates, relevantAssets, emergencyStatus] = await Promise.all([
      getAllAgentScores().catch(() => []),
      recurringRepo.list().catch(() => []),
      templateRepo.list(true).catch(() => []),
      assetRepo.findRelevant(message.content, 6).catch(() => []),
      getEmergencyStatus().catch(() => null),
    ]);
    res.json({
      data: {
        message: { ...message, attachment_files },
        context: {
          company,
          departments,
          agents,
          agentScores: agentScores.map((s) => ({
            agent_name: s.agent_name,
            department_name: s.department_name,
            total_score: s.total_score,
            tier: s.tier,
            first_pass_rate: s.first_pass_rate,
            speed_score: s.speed_score,
            avg_rework: s.avg_rework,
            completed_count: s.completed_count,
          })),
          recurringTasks: recurringTasks.map((rt) => ({
            id: rt.id,
            title: rt.title,
            assignee_label: rt.assignee_label,
            frequency: rt.frequency,
            days_of_week: rt.days_of_week,
            day_of_month: rt.day_of_month,
            run_time: rt.run_time,
            enabled: rt.enabled,
            next_run_at: rt.next_run_at,
          })),
          templates: enabledTemplates.map((tpl) => ({
            id: tpl.id,
            code: tpl.code,
            name: tpl.name,
            category: tpl.category,
            required_vars: tpl.required_vars,
          })),
          relevantAssets,
          emergencyStatus: emergencyStatus
            ? {
                active: emergencyStatus.active,
                reason: emergencyStatus.reason,
                paused_count: emergencyStatus.paused_items.length,
              }
            : { active: false, reason: '', paused_count: 0 },
          projects: enrichedProjects,
          knowledge: rankedKnowledge,
          crmCategories: crmSummary?.by_category || [],
          zaloAccounts,
          zaloGroups,
          directoryEmailFacets,
          directoryPhoneFacets,
          socialChannels: socialAccountsRaw
            .filter((s) => Boolean(s.name || s.profile_url))
            .map((s) => ({
              platform: s.platform,
              name: s.name,
              url: s.profile_url || '',
            })),
          aiConnections,
          ceoMemory,
          recentMessages: recentMessages.map((m) => ({ sender: m.sender, content: m.content, created_at: m.created_at })),
          today: new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10),
        },
      },
    });
  } catch (err) {
    next(err);
  }
});

// 10. Auto-CEO posts reply + plan (with tasks[]) + red approval
workerRouter.post('/ceo/reply', async (req, res, next) => {
  try {
    const body = ceoReplySchema.parse(req.body);
    let planData: PlanPayload | null = null;
    let approval = null;

    // Việc nhanh (truyện vui, thơ, trả lời ngắn cho Giám đốc): chỉ phiếu nội bộ an toàn → tự duyệt ngay,
    // không giao "browser"/gửi tin/đọc giọng nói; kết quả đầy đủ được đưa thẳng vào chat CEO khi nghiệm thu.
    const quickTasks = body.plan?.quick ? (body.plan.tasks || []).filter((t) => isQuickSafeTask(t)) : [];
    const isQuick = Boolean(body.plan?.quick) && quickTasks.length > 0;

    if (body.plan) {
      planData = {
        code: body.plan.code || `KH-${String(Math.floor(100 + Math.random() * 899))}`,
        title: body.plan.title,
        goal: body.plan.goal || '',
        level: 'red',
        allocations: body.plan.allocations || [],
        tasks: isQuick
          ? quickTasks.slice(0, 2).map((t, i) => ({
              ...t,
              autonomy: 'green' as const,
              executor: t.executor && ['chatgpt', 'gemini', 'claude', 'codex'].includes(t.executor.toLowerCase()) ? t.executor : 'claude',
              tools: Array.from(new Set([...(t.tools || []), QUICK_REPLY_TOOL])),
              depends_on_index: (t.depends_on_index || []).filter((d) => d < i),
            }))
          : (body.plan.tasks || []).map((t, i, arr) => {
              if (isFacebookPagePostTask(t)) {
                const existingDeps = (t.depends_on_index || []).filter((d) => d >= 0 && d < i);
                const autoDeps =
                  existingDeps.length > 0
                    ? existingDeps
                    : arr
                        .map((prev, idx) => ({ prev, idx }))
                        .filter(({ prev, idx }) => idx < i && !isFacebookPagePostTask(prev))
                        .map(({ idx }) => idx);
                return {
                  ...t,
                  executor: 'facebook',
                  autonomy: 'red' as const,
                  depends_on_index: autoDeps,
                };
              }
              return t;
            }),
        ...(isQuick ? { quick: true } : {}),
        ...(body.plan.due_date ? { due_date: body.plan.due_date } : {}),
        ...(body.plan.project_code ? { project_code: body.plan.project_code } : {}),
        ...(body.plan.separate ? { separate: true } : {}),
      };

      const approvalContent = [
        planData.goal,
        ...(planData.allocations || []).map(
          (a) => `• ${a.department}: ${a.summary}${a.timeline ? ` (${a.timeline})` : ''}`
        ),
        planData.tasks && planData.tasks.length > 0
          ? `\nDanh sách ${planData.tasks.length} phiếu sẽ tự động tạo sau khi anh duyệt:\n` +
            planData.tasks
              .map(
                (t, idx) =>
                  `${idx + 1}. [${(t.autonomy || 'green').toUpperCase()}] ${t.title} — ${t.assignee_name || t.department || 'AI'} (${t.executor || 'auto'})`
              )
              .join('\n')
          : '',
      ]
        .filter(Boolean)
        .join('\n');

      approval = await repo.createApproval({
        project_id: body.projectId ?? null,
        task_id: null,
        title: planData.title,
        content: approvalContent || body.text,
        plan_version: 1,
        level: 'red',
      });
    }

    // Handle recurring task action from CEO (create / pause / resume / reschedule / delete)
    if (body.recurring_action) {
      const ra = body.recurring_action;
      try {
        const [allAgents, allDepts, allRec] = await Promise.all([
          repo.listAgents(),
          repo.listDepartments(),
          recurringRepo.list(),
        ]);
        const normText = (v: string) =>
          (v || '')
            .toLowerCase()
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .replace(/đ/g, 'd')
            .trim();

        const matchedDept = ra.department
          ? allDepts.find((d) => normText(d.name).includes(normText(ra.department!)) || normText(d.code) === normText(ra.department!))
          : undefined;
        const matchedAgent = ra.assignee_name
          ? allAgents.find((a) => normText(a.name).includes(normText(ra.assignee_name!)))
          : undefined;
        const findTargetRec = () => {
          if (ra.id) return allRec.find((x) => x.id === ra.id);
          const q = normText(ra.match_title || ra.title || '');
          if (!q) return undefined;
          return allRec.find((x) => normText(x.title).includes(q) || q.includes(normText(x.title)));
        };

        if (ra.action === 'create' && ra.title?.trim()) {
          await recurringRepo.create({
            title: ra.title.trim(),
            description: ra.description || '',
            department_id: matchedDept?.id || matchedAgent?.department_id || null,
            agent_id: matchedAgent?.id || null,
            frequency: ra.frequency || 'weekly',
            days_of_week: ra.days_of_week || [1],
            day_of_month: ra.day_of_month ?? null,
            run_time: ra.run_time || '08:00',
            start_date: ra.start_date,
            end_date: ra.end_date ?? null,
            enabled: true,
            created_by: 'ceo',
          });
        } else {
          const target = findTargetRec();
          if (target) {
            if (ra.action === 'pause') await recurringRepo.update(target.id, { enabled: false });
            else if (ra.action === 'resume') await recurringRepo.update(target.id, { enabled: true });
            else if (ra.action === 'delete') await recurringRepo.delete(target.id);
            else if (ra.action === 'reschedule') {
              await recurringRepo.update(target.id, {
                ...(ra.title ? { title: ra.title } : {}),
                ...(ra.description ? { description: ra.description } : {}),
                ...(ra.frequency ? { frequency: ra.frequency } : {}),
                ...(ra.days_of_week ? { days_of_week: ra.days_of_week } : {}),
                ...(ra.day_of_month !== undefined ? { day_of_month: ra.day_of_month } : {}),
                ...(ra.run_time ? { run_time: ra.run_time } : {}),
                ...(ra.start_date ? { start_date: ra.start_date } : {}),
                ...(ra.end_date !== undefined ? { end_date: ra.end_date } : {}),
                enabled: true,
              });
            }
          }
        }
      } catch (recErr) {
        console.warn('[worker/ceo/reply] Không thực thi được recurring_action từ CEO:', recErr instanceof Error ? recErr.message : String(recErr));
      }
    }

    // Record improvement lesson if CEO flagged an AI scoring < 60
    if (body.improvement_lesson?.title && body.improvement_lesson?.content) {
      try {
        await repo.createKnowledge({
          project_id: null,
          layer: 'agent',
          title: body.improvement_lesson.title.slice(0, 180),
          content: `[Bài học cải thiện cho ${body.improvement_lesson.agent_name}] ${body.improvement_lesson.content}`,
          tags: ['cham-diem-ai', 'cai-thien', body.improvement_lesson.agent_name],
          version: 1,
          verified: true,
          department_code: null,
          task_category: null,
          usage_score: 2,
        });
      } catch {
        // non-blocking
      }
    }

    let finalText = body.text;
    let templateProjectId: string | null = null;

    if (body.emergency_action) {
      try {
        if (body.emergency_action.action === 'stop') {
          const st = await triggerEmergencyStop('AI CEO (theo lệnh Giám đốc)', body.emergency_action.reason || 'Giám đốc yêu cầu dừng khẩn cấp');
          const lines = st.paused_items.map((it, i) => `${i + 1}. **${it.title}** (${it.detail})`).join('\n');
          finalText = `${finalText}\n\n🚨 **Đã bật Chế độ dừng khẩn cấp (${st.paused_items.length} mục đã tạm dừng):**\n${lines || '• Không có mục đang chạy.'}`;
        } else if (body.emergency_action.action === 'resume') {
          const resR = await resumeEmergencyStop('AI CEO (theo lệnh Giám đốc)', {
            ids: [],
            resumeAll: Boolean(body.emergency_action.resume_all),
          });
          finalText = `${finalText}\n\n✅ **Đã tắt Chế độ dừng khẩn cấp.** ${
            resR.resumed.length > 0
              ? `Đã chạy lại ${resR.resumed.length} mục.`
              : `Còn ${resR.status.paused_items.length} mục tạm dừng chờ anh chọn chạy lại trên thanh đầu trang.`
          }`;
        }
      } catch (err) {
        finalText = `${finalText}\n\n⚠️ Lỗi chế độ khẩn cấp: ${err instanceof Error ? err.message : ''}`;
      }
    }

    if (body.template_action) {
      const ta = body.template_action;
      try {
        if (ta.action === 'run') {
          const tpl = ta.template_id
            ? await templateRepo.getById(ta.template_id)
            : ta.code
              ? await templateRepo.getByCode(ta.code)
              : null;
          if (!tpl) {
            finalText = `${finalText}\n\n_(Không tìm thấy mẫu việc "${ta.code || ta.template_id || ''}".)_`;
          } else {
            const vars: Record<string, string> = {};
            for (const [k, v] of Object.entries(ta.variables || {})) {
              if (v !== undefined && v !== null) vars[k] = String(v);
            }
            let sourceDirectorText = '';
            if (body.messageId) {
              sourceDirectorText = await getPool()
                .query<{ content: string }>(`SELECT content FROM public.ceo_messages WHERE id = $1 LIMIT 1`, [body.messageId])
                .then((r) => r.rows[0]?.content || '')
                .catch(() => '');
            }
            const ran = await templateRepo.runTemplate(tpl.id, {
              bien: vars,
              han_chot: ta.due_date || null,
              yeu_cau_goc: sourceDirectorText || finalText.slice(0, 300),
            });
            templateProjectId = ran.project.id;
            const summaryLine = `Đã tự tạo dự án **${ran.project.code} — ${ran.project.name}** theo mẫu **${tpl.code}** (${ran.tasks.length} phiếu, đã tự duyệt & đưa vào hàng đợi).`;
            if (!finalText.includes(ran.project.code)) {
              finalText = `${finalText}\n\n${summaryLine}`;
            }
          }
        } else if (ta.action === 'save' && ta.name) {
          const code = (ta.code || ta.name.replace(/[^A-Za-z0-9]+/g, '_').toUpperCase().slice(0, 24) || 'MAU_MOI');
          const created = await templateRepo.create({
            code,
            name: ta.name,
            description: ta.description || '',
            category: ta.category || 'khac',
            estimated_minutes: ta.estimated_minutes || 30,
            required_vars: ta.required_vars || ['chu_de'],
            steps: Array.isArray(ta.steps) && ta.steps.length > 0
              ? ta.steps.map((s: Record<string, unknown>) => ({
                  title: String(s.title || 'Thực hiện công việc'),
                  department: s.department ? String(s.department) : undefined,
                  assignee_name: s.assignee_name ? String(s.assignee_name) : undefined,
                  executor: s.executor ? String(s.executor) : undefined,
                  prompt_template: String(s.prompt_template || s.goal || 'Thực hiện theo {chu_de}'),
                  depends_on_index: Array.isArray(s.depends_on_index) ? s.depends_on_index.map(Number) : [],
                }))
              : [
                  {
                    title: ta.name,
                    prompt_template: ta.description || 'Thực hiện theo {chu_de}',
                    depends_on_index: [],
                  },
                ],
          });
          finalText = `${finalText}\n\nĐã lưu mẫu việc **${created.code} — ${created.name}** vào mục Mẫu việc.`;
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Lỗi khi chạy mẫu việc.';
        finalText = `${finalText}\n\n⚠️ ${msg}`;
      }
    }

    // Tự động thu thập link file (/uploads/...) trong nội dung trả lời hoặc tệp đầu ra của dự án liên quan để hiện thẻ xem/tải PDF ngay trên khung chat
    const replyAttachments: string[] = [];
    for (const m of String(finalText || '').matchAll(
      /\/uploads\/[^\s)"'<>\]]+\.(?:mp4|webm|mov|m4v|png|jpe?g|gif|webp|pdf|docx?|xlsx?|pptx?|csv|zip|txt|md)/gi
    )) {
      if (!replyAttachments.includes(m[0])) replyAttachments.push(m[0]);
    }
    const mentionedPrjCodes = Array.from(new Set(String(finalText || '').match(/\bPRJ-\d+\b/gi) || []));
    const effectiveProjectId = templateProjectId ?? body.projectId ?? null;
    if (effectiveProjectId || mentionedPrjCodes.length > 0) {
      try {
        const allPrjs = await repo.listProjects();
        const targetPrjIds = new Set<string>();
        if (effectiveProjectId) targetPrjIds.add(effectiveProjectId);
        for (const code of mentionedPrjCodes) {
          const found = allPrjs.find((p) => p.code.toUpperCase() === code.toUpperCase());
          if (found) targetPrjIds.add(found.id);
        }
        const uploadCache = new Map<string, string[]>();
        for (const pid of targetPrjIds) {
          const pTasks = await repo.listTasks({ projectId: pid });
          for (const t of pTasks) {
            for (const f of t.output_files || []) {
              const resolved = resolveUploadFileUrl(f, t.company_id || config.defaultCompanyId, uploadCache);
              if (resolved && !replyAttachments.includes(resolved)) replyAttachments.push(resolved);
            }
          }
        }
      } catch {
        // non-blocking
      }
    }

    const message = await repo.createCeoMessage({
      project_id: effectiveProjectId,
      sender: 'ceo',
      content: finalText,
      attachments: replyAttachments.slice(0, 10),
      status: 'done',
      plan_data: planData,
      approval_id: approval?.id ?? null,
    });
    if (body.messageId) {
      await getPool()
        .query(
          `UPDATE public.ceo_messages
              SET status = 'done',
                  project_id = COALESCE(project_id, $2)
            WHERE id = $1 AND sender = 'director'`,
          [body.messageId, effectiveProjectId]
        )
        .catch(() => {});
    }
    if (approval) {
      let didAuto = false;
      if (isQuick) {
        didAuto = await decideApproval(
          approval.id,
          'approved',
          'Việc nhanh nội bộ (mức xanh) — hệ thống tự duyệt ngay để AI Content làm luôn, kết quả gửi thẳng vào chat CEO.'
        )
          .then(() => true)
          .catch(() => false);
      }
      if (!didAuto) didAuto = await autoApproveIfFullMode(approval.id);
      if (didAuto) {
        approval = { ...approval, status: 'approved' };
      } else {
        broadcastRealtime('approvals', 'INSERT', approval.id);
      }
    }
    broadcastRealtime('ceo_messages', 'INSERT', message.id);

    res.status(201).json({ data: { ...message, approval } });
  } catch (err) {
    next(err);
  }
});

// 11. Upload workspace files to server uploads storage
workerRouter.post('/uploads', upload.array('files', 10), async (req, res, next) => {
  try {
    const files = req.files as Express.Multer.File[] | undefined;
    if (!files || files.length === 0) {
      throw new AppError('Chưa có tệp nào được tải lên.', 400, 'NO_FILES');
    }
    const uploaded = await Promise.all(
      files.map((f) => repo.uploadFile(f.originalname, f.buffer, f.mimetype))
    );
    res.status(201).json({ data: uploaded });
  } catch (err) {
    next(err);
  }
});

// 11b. Download uploaded files for Worker (authenticated via x-worker-token)
workerRouter.use('/uploads', express.static(config.uploadsDir, { dotfiles: 'deny', index: false }));

// 12. CEO Batch Review Claim (when all worker-executable tasks in a plan batch reach CEO_REVIEW/done)
workerRouter.post('/ceo-review/claim', async (_req, res, next) => {
  try {
    const now = Date.now();
    for (const [k, ts] of activeCeoReviewGroups.entries()) {
      if (now - ts > 180_000) activeCeoReviewGroups.delete(k);
    }

    const [tasks, projects, agents, departments, knowledge, upgrades] = await Promise.all([
      repo.listTasks(),
      repo.listProjects(),
      repo.listAgents(),
      repo.listDepartments(),
      repo.listKnowledge(),
      repo.listProcessUpgrades('approved'),
    ]);

    // NEW/BLOCKED = phiếu đang được để riêng, không tính là "đang chạy" (SG-028: tránh kẹt vĩnh viễn).
    const activeWaitStatuses = new Set([
      'PLANNING',
      'PENDING_APPROVAL',
      'QUEUED',
      'IN_PROGRESS',
      'REVIEWING',
      'REWORK',
    ]);

    // Phiếu đã nộp (REVIEWING) mà không có AI Reviewer nào chấm sau 10 phút (worker khởi động lại, kết quả nộp
    // ngoài luồng…) → chuyển thẳng CEO kiểm tra để việc không nằm im (12/12: SG-051 có 2 MP4 mà kẹt ở Kiểm tra).
    for (const t of tasks) {
      if (t.status !== 'REVIEWING') continue;
      const since = new Date(t.updated_at).getTime();
      if (!Number.isFinite(since) || now - since < 10 * 60_000) continue;
      const hasOutput = Boolean((t.output_text || '').trim()) || (t.output_files || []).length > 0;
      if (!hasOutput) continue;
      await repo.updateTask(t.id, { status: 'CEO_REVIEW' });
      await repo.addTaskLog({
        task_id: t.id,
        actor: 'AI CEO',
        action: 'REVIEW_STALE_TO_CEO',
        note: 'Kết quả đã nộp hơn 10 phút mà chưa được AI Reviewer chấm → chuyển CEO kiểm tra tổng thể.',
      });
      t.status = 'CEO_REVIEW';
      broadcastRealtime('tasks', 'UPDATE', t.id);
    }

    const groups = new Map<string, Task[]>();
    for (const t of tasks) {
      // Mã kế hoạch (KH-xxx) do CEO tự đặt có thể trùng giữa các dự án → luôn nhóm theo cả dự án,
      // nếu không phiếu dự án này phải chờ phiếu kẹt của dự án khác (12/12: SG-055 chờ SG-049).
      const key = t.plan_code ? `plan:${t.project_id}:${t.plan_code}` : `project:${t.project_id}`;
      const arr = groups.get(key) || [];
      arr.push(t);
      groups.set(key, arr);
    }

    let selectedKey: string | null = null;
    let selectedTasks: Task[] = [];
    for (const [key, list] of groups.entries()) {
      if (activeCeoReviewGroups.has(key)) continue;
      const hasCeoReview = list.some((t) => t.status === 'CEO_REVIEW');
      if (!hasCeoReview) continue;
      // Phiếu phụ thuộc (trực tiếp/gián tiếp) vào phiếu đang chờ CEO duyệt thì không thể chạy xong trước
      // khi CEO duyệt → không được tính là "đang chạy", nếu không sẽ kẹt vòng tròn (SG-028).
      const byId = new Map(tasks.map((t) => [t.id, t]));
      const waitsOnReview = (t: Task, seen = new Set<string>()): boolean => {
        for (const depId of t.depends_on || []) {
          if (seen.has(depId)) continue;
          seen.add(depId);
          const dep = byId.get(depId);
          if (!dep) continue;
          if (dep.status === 'CEO_REVIEW') return true;
          if (dep.status !== 'COMPLETED' && waitsOnReview(dep, seen)) return true;
        }
        return false;
      };
      const stillRunning = list.some((t) => activeWaitStatuses.has(t.status) && !waitsOnReview(t));
      // Phiếu đã chờ CEO duyệt quá 60 phút thì duyệt luôn, không chờ cả nhóm.
      const longWaiting = list.some((t) => {
        if (t.status !== 'CEO_REVIEW') return false;
        const since = new Date((t as { status_changed_at?: string | null }).status_changed_at || t.updated_at).getTime();
        return Number.isFinite(since) && now - since > 60 * 60_000;
      });
      if (stillRunning && !longWaiting) continue;
      selectedKey = key;
      selectedTasks = list;
      break;
    }

    if (!selectedKey) {
      res.json({ data: null });
      return;
    }

    activeCeoReviewGroups.set(selectedKey, now);
    const agentMap = new Map(agents.map((a) => [a.id, a]));
    const deptMap = new Map(departments.map((d) => [d.id, d]));
    const sample = selectedTasks[0];
    const project = projects.find((p) => p.id === sample.project_id) || null;
    const planCode = sample.plan_code || null;

    const enrich = (t: Task) => {
      const assignee = t.assignee_agent_id ? agentMap.get(t.assignee_agent_id) || null : null;
      const department = assignee?.department_id ? deptMap.get(assignee.department_id) || null : null;
      return {
        ...t,
        assignee_name: assignee?.name || 'AI',
        department_code: department?.code || null,
        department_name: department?.name || null,
        output_hash: computeTaskOutputHash(t),
      };
    };

    const reviewTasks = await Promise.all(
      selectedTasks
        .filter((t) => t.status === 'CEO_REVIEW')
        .map(async (t) => {
          const runBinding = await resolveLatestTaskRunBinding(t.id);
          return {
            ...enrich(t),
            latest_run_id: runBinding.latestRunId,
            latest_attempt: runBinding.latestAttempt,
          };
        }),
    );
    const siblingTasks = selectedTasks.filter((t) => t.status !== 'CEO_REVIEW').map(enrich);
    const rankedKnowledge = rankAndFilterKnowledge(knowledge, upgrades, {
      projectId: sample.project_id,
      limit: 8,
    });

    res.json({
      data: {
        groupKey: selectedKey,
        planCode,
        project,
        tasks: reviewTasks,
        siblingTasks,
        knowledge: rankedKnowledge,
      },
    });
  } catch (err) {
    next(err);
  }
});

const ceoBatchSubmitSchema = z.object({
  groupKey: z.string().min(1),
  planCode: z.string().nullable().optional(),
  projectId: z.string().uuid().nullable().optional(),
  runOk: z.boolean().optional(),
  timedOut: z.boolean().optional(),
  decisions: z
    .array(
      z.object({
        task_id: z.string().uuid(),
        decision: z.enum(['approve', 'rework']),
        reason: z.string().optional().default(''),
        output_hash: z.string().optional(),
        run_id: z.string().optional(),
        attempt: z.number().int().min(1).optional(),
      })
    )
    .default([]),
  director_report: z.string().trim().min(1),
  retrospective: z
    .object({
      title: z.string().min(1),
      summary: z.string().min(1),
      department_code: z.string().nullable().optional(),
      tags: z.array(z.string()).optional().default([]),
      upgrades: z
        .array(
          z.object({
            title: z.string().min(1),
            category: z.enum(['prompt', 'criteria', 'routing', 'process', 'executor']).optional().default('process'),
            department_code: z.string().nullable().optional(),
            current_behavior: z.string().optional().default(''),
            proposed_change: z.string().min(1),
            expected_impact: z.string().optional().default(''),
          })
        )
        .optional()
        .default([]),
    })
    .nullable()
    .optional(),
  recurring_action: z
    .object({
      action: z.enum(['create', 'pause', 'resume', 'reschedule', 'delete']),
      id: z.string().uuid().optional(),
      match_title: z.string().optional(),
      title: z.string().optional(),
      description: z.string().optional(),
      department: z.string().optional(),
      assignee_name: z.string().optional(),
      frequency: z.enum(['daily', 'weekly', 'monthly']).optional(),
      days_of_week: z.array(z.number().int().min(1).max(7)).optional(),
      day_of_month: z.number().int().min(1).max(31).optional(),
      run_time: z.string().optional(),
      start_date: z.string().optional(),
      end_date: z.string().nullable().optional(),
    })
    .nullable()
    .optional(),
  improvement_lesson: z
    .object({
      agent_name: z.string(),
      title: z.string(),
      content: z.string(),
    })
    .nullable()
    .optional(),
  template_action: z
    .object({
      action: z.enum(['run', 'save']),
      template_id: z.string().uuid().optional(),
      code: z.string().optional(),
      variables: z.record(z.string(), z.union([z.string(), z.number()])).optional(),
      due_date: z.string().nullable().optional(),
      // For action = 'save'
      name: z.string().optional(),
      description: z.string().optional(),
      category: z.enum(['video', 'bai_fanpage', 'zalo_campaign', 'email', 'khac']).optional(),
      estimated_minutes: z.number().int().min(1).max(14400).optional(),
      required_vars: z.array(z.string()).optional(),
      steps: z.array(z.record(z.string(), z.unknown())).optional(),
    })
    .nullable()
    .optional(),
  emergency_action: z
    .object({
      action: z.enum(['stop', 'resume']),
      reason: z.string().optional(),
      resume_all: z.boolean().optional(),
    })
    .nullable()
    .optional(),
});

// 13. CEO Batch Review Submit (approve -> COMPLETED, rework -> REWORK/QUEUED max 1 CEO round, report to Director, save retrospective)
workerRouter.post('/ceo-review/submit', async (req, res, next) => {
  try {
    const body = ceoBatchSubmitSchema.parse(req.body);
    activeCeoReviewGroups.delete(body.groupKey);

    const settings = await repo.getSettings();
    let approvedCount = 0;
    let reworkCount = 0;

    for (const d of body.decisions) {
      const task = await repo.getTask(d.task_id);
      if (!task) continue;
      if (task.status !== 'CEO_REVIEW') continue;

      const ceoRework = task.ceo_rework_count ?? 0;
      const expectedOutputHash = computeTaskOutputHash(task);
      const runBinding = d.decision === 'approve' ? await resolveLatestTaskRunBinding(task.id) : null;
      if (d.decision === 'approve' && (!runBinding || !runBinding.ok)) {
        reworkCount += 1;
        const rc = runBinding?.reason_code || 'RUN_LOOKUP_ERROR';
        const msg = runBinding?.message || 'Chưa xác minh được lượt thực thi hợp lệ (run_id, attempt) — giữ BLOCKED.';
        await repo.updateTask(task.id, {
          status: 'BLOCKED',
          ceo_review_note: `[${rc}] ${msg}`,
        });
        await repo.addTaskLog({
          task_id: task.id,
          actor: 'AI CEO',
          action: 'CEO_REVIEW_BLOCKED',
          note: `Chặn đóng phiếu COMPLETED (${rc}): ${msg}`,
        });
        const escalation = await repo.createApproval({
          project_id: task.project_id,
          task_id: task.id,
          title: `Cần Giám đốc kiểm tra: ${task.code} – ${task.title}`.slice(0, 180),
          content: `Phiếu ${task.code} chưa xác minh được lượt thực thi (${rc}):\n${msg}`,
          plan_version: ceoRework + 1,
          level: 'yellow',
        });
        broadcastRealtime('approvals', 'INSERT', escalation.id);
        broadcastRealtime('tasks', 'UPDATE', task.id);
        continue;
      }

      // Step 07, 07.3, 07.4 & 07.4a (C02, D02-5, H04): Bind CEO approve verdict to runOk=true, exact output_hash, AND verified latest succeeded run_id/attempt!
      const resolved = resolveCeoTaskDecision({
        decision: d.decision,
        reason: d.reason,
        ceoReworkCount: ceoRework,
        maxCeoRework: 1,
        runOk: body.runOk,
        requireRunOk: d.decision === 'approve',
        timedOut: body.timedOut,
        outputHash: d.output_hash,
        expectedOutputHash: d.decision === 'approve' ? expectedOutputHash : undefined,
        runId: d.run_id,
        expectedRunId: d.decision === 'approve' ? runBinding?.latestRunId : undefined,
        attempt: d.attempt,
        expectedAttempt: d.decision === 'approve' ? runBinding?.latestAttempt : undefined,
      });

      if (resolved.outcome === 'rework') {
        reworkCount += 1;
        await repo.updateTask(task.id, {
          status: 'REWORK',
          ceo_rework_count: ceoRework + 1,
          ceo_review_note: resolved.note,
        });
        await repo.addTaskLog({
          task_id: task.id,
          actor: 'AI CEO',
          action: 'CEO_REWORK',
          note: `AI CEO trả lại (vòng CEO #${ceoRework + 1}): ${resolved.note}`,
        });
        await repo.updateTask(task.id, { status: 'QUEUED' });
        await repo.addTaskLog({
          task_id: task.id,
          actor: 'SocGO Worker',
          action: 'REQUEUE_CEO_REWORK',
          note: 'Đưa lại vào QUEUED để xử lý yêu cầu chỉnh sửa của AI CEO.',
        });
      } else if (resolved.outcome === 'blocked') {
        reworkCount += 1;
        await repo.updateTask(task.id, {
          status: 'BLOCKED',
          ceo_review_note: `[${resolved.reason_code}] ${resolved.note}`,
        });
        await repo.addTaskLog({
          task_id: task.id,
          actor: 'AI CEO',
          action: 'CEO_REVIEW_BLOCKED',
          note: `Giữ phiếu chưa đạt (${resolved.reason_code}): ${resolved.note}`,
        });
        const escalation = await repo.createApproval({
          project_id: task.project_id,
          task_id: task.id,
          title: `Cần Giám đốc kiểm tra: ${task.code} – ${task.title}`.slice(0, 180),
          content: `Phiếu ${task.code} chưa đạt nghiệm thu (${resolved.reason_code}):\n${resolved.note}`,
          plan_version: ceoRework + 1,
          level: 'yellow',
        });
        broadcastRealtime('approvals', 'INSERT', escalation.id);
      } else {
        // Step 07.1, 07.3, 07.4 & 07.4a (H02): Shared authoritative evidence check + approved manifest output_mode lock
        const outputMode = resolveTaskOutputMode(task);
        const channelCheck = await loadTaskChannelEvidencesForGate(task.id, outputMode);
        const evidence = verifyTaskCompletionEvidence(task, {
          channelEvidences: channelCheck.evidences,
          expectedTargets: channelCheck.expectedTargets,
          expectedTargetCount: channelCheck.expectedTargetCount,
          evidenceLookupError: channelCheck.lookupError,
          missingApprovalManifest: channelCheck.missingApprovalManifest,
          manifestOutputMode: channelCheck.manifestOutputMode,
        });
        if (!evidence.passed) {
          reworkCount += 1;
          const blockedStatus: TaskStatus = evidence.recommended_status === 'BLOCKED' ? 'BLOCKED' : 'REWORK';
          await repo.updateTask(task.id, {
            status: blockedStatus,
            ceo_review_note: `[${evidence.reason_code}] ${evidence.message}`,
          });
          await repo.addTaskLog({
            task_id: task.id,
            actor: 'AI CEO',
            action: 'CEO_EVIDENCE_REJECTED',
            note: `Chặn đóng phiếu COMPLETED (${evidence.reason_code}): ${evidence.message}`,
          });
          broadcastRealtime('tasks', 'UPDATE', task.id);
          continue;
        }

        approvedCount += 1;
        const note = resolved.note;
        const completedTask = await repo.updateTask(task.id, {
          status: 'COMPLETED',
          ceo_review_note: note,
        });
        invalidateAgentScoreCache();
        // Chỉ lưu Kho tài sản sau khi phiếu đã thực sự COMPLETED và qua kiểm tra bằng chứng
        void (async () => {
          try {
            const proj = completedTask.project_id ? await repo.getProject(completedTask.project_id) : null;
            const ag = completedTask.assignee_agent_id
              ? (await repo.listAgents()).find((a) => a.id === completedTask.assignee_agent_id)
              : null;
            await assetRepo.saveFromApprovedTask(completedTask, proj, ag?.name || 'AI');
          } catch {
            // non-blocking
          }
        })();
        await repo.addTaskLog({
          task_id: task.id,
          actor: 'AI CEO',
          action: 'CEO_APPROVE',
          note: `${note} → COMPLETED.`,
        });
      }
      broadcastRealtime('tasks', 'UPDATE', task.id);
    }

    let reportMessage = null;
    let reportApproval: Approval | null = null;
    let createdKnowledge: KnowledgeItem | null = null;

    // Only notify Director when no tasks were sent back to rework (batch finalized!)
    if (reworkCount === 0) {
      const label = body.planCode ? `kế hoạch ${body.planCode}` : 'đợt công việc';
      reportApproval = await repo.createApproval({
        project_id: body.projectId ?? null,
        task_id: null,
        title: `[Báo cáo CEO] Hoàn thành kiểm tra ${label} (${approvedCount} phiếu)`,
        content: body.director_report,
        plan_version: 1,
        level: 'yellow',
      });

      // Việc nhanh: gửi nguyên văn kết quả (truyện, thơ, câu trả lời…) để Giám đốc đọc/nghe ngay trong chat CEO
      const quickOutputs: string[] = [];
      for (const d of body.decisions) {
        const t = await repo.getTask(d.task_id);
        if (t && t.status === 'COMPLETED' && (t.tools || []).includes(QUICK_REPLY_TOOL) && t.output_text?.trim()) {
          quickOutputs.push(t.output_text.trim());
        }
      }
      let reportContent =
        quickOutputs.length > 0
          ? `${quickOutputs.join('\n\n---\n\n')}\n\n_(AI Content viết, AI CEO đã nghiệm thu. Anh bấm nút loa để nghe đọc.)_`
          : body.director_report;

      // Tự gợi ý lưu Mẫu việc khi cùng kiểu việc đã hoàn thành Đạt (không làm lại) >= 2 lần
      if (approvedCount > 0 && quickOutputs.length === 0) {
        try {
          const sampleTask = body.decisions.length > 0 ? await repo.getTask(body.decisions[0].task_id) : null;
          const proj = sampleTask?.project_id ? await repo.getProject(sampleTask.project_id) : null;
          const alreadyFromTemplate = Boolean(proj?.goal && /Chạy từ mẫu\s+[A-Z0-9_-]+/i.test(proj.goal));
          if (sampleTask && !alreadyFromTemplate && (sampleTask.rework_count ?? 0) === 0 && (sampleTask.ceo_rework_count ?? 0) === 0) {
            const rawLabel = (proj?.name || sampleTask.title || '').trim();
            const prefixWords = rawLabel
              .toLowerCase()
              .normalize('NFD')
              .replace(/[\u0300-\u036f]/g, '')
              .replace(/đ/g, 'd')
              .replace(/[^a-z0-9\s]/g, ' ')
              .split(/\s+/)
              .filter((w) => w.length >= 2)
              .slice(0, 3)
              .join(' ');
            if (prefixWords.length >= 6) {
              const allTasks = await repo.listTasks();
              const similarPassed = allTasks.filter((t) => {
                if (t.status !== 'COMPLETED') return false;
                if ((t.rework_count ?? 0) > 0 || (t.ceo_rework_count ?? 0) > 0) return false;
                const norm = (t.title || '')
                  .toLowerCase()
                  .normalize('NFD')
                  .replace(/[\u0300-\u036f]/g, '')
                  .replace(/đ/g, 'd')
                  .replace(/[^a-z0-9\s]/g, ' ');
                const tokens = prefixWords.split(' ');
                return tokens.every((tk) => norm.includes(tk));
              });
              const distinctProjects = new Set(similarPassed.map((t) => t.project_id || t.id));
              if (distinctProjects.size >= 2) {
                const existingTpls = await templateRepo.list(false).catch(() => []);
                const alreadyTpl = existingTpls.some((tpl) => {
                  const tn = tpl.name
                    .toLowerCase()
                    .normalize('NFD')
                    .replace(/[\u0300-\u036f]/g, '')
                    .replace(/đ/g, 'd');
                  return prefixWords.split(' ').every((tk) => tn.includes(tk));
                });
                if (!alreadyTpl) {
                  reportContent += `\n\n💡 **Gợi ý lưu Mẫu việc:** Kiểu việc *"${rawLabel.slice(0, 70)}"* đã hoàn thành Đạt **${distinctProjects.size} lần** liên tiếp. Anh có muốn em **lưu thành Mẫu việc** để lần sau chỉ cần nhắn 1 câu là chạy ngay không?`;
                }
              }
            }
          }
        } catch {
          // non-blocking
        }
      }

      // Video/ảnh/PDF/tệp nhân sự AI đã nộp đi kèm báo cáo để Giám đốc bấm xem & tải ngay trong chat CEO.
      const reportFiles: string[] = [];
      const reportUploadCache = new Map<string, string[]>();
      for (const d of body.decisions) {
        const t = await repo.getTask(d.task_id).catch(() => null);
        for (const f of t?.output_files || []) {
          const resolved = resolveUploadFileUrl(f, t?.company_id || config.defaultCompanyId, reportUploadCache);
          if (resolved && !reportFiles.includes(resolved)) reportFiles.push(resolved);
        }
      }
      reportMessage = await repo.createCeoMessage({
        project_id: body.projectId ?? null,
        sender: 'ceo',
        content: reportContent,
        attachments: reportFiles.slice(0, 10),
        status: 'done',
        plan_data: null,
        approval_id: reportApproval.id,
      });
      const didAutoReport = await autoApproveIfFullMode(reportApproval.id);
      if (didAutoReport) {
        reportApproval = { ...reportApproval, status: 'approved' };
      } else {
        broadcastRealtime('approvals', 'INSERT', reportApproval.id);
      }
      broadcastRealtime('ceo_messages', 'INSERT', reportMessage.id);

      if (body.retrospective && (settings.auto_learning ?? true)) {
        createdKnowledge = await repo.createKnowledge({
          project_id: body.projectId ?? null,
          layer: 'process',
          title: body.retrospective.title,
          content: body.retrospective.summary,
          tags: Array.from(new Set(['rut-kinh-nghiem', 'quy-trinh', ...(body.retrospective.tags || [])])),
          version: 1,
          verified: true,
          department_code: body.retrospective.department_code ?? null,
          task_category: 'process',
          usage_score: 2,
          source_plan_code: body.planCode ?? null,
        });
        broadcastRealtime('knowledge', 'INSERT', createdKnowledge.id);

        for (const up of body.retrospective.upgrades || []) {
          const createdUp = await repo.createProcessUpgrade({
            knowledge_id: createdKnowledge.id,
            plan_code: body.planCode ?? null,
            title: up.title,
            category: up.category,
            department_code: up.department_code ?? body.retrospective.department_code ?? null,
            current_behavior: up.current_behavior || '',
            proposed_change: up.proposed_change,
            expected_impact: up.expected_impact || '',
            status: 'pending',
          });
          broadcastRealtime('process_upgrades', 'INSERT', createdUp.id);
        }
      }
    }

    res.json({
      ok: true,
      approvedCount,
      reworkCount,
      reportMessage,
      reportApproval,
      createdKnowledge,
    });
  } catch (err) {
    next(err);
  }
});

// 14. Worker Monitor Check (code-only anomaly check; tells Worker if interval elapsed & if LLM needed)
workerRouter.get('/monitor/check', async (req, res, next) => {
  try {
    const force = req.query.force === 'true';
    const [tasks, workers, runs, settings] = await Promise.all([
      repo.listTasks(),
      repo.listWorkers(),
      repo.listAllTaskRuns(),
      repo.getSettings(),
    ]);

    const intervalMin = Math.min(1440, Math.max(1, Number(settings.monitor_interval_minutes) || 15));
    const lastMs = settings.last_monitor_run_at ? new Date(settings.last_monitor_run_at).getTime() : 0;
    const elapsedMs = Date.now() - (Number.isFinite(lastMs) ? lastMs : 0);
    const due = force || !settings.last_monitor_run_at || elapsedMs >= intervalMin * 60_000;

    if (!due) {
      res.json({
        data: {
          due: false,
          interval_minutes: intervalMin,
          last_run_at: settings.last_monitor_run_at ?? null,
          check: null,
        },
      });
      return;
    }

    const check = detectSystemAnomalies({ tasks, workers, runs, settings });
    res.json({
      data: {
        due: true,
        interval_minutes: intervalMin,
        last_run_at: settings.last_monitor_run_at ?? null,
        check,
      },
    });
  } catch (err) {
    next(err);
  }
});

const monitorLogSubmitSchema = z.object({
  status: z.enum(['ok', 'incident', 'resolved', 'escalated']),
  incidents_count: z.number().int().min(0),
  used_llm: z.boolean(),
  summary: z.string().min(1),
  action_taken: z.string().optional().default(''),
  raw_findings: z.array(z.unknown()).optional().default([]),
  actions: z
    .array(
      z.object({
        type: z.enum(['requeue_task', 'switch_executor', 'escalate_director']),
        task_id: z.string().uuid().optional(),
        executor: z.string().optional(),
        note: z.string().optional().default(''),
      })
    )
    .optional()
    .default([]),
});

// 15. Persist CEO Monitor Log & apply optional CEO resolution actions
workerRouter.post('/monitor/log', async (req, res, next) => {
  try {
    const body = monitorLogSubmitSchema.parse(req.body);
    const nowIso = new Date().toISOString();

    // Chặn vòng lặp "Làm lại ×6": giám sát chỉ được tự chạy lại / đổi AI một phiếu tối đa 2 lần,
    // sau đó báo Giám đốc một lần thay vì lặp mãi.
    const MONITOR_RETRY_CAP = 2;
    const monitorRetries = async (taskId: string) =>
      (await repo.listTaskLogs(taskId).catch(() => [])).filter((l) =>
        ['CEO_MONITOR_REQUEUE', 'CEO_MONITOR_SWITCH_EXECUTOR'].includes(l.action)
      );
    for (const act of body.actions) {
      if ((act.type === 'requeue_task' || act.type === 'switch_executor') && act.task_id) {
        const logs = await monitorRetries(act.task_id);
        if (logs.length >= MONITOR_RETRY_CAP) {
          const t = await repo.getTask(act.task_id);
          const already = (await repo.listTaskLogs(act.task_id).catch(() => [])).some((l) => l.action === 'CEO_MONITOR_CAP');
          if (t && !already) {
            await repo.addTaskLog({
              task_id: t.id,
              actor: 'AI CEO Monitor',
              action: 'CEO_MONITOR_CAP',
              note: `Đã tự chạy lại ${logs.length} lần không được, dừng tự lặp. ${act.note || ''}`.trim(),
            });
            const msg = await repo.createCeoMessage({
              sender: 'ceo',
              project_id: t.project_id,
              content: `⚠️ **[Giám sát CEO]** ${t.code} đã tự chạy lại ${logs.length} lần vẫn lỗi, em dừng để không lặp vô hạn. Lý do: ${(act.note || body.summary).slice(0, 300)}`,
              status: 'done',
            });
            broadcastRealtime('ceo_messages', 'INSERT', msg.id);
          }
          continue;
        }
      }
      if (act.type === 'requeue_task' && act.task_id) {
        const t = await repo.getTask(act.task_id);
        if (t && ['IN_PROGRESS', 'BLOCKED', 'FAILED'].includes(t.status)) {
          await repo.updateTask(t.id, { status: 'QUEUED' });
          await repo.addTaskLog({
            task_id: t.id,
            actor: 'AI CEO Monitor',
            action: 'CEO_MONITOR_REQUEUE',
            note: act.note || 'AI CEO giám sát phát hiện tắc nghẽn và đưa phiếu về QUEUED.',
          });
          broadcastRealtime('tasks', 'UPDATE', t.id);
        }
      } else if (act.type === 'switch_executor' && act.task_id && act.executor) {
        const t = await repo.getTask(act.task_id);
        if (t) {
          await repo.updateTask(t.id, { executor: act.executor, status: 'QUEUED' });
          await repo.addTaskLog({
            task_id: t.id,
            actor: 'AI CEO Monitor',
            action: 'CEO_MONITOR_SWITCH_EXECUTOR',
            note: `Đổi executor sang "${act.executor}" và đưa lại QUEUED. ${act.note}`.trim(),
          });
          broadcastRealtime('tasks', 'UPDATE', t.id);
        }
      } else if (act.type === 'escalate_director') {
        const msg = await repo.createCeoMessage({
          sender: 'ceo',
          content: `⚠️ **[Giám sát CEO]** ${act.note || body.summary}`,
          status: 'done',
        });
        broadcastRealtime('ceo_messages', 'INSERT', msg.id);
      }
    }

    const logItem = await repo.createMonitorLog({
      status: body.status,
      incidents_count: body.incidents_count,
      used_llm: body.used_llm,
      summary: body.summary,
      action_taken: body.action_taken,
      raw_findings: body.raw_findings,
    });

    await repo.updateSettings({
      last_monitor_run_at: nowIso,
      last_monitor_status: body.status,
    });

    broadcastRealtime('ceo_monitor_logs', 'INSERT', logItem.id);
    broadcastRealtime('settings', 'UPDATE');
    res.status(201).json({ data: logItem });
  } catch (err) {
    next(err);
  }
});

const launchZaloCampaignSchema = z.object({
  source_task_id: z.string().uuid(),
  content_task_id: z.string().uuid().optional().nullable(),
  title: z.string().min(2).max(200),
  task_type: z.enum(['message', 'friend', 'group', 'post']).default('message'),
  account_query: z.string().nullish().transform((v) => v || ''),
  target_mode: z.enum(['friends', 'crm', 'explicit', 'group_members', 'business_directory']).default('friends'),
  targets: z
    .array(
      z.object({
        // AI trích xuất hay trả null cho trường trống → nhận null như không có (lỗi "Expected string, received null").
        uid: z.string().nullish().transform((v) => v || undefined),
        phone: z.string().nullish().transform((v) => v || undefined),
        name: z.string().nullish().transform((v) => v || undefined),
        basis: z.string().nullish().transform((v) => v || undefined),
      })
    )
    .nullish()
    .transform((v) => v || []),
  message_content: z.string().min(1).max(4000),
  min_delay_sec: z.coerce.number().int().min(5).max(3600).default(120),
  max_delay_sec: z.coerce.number().int().min(5).max(3600).default(120),
  daily_limit: z.coerce.number().int().min(1).max(500).default(30),
  start_time: z.string().optional().default('07:00'),
  end_time: z.string().optional().default('23:00'),
});

workerRouter.get('/zalo/context', async (_req, res, next) => {
  try {
    const [accountsRaw, friendsRaw, globalPaused, campaignsRaw] = await Promise.all([
      zaloRepo.listAccounts(),
      zaloRepo.listFriends(),
      zaloRepo.getGlobalPaused(),
      zaloRepo.listCampaigns(),
    ]);
    const accNameById = new Map(accountsRaw.map((a) => [a.id, a.name]));
    const friendCountByAcc = new Map<string, number>();
    for (const f of friendsRaw) {
      friendCountByAcc.set(f.account_id, (friendCountByAcc.get(f.account_id) || 0) + 1);
    }

    res.json({
      data: {
        accounts: accountsRaw.map((a) => ({
          id: a.id,
          name: a.name,
          phone: a.phone || null,
          zalo_uid: a.zalo_id || null,
          status: a.status,
          enabled: a.enabled,
          daily_limit: a.daily_stranger_limit,
          sent_today: a.sent_today,
          friend_count: friendCountByAcc.get(a.id) ?? a.friends_count ?? 0,
        })),
        friends: friendsRaw.slice(0, 500).map((f) => ({
          account_id: f.account_id,
          account_name: accNameById.get(f.account_id) || '',
          uid: f.zalo_user_id,
          phone: f.phone_number || null,
          display_name: f.display_name || f.zalo_name || f.phone_number || f.zalo_user_id,
          zalo_name: f.zalo_name || f.display_name || '',
        })),
        total_friends: friendsRaw.length,
        global_paused: globalPaused,
        campaigns: campaignsRaw.slice(0, 20).map((c) => ({
          id: c.id,
          code: c.code,
          title: c.title,
          status: c.status,
          task_type: c.task_type,
          target_count: c.target_count,
          sent_count: c.sent_count,
          error_count: c.error_count,
          source_task_id: c.source_task_id,
          created_at: c.created_at,
        })),
      },
    });
  } catch (err) {
    next(err);
  }
});

/** Số điện thoại VN trong văn bản (0xxx xxx xxx, +84…, có khoảng trắng/chấm/gạch) → dạng 0xxxxxxxxx. */
function extractVnPhones(text: string): string[] {
  const out = new Set<string>();
  for (const m of String(text || '').matchAll(/(?<![\d])(?:\+?84|0)(?:[\s.-]?\d){9}(?![\d])/g)) {
    let d = m[0].replace(/\D/g, '');
    if (d.startsWith('84')) d = '0' + d.slice(2);
    if (/^0[35789]\d{8}$/.test(d)) out.add(d);
  }
  return Array.from(out);
}

workerRouter.post('/zalo/launch-campaign', async (req, res, next) => {
  try {
    const body = launchZaloCampaignSchema.parse(req.body);
    const sourceTask = await repo.getTask(body.source_task_id);
    if (!sourceTask) throw new AppError('Không tìm thấy phiếu công việc nguồn.', 404, 'NOT_FOUND');

    const [accounts, existingCampaigns, taskApprovals] = await Promise.all([
      zaloRepo.listAccounts(),
      zaloRepo.listCampaigns(),
      repo.listApprovals({ taskId: sourceTask.id }),
    ]);

    const existing = existingCampaigns.find((c) => c.source_task_id === sourceTask.id);
    if (existing) {
      const selectedAccounts = accounts
        .filter((a) => existing.account_ids.includes(a.id))
        .map((a) => ({ id: a.id, name: a.name, status: a.status }));
      if (existing.status === 'running') {
        void triggerZaloSchedulerTick().catch(() => {});
      }
      res.json({
        data: {
          campaign: existing,
          selected_accounts: selectedAccounts,
          already_exists: true,
          needs_approval: existing.status === 'pending_approval',
          approval_id: existing.approval_id,
        },
      });
      return;
    }

    const enabledAccounts = accounts.filter((a) => a.enabled && a.status === 'active');
    const poolAccounts = enabledAccounts.length > 0 ? enabledAccounts : accounts.filter((a) => a.enabled);
    if (poolAccounts.length === 0) {
      throw new AppError(
        'Chưa có tài khoản Zalo nào đang bật & đăng nhập trong mục Tài khoản Zalo (/zalo).',
        400,
        'NO_ZALO_ACCOUNT'
      );
    }

    const matchAccountsInText = (haystackRaw: string) => {
      const hay = normalizeViText(haystackRaw || '');
      if (!hay) return [];
      return poolAccounts.filter((a) => {
        const nameNorm = normalizeViText(a.name || '').trim();
        const phoneNorm = (a.phone || '').replace(/\D/g, '');
        if (nameNorm && (hay.includes(nameNorm) || (hay.length >= 4 && nameNorm.includes(hay)))) return true;
        if (phoneNorm && phoneNorm.length >= 9 && hay.replace(/\D/g, '').includes(phoneNorm.slice(-9))) return true;
        // Khớp tên riêng ngắn kèm ngữ cảnh zalo (vd "zalo hai" khớp "Hải Socgo", "zalo nhat" khớp "Nhật Socgo")
        const firstWord = nameNorm.split(/\s+/)[0] || '';
        if (firstWord.length >= 3 && new RegExp(`\\bzalo\\s+${firstWord}\\b|\\b${firstWord}\\s+socgo\\b`, 'i').test(hay)) {
          return true;
        }
        return false;
      });
    };

    let matchedAccounts = matchAccountsInText(body.account_query || '');
    if (matchedAccounts.length === 0) {
      matchedAccounts = matchAccountsInText(
        `${sourceTask.title || ''} ${sourceTask.goal || ''} ${sourceTask.inputs || ''}`
      );
    }
    let directorProjectText = '';
    if (sourceTask.project_id) {
      const projMsgs = await repo.listCeoMessages(sourceTask.project_id).catch(() => []);
      directorProjectText = projMsgs
        .filter((m) => m.sender === 'director')
        .slice(0, 4)
        .map((m) => m.content)
        .join(' ');
    }
    if (matchedAccounts.length === 0 && directorProjectText) {
      matchedAccounts = matchAccountsInText(directorProjectText);
    }

    const hasRemainingQuota = (a: (typeof poolAccounts)[number]) => {
      if (body.task_type === 'friend') return (a.friends_sent_today || 0) < (a.daily_friend_limit || 10);
      if (body.task_type === 'post' || body.task_type === 'group') {
        return (a.posts_sent_today || 0) < (a.daily_group_post_limit || 10);
      }
      return (a.sent_today || 0) < (a.daily_stranger_limit || 30);
    };

    const fallbackAccount = poolAccounts.find(hasRemainingQuota) || poolAccounts[0];
    const selectedAccounts = matchedAccounts.length > 0 ? matchedAccounts : [fallbackAccount];
    const selectedIds = selectedAccounts.map((a) => a.id);
    const selfUids = new Set(selectedAccounts.map((a) => a.zalo_id).filter((v): v is string => Boolean(v)));
    const selfPhones = new Set(
      selectedAccounts.map((a) => (a.phone || '').replace(/\D/g, '')).filter(Boolean)
    );

    const dedupTargets: ZaloCampaignTarget[] = [];
    const seenKeys = new Set<string>();
    const addTarget = (t: ZaloCampaignTarget) => {
      const uid = (t.uid || '').trim();
      const phone = (t.phone || '').trim();
      const groupId = (t.group_id || '').trim();
      const cleanPhone = phone.replace(/\D/g, '');
      if (uid && selfUids.has(uid)) return;
      if (cleanPhone && selfPhones.has(cleanPhone)) return;
      const key = uid || groupId || cleanPhone || (t.name || '').trim().toLowerCase();
      if (!key || seenKeys.has(key)) return;
      seenKeys.add(key);
      dedupTargets.push({
        ...(uid ? { uid } : {}),
        ...(groupId ? { group_id: groupId } : {}),
        ...(phone ? { phone } : {}),
        ...(t.action ? { action: t.action } : {}),
        name: (t.name || phone || uid || 'Khách hàng Zalo').trim(),
        basis: (t.basis || 'AI CEO điều phối từ phiếu công việc').trim(),
      });
    };

    const groupMentionHaystack = normalizeViText(
      `${sourceTask.title || ''} ${sourceTask.goal || ''} ${sourceTask.inputs || ''} ${directorProjectText || ''}`
    );
    const taskGroupQueryMatch = /nhom\s*(?:zalo\s*)?[:\-–]?\s*["'«“]?([^,.\n;?!'"»”]{2,80})/i.exec(groupMentionHaystack);
    const taskGroupQuery = taskGroupQueryMatch
      ? taskGroupQueryMatch[1]
          .replace(/\b(noi dung|tin nhan|gui|nhan|cho|voi|truoc|tu|zalo)\b.*$/i, '')
          .trim()
      : '';

    const extractDirectorExplicitMessage = (raw: string): string => {
      const text = (raw || '').trim();
      if (!text) return '';
      const stripTrailingCommand = (s: string) =>
        s
          .replace(
            /(?:[.,;!\s]+)?\b(triển\s*khai\s*ngay|làm\s*ngay|chạy\s*ngay|gửi\s*ngay|thực\s*hiện\s*ngay|bắt\s*đầu\s*ngay|triển\s*khai\s*luôn|làm\s*luôn|chạy\s*luôn|ngay\s*lập\s*tức|khẩn\s*cấp|gấp|deadline\s*[:\-–]?.*|hạn\s*chót\s*[:\-–]?.*)\b[.!\s]*$/i,
            ''
          )
          .replace(/^["'«“]+|["'»”]+$/g, '')
          .trim();

      const patterns = [
        /(?:nội\s*dung\s*tin\s*nhắn(?:\s*zalo)?|lời\s*nhắn(?:\s*zalo)?)\s*[:,\-–]\s*["'«“]?([^"\n»”]{4,600})["'»”]?/i,
        /(?:với\s+nội\s*dung|nội\s*dung(?:\s*gửi|\s*zalo)?)\s*[:,\-–]\s*["'«“]?([^"\n»”]{4,600})["'»”]?/i,
      ];
      for (const re of patterns) {
        const m = re.exec(text);
        if (m && m[1]) {
          const cleaned = stripTrailingCommand(m[1]);
          if (cleaned.length >= 4) return cleaned;
        }
      }
      return '';
    };

    // LỚP 1 AN TOÀN NỘI DUNG:
    // (a) Nếu Giám đốc đã ghi rõ nội dung tin nhắn nguyên văn trong phòng chat dự án -> khóa cứng câu đó, không để AI viết lại sai ý!
    // (b) Cấm tuyệt đối gửi nhầm tên phiếu / câu lệnh mô tả việc làm nội dung tin nhắn Zalo!
    const isTaskInstructionLike = (s: string) =>
      /^(soan noi dung|lap danh sach|xac dinh danh sach|tao chien dich|chay chien dich|kiem tra|chuan bi|thuc hien chien dich|gui tin nhan toi|gui tin nhan cho)\b/.test(
        normalizeViText(s || '')
      );

    const accountNameNormSet = new Set(
      accounts.map((a) => normalizeViText(a.name || '').trim()).filter((n) => n.length >= 2)
    );
    const isInvalidOrAccountNameMsg = (s: string) => {
      const n = normalizeViText(s || '').trim();
      if (!n || n.length < 3) return true;
      if (accountNameNormSet.has(n)) return true;
      if (isInvalidZaloCampaignMessage(s)) return true;
      return isTaskInstructionLike(s);
    };

    const directorExplicitMessage = extractDirectorExplicitMessage(directorProjectText);
    const cleanedBodyMsg = extractCleanZaloMessageFromDraft(body.message_content || '') || (body.message_content || '').trim();
    const wantsAiCraftedMsg =
      Boolean(body.content_task_id) ||
      /\b(tach tin|ca nhan hoa|soan noi dung|viet noi dung)\b/.test(groupMentionHaystack);
    const effectiveMessageContent =
      wantsAiCraftedMsg && cleanedBodyMsg && !isInvalidOrAccountNameMsg(cleanedBodyMsg)
        ? cleanedBodyMsg
        : directorExplicitMessage && !isInvalidOrAccountNameMsg(directorExplicitMessage)
          ? directorExplicitMessage
          : cleanedBodyMsg;

    if (!effectiveMessageContent || isInvalidOrAccountNameMsg(effectiveMessageContent)) {
      throw new AppError(
        `Nội dung tin nhắn Zalo bị chặn vì không hợp lệ, là tiêu đề mẫu ("${(effectiveMessageContent || body.message_content || '').slice(0, 100)}") hoặc trùng tên tài khoản/mô tả việc. Vui lòng kiểm tra lại nội dung tin nhắn.`,
        400,
        'INVALID_ZALO_MESSAGE_CONTENT'
      );
    }

    // Nhận diện yêu cầu lấy SĐT di động từ Danh bạ Đối Tác (người lạ / đối tác theo ngành nghề & tỉnh thành)
    const dirIndustry = classifyIndustryGroup(groupMentionHaystack, '', '');
    const hasDirIndustry = dirIndustry !== 'Dịch vụ & Khác';
    const detectedDirProv = detectProvinceFromText(groupMentionHaystack);
    const dirProvince = detectedDirProv?.province || '';
    const hasDirProvince = Boolean(dirProvince);
    const dirRegion = groupMentionHaystack.includes('mien bac')
      ? 'Miền Bắc'
      : groupMentionHaystack.includes('mien trung')
      ? 'Miền Trung'
      : groupMentionHaystack.includes('mien nam')
      ? 'Miền Nam'
      : '';

    const explicitGroupIntent =
      body.task_type === 'group' ||
      body.target_mode === 'group_members' ||
      /\b(tuong tac nhom|thanh vien nhom|nhom zalo)\b/.test(groupMentionHaystack) ||
      (/\bnhom\s*[:\-–]/.test(groupMentionHaystack) && !hasDirIndustry);

    const explicitDirectoryPhrase =
      /\b(doi tac|doanh nghiep|danh ba doi tac|nguoi la)\b/.test(groupMentionHaystack) ||
      (/\bdanh ba\b/.test(groupMentionHaystack) && !/\bdanh ba (zalo|ban be)\b/.test(groupMentionHaystack));

    const isDirectoryPhoneCampaign =
      !explicitGroupIntent &&
      (body.target_mode === 'business_directory' ||
        hasDirIndustry ||
        explicitDirectoryPhrase ||
        ((hasDirProvince || Boolean(dirRegion)) && !/\b(ban be|ban be zalo)\b/.test(groupMentionHaystack)));

    const isGroupCampaign = explicitGroupIntent;

    let effectiveCampaignType: 'message' | 'friend' | 'group' | 'post' = isGroupCampaign
      ? 'group'
      : isDirectoryPhoneCampaign
      ? /\bket ban\b/.test(groupMentionHaystack)
        ? 'friend'
        : 'message'
      : body.task_type;
    let selectedGroupNames: string[] = [];
    let directoryTargetNote = '';

    // Phiếu ghi rõ số điện thoại người nhận → CHỈ gửi đúng các số đó, tuyệt đối không gửi cả danh sách bạn bè
    // (12/12: SG-055 "gửi tới 0397 027 450" bị gửi nhầm cho 6 bạn bè vì AI trích xuất lỗi → rơi về "friends").
    const taskPhones = extractVnPhones(`${sourceTask.title}\n${sourceTask.goal}`).filter((ph) => !selfPhones.has(ph));
    if (taskPhones.length > 0) {
      effectiveCampaignType = body.task_type === 'friend' ? 'friend' : 'message';
      for (const ph of taskPhones) {
        const fromAi = body.targets.find((t) => (t.phone || '').replace(/\D/g, '').endsWith(ph.slice(-9)));
        addTarget({ ...(fromAi?.uid ? { uid: fromAi.uid } : {}), phone: ph, name: fromAi?.name || ph, basis: `Số ghi trong phiếu ${sourceTask.code}` });
      }
    } else if (isDirectoryPhoneCampaign) {
      // Mặc định lấy TẤT CẢ SĐT di động sạch (tối đa 10.000) để Zalo Scheduler tự chạy rải đều 30 tin/ngày đến khi xong;
      // chỉ cắt số lượng khi Giám đốc nêu rõ số cụ thể (VD: "chọn 250 danh bạ", "chỉ 50 người").
      const dirCap = parseDirectoryTargetCap(groupMentionHaystack);
      const dirRes = await queryDirectoryPhoneTargets({
        industry: hasDirIndustry ? dirIndustry : undefined,
        province: hasDirProvince ? dirProvince : undefined,
        region: !hasDirProvince && dirRegion ? dirRegion : undefined,
        limit: dirCap,
        excludeFriends: effectiveCampaignType === 'friend',
        excludeRecentDays: 14,
      });
      for (const d of dirRes.targets) {
        addTarget({
          phone: d.phone,
          name: d.name,
          basis: `Danh bạ Đối Tác (${d.industry_group} · ${d.province})`,
        });
      }
      if (dedupTargets.length === 0) {
        throw new AppError(
          `Không tìm thấy SĐT di động phù hợp trong Danh bạ Đối Tác (${[
            hasDirIndustry ? dirIndustry : '',
            hasDirProvince ? dirProvince : dirRegion,
          ]
            .filter(Boolean)
            .join(' · ') || 'bộ lọc yêu cầu'}) — hệ thống KHÔNG tự chuyển sang nhắn bạn bè.`,
          400,
          'NO_DIRECTORY_ZALO_TARGETS'
        );
      }
      const filterDesc = [hasDirIndustry ? `Ngành: ${dirIndustry}` : '', hasDirProvince ? `Tỉnh: ${dirProvince}` : dirRegion]
        .filter(Boolean)
        .join(' · ');
      directoryTargetNote = ` · Danh bạ Đối Tác${filterDesc ? ` [${filterDesc}]` : ''}`;
    } else if (isGroupCampaign) {
      // CHIẾN DỊCH TƯƠNG TÁC NHÓM (Thành viên nhóm Zalo → Nhắn tin riêng / Kết bạn):
      // Bắt buộc lấy đúng THÀNH VIÊN trong nhóm Zalo đã chọn, TUYỆT ĐỐI KHÔNG rơi về danh sách Bạn bè Zalo!
      const memberAction: 'message' | 'friend' = /\bket ban\b/.test(groupMentionHaystack) ? 'friend' : 'message';
      const accGroups = await zaloRepo.listGroups(selectedIds[0]).catch(() => []);
      const queryTokens = (taskGroupQuery || groupMentionHaystack)
        .split(/\s+/)
        .filter((tok) => tok.length >= 2 && !['nhom', 'zalo', 'tuong', 'tac', 'chien', 'dich', 'cho', 'anh', 'dung', 'gui', 'tin', 'nhan', 'noi', 'dung', 'thanh', 'vien', 'trong', 'ban', 'be'].includes(tok));

      const scoredGroups = accGroups
        .filter((g) => g.is_joined !== false && g.group_name)
        .map((g) => {
          const gn = normalizeViText(g.group_name || '').trim();
          let score = 0;
          if (taskGroupQuery && gn === taskGroupQuery) score += 200;
          else if (taskGroupQuery && (gn.includes(taskGroupQuery) || taskGroupQuery.includes(gn))) score += 130;
          if (gn.length >= 3 && groupMentionHaystack.includes(gn)) score += 110;
          if (queryTokens.length > 0) {
            let hits = 0;
            for (const tok of queryTokens) {
              if (gn.includes(tok)) hits++;
            }
            if (hits > 0) score += hits * 25;
          }
          return { g, score };
        })
        .filter((x) => x.score > 0)
        .sort((a, b) => b.score - a.score || (b.g.total_members || 0) - (a.g.total_members || 0));

      // Yêu cầu khớp chặt (>= 75 điểm), CẤM bốc nhầm nhóm chỉ vì trùng 1 từ đơn chung chung như "làm"
      const matchedGroups =
        scoredGroups.length > 0
          ? scoredGroups.filter((x) => x.score >= 110).length > 0
            ? scoredGroups.filter((x) => x.score >= 110).slice(0, 3).map((x) => x.g)
            : scoredGroups[0].score >= 75
            ? [scoredGroups[0].g]
            : []
          : [];

      if (matchedGroups.length === 0) {
        const sampleGroupNames = accGroups
          .filter((g) => g.is_joined !== false && g.group_name)
          .sort((a, b) => (b.total_members || 0) - (a.total_members || 0))
          .slice(0, 5)
          .map((g) => `"${g.group_name}" (${g.total_members || 0} TV)`)
          .join(', ');
        throw new AppError(
          `Không tìm thấy nhóm Zalo khớp "${taskGroupQuery || 'yêu cầu'}" trên tài khoản ${selectedAccounts[0]?.name || 'Zalo'}` +
            (sampleGroupNames ? `. Các nhóm đang có: ${sampleGroupNames}` : '') +
            ' — anh kiểm tra lại đúng tên nhóm trong Kênh Zalo hoặc chuyển sang chạy nguồn Danh bạ Đối Tác (theo ngành nghề) nhé.',
          400,
          'ZALO_GROUP_NOT_FOUND'
        );
      }

      for (const g of matchedGroups) {
        const cleanGid = String(g.group_id || '').replace(/^group_/, '').trim();
        const senders = await getPool()
          .query<{ uid: string; name: string; avatar: string | null }>(
            `SELECT DISTINCT ON (m.sender_id) m.sender_id AS uid, COALESCE(m.sender_name, '') AS name, m.sender_avatar AS avatar
               FROM public.zalo_chat_messages m
               JOIN public.zalo_conversations c ON c.id = m.conversation_id
              WHERE c.account_id = $1 AND c.conversation_type = 'GROUP' AND c.peer_id IN ($2, $3)
                AND m.is_self = false AND m.sender_id ~ '^[0-9]+$'
              ORDER BY m.sender_id, m.sent_at DESC`,
            [selectedIds[0], cleanGid, `group_${cleanGid}`]
          )
          .then((r) => r.rows.map((x) => ({ ...x, name: x.name === 'Thành viên Zalo' ? '' : x.name })))
          .catch(() => []);

        const { members } = await zaloPersonalService
          .getAllGroupMembers(selectedIds[0], cleanGid, { force: false, extraUids: senders })
          .catch(() => ({ members: [] as { uid: string; name: string; avatar: string | null; is_admin: boolean }[] }));

        const validMembers = members.filter((m) => m.uid && !selfUids.has(m.uid));
        selectedGroupNames.push(`${g.group_name} (${g.total_members || validMembers.length} TV · lấy ${validMembers.length})`);
        for (const m of validMembers) {
          addTarget({
            uid: m.uid,
            name: m.name,
            action: memberAction,
            basis: `Thành viên nhóm Zalo: ${g.group_name}`,
          });
        }
      }

      if (dedupTargets.length === 0) {
        throw new AppError(
          `Nhóm Zalo "${matchedGroups.map((g) => g.group_name).join(', ')}" hiện chưa lấy được thành viên nào (nhóm có thể đang khóa danh sách thành viên) — hệ thống KHÔNG tự chuyển sang nhắn bạn bè.`,
          400,
          'NO_ZALO_GROUP_MEMBERS'
        );
      }
    } else {
      for (const t of body.targets) {
        addTarget(t);
      }
    }

    if (!isGroupCampaign && dedupTargets.length === 0 && taskPhones.length === 0 && body.target_mode !== 'crm') {
      const friendsAll = await zaloRepo.listFriends();
      const selectedIdSet = new Set(selectedIds);
      const matchingFriends = friendsAll.filter((f) => selectedIdSet.has(f.account_id));
      const friendSource = matchingFriends.length > 0 ? matchingFriends : friendsAll;
      for (const f of friendSource) {
        addTarget({
          uid: f.zalo_user_id,
          phone: f.phone_number || undefined,
          name: f.display_name || f.zalo_name || f.phone_number || f.zalo_user_id,
          basis: `Bạn bè Zalo đã đồng bộ (${f.lead_label || 'Bạn bè'})`,
        });
      }
      if (dedupTargets.length === 0) {
        for (const accId of selectedIds) {
          const convs = await zaloRepo.listConversations({ accountId: accId });
          for (const c of convs) {
            if (c.conversation_type !== 'DIRECT') continue;
            addTarget({
              uid: c.peer_id,
              phone: c.peer_phone || undefined,
              name: c.peer_name,
              basis: 'Hội thoại Zalo đã đồng bộ',
            });
          }
        }
      }
    }

    if (dedupTargets.length === 0) {
      throw new AppError(
        'Không tìm thấy người nhận hợp lệ trong danh sách bạn bè Zalo đã đồng bộ.',
        400,
        'NO_ZALO_TARGETS'
      );
    }

    // Tôn trọng giới hạn số lượng người nhận nếu phiếu ghi rõ (vd "nhắn cho 10 người", "gửi 5 thành viên")
    // Lưu ý: chiến dịch Danh bạ Đối Tác đã tự xử lý "Lấy tất cả" (dirCap=0) hoặc số lượng ở bước trên → không cắt lại ở đây!
    const countLimitMatch = !isDirectoryPhoneCampaign
      ? /(?:cho|toi|gui|nhan)\s+(\d{1,3})\s+(?:nguoi|thanh vien|ban|khach)/i.exec(groupMentionHaystack)
      : null;
    if (countLimitMatch) {
      const cap = Math.max(1, Math.min(200, Number(countLimitMatch[1])));
      if (dedupTargets.length > cap) {
        dedupTargets.length = cap;
      }
    } else if (isGroupCampaign) {
      const safeCap = Math.min(body.daily_limit || 30, /\bket ban\b/.test(groupMentionHaystack) ? 20 : 30);
      if (dedupTargets.length > safeCap) {
        dedupTargets.length = safeCap;
      }
    }

    const settings = await repo.getSettings();
    const fullAuto = isFullAutoApproveEnabled(settings);
    const approvedTaskApproval = taskApprovals.find((a) => a.status === 'approved') || null;
    const minDelay = Math.max(5, Math.min(body.min_delay_sec, body.max_delay_sec));
    const maxDelay = Math.max(minDelay, body.max_delay_sec);
    const code = await zaloRepo.nextCampaignCode();

    const accLabelShort = selectedAccounts.map((a) => a.name).join(', ');
    const normBodyTitle = normalizeViText(body.title || '').trim();
    const isGenericCampaignTitle =
      normBodyTitle.length <= 28 &&
      /^(gui tin nhan|nhan tin|chay chien dich|tao chien dich|ket ban|tuong tac nhom|chien dich)\s*(zalo)?$/i.test(
        normBodyTitle
      );
    const actionPrefix =
      effectiveCampaignType === 'friend'
        ? 'Kết bạn Zalo'
        : effectiveCampaignType === 'group'
        ? 'Tương tác nhóm Zalo'
        : 'Nhắn tin Zalo';
    let effectiveCampaignTitle = (body.title || '').trim();
    if (!effectiveCampaignTitle || isGenericCampaignTitle) {
      if (isDirectoryPhoneCampaign) {
        const filterShort = [hasDirIndustry ? dirIndustry : '', hasDirProvince ? dirProvince : dirRegion]
          .filter(Boolean)
          .join(' · ');
        effectiveCampaignTitle = `${actionPrefix} · Danh bạ ${filterShort || 'Đối Tác'} (${accLabelShort})`;
      } else if (isGroupCampaign && selectedGroupNames.length > 0) {
        const firstGrp = selectedGroupNames[0].replace(/\s*\(\d+.*$/, '').trim();
        effectiveCampaignTitle = `${actionPrefix} · ${firstGrp} (${accLabelShort})`;
      } else if (taskPhones.length > 0) {
        effectiveCampaignTitle = `${actionPrefix} · ${taskPhones.slice(0, 2).join(', ')} (${accLabelShort})`;
      } else {
        effectiveCampaignTitle = `${effectiveCampaignTitle || actionPrefix} (${accLabelShort})`;
      }
    }

    let approvalId = approvedTaskApproval?.id || null;
    let initialStatus: 'running' | 'pending_approval' = 'running';

    if (!approvedTaskApproval) {
      const approval = await repo.createApproval({
        project_id: sourceTask.project_id,
        title: `[Kênh Zalo] ${code} – ${effectiveCampaignTitle}`,
        content: [
          `Chiến dịch Zalo (${code}) từ phiếu ${sourceTask.code}: ${effectiveCampaignTitle}`,
          `Tài khoản gửi: ${accLabelShort}`,
          `Số đối tượng: ${dedupTargets.length}`,
          `Giãn cách: ${minDelay}–${maxDelay} giây · Khung giờ: ${body.start_time}–${body.end_time}`,
          '',
          'Nội dung xem trước:',
          effectiveMessageContent,
        ].join('\n'),
        level: 'red',
        plan_version: 1,
      });
      approvalId = approval.id;
      if (fullAuto) {
        await repo.updateApproval(approval.id, {
          status: 'approved',
          director_note: 'Tự duyệt toàn bộ đang bật — kích hoạt chiến dịch Zalo ngay.',
          decided_at: new Date().toISOString(),
        });
        initialStatus = 'running';
      } else {
        initialStatus = 'pending_approval';
        broadcastRealtime('approvals', 'INSERT', approval.id);
      }
    }

    const groupSuffix = selectedGroupNames.length > 0 ? ` · Nhóm: ${selectedGroupNames.join(', ')}` : '';
    const parsedSchedule = parseZaloScheduleWindow(
      `${directorProjectText || ''}\n${sourceTask.title || ''}\n${sourceTask.goal || ''}\n${sourceTask.inputs || ''}`,
      body.start_time || '07:00',
      body.end_time || '21:00'
    );
    const campaign = await zaloRepo.createCampaign({
      code,
      title: effectiveCampaignTitle,
      task_type: effectiveCampaignType,
      status: initialStatus,
      approval_id: approvalId,
      source_task_id: sourceTask.id,
      content_task_id: body.content_task_id ?? null,
      account_ids: selectedIds,
      target_source: `Phiếu ${sourceTask.code} (${accLabelShort})${groupSuffix}${directoryTargetNote}`,
      targets: dedupTargets,
      target_count: dedupTargets.length,
      message_content: effectiveMessageContent,
      start_time: parsedSchedule.startTime,
      end_time: parsedSchedule.endTime,
      daily_limit: body.daily_limit,
      min_delay_sec: minDelay,
      max_delay_sec: maxDelay,
      distribution_mode: 'rotate',
      created_by: 'ai-ceo',
    });

    broadcastRealtime('zalo_campaigns', 'INSERT', campaign.id);
    await repo.addTaskLog({
      task_id: sourceTask.id,
      actor: 'zalo-engine',
      action: initialStatus === 'running' ? 'ZALO_CAMPAIGN_STARTED' : 'ZALO_CAMPAIGN_PENDING_APPROVAL',
      note:
        initialStatus === 'running'
          ? `Đã khởi tạo và kích hoạt chiến dịch ${campaign.code} (${dedupTargets.length} đối tượng, giãn cách ${minDelay}-${maxDelay}s, tài khoản: ${selectedAccounts.map((a) => a.name).join(', ')}).`
          : `Đã tạo chiến dịch ${campaign.code} chờ Giám đốc duyệt trong mục Phê duyệt.`,
    });

    if (initialStatus === 'running') {
      void triggerZaloSchedulerTick().catch(() => {});
    }

    res.status(201).json({
      data: {
        campaign,
        selected_accounts: selectedAccounts.map((a) => ({ id: a.id, name: a.name, status: a.status })),
        needs_approval: initialStatus === 'pending_approval',
        approval_id: approvalId,
      },
    });
  } catch (err) {
    next(err);
  }
});

// ---- Phiếu "gửi email" → chạy bằng Kênh Email tích hợp (SMTP Gmail đã kết nối), không chặn ở bước trình duyệt ----
const launchEmailCampaignSchema = z.object({
  source_task_id: z.string().uuid(),
  title: z.string().min(2).max(200),
  recipients: z
    .array(z.object({ email: z.string().email(), name: z.string().optional().default('') }))
    .max(200)
    .optional()
    .default([]),
  subject: z.string().trim().min(1).max(300),
  body_html: z.string().trim().min(1).max(50_000),
});

const createFacebookPostWorkerSchema = z.object({
  source_task_id: z.string().uuid(),
  title: z.string().trim().min(1).max(300),
  caption: z.string().trim().min(1).max(20_000),
  hashtags: z.array(z.string().trim()).optional().default([]),
  media_urls: z.array(z.string().trim()).optional().default([]),
  scheduled_at: z.string().nullable().optional(),
});

workerRouter.post('/social/create-facebook-post', async (req, res, next) => {
  try {
    const body = createFacebookPostWorkerSchema.parse(req.body || {});
    const sourceTask = await repo.getTask(body.source_task_id);
    if (!sourceTask) throw new AppError('Không tìm thấy phiếu công việc nguồn.', 404, 'NOT_FOUND');

    const [accounts, existingPosts] = await Promise.all([
      socialRepo.listAccounts('facebook'),
      socialRepo.listPosts('facebook'),
    ]);

    const already = existingPosts.find((p) => p.source_task_id === sourceTask.id);
    if (already) {
      res.json({
        data: {
          post: already,
          already_exists: true,
          account_name: accounts.find((a) => a.id === already.account_id)?.name || '',
        },
      });
      return;
    }

    const connectedPages = accounts.filter(
      (a) =>
        a.account_type === 'page' &&
        a.enabled &&
        a.encrypted_credentials &&
        (a.connection_status === 'CONNECTED' || a.status === 'active'),
    );
    const page =
      connectedPages.find((a) => /socgo/i.test(a.name)) || connectedPages[0];
    if (!page) {
      throw new AppError(
        'Chưa có Fanpage Facebook nào kết nối Meta Graph API. Vào Mạng xã hội → Facebook để kết nối trước.',
        400,
        'NO_FACEBOOK_PAGE',
      );
    }

    const app = await repo.createApproval({
      project_id: sourceTask.project_id,
      task_id: sourceTask.id,
      title: `[Facebook · ${page.name}] Duyệt đăng bài: "${body.title}"`,
      content: [
        `Fanpage: ${page.name} (Page ID: ${page.platform_account_id})`,
        `Số ảnh/video đính kèm: ${body.media_urls.length}`,
        body.scheduled_at
          ? `Lịch đăng dự kiến: ${new Date(body.scheduled_at).toLocaleString('vi-VN')}`
          : 'Đăng sau khi Giám đốc phê duyệt.',
        `Nội dung:\n${body.caption.slice(0, 800)}`,
      ].join('\n'),
      plan_version: 1,
      level: 'red',
    });

    const created = await socialRepo.createPost({
      platform: 'facebook',
      account_id: page.id,
      content_type: 'post',
      title: body.title,
      caption: body.caption,
      hashtags: body.hashtags,
      media_urls: body.media_urls,
      privacy: 'public',
      scheduled_at: body.scheduled_at || null,
      status: 'pending_approval',
      approval_id: app.id,
      source_task_id: sourceTask.id,
      created_by: 'SOCGO AI Facebook Marketing Manager',
    });

    // Giữ phiếu ở trạng thái PENDING_APPROVAL (CHƯA COMPLETED cho tới khi đăng thật lên Page!)
    await repo.updateTask(sourceTask.id, {
      status: 'PENDING_APPROVAL',
      output_text: [
        `Đã đẩy bài **${created.code}** sang Facebook Marketing Manager (/social/facebook) cho Fanpage **${page.name}**.`,
        `- Trạng thái: **Chờ Giám đốc phê duyệt (mức đỏ)**`,
        `- Tệp ảnh/video đính kèm: ${body.media_urls.length}`,
        `- Phiếu sẽ tự động chuyển **Hoàn thành (COMPLETED)** ngay sau khi bài được đăng thật lên Fanpage và xác minh permalink.`,
      ].join('\n'),
      output_files: body.media_urls,
    });
    await repo.addTaskLog({
      task_id: sourceTask.id,
      actor: 'SOCGO AI Facebook Marketing Manager',
      action: 'FACEBOOK_POST_QUEUED_APPROVAL',
      note: `Đã tạo bài ${created.code} trên Fanpage ${page.name} (${body.media_urls.length} media), đang chờ Giám đốc duyệt & đăng thật.`,
    });

    broadcastRealtime('approvals', 'INSERT', app.id);
    broadcastRealtime('social_posts', 'INSERT', created.id);
    broadcastRealtime('tasks', 'UPDATE', sourceTask.id);

    res.status(201).json({
      data: {
        post: created,
        approval_id: app.id,
        account_name: page.name,
        already_exists: false,
      },
    });
  } catch (err) {
    next(err);
  }
});

workerRouter.post('/email/launch-campaign', async (req, res, next) => {
  try {
    const body = launchEmailCampaignSchema.parse(req.body);
    const sourceTask = await repo.getTask(body.source_task_id);
    if (!sourceTask) throw new AppError('Không tìm thấy phiếu công việc nguồn.', 404, 'NOT_FOUND');

    const prefix = `[${sourceTask.code}]`;
    const [accounts, campaigns, taskApprovals] = await Promise.all([
      emailRepo.listAccounts(),
      emailRepo.listCampaigns(),
      repo.listApprovals({ taskId: sourceTask.id }),
    ]);

    // Không gửi trùng: mỗi phiếu chỉ có 1 chiến dịch email
    const existing = campaigns.find((c) => c.title.startsWith(prefix));
    if (existing) {
      if (existing.status === 'running') void triggerEmailSchedulerTick();
      res.json({
        data: {
          campaign: existing,
          account_email: accounts.find((a) => existing.account_ids.includes(a.id))?.email || '',
          already_exists: true,
          needs_approval: existing.status === 'pending_approval',
          approval_id: existing.approval_id,
        },
      });
      return;
    }

    const ready = accounts.filter((a) => a.enabled && a.status === 'active' && Boolean(a.encrypted_credentials));
    const account = ready.find((a) => a.is_default) || ready[0];
    if (!account) {
      const broken = accounts.find((a) => a.enabled && a.last_error);
      throw new AppError(
        broken
          ? `Tài khoản email ${broken.email} đang lỗi: ${broken.last_error}. Vào mục Email → Tài khoản để kết nối lại (Mật khẩu ứng dụng Gmail).`
          : 'Chưa có tài khoản email nào đang bật trong mục Email → Tài khoản.',
        400,
        'NO_EMAIL_ACCOUNT'
      );
    }

    const seen = new Set<string>();
    const targets = body.recipients
      .map((r) => ({ email: r.email.trim().toLowerCase(), name: (r.name || '').trim() }))
      .filter((r) => r.email !== account.email.toLowerCase() && !seen.has(r.email) && seen.add(r.email));

    let autoResolveNote = '';
    if (targets.length === 0) {
      // Tự động lấy danh sách người nhận từ Danh bạ Email & Khách hàng CRM (ưu tiên khớp khu vực/nhóm & đúng số lượng yêu cầu)
      const [projectRow, projMsgs, emailContacts, crmCustomers] = await Promise.all([
        sourceTask.project_id ? repo.getProject(sourceTask.project_id).catch(() => null) : Promise.resolve(null),
        sourceTask.project_id ? repo.listCeoMessages(sourceTask.project_id).catch(() => []) : Promise.resolve([]),
        emailRepo.listContacts().catch(() => []),
        crmRepo.listCustomers().catch(() => []),
      ]);
      const directorText = projMsgs
        .filter((m) => m.sender === 'director')
        .slice(0, 4)
        .map((m) => m.content)
        .join(' ');
      const filterHaystack = normalizeViText(
        `${sourceTask.title || ''} ${sourceTask.goal || ''} ${sourceTask.inputs || ''} ${projectRow?.name || ''} ${projectRow?.goal || ''} ${directorText}`
      );
      const capMatch = /(?:toi|cho|gui|chon|danh sach)\s+(\d{1,3})\s+(?:khach hang|khach|doi tac|doanh nghiep|dia chi|email|nguoi)/i.exec(
        filterHaystack
      );
      const cap = capMatch ? Math.max(1, Math.min(200, Number(capMatch[1]))) : 20;

      // Nhận diện Ngành nghề + Tỉnh/Thành + Miền chuẩn hóa để lọc Danh bạ Đối Tác & Danh bạ Email
      const detectedIndustry = classifyIndustryGroup(filterHaystack, '', '');
      const hasExplicitIndustry = detectedIndustry !== 'Dịch vụ & Khác';
      const detectedEmailProv = detectProvinceFromText(filterHaystack);
      const detectedProvince = detectedEmailProv?.province || '';
      const hasExplicitProvince = Boolean(detectedProvince);
      const detectedRegion = filterHaystack.includes('mien bac')
        ? 'Miền Bắc'
        : filterHaystack.includes('mien trung')
        ? 'Miền Trung'
        : filterHaystack.includes('mien nam')
        ? 'Miền Nam'
        : '';

      // Ưu tiên lấy từ Danh bạ Đối Tác (khi yêu cầu nhắc đối tác / doanh nghiệp / ngành nghề / tỉnh thành, hoặc làm nguồn chính)
      const dirRes = await queryDirectoryEmailTargets({
        industry: hasExplicitIndustry ? detectedIndustry : undefined,
        province: hasExplicitProvince ? detectedProvince : undefined,
        region: !hasExplicitProvince && detectedRegion ? detectedRegion : undefined,
        limit: cap,
        excludeRecentDays: 7,
      }).catch(() => ({ total_matched: 0, targets: [] }));

      const preferDirectory =
        /\b(doi tac|doanh nghiep|danh ba|cong ty)\b/.test(filterHaystack) ||
        hasExplicitIndustry ||
        hasExplicitProvince ||
        Boolean(detectedRegion);

      if (preferDirectory && dirRes.targets.length > 0) {
        for (const d of dirRes.targets) {
          if (d.email === account.email.toLowerCase() || seen.has(d.email)) continue;
          seen.add(d.email);
          targets.push({ email: d.email, name: d.name });
        }
        const filterDesc = [
          hasExplicitIndustry ? `Ngành: ${detectedIndustry}` : '',
          hasExplicitProvince ? `Tỉnh: ${detectedProvince}` : detectedRegion || '',
        ]
          .filter(Boolean)
          .join(' · ');
        autoResolveNote = ` (tự lấy ${targets.length}/${dirRes.total_matched} email từ Danh bạ Đối Tác${filterDesc ? ` [${filterDesc}]` : ''})`;
      }

      if (targets.length < cap) {
        // Bổ sung thêm từ Danh bạ Email & Khách hàng CRM nếu chưa đủ số lượng
        const locationMatch = /(?:tai|o|khu vuc)\s+([a-z0-9\s]{2,35}?)(?:\s+(?:voi|noi dung|truoc|trong|cho|de|ve)|$|,|\.)/i.exec(
          filterHaystack
        );
        const locationQuery = locationMatch ? locationMatch[1].trim() : '';
        const filterKeywords = [
          ...(locationQuery ? [locationQuery] : []),
          ...(hasExplicitProvince ? [normalizeViText(detectedProvince)] : []),
          ...(hasExplicitIndustry ? [normalizeViText(detectedIndustry)] : []),
          ...['ha noi', 'ho chi minh', 'hcm', 'sai gon', 'da nang', 'hai phong', 'can tho', 'tai xe', 'doi tac', 'doanh nghiep', 'bds', 'bat dong san', 'vip', 'hot'].filter(
            (kw) => filterHaystack.includes(kw) && kw !== locationQuery
          ),
        ];

        const pool: { email: string; name: string; searchable: string; source: 'email' | 'crm' }[] = [];
        const poolSeen = new Set<string>([account.email.toLowerCase(), ...Array.from(seen)]);
        for (const c of emailContacts) {
          const em = (c.email || '').trim().toLowerCase();
          if (!em || !em.includes('@') || c.is_unsubscribed || c.bounce_status !== 'valid' || poolSeen.has(em)) continue;
          poolSeen.add(em);
          pool.push({
            email: em,
            name: (c.full_name || c.company_name || '').trim(),
            searchable: normalizeViText(
              `${c.full_name || ''} ${c.company_name || ''} ${(c.tags || []).join(' ')} ${c.source || ''} ${Object.values(c.custom_vars || {}).join(' ')}`
            ),
            source: 'email',
          });
        }
        for (const c of crmCustomers) {
          const em = (c.email || '').trim().toLowerCase();
          if (!em || !em.includes('@') || poolSeen.has(em)) continue;
          poolSeen.add(em);
          pool.push({
            email: em,
            name: (c.full_name || c.company_name || '').trim(),
            searchable: normalizeViText(
              `${c.full_name || ''} ${c.company_name || ''} ${c.address || ''} ${c.category || ''} ${c.industry || ''} ${(c.tags || []).join(' ')} ${c.notes || ''}`
            ),
            source: 'crm',
          });
        }

        const scored = pool
          .map((p) => {
            let score = 0;
            for (const kw of filterKeywords) {
              if (kw && p.searchable.includes(kw)) score += 10;
            }
            return { ...p, score };
          })
          .sort((a, b) => b.score - a.score);

        const need = cap - targets.length;
        const picked = scored.slice(0, need);
        const matchedCount = picked.filter((p) => p.score > 0).length;
        for (const p of picked) {
          if (!seen.has(p.email)) {
            seen.add(p.email);
            targets.push({ email: p.email, name: p.name });
          }
        }
        if (!autoResolveNote && targets.length > 0) {
          autoResolveNote =
            filterKeywords.length > 0
              ? ` (tự chọn ${targets.length} địa chỉ từ Danh bạ Email/CRM, khớp bộ lọc "${filterKeywords.slice(0, 3).join(', ')}": ${matchedCount})`
              : ` (tự chọn ${targets.length} địa chỉ từ Danh bạ Email/CRM)`;
        }
      }
    }

    if (targets.length === 0) {
      throw new AppError(
        'Chưa có địa chỉ email người nhận nào trong phiếu, Danh bạ Email và Khách hàng CRM. Anh thêm danh bạ email hoặc ghi rõ địa chỉ người nhận rồi chạy lại nhé.',
        400,
        'NO_EMAIL_TARGETS'
      );
    }

    let approvalId = taskApprovals.find((a) => a.status === 'approved')?.id || null;
    let needsApproval = false;
    if (!approvalId) {
      const approval = await repo.createApproval({
        project_id: sourceTask.project_id,
        title: `[Email] ${sourceTask.code} – ${body.title}`,
        content: [
          `Gửi email từ ${account.email} tới ${targets.map((t) => t.email).join(', ')}`,
          `Tiêu đề: ${body.subject}`,
        ].join('\n'),
        level: 'red',
        plan_version: 1,
      });
      approvalId = approval.id;
      needsApproval = !(await autoApproveIfFullMode(approval.id));
      if (needsApproval) broadcastRealtime('approvals', 'INSERT', approval.id);
    }

    await emailRepo.upsertContacts(
      targets.map((t) => ({ email: t.email, full_name: t.name, company_name: '', phone: '', source: 'campaign' }))
    );
    const campaign = await emailRepo.createCampaign({
      title: `${prefix} ${body.title}`.slice(0, 200),
      status: needsApproval ? 'pending_approval' : 'running',
      approval_id: approvalId,
      account_ids: [account.id],
      targets,
      stop_on_reply: true,
      track_opens: true,
      track_clicks: true,
      auto_reply_enabled: false,
      start_time: '00:00',
      end_time: '23:59',
      daily_limit: Math.min(100, Math.max(10, targets.length)),
      min_delay_sec: 15,
      max_delay_sec: 30,
      steps: [
        { step_order: 1, delay_days: 0, delay_hours: 0, condition: 'all', subject: body.subject, body_html: body.body_html },
      ],
    });

    broadcastRealtime('email_campaigns', 'INSERT', campaign.id);
    await repo.addTaskLog({
      task_id: sourceTask.id,
      actor: 'email-engine',
      action: needsApproval ? 'EMAIL_CAMPAIGN_PENDING_APPROVAL' : 'EMAIL_CAMPAIGN_STARTED',
      note: needsApproval
        ? `Đã tạo chiến dịch email ${campaign.code}, chờ Giám đốc duyệt.`
        : `Đã tạo và chạy chiến dịch email ${campaign.code} từ ${account.email} tới ${targets.length} địa chỉ${autoResolveNote}.`,
    });
    if (!needsApproval) void triggerEmailSchedulerTick();

    res.status(201).json({
      data: { campaign, account_email: account.email, needs_approval: needsApproval, approval_id: approvalId },
    });
  } catch (err) {
    next(err);
  }
});

workerRouter.get('/ai-connections', async (_req, res, next) => {
  try {
    const settings = await repo.getSettings();
    const rawKey = resolveGeminiApiKey(settings);
    const geminiApiEnabled = Boolean(settings.gemini_enabled && rawKey);
    const openaiKey = settings.openai_enabled ? resolveOpenAiApiKey(settings) : '';
    res.json({
      data: {
        gemini_enabled: Boolean(settings.gemini_enabled ?? true),
        gemini_api_key: geminiApiEnabled ? rawKey : '',
        gemini_mode: settings.gemini_mode || 'auto',
        gemini_url: settings.gemini_url || 'https://gemini.google.com/app',
        gemini_text_model: settings.gemini_text_model || 'gemini-2.5-flash',
        gemini_image_model: settings.gemini_image_model || 'gemini-2.5-flash-image',
        gemini_video_model: settings.gemini_video_model || 'veo-2.0-generate-001',
        openai_api_key: openaiKey,
        openai_model: settings.openai_model || 'gpt-4o-mini',
        openai_base_url: settings.openai_base_url || 'https://api.openai.com/v1',
        flow_enabled: Boolean(settings.flow_enabled ?? true),
        flow_url: settings.flow_url || 'https://labs.google/fx/tools/flow',
        flow_mode: settings.flow_mode || 'auto',
        flow_online: isFlowRunnerOnline(settings),
        flow_worker_name: settings.flow_worker_name || '',
        flow_need_login: Boolean(settings.flow_need_login),
      },
    });
  } catch (err) {
    next(err);
  }
});

// ---- Google AI Browser Runner (Gemini Web + AI Flow chung 1 phiên đăng nhập Email Google trên Chrome máy anh) ----
workerRouter.post('/flow/claim', async (req, res, next) => {
  try {
    const workerName = String(req.body?.workerName || 'May-Anh-Hai-Google').slice(0, 80);
    const settings = await repo.getSettings();
    await repo.updateSettings({
      flow_last_seen_at: new Date().toISOString(),
      flow_worker_name: workerName,
    });
    broadcastRealtime('settings', 'UPDATE', settings.id);

    if (settings.flow_need_login) {
      res.json({
        data: {
          wait_reason:
            'Tài khoản Email Google (Gemini & AI Flow) đang cần đăng nhập lại. Anh chạy dang-nhap-google.bat rồi bấm "Đã đăng nhập lại" trong Cấu hình → AI Gateway.',
        },
      });
      return;
    }

    const [tasks, projects, approvals, workers] = await Promise.all([
      repo.listTasks(),
      repo.listProjects(),
      repo.listApprovals(),
      repo.listWorkers(),
    ]);
    const taskById = new Map(tasks.map((t) => [t.id, t]));
    const projectById = new Map(projects.map((p) => [p.id, p]));
    const geminiBrowserActive = Boolean(settings.gemini_enabled ?? true) && (settings.gemini_mode || 'auto') !== 'api';
    const flowBrowserActive = Boolean(settings.flow_enabled ?? true) && (settings.flow_mode || 'auto') !== 'veo_fallback';

    const candidates = tasks
      .filter((t) => {
        if (t.status !== 'QUEUED' && t.status !== 'BLOCKED') return false;
        const exec = (t.executor || '').toLowerCase();
        const isFlowTask = flowBrowserActive && (exec === 'flow' || t.task_category === 'video');
        const isGeminiTask = geminiBrowserActive && exec === 'gemini';
        const isChatgptFallbackCandidate =
          t.status === 'BLOCKED' &&
          (exec === 'chatgpt' || exec === 'codex') &&
          (geminiBrowserActive || flowBrowserActive);
        if (!isFlowTask && !isGeminiTask && !isChatgptFallbackCandidate) return false;
        const proj = projectById.get(t.project_id);
        if (proj?.status === 'paused') return false;
        const depsReady = (t.depends_on || []).every((depId) => taskById.get(depId)?.status === 'COMPLETED');
        if (!depsReady) return false;
        if (t.autonomy === 'red') {
          const hasApproved = approvals.some((a) => a.task_id === t.id && a.status === 'approved');
          if (!hasApproved) return false;
        }
        return true;
      })
      .sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime());

    let task: Task | null = null;
    let fallbackProviderHint: 'flow' | 'gemini' | null = null;
    for (const cand of candidates) {
      if (cand.status === 'BLOCKED') {
        const logs = await repo.listTaskLogs(cand.id);
        const lastBlock = [...logs].reverse().find((l) => l.action === 'BLOCKED');
        const noteNorm = normalizeViText(lastBlock?.note || '');
        const exec = (cand.executor || '').toLowerCase();
        if (exec === 'chatgpt' || exec === 'codex') {
          if (noteNorm.includes('chuyen sang ai flow')) {
            fallbackProviderHint = 'flow';
            task = cand;
            break;
          }
          if (noteNorm.includes('chuyen sang ai gemini')) {
            fallbackProviderHint = 'gemini';
            task = cand;
            break;
          }
          continue;
        }
        if (
          noteNorm &&
          !noteNorm.includes('flow') &&
          !noteNorm.includes('gemini') &&
          !noteNorm.includes('google') &&
          !noteNorm.includes('trinh duyet') &&
          !noteNorm.includes('video')
        ) {
          continue;
        }
      }
      task = cand;
      break;
    }

    if (!task) {
      res.json({ data: null });
      return;
    }

    const execLower = (task.executor || '').toLowerCase();
    const provider: 'flow' | 'gemini' =
      fallbackProviderHint || (execLower === 'gemini' ? 'gemini' : 'flow');
    const taskKind: 'video' | 'image' | 'content' =
      task.task_category === 'video' || provider === 'flow'
        ? 'video'
        : task.task_category === 'image'
        ? 'image'
        : 'content';
    const targetUrl =
      provider === 'gemini'
        ? settings.gemini_url || 'https://gemini.google.com/app'
        : settings.flow_url || 'https://labs.google/fx/tools/flow';

    const updated = await repo.updateTask(task.id, { status: 'IN_PROGRESS' });
    const workerId = workers[0]?.id || null;
    let runId = '';
    if (workerId) {
      const run = await repo.createTaskRun({
        task_id: task.id,
        worker_id: workerId,
        executor: provider === 'gemini' ? 'gemini-browser' : 'flow-browser',
        attempt: (task.rework_count || 0) + 1,
        prompt: `${provider === 'gemini' ? 'Gemini Web' : 'AI Flow'} (${targetUrl})`,
        output: '',
        status: 'running',
        error: '',
      });
      runId = run.id;
    }
    await repo.addTaskLog({
      task_id: task.id,
      actor: workerName,
      action: provider === 'gemini' ? 'GEMINI_BROWSER_CLAIM' : 'FLOW_BROWSER_CLAIM',
      note: `Trình duyệt Google (${workerName}) đã nhận phiếu ${task.code} chạy bằng ${provider === 'gemini' ? 'Gemini Web' : 'AI Flow'}.`,
    });
    broadcastRealtime('tasks', 'UPDATE', task.id);

    const cache = new Map<string, string[]>();
    const depOutputs = (task.depends_on || [])
      .map((id) => taskById.get(id))
      .filter((d): d is Task => Boolean(d))
      .map((d) => ({
        code: d.code,
        title: d.title,
        output_text: truncateText(d.output_text || '', 2500),
        output_files: (d.output_files || [])
          .map((f) => resolveUploadFileUrl(f, d.company_id || task.company_id, cache))
          .filter((u): u is string => Boolean(u)),
      }));

    res.json({
      data: {
        task: updated,
        runId,
        provider,
        task_kind: taskKind,
        flow_url: targetUrl,
        dependency_outputs: depOutputs,
        input_files: (task.input_files || []).map((ref) => `/uploads/${ref}`),
      },
    });
  } catch (err) {
    next(err);
  }
});

/**
 * Luật anh Hải 12/12 (Marketing: content / ảnh / video): AI nào lỗi/ngắt -> chuyển AI khác; tất cả lỗi -> Claude.
 * Trình duyệt Google (Gemini Web / AI Flow) lỗi -> đưa phiếu về hàng chờ, ghi log GOOGLE_AI_FAILED để Worker
 * không giao lại trình duyệt: content/ảnh chuyển ChatGPT (rồi Gemini API → Claude), video thử Gemini Veo API rồi Claude.
 */
async function requeueAfterGoogleAiFailure(task: Task, workerName: string, reason: string) {
  const exec = (task.executor || '').toLowerCase();
  const isVideo = task.task_category === 'video' || exec === 'flow';
  const nextExecutor = isVideo ? task.executor : exec === 'gemini' ? 'chatgpt' : task.executor;
  await repo.updateTask(task.id, { status: 'QUEUED', executor: nextExecutor });
  await repo.addTaskLog({
    task_id: task.id,
    actor: workerName,
    action: 'GOOGLE_AI_FAILED',
    note: `${reason} → tự chuyển AI khác (${isVideo ? 'Gemini Veo API, rồi Claude' : 'ChatGPT / Gemini API, rồi Claude'}).`,
  });
}

workerRouter.post('/flow/jobs/:taskId/result', async (req, res, next) => {
  try {
    const task = await repo.getTask(req.params.taskId);
    if (!task) throw new AppError('Không tìm thấy phiếu công việc.', 404, 'NOT_FOUND');

    const ok = Boolean(req.body?.ok);
    const needLogin = Boolean(req.body?.need_login);
    const errorMsg = String(req.body?.error || '').trim();
    const summary = String(req.body?.summary || '').trim();
    const files: string[] = Array.isArray(req.body?.files)
      ? req.body.files.map((f: unknown) => String(f)).filter(Boolean)
      : [];
    const runId = typeof req.body?.runId === 'string' ? req.body.runId : '';
    const workerName = String(req.body?.workerName || 'May-Anh-Hai-Flow');

    if (runId) {
      await repo.updateTaskRun(runId, {
        status: ok ? 'succeeded' : 'failed',
        output: summary || errorMsg,
        error: ok ? '' : errorMsg,
        finished_at: new Date().toISOString(),
      }).catch(() => {});
    }

    if (needLogin) {
      await repo.updateSettings({
        flow_need_login: true,
        flow_last_error: 'Phiên đăng nhập Google Flow hết hạn — cần chạy dang-nhap-flow.bat để đăng nhập lại.',
      });
      await requeueAfterGoogleAiFailure(task, workerName, 'Trình duyệt Google (Gemini / AI Flow) cần đăng nhập lại');
      broadcastRealtime('settings', 'UPDATE');
      broadcastRealtime('tasks', 'UPDATE', task.id);
      res.json({ ok: true, need_login: true });
      return;
    }

    if (ok) {
      const mergedFiles = files.length > 0 ? Array.from(new Set([...task.output_files, ...files])) : task.output_files;
      await repo.updateSettings({ flow_need_login: false, flow_last_error: '' });
      await repo.updateTask(task.id, {
        status: 'CEO_REVIEW',
        output_text: summary || 'Đã tạo video bằng AI Flow thành công và đính kèm kết quả.',
        output_files: mergedFiles,
      });
      await repo.addTaskLog({
        task_id: task.id,
        actor: workerName,
        action: 'FLOW_VIDEO_DONE',
        note: `AI Flow đã tạo xong video (${files.length} tệp đính kèm) → chuyển Chờ CEO kiểm tra.`,
      });
    } else {
      await repo.updateSettings({ flow_last_error: errorMsg || 'Không tạo được video trên AI Flow.' });
      await requeueAfterGoogleAiFailure(task, workerName, `Gemini / AI Flow gặp lỗi: ${errorMsg || 'không rõ nguyên nhân'}`);
    }

    broadcastRealtime('settings', 'UPDATE');
    broadcastRealtime('tasks', 'UPDATE', task.id);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

workerRouter.post('/flow/relogin-done', async (_req, res, next) => {
  try {
    await repo.updateSettings({ flow_need_login: false, flow_last_error: '' });
    broadcastRealtime('settings', 'UPDATE');
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// SG-023: Worker tải tệp đính kèm (ảnh Giám đốc gửi, tệp đầu vào). Chỉ phục vụ tệp nằm trong thư mục uploads.
workerRouter.get('/files', async (req, res, next) => {
  try {
    const ref = typeof req.query.ref === 'string' ? req.query.ref : '';
    const full = uploadRefToPath(ref);
    if (!full) throw new AppError('Không tìm thấy tệp.', 404, 'NOT_FOUND');
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.sendFile(full);
  } catch (err) {
    next(err);
  }
});
