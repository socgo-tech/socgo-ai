import { Router } from 'express';
import { z } from 'zod';
import { repo } from '../db/index.js';
import type { PlanPayload } from '../types.js';
import { detectSystemAnomalies } from '../utils/orchestration.js';
import { broadcastRealtime } from '../utils/realtime.js';
import { autoApproveIfFullMode } from '../utils/autoApprove.js';
import { resolveGeminiApiKey } from './settings.js';

export const ceoRouter = Router();

const sendMessageSchema = z.object({
  content: z.string().trim().min(1, 'Nội dung tin nhắn không được để trống.'),
  projectId: z.string().uuid().nullable().optional(),
  attachments: z.array(z.string()).optional(),
});

const planAllocationSchema = z.object({
  department: z.string(),
  summary: z.string(),
  timeline: z.string().optional(),
  color: z.string().optional(),
});

const planTaskSchema = z.object({
  title: z.string().min(1),
  goal: z.string().optional(),
  department: z.string().optional(),
  assignee_name: z.string().optional(),
  inputs: z.string().optional(),
  expected_output: z.string().optional(),
  acceptance_criteria: z.string().optional(),
  autonomy: z.enum(['green', 'yellow', 'red']).optional(),
  depends_on_index: z.array(z.number().int().min(0)).optional(),
  executor: z.string().optional(),
  tools: z.array(z.string()).optional(),
  due_date: z.string().nullable().optional(),
});

const planObjectSchema = z.object({
  code: z.string().optional(),
  title: z.string().min(1),
  goal: z.string().optional(),
  summary: z.string().optional(),
  content: z.string().optional(),
  level: z.enum(['yellow', 'red']).optional(),
  allocations: z.array(planAllocationSchema).optional(),
  tasks: z.array(planTaskSchema).optional(),
});

const replySchema = z.object({
  text: z.string().trim().min(1, 'Nội dung trả lời không được để trống.'),
  projectId: z.string().uuid().nullable().optional(),
  attachments: z.array(z.string()).optional(),
  plan: z.union([planObjectSchema, z.string().min(1)]).nullable().optional(),
});

// List all CEO messages (optionally filtered by projectId)
ceoRouter.get('/messages', async (req, res, next) => {
  try {
    const projectId = typeof req.query.projectId === 'string' && req.query.projectId ? req.query.projectId : undefined;
    const messages = await repo.listCeoMessages(projectId);
    const approvals = await repo.listApprovals();
    const approvalMap = new Map(approvals.map((a) => [a.id, a]));

    const enriched = messages.map((m) => ({
      ...m,
      approval: m.approval_id ? approvalMap.get(m.approval_id) || null : null,
    }));
    res.json({ data: enriched });
  } catch (err) {
    next(err);
  }
});

// Director sends a message to AI CEO
ceoRouter.post('/messages', async (req, res, next) => {
  try {
    const body = sendMessageSchema.parse(req.body);
    const message = await repo.createCeoMessage({
      project_id: body.projectId ?? null,
      sender: 'director',
      content: body.content,
      attachments: body.attachments ?? [],
      status: 'new',
    });
    broadcastRealtime('ceo_messages', 'INSERT', message.id);
    res.status(201).json({ data: message });
  } catch (err) {
    next(err);
  }
});

// window.socgo.inbox() — returns director messages with status = new and marks them read
ceoRouter.get('/inbox', async (_req, res, next) => {
  try {
    const messages = await repo.getInboxAndMarkRead();
    if (messages.length > 0) {
      broadcastRealtime('ceo_messages', 'UPDATE');
    }
    res.json({ data: messages });
  } catch (err) {
    next(err);
  }
});

// window.socgo.reply(text, { projectId, plan }) — CEO replies; if plan present, creates plan card + red approval
ceoRouter.post('/reply', async (req, res, next) => {
  try {
    const body = replySchema.parse(req.body);
    let planData: PlanPayload | null = null;
    let approval = null;

    if (body.plan) {
      if (typeof body.plan === 'string') {
        planData = {
          code: `KH-${String(Math.floor(100 + Math.random() * 899))}`,
          title: 'Kế hoạch triển khai từ AI CEO',
          goal: body.plan,
          content: body.plan,
          level: 'red',
          allocations: [],
        };
      } else {
        planData = {
          code: body.plan.code || `KH-${String(Math.floor(100 + Math.random() * 899))}`,
          title: body.plan.title,
          goal: body.plan.goal || body.plan.summary || '',
          content: body.plan.content || body.plan.goal || body.plan.summary || '',
          level: 'red',
          allocations: body.plan.allocations || [],
          tasks: body.plan.tasks || [],
        };
      }

      const approvalContent =
        planData.content ||
        [
          planData.goal,
          ...(planData.allocations || []).map((a) => `• ${a.department}: ${a.summary} (${a.timeline || 'Theo tiến độ'})`),
        ]
          .filter(Boolean)
          .join('\n');

      // SPEC.md section 4: plan creates plan card + approvals record at level 'red'
      approval = await repo.createApproval({
        project_id: body.projectId ?? null,
        task_id: null,
        title: planData.title,
        content: approvalContent || body.text,
        plan_version: 1,
        level: 'red',
      });
    }

    const message = await repo.createCeoMessage({
      project_id: body.projectId ?? null,
      sender: 'ceo',
      content: body.text,
      attachments: body.attachments ?? [],
      status: 'done',
      plan_data: planData,
      approval_id: approval?.id ?? null,
    });
    if (approval) {
      const didAuto = await autoApproveIfFullMode(approval.id);
      if (didAuto) {
        approval = { ...approval, status: 'approved' };
      } else {
        broadcastRealtime('approvals', 'INSERT', approval.id);
      }
    }
    broadcastRealtime('ceo_messages', 'INSERT', message.id);

    res.status(201).json({
      data: {
        ...message,
        approval,
      },
      approval,
    });
  } catch (err) {
    next(err);
  }
});

// CEO Periodic Monitoring Logs (token-optimized code-first health check)
ceoRouter.get('/monitor-logs', async (req, res, next) => {
  try {
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 30));
    const [logs, settings] = await Promise.all([repo.listMonitorLogs(limit), repo.getSettings()]);
    res.json({
      data: logs,
      meta: {
        monitor_interval_minutes: settings.monitor_interval_minutes ?? 15,
        last_monitor_run_at: settings.last_monitor_run_at ?? null,
        last_monitor_status: settings.last_monitor_status ?? 'ok',
      },
    });
  } catch (err) {
    next(err);
  }
});

// Trigger instant code-only anomaly check (0 LLM tokens)
ceoRouter.post('/monitor/run', async (_req, res, next) => {
  try {
    const [tasks, workers, runs, settings] = await Promise.all([
      repo.listTasks(),
      repo.listWorkers(),
      repo.listAllTaskRuns(),
      repo.getSettings(),
    ]);
    const check = detectSystemAnomalies({ tasks, workers, runs, settings });
    const nowIso = new Date().toISOString();
    const logItem = await repo.createMonitorLog({
      status: check.status === 'ok' ? 'ok' : 'incident',
      incidents_count: check.incidents.length,
      used_llm: false,
      summary: check.summary,
      action_taken: check.incidents.length === 0 ? 'Không cần can thiệp.' : 'Đã ghi nhận sự cố để Worker/CEO xử lý.',
      raw_findings: check.incidents,
    });
    await repo.updateSettings({
      last_monitor_run_at: nowIso,
      last_monitor_status: check.status,
    });
    broadcastRealtime('ceo_monitor_logs', 'INSERT', logItem.id);
    broadcastRealtime('settings', 'UPDATE');
    res.json({ data: logItem, check });
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------------------
// Voice input fallback: phones without Web Speech (iPhone PWA/Safari) record
// audio and send it here; Gemini transcribes it to Vietnamese text.
// ---------------------------------------------------------------------------
const ASR_URL = (process.env.ASR_URL || '').trim().replace(/\/$/, '');
let asrUpCache: { at: number; up: boolean } | null = null;

async function isVietAsrUp(): Promise<boolean> {
  if (!ASR_URL) return false;
  if (asrUpCache && Date.now() - asrUpCache.at < 60_000) return asrUpCache.up;
  let up = false;
  try {
    const r = await fetch(`${ASR_URL}/health`, { signal: AbortSignal.timeout(3000) });
    up = r.ok;
  } catch {
    up = false;
  }
  asrUpCache = { at: Date.now(), up };
  return up;
}

const MIME_EXT: Record<string, string> = {
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/webm': 'webm',
  'audio/mp4': 'm4a',
  'audio/ogg': 'ogg',
  'audio/mpeg': 'mp3',
};

async function transcribeWithVietAsr(audio: Buffer, mime: string): Promise<string> {
  const form = new FormData();
  form.append('file', new Blob([new Uint8Array(audio)], { type: mime }), `voice.${MIME_EXT[mime] || 'wav'}`);
  form.append('response_format', 'json');
  form.append('language', 'vi');
  const r = await fetch(`${ASR_URL}/v1/audio/transcriptions`, {
    method: 'POST',
    body: form,
    signal: AbortSignal.timeout(60_000),
  });
  if (!r.ok) throw new Error(`viet-asr HTTP ${r.status}: ${(await r.text().catch(() => '')).slice(0, 200)}`);
  const json = (await r.json()) as { text?: string };
  asrUpCache = { at: Date.now(), up: true };
  return (json.text || '').trim();
}

const transcribeSchema = z.object({
  audio: z.string().min(16).max(4_500_000),
  mimeType: z.string().trim().min(3).max(80),
});

ceoRouter.post('/transcribe', async (req, res, next) => {
  try {
    const body = transcribeSchema.parse(req.body);
    const mimeBase = body.mimeType.split(';')[0].trim() || 'audio/webm';

    // 1) Self-hosted VietASR on the VPS (no API key, proper Vietnamese text).
    if (ASR_URL) {
      try {
        const text = await transcribeWithVietAsr(Buffer.from(body.audio, 'base64'), mimeBase);
        res.json({ data: { text, engine: 'viet-asr' } });
        return;
      } catch (err) {
        // fall through to Gemini
        console.warn('[transcribe] viet-asr failed, falling back to Gemini:', err instanceof Error ? err.message : err);
      }
    }

    // 2) Fallback: Gemini.
    const settings = await repo.getSettings();
    const apiKey = resolveGeminiApiKey(settings);
    if (!apiKey) {
      res.status(503).json({
        error: { message: 'Chưa cấu hình Gemini API key nên chưa đổi giọng nói thành chữ được. Anh dùng nút micro trên bàn phím nhé.' },
      });
      return;
    }
    const mimeType = mimeBase;
    const model = (process.env.GEMINI_STT_MODEL || 'gemini-2.5-flash').trim();
    const r = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [
            {
              role: 'user',
              parts: [
                {
                  text:
                    'Chép lại chính xác lời nói trong đoạn ghi âm này thành văn bản tiếng Việt có dấu, có dấu câu. ' +
                    'Chỉ trả về đúng nội dung lời nói, không thêm giải thích. Nếu không nghe rõ lời nào, trả về chuỗi rỗng.',
                },
                { inline_data: { mime_type: mimeType, data: body.audio } },
              ],
            },
          ],
          generationConfig: { temperature: 0 },
        }),
        signal: AbortSignal.timeout(60_000),
      }
    );
    const json = (await r.json().catch(() => ({}))) as {
      candidates?: { content?: { parts?: { text?: string }[] } }[];
      error?: { message?: string };
    };
    if (!r.ok) {
      res.status(502).json({ error: { message: `Không đổi được giọng nói thành chữ: ${json?.error?.message || `HTTP ${r.status}`}` } });
      return;
    }
    const text = (json.candidates?.[0]?.content?.parts || [])
      .map((p) => p.text || '')
      .join(' ')
      .trim();
    res.json({ data: { text, engine: 'gemini' } });
  } catch (err) {
    next(err);
  }
});

ceoRouter.get('/asr-status', async (_req, res) => {
  res.json({ data: { available: await isVietAsrUp() } });
});
