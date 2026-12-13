import { Router } from 'express';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { z } from 'zod';
import { repo } from '../db/index.js';
import { getPool } from '../db/pgClient.js';
import type { PlanPayload } from '../types.js';
import { detectSystemAnomalies } from '../utils/orchestration.js';
import { broadcastRealtime } from '../utils/realtime.js';
import { autoApproveIfFullMode } from '../utils/autoApprove.js';
import { resolveGeminiApiKey, resolveOpenAiApiKey } from './settings.js';
import {
  isEmergencyStopActive,
  resumeEmergencyStop,
  triggerEmergencyStop,
} from '../emergency/emergencyService.js';

export const ceoRouter = Router();

const sendMessageSchema = z.object({
  content: z.string().trim().min(1, 'Nội dung tin nhắn không được để trống.'),
  projectId: z.string().uuid().nullable().optional(),
  attachments: z.array(z.string()).optional(),
  clientRequestId: z.string().trim().min(8).max(80).optional(),
});

// Chống gửi trùng: trình duyệt tự gửi lại khi gặp 502/503/504 (máy chủ đang khởi động lại)
// kèm cùng clientRequestId → trả lại đúng tin đã tạo thay vì tạo tin mới.
const recentClientRequests = new Map<string, { at: number; message: unknown }>();
function rememberClientRequest(id: string, message: unknown) {
  const now = Date.now();
  for (const [k, v] of recentClientRequests) if (now - v.at > 15 * 60_000) recentClientRequests.delete(k);
  recentClientRequests.set(id, { at: now, message });
}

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
    const approvalIds = Array.from(
      new Set(messages.map((m) => m.approval_id).filter((id): id is string => Boolean(id)))
    );
    const approvals =
      approvalIds.length > 0
        ? await getPool()
            .query<Record<string, unknown>>(`SELECT * FROM public.approvals WHERE id = ANY($1::uuid[])`, [approvalIds])
            .then((r) => r.rows)
            .catch(() => [])
        : [];
    const approvalMap = new Map(approvals.map((a) => [String(a.id), a]));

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
    const dup = body.clientRequestId ? recentClientRequests.get(body.clientRequestId) : undefined;
    if (dup) {
      res.status(200).json({ data: dup.message, duplicate: true });
      return;
    }
    const message = await repo.createCeoMessage({
      project_id: body.projectId ?? null,
      sender: 'director',
      content: body.content,
      attachments: body.attachments ?? [],
      status: 'new',
    });
    if (body.clientRequestId) rememberClientRequest(body.clientRequestId, message);
    broadcastRealtime('ceo_messages', 'INSERT', message.id);

    // Chế độ khẩn cấp qua chat CEO: xử lý TỨC THÌ 0ms không chờ worker/AI
    const normCmd = body.content
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/đ/g, 'd')
      .replace(/[!?.]+$/g, '')
      .trim();

    if (/^(dung het|dung khan cap|stop all|emergency stop)$/.test(normCmd)) {
      try {
        const st = await triggerEmergencyStop('Giám đốc (Chat CEO)', body.content);
        await getPool().query(`UPDATE public.ceo_messages SET status = 'done' WHERE id = $1`, [message.id]);
        const listLines =
          st.paused_items.length > 0
            ? st.paused_items.map((it, i) => `${i + 1}. **${it.title}** (${it.detail})`).join('\n')
            : '• Không có chiến dịch/lịch gửi nào đang chạy tại thời điểm này.';
        const ceoReply = await repo.createCeoMessage({
          project_id: body.projectId ?? null,
          sender: 'ceo',
          content: `🚨 **ĐÃ BẬT CHẾ ĐỘ DỪNG KHẨN CẤP NGAY LẬP TỨC**\nMọi bộ hẹn giờ gửi Zalo, Email, đăng Fanpage/TikTok/YouTube, đăng nhóm trình duyệt và phiếu gửi ra ngoài đã bị chặn cứng (việc nội bộ vẫn chạy bình thường).\n\n**Các mục đã tạm dừng (${st.paused_items.length}):**\n${listLines}\n\nKhi cần mở lại, anh bấm nút **Chạy lại** trên thanh đỏ đầu trang hoặc nhắn **"chạy lại"**.`,
          attachments: [],
          status: 'done',
          plan_data: null,
          approval_id: null,
        });
        broadcastRealtime('ceo_messages', 'UPDATE', message.id);
        broadcastRealtime('ceo_messages', 'INSERT', ceoReply.id);
      } catch {
        // fallback to normal flow
      }
    } else if (/^(chay lai|mo lai|resume|tat dung khan cap)$/.test(normCmd) && (await isEmergencyStopActive())) {
      try {
        const resResume = await resumeEmergencyStop('Giám đốc (Chat CEO)', { ids: [] });
        await getPool().query(`UPDATE public.ceo_messages SET status = 'done' WHERE id = $1`, [message.id]);
        const remaining = resResume.status.paused_items;
        const listLines =
          remaining.length > 0
            ? remaining.map((it, i) => `${i + 1}. **${it.title}** (${it.detail})`).join('\n')
            : '• Không có mục nào đang tạm dừng.';
        const ceoReply = await repo.createCeoMessage({
          project_id: body.projectId ?? null,
          sender: 'ceo',
          content: `✅ **Đã tắt Chế độ dừng khẩn cấp.**\nĐể đảm bảo an toàn, các chiến dịch/lịch đã dừng **không tự chạy lại hết**.\n\n**Danh sách mục đang chờ anh chọn chạy lại (${remaining.length}):**\n${listLines}\n\nAnh có thể mở nút **Chạy lại** trên thanh đầu trang để tích chọn từng mục hoặc bấm **Chạy lại tất cả**.`,
          attachments: [],
          status: 'done',
          plan_data: null,
          approval_id: null,
        });
        broadcastRealtime('ceo_messages', 'UPDATE', message.id);
        broadcastRealtime('ceo_messages', 'INSERT', ceoReply.id);
      } catch {
        // fallback
      }
    }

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
  const ttl = asrUpCache?.up ? 30_000 : 15_000;
  if (asrUpCache && Date.now() - asrUpCache.at < ttl) return asrUpCache.up;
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
  'audio/wave': 'wav',
  'audio/webm': 'webm',
  'audio/mp4': 'm4a',
  'audio/x-m4a': 'm4a',
  'audio/aac': 'aac',
  'audio/ogg': 'ogg',
  'audio/mpeg': 'mp3',
  'audio/flac': 'flac',
};

async function transcribeWithVietAsr(audio: Buffer, mime: string): Promise<string> {
  const form = new FormData();
  form.append('file', new Blob([new Uint8Array(audio)], { type: mime }), `voice.${MIME_EXT[mime] || 'wav'}`);
  form.append('model', 'vietasr');
  form.append('response_format', 'json');
  form.append('language', 'vi');
  const r = await fetch(`${ASR_URL}/v1/audio/transcriptions`, {
    method: 'POST',
    body: form,
    // Keep VietASR + Gemini combined well under Nginx's 60s default proxy_read_timeout
    signal: AbortSignal.timeout(22_000),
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
    const mimeBase = body.mimeType.split(';')[0].trim().toLowerCase() || 'audio/webm';
    let vietAsrErr = '';

    // 1) Self-hosted VietASR on the VPS (no API key, proper Vietnamese text).
    if (ASR_URL) {
      try {
        const text = await transcribeWithVietAsr(Buffer.from(body.audio, 'base64'), mimeBase);
        res.json({ data: { text, engine: 'viet-asr' } });
        return;
      } catch (err) {
        vietAsrErr = err instanceof Error ? err.message : String(err);
        // Immediately mark VietASR down so /asr-status stops routing devices into failures
        asrUpCache = { at: Date.now(), up: false };
        console.warn('[transcribe] viet-asr failed, falling back to Gemini:', vietAsrErr);
      }
    }

    // 2) Fallback: Gemini.
    const settings = await repo.getSettings();
    const apiKey = resolveGeminiApiKey(settings);
    if (!apiKey) {
      res.status(503).json({
        error: {
          message: vietAsrErr
            ? 'Máy chủ nhận giọng nói đang tạm bận và chưa có Gemini API key dự phòng. Anh thử lại hoặc dùng micro bàn phím nhé.'
            : 'Chưa cấu hình Gemini API key nên chưa đổi giọng nói thành chữ được. Anh dùng nút micro trên bàn phím nhé.',
        },
      });
      return;
    }

    const mimeType = mimeBase;
    const model = (process.env.GEMINI_STT_MODEL || 'gemini-2.5-flash').trim();
    try {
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
          signal: AbortSignal.timeout(22_000),
        }
      );
      const json = (await r.json().catch(() => ({}))) as {
        candidates?: { content?: { parts?: { text?: string }[] } }[];
        error?: { message?: string };
      };
      if (!r.ok) {
        const geminiMsg = json?.error?.message || `HTTP ${r.status}`;
        console.warn('[transcribe] Gemini STT failed:', geminiMsg);
        res.status(502).json({
          error: {
            message: `Không đổi được giọng nói thành chữ (${vietAsrErr ? 'VietASR lỗi & ' : ''}Gemini: ${geminiMsg})`,
          },
        });
        return;
      }
      const text = (json.candidates?.[0]?.content?.parts || [])
        .map((p) => p.text || '')
        .join(' ')
        .trim();
      res.json({ data: { text, engine: 'gemini' } });
    } catch (geminiErr) {
      const geminiMsg = geminiErr instanceof Error ? geminiErr.message : String(geminiErr);
      console.warn('[transcribe] Gemini STT exception:', geminiMsg);
      res.status(502).json({
        error: {
          message: `Không đổi được giọng nói thành chữ (${vietAsrErr ? 'VietASR lỗi & ' : ''}Gemini: ${geminiMsg})`,
        },
      });
    }
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------------------
// Text-to-Speech (TTS) tiếng Việt GIỌNG NỮ MIỀN NAM trong trẻo, nhí nhảnh
// Ưu tiên 1: Microsoft Edge Neural TTS (vi-VN-HoaiMyNeural, rate +12%, pitch +10Hz) — chuẩn giọng nữ miền Nam 100%
// Ưu tiên 2: OpenAI gpt-4o-mini-tts (voice: shimmer — trong trẻo nhí nhảnh, chỉ dẫn giọng miền Nam Sài Gòn)
// Dự phòng 3: Google Translate Vietnamese Female TTS
// ---------------------------------------------------------------------------
const execFileAsync = promisify(execFile);
const ttsCache = new Map<string, { buf: Buffer; engine: string }>();
let edgeTtsCooldownUntil = 0;

async function synthesizeEdgeHoaiMyTts(text: string): Promise<{ buf: Buffer; engine: string } | null> {
  if (Date.now() < edgeTtsCooldownUntil) return null;
  const tmpFile = path.join(os.tmpdir(), `socgo-tts-${crypto.randomBytes(6).toString('hex')}.mp3`);
  try {
    await execFileAsync(
      'edge-tts',
      [
        '--voice',
        'vi-VN-HoaiMyNeural',
        '--rate=+12%',
        '--pitch=+10Hz',
        '--text',
        text,
        '--write-media',
        tmpFile,
      ],
      { timeout: 4_000 }
    );
    const buf = await fs.readFile(tmpFile);
    if (buf.length >= 500) {
      return { buf, engine: 'edge-tts:vi-VN-HoaiMyNeural' };
    }
    edgeTtsCooldownUntil = Date.now() + 30 * 60_000;
    return null;
  } catch (err) {
    edgeTtsCooldownUntil = Date.now() + 30 * 60_000;
    console.warn('[tts] edge-tts unavailable, cooling down 30m:', err instanceof Error ? err.message : String(err));
    return null;
  } finally {
    await fs.unlink(tmpFile).catch(() => {});
  }
}

async function synthesizeOpenAiFemaleTts(apiKey: string, text: string): Promise<{ buf: Buffer; engine: string } | null> {
  const attempts: Array<{ model: string; body: Record<string, unknown> }> = [
    {
      model: 'gpt-4o-mini-tts',
      body: {
        model: 'gpt-4o-mini-tts',
        voice: 'shimmer',
        input: text,
        response_format: 'mp3',
        speed: 1.1,
        instructions:
          'Nói tiếng Việt chuẩn giọng nữ miền Nam (giọng Sài Gòn) thật trong trẻo, ngọt ngào, nhí nhảnh, trẻ trung, vui tươi như cô trợ lý Gen Z miền Nam. Phát âm tiếng Việt tự nhiên, mượt mà, tươi sáng.',
      },
    },
    {
      model: 'tts-1',
      body: {
        model: 'tts-1',
        voice: 'shimmer',
        input: text,
        response_format: 'mp3',
        speed: 1.1,
      },
    },
  ];

  for (const attempt of attempts) {
    try {
      const r = await fetch('https://api.openai.com/v1/audio/speech', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(attempt.body),
        signal: AbortSignal.timeout(12_000),
      });
      if (!r.ok) continue;
      const buf = Buffer.from(await r.arrayBuffer());
      if (buf.length >= 500) {
        return { buf, engine: `openai:${attempt.model}:shimmer` };
      }
    } catch {
      // thử model kế tiếp
    }
  }
  return null;
}

ceoRouter.get('/tts', async (req, res, next) => {
  try {
    const raw = typeof req.query.text === 'string' ? req.query.text : '';
    const text = raw.replace(/\s+/g, ' ').trim().slice(0, 1200);
    if (!text) {
      res.status(400).json({ error: { message: 'Thiếu nội dung text cần đọc.' } });
      return;
    }

    const cacheKey = `v3:${text}`;
    const cached = ttsCache.get(cacheKey);
    if (cached) {
      res.setHeader('Content-Type', 'audio/mpeg');
      res.setHeader('X-TTS-Engine', cached.engine);
      res.setHeader('Cache-Control', 'public, max-age=86400');
      res.send(cached.buf);
      return;
    }

    // 1. Ưu tiên OpenAI TTS giọng nữ tiếng Việt trong trẻo (shimmer — phản hồi nhanh ~1s, không chờ timeout edge-tts)
    let result: { buf: Buffer; engine: string } | null = null;
    try {
      const settings = await repo.getSettings();
      const openaiKey = resolveOpenAiApiKey(settings);
      if (openaiKey) {
        result = await synthesizeOpenAiFemaleTts(openaiKey, text);
      }
    } catch {
      // fallback sang edge-tts / Google Translate Female
    }

    // 2. Dự phòng: Microsoft Edge Neural TTS (vi-VN-HoaiMyNeural) nếu chưa cấu hình OpenAI key
    if (!result) {
      result = await synthesizeEdgeHoaiMyTts(text);
    }

    // 2. Dự phòng: Google Translate Vietnamese Female TTS
    if (!result) {
      const gUrl = `https://translate.google.com/translate_tts?ie=UTF-8&tl=vi&client=tw-ob&q=${encodeURIComponent(text)}`;
      const r = await fetch(gUrl, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36',
          Referer: 'https://translate.google.com/',
        },
        signal: AbortSignal.timeout(10_000),
      });

      if (!r.ok) {
        res.status(502).json({ error: { message: `TTS HTTP ${r.status}` } });
        return;
      }

      const buf = Buffer.from(await r.arrayBuffer());
      if (buf.length < 200) {
        res.status(502).json({ error: { message: 'TTS trả về âm thanh rỗng.' } });
        return;
      }
      result = { buf, engine: 'google-translate-vi-female' };
    }

    if (ttsCache.size >= 150) {
      const oldest = ttsCache.keys().next().value;
      if (oldest) ttsCache.delete(oldest);
    }
    ttsCache.set(cacheKey, result);

    res.setHeader('Content-Type', 'audio/mpeg');
    res.setHeader('X-TTS-Engine', result.engine);
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.send(result.buf);
  } catch (err) {
    next(err);
  }
});

ceoRouter.get('/asr-status', async (_req, res) => {
  res.json({ data: { available: await isVietAsrUp() } });
});
