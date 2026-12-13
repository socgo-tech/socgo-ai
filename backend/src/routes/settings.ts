import { Router } from 'express';
import { z } from 'zod';
import { repo } from '../db/index.js';
import type { CompanySettings } from '../types.js';
import { broadcastRealtime } from '../utils/realtime.js';
import { computeUsage, normalizeLimits } from '../utils/aiGateway.js';
import { runAutoApproveTick } from '../utils/autoApprove.js';
import { decryptSessionData, encryptSessionData } from '../zalo/crypto.js';

export const settingsRouter = Router();

const FLOW_ONLINE_WINDOW_MS = 90_000;

export function isFlowRunnerOnline(s: CompanySettings): boolean {
  if (!s.flow_last_seen_at) return false;
  const ms = new Date(s.flow_last_seen_at).getTime();
  return Number.isFinite(ms) && Date.now() - ms <= FLOW_ONLINE_WINDOW_MS;
}

export function resolveGeminiApiKey(s: CompanySettings): string {
  const fromDb = decryptSessionData(s.gemini_api_key_enc || '') || '';
  if (fromDb.trim()) return fromDb.trim();
  return (process.env.GEMINI_API_KEY || '').trim();
}

export function resolveOpenAiApiKey(s: CompanySettings): string {
  const fromDb = decryptSessionData(s.openai_api_key_enc || '') || '';
  if (fromDb.trim()) return fromDb.trim();
  return (process.env.OPENAI_API_KEY || '').trim();
}

export function resolveHappyWanApiKey(s: CompanySettings): string {
  const fromDb = decryptSessionData(s.happywan_api_key_enc || '') || '';
  if (fromDb.trim()) return fromDb.trim();
  return (process.env.HAPPYWAN_API_KEY || process.env.DASHSCOPE_API_KEY || '').trim();
}

export function maskApiKey(raw: string): string {
  const k = raw.trim();
  if (!k) return '';
  if (k.length <= 10) return '••••••';
  return `${k.slice(0, 6)}••••${k.slice(-4)}`;
}

export function sanitizeCompanySettings(s: CompanySettings) {
  const { gemini_api_key_enc: _enc, openai_api_key_enc: _oaiEnc, happywan_api_key_enc: _hwEnc, ...rest } = s;
  const dbKey = (decryptSessionData(s.gemini_api_key_enc || '') || '').trim();
  const envKey = (process.env.GEMINI_API_KEY || '').trim();
  const effectiveKey = dbKey || envKey;

  const oaiDbKey = (decryptSessionData(s.openai_api_key_enc || '') || '').trim();
  const oaiEnvKey = (process.env.OPENAI_API_KEY || '').trim();
  const oaiEffectiveKey = oaiDbKey || oaiEnvKey;

  const hwDbKey = (decryptSessionData(s.happywan_api_key_enc || '') || '').trim();
  const hwEnvKey = (process.env.HAPPYWAN_API_KEY || process.env.DASHSCOPE_API_KEY || '').trim();
  const hwEffectiveKey = hwDbKey || hwEnvKey;

  return {
    ...rest,
    gemini_configured: Boolean(effectiveKey),
    gemini_key_source: dbKey ? ('settings' as const) : envKey ? ('env' as const) : ('none' as const),
    gemini_key_hint: effectiveKey ? maskApiKey(effectiveKey) : '',
    gemini_enabled: Boolean(s.gemini_enabled ?? true),
    gemini_mode: s.gemini_mode || 'auto',
    gemini_url: s.gemini_url || 'https://gemini.google.com/app',
    gemini_text_model: s.gemini_text_model || 'gemini-2.5-flash',
    gemini_image_model: s.gemini_image_model || 'gemini-2.5-flash-image',
    gemini_video_model: s.gemini_video_model || 'veo-2.0-generate-001',
    openai_configured: Boolean(oaiEffectiveKey),
    openai_key_source: oaiDbKey ? ('settings' as const) : oaiEnvKey ? ('env' as const) : ('none' as const),
    openai_key_hint: oaiEffectiveKey ? maskApiKey(oaiEffectiveKey) : '',
    openai_enabled: Boolean(s.openai_enabled ?? false),
    openai_model: s.openai_model || 'gpt-4o-mini',
    openai_base_url: s.openai_base_url || 'https://api.openai.com/v1',
    happywan_configured: Boolean(hwEffectiveKey),
    happywan_key_source: hwDbKey ? ('settings' as const) : hwEnvKey ? ('env' as const) : ('none' as const),
    happywan_key_hint: hwEffectiveKey ? maskApiKey(hwEffectiveKey) : '',
    happywan_enabled: Boolean(s.happywan_enabled ?? false),
    happywan_model: s.happywan_model || 'happywan-prime',
    happywan_base_url: s.happywan_base_url || 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
    flow_enabled: Boolean(s.flow_enabled ?? true),
    flow_url: s.flow_url || 'https://labs.google/fx/tools/flow',
    flow_mode: s.flow_mode || 'auto',
    flow_online: isFlowRunnerOnline(s),
    flow_worker_name: s.flow_worker_name || '',
    flow_need_login: Boolean(s.flow_need_login ?? false),
    flow_last_error: s.flow_last_error || '',
  };
}

const scheduleSchema = z.object({
  id: z.string().min(1),
  name: z.string().trim().min(1),
  cron: z.string().trim().min(1),
  owner: z.string().trim().min(1),
  enabled: z.boolean(),
});

const updateSettingsSchema = z.object({
  company_name: z.string().trim().min(1).optional(),
  workspace_name: z.string().trim().min(1).optional(),
  timezone: z.string().trim().min(1).optional(),
  language: z.string().trim().min(1).optional(),
  allow_ceo_hire: z.boolean().optional(),
  auto_learning: z.boolean().optional(),
  monthly_budget: z.number().min(0).optional(),
  alert_threshold: z.number().min(1).max(100).optional(),
  schedules: z.array(scheduleSchema).optional(),
  worker_enabled: z.boolean().optional(),
  max_rework: z.number().int().min(0).max(10).optional(),
  auto_ceo: z.boolean().optional(),
  max_concurrency: z.number().int().min(1).max(10).optional(),
  monitor_interval_minutes: z.number().int().min(1).max(1440).optional(),
  auto_approve_all: z.boolean().optional(),
  auto_approve_delay_minutes: z.number().int().min(0).max(10080).optional(),
  auto_approve_scope: z.enum(['all', 'yellow_only', 'full']).optional(),
  ai_gateway_limits: z.record(z.string(), z.number().int().min(0).max(100000)).optional(),
  ai_concurrency_limits: z.record(z.string(), z.number().int().min(1).max(10)).optional(),
  gemini_api_key: z.string().trim().max(300).optional(),
  clear_gemini_key: z.boolean().optional(),
  gemini_enabled: z.boolean().optional(),
  gemini_mode: z.enum(['auto', 'browser', 'api']).optional(),
  gemini_url: z.string().trim().url('URL Gemini không hợp lệ.').max(300).optional(),
  gemini_text_model: z.string().trim().min(1).max(120).optional(),
  gemini_image_model: z.string().trim().min(1).max(120).optional(),
  gemini_video_model: z.string().trim().min(1).max(120).optional(),
  openai_api_key: z.string().trim().max(300).optional(),
  clear_openai_key: z.boolean().optional(),
  openai_enabled: z.boolean().optional(),
  openai_model: z.string().trim().min(1).max(120).optional(),
  openai_base_url: z.string().trim().url('URL OpenAI API không hợp lệ.').max(300).optional(),
  happywan_api_key: z.string().trim().max(300).optional(),
  clear_happywan_key: z.boolean().optional(),
  happywan_enabled: z.boolean().optional(),
  happywan_model: z.string().trim().min(1).max(120).optional(),
  happywan_base_url: z.string().trim().url('URL HappyWan API không hợp lệ.').max(300).optional(),
  flow_enabled: z.boolean().optional(),
  flow_url: z.string().trim().url('URL AI Flow không hợp lệ.').max(300).optional(),
  flow_mode: z.enum(['auto', 'browser', 'veo_fallback']).optional(),
});

const updateDeptSchema = z.object({
  name: z.string().trim().min(1, 'Tên phòng ban không được để trống.').optional(),
  description: z.string().trim().max(200).optional(),
  color: z.string().trim().max(32).optional(),
});

settingsRouter.get('/', async (_req, res, next) => {
  try {
    const [company, departments, settings] = await Promise.all([
      repo.getCompany(),
      repo.listDepartments(),
      repo.getSettings(),
    ]);
    res.json({
      data: {
        company,
        departments,
        settings: sanitizeCompanySettings(settings),
        mode: repo.mode,
      },
    });
  } catch (err) {
    next(err);
  }
});

settingsRouter.patch('/', async (req, res, next) => {
  try {
    const body = updateSettingsSchema.parse(req.body);
    let company = await repo.getCompany();
    if (body.company_name) {
      company = await repo.updateCompany(body.company_name);
    }

    const {
      company_name: _cn,
      gemini_api_key,
      clear_gemini_key,
      openai_api_key,
      clear_openai_key,
      happywan_api_key,
      clear_happywan_key,
      ...restPatch
    } = body;
    const settingsPatch: Partial<CompanySettings> = { ...restPatch };
    if (clear_gemini_key) {
      settingsPatch.gemini_api_key_enc = '';
      if (body.gemini_enabled === undefined) settingsPatch.gemini_enabled = false;
    } else if (typeof gemini_api_key === 'string' && gemini_api_key.length > 0) {
      settingsPatch.gemini_api_key_enc = encryptSessionData(gemini_api_key);
      if (body.gemini_enabled === undefined) settingsPatch.gemini_enabled = true;
    }
    if (clear_openai_key) {
      settingsPatch.openai_api_key_enc = '';
      if (body.openai_enabled === undefined) settingsPatch.openai_enabled = false;
    } else if (typeof openai_api_key === 'string' && openai_api_key.length > 0) {
      settingsPatch.openai_api_key_enc = encryptSessionData(openai_api_key);
      if (body.openai_enabled === undefined) settingsPatch.openai_enabled = true;
    }
    if (clear_happywan_key) {
      settingsPatch.happywan_api_key_enc = '';
      if (body.happywan_enabled === undefined) settingsPatch.happywan_enabled = false;
    } else if (typeof happywan_api_key === 'string' && happywan_api_key.length > 0) {
      settingsPatch.happywan_api_key_enc = encryptSessionData(happywan_api_key);
      if (body.happywan_enabled === undefined) settingsPatch.happywan_enabled = true;
    }

    const settings = await repo.updateSettings(settingsPatch);
    broadcastRealtime('settings', 'UPDATE', settings.id);
    if (
      body.auto_approve_all !== undefined ||
      body.auto_approve_delay_minutes !== undefined ||
      body.auto_approve_scope !== undefined
    ) {
      if (settings.auto_approve_all !== false) {
        void runAutoApproveTick();
      }
    }
    res.json({ data: { company, settings: sanitizeCompanySettings(settings) } });
  } catch (err) {
    next(err);
  }
});

settingsRouter.get('/workers', async (_req, res, next) => {
  try {
    const [workers, tasks, runs, settings] = await Promise.all([
      repo.listWorkers(),
      repo.listTasks(),
      repo.listAllTaskRuns(),
      repo.getSettings(),
    ]);
    const taskMap = new Map(tasks.map((t) => [t.id, t]));
    const now = Date.now();
    const enriched = workers.map((w) => {
      const lastMs = new Date(w.last_seen_at).getTime();
      const stale = Number.isNaN(lastMs) || now - lastMs > 90_000;
      const computedStatus =
        stale || w.status === 'offline'
          ? 'offline'
          : settings.worker_enabled === false
          ? 'paused'
          : w.status;

      const rawIds =
        Array.isArray(w.current_task_ids) && w.current_task_ids.length > 0
          ? w.current_task_ids
          : w.current_task_id
          ? [w.current_task_id]
          : [];
      const activeTasks = rawIds
        .map((id) => taskMap.get(id))
        .filter((t): t is NonNullable<typeof t> => Boolean(t && t.status === 'IN_PROGRESS'))
        .map((t) => ({ id: t.id, code: t.code, title: t.title, status: t.status }));
      const currentTask = activeTasks[0] || null;

      return {
        ...w,
        computed_status: computedStatus,
        current_task: currentTask,
        active_tasks: activeTasks,
        active_count: activeTasks.length,
      };
    });

    // Compute average duration of finished runs (in seconds)
    const finishedRuns = runs.filter(
      (r) =>
        r.started_at &&
        r.finished_at &&
        r.status === 'succeeded' &&
        r.executor !== 'manual-guard' &&
        r.executor !== 'browser-guard'
    );
    const durationsSec = finishedRuns
      .map((r) => (new Date(r.finished_at!).getTime() - new Date(r.started_at).getTime()) / 1000)
      .filter((s) => Number.isFinite(s) && s >= 0);
    const avgDurationSec =
      durationsSec.length > 0
        ? Math.round(durationsSec.reduce((a, b) => a + b, 0) / durationsSec.length)
        : null;
    const activeTaskCount = tasks.filter((t) => t.status === 'IN_PROGRESS').length;

    res.json({
      data: enriched,
      settings: {
        worker_enabled: settings.worker_enabled ?? true,
        max_rework: settings.max_rework ?? 2,
        auto_ceo: settings.auto_ceo ?? true,
        max_concurrency: settings.max_concurrency ?? 3,
        monitor_interval_minutes: settings.monitor_interval_minutes ?? 15,
        last_monitor_run_at: settings.last_monitor_run_at ?? null,
        last_monitor_status: settings.last_monitor_status ?? 'ok',
      },
      metrics: {
        active_task_count: activeTaskCount,
        avg_duration_sec: avgDurationSec,
        completed_runs_count: durationsSec.length,
      },
    });
  } catch (err) {
    next(err);
  }
});

settingsRouter.patch('/departments/:id', async (req, res, next) => {
  try {
    const body = updateDeptSchema.parse(req.body);
    const department = await repo.updateDepartment(req.params.id, body);
    broadcastRealtime('settings', 'UPDATE', department.id);
    res.json({ data: department });
  } catch (err) {
    next(err);
  }
});

// SG-019 · AI Gateway: tình trạng kết nối từng AI, lượt chạy, hạn mức
settingsRouter.get('/gateway', async (_req, res, next) => {
  try {
    const since = new Date(Date.now() - 7 * 86400_000).toISOString();
    const [workers, runs, settings] = await Promise.all([
      repo.listWorkers(),
      repo.listTaskRunsSince(since),
      repo.getSettings(),
    ]);
    const now = Date.now();
    const machines = workers.map((w) => {
      const lastMs = new Date(w.last_seen_at).getTime();
      const online = !Number.isNaN(lastMs) && now - lastMs <= 90_000 && w.status !== 'offline';
      return { id: w.id, name: w.name, tools: w.tools || [], online, last_seen_at: w.last_seen_at };
    });
    const safeSettings = sanitizeCompanySettings(settings);
    const flowOnline = safeSettings.flow_online;
    const geminiApiReady = safeSettings.gemini_configured && safeSettings.gemini_enabled;
    const usage = computeUsage(runs, settings.ai_gateway_limits).map((u) => {
      const key = u.ai === 'antigravity' ? 'antigravity' : u.ai;
      const connected = machines
        .filter((m) =>
          (m.tools || []).some((t: string) => {
            const tl = String(t).toLowerCase();
            return tl.includes(key) && !tl.includes('chưa đăng nhập');
          })
        )
        .map((m) => ({ name: m.name, online: m.online }));

      if (u.ai === 'codex') {
        if (safeSettings.openai_configured && safeSettings.openai_enabled) {
          connected.unshift({
            name: `OpenAI API (${safeSettings.openai_model})`,
            online: true,
          });
        }
      }
      if (u.ai === 'gemini') {
        if (safeSettings.gemini_enabled || flowOnline) {
          connected.unshift({
            name: safeSettings.flow_worker_name
              ? `${safeSettings.flow_worker_name} (Gemini Email Google)`
              : 'Gemini Web (Chrome Email Google)',
            online: flowOnline,
          });
        }
        if (geminiApiReady) {
          connected.push({ name: `Gemini API (${safeSettings.gemini_text_model})`, online: true });
        }
      }
      if (u.ai === 'flow') {
        if (safeSettings.flow_enabled || flowOnline) {
          connected.unshift({
            name: safeSettings.flow_worker_name || 'AI Flow (Chrome máy anh)',
            online: flowOnline,
          });
        }
        if (geminiApiReady && safeSettings.flow_mode !== 'browser') {
          connected.push({
            name: `Gemini Veo API (${safeSettings.gemini_video_model})`,
            online: true,
          });
        }
      }

      if (u.ai === 'happywan') {
        if (safeSettings.happywan_configured && safeSettings.happywan_enabled) {
          connected.unshift({
            name: `HappyWan API (${safeSettings.happywan_model})`,
            online: true,
          });
        }
      }

      return {
        ...u,
        machines: connected,
        connected: connected.some((m) => m.online),
      };
    });
    res.json({
      data: {
        usage,
        machines,
        limits: normalizeLimits(settings.ai_gateway_limits),
        concurrency_limits: {
          claude: 4,
          codex: 4,
          gemini: 4,
          happywan: 2,
          flow: 1,
          antigravity: 1,
          ...(settings.ai_concurrency_limits || {}),
        },
        connections: {
          gemini_configured: safeSettings.gemini_configured,
          gemini_key_source: safeSettings.gemini_key_source,
          gemini_key_hint: safeSettings.gemini_key_hint,
          gemini_enabled: safeSettings.gemini_enabled,
          gemini_mode: safeSettings.gemini_mode,
          gemini_url: safeSettings.gemini_url,
          gemini_text_model: safeSettings.gemini_text_model,
          gemini_image_model: safeSettings.gemini_image_model,
          gemini_video_model: safeSettings.gemini_video_model,
          openai_configured: safeSettings.openai_configured,
          openai_key_source: safeSettings.openai_key_source,
          openai_key_hint: safeSettings.openai_key_hint,
          openai_enabled: safeSettings.openai_enabled,
          openai_model: safeSettings.openai_model,
          openai_base_url: safeSettings.openai_base_url,
          happywan_configured: safeSettings.happywan_configured,
          happywan_key_source: safeSettings.happywan_key_source,
          happywan_key_hint: safeSettings.happywan_key_hint,
          happywan_enabled: safeSettings.happywan_enabled,
          happywan_model: safeSettings.happywan_model,
          happywan_base_url: safeSettings.happywan_base_url,
          flow_enabled: safeSettings.flow_enabled,
          flow_url: safeSettings.flow_url,
          flow_mode: safeSettings.flow_mode,
          flow_online: safeSettings.flow_online,
          flow_worker_name: safeSettings.flow_worker_name,
          flow_last_seen_at: safeSettings.flow_last_seen_at ?? null,
          flow_need_login: safeSettings.flow_need_login,
          flow_last_error: safeSettings.flow_last_error,
        },
        generated_at: new Date().toISOString(),
      },
    });
  } catch (err) {
    next(err);
  }
});

settingsRouter.post('/gateway/test-gemini', async (req, res, next) => {
  try {
    const rawKey = typeof req.body?.api_key === 'string' ? req.body.api_key.trim() : '';
    const settings = await repo.getSettings();
    const apiKey = rawKey || resolveGeminiApiKey(settings);
    if (!apiKey) {
      res.status(400).json({
        error: {
          code: 'GEMINI_KEY_MISSING',
          message: 'Chưa có Gemini API Key. Anh vui lòng dán API Key từ Google AI Studio rồi kiểm tra lại.',
        },
      });
      return;
    }

    const r = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models?pageSize=100&key=${encodeURIComponent(apiKey)}`,
      { signal: AbortSignal.timeout(15_000) }
    );
    const json = (await r.json().catch(() => ({}))) as {
      models?: { name?: string; supportedGenerationMethods?: string[] }[];
      error?: { message?: string };
    };
    if (!r.ok) {
      res.status(400).json({
        error: {
          code: 'GEMINI_AUTH_FAILED',
          message: json?.error?.message || `Gemini API trả lỗi HTTP ${r.status}.`,
        },
      });
      return;
    }

    const names = (json.models || []).map((m) => String(m.name || '').replace(/^models\//, ''));
    const hasText = names.some((n) => /^gemini-(2|3|4)/i.test(n));
    const hasImage = names.some((n) => n.includes('image') || n.includes('imagen'));
    const hasVideo = names.some((n) => n.includes('veo'));

    // Lọc danh sách model text Gemini 3.x+ mới & thông minh nhất trên key này
    const modernTextModels = names
      .filter(
        (n) =>
          /^gemini-[3-9]/i.test(n) &&
          !/(tts|audio|image|imagen|veo|embed|computer-use|robotics|live)/i.test(n)
      )
      .sort((a, b) => {
        const rank = (s: string) =>
          (s.includes('pro') ? 30 : s.includes('flash') && !s.includes('lite') ? 20 : 10) +
          (s.includes('preview') || s.includes('exp') ? 0 : 5);
        return rank(b) - rank(a);
      });

    // Kiểm tra chạy thật 1 lời gọi generateContent ngắn (tự thử model mới nhất nếu 2.5 đã ngừng cho key mới)
    const configuredModel = (settings.gemini_text_model || '').trim();
    const probeCandidates = [
      ...(configuredModel && configuredModel !== 'auto' && !/^gemini-2\./i.test(configuredModel) ? [configuredModel] : []),
      ...modernTextModels.slice(0, 3),
      'gemini-3.5-pro',
      'gemini-3.5-flash',
      'gemini-3.5-flash-lite',
    ].filter((v, i, a) => a.indexOf(v) === i);

    const isVertexExpress = apiKey.startsWith('AQ.');
    let probeOk = false;
    let probeEndpoint = '';
    let probeModelUsed = probeCandidates[0] || 'gemini-3.5-flash';
    let probeErr = '';

    for (const candidateModel of probeCandidates) {
      const probeUrls = isVertexExpress
        ? [
            `https://aiplatform.googleapis.com/v1/publishers/google/models/${encodeURIComponent(candidateModel)}:generateContent?key=${encodeURIComponent(apiKey)}`,
            `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(candidateModel)}:generateContent?key=${encodeURIComponent(apiKey)}`,
          ]
        : [
            `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(candidateModel)}:generateContent?key=${encodeURIComponent(apiKey)}`,
          ];

      for (const pUrl of probeUrls) {
        const pr = await fetch(pUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{ role: 'user', parts: [{ text: 'Trả lời 1 chữ: OK' }] }],
            generationConfig: { maxOutputTokens: 16 },
          }),
          signal: AbortSignal.timeout(15_000),
        }).catch((e) => ({ ok: false, status: 0, json: async () => ({ error: { message: String(e) } }) }));
        const pJson = (await pr.json().catch(() => ({}))) as { error?: { message?: string } };
        if (pr.ok) {
          probeOk = true;
          probeModelUsed = candidateModel;
          probeEndpoint = pUrl.includes('aiplatform.googleapis.com') ? 'Vertex AI Express' : 'Google AI Studio';
          break;
        }
        probeErr = `${candidateModel}: ${pJson?.error?.message || `HTTP ${pr.status}`}`;
      }
      if (probeOk) break;
    }

    if (!probeOk) {
      res.status(400).json({
        error: {
          code: 'GEMINI_GENERATE_FAILED',
          message: `API Key đọc được ${names.length} model nhưng chưa chạy được nội dung: ${probeErr}`,
        },
      });
      return;
    }

    res.json({
      data: {
        ok: true,
        endpoint: probeEndpoint,
        probe_model: probeModelUsed,
        model_count: names.length,
        capabilities: { text: hasText, image: hasImage, video: hasVideo },
        sample_models: [
          ...modernTextModels.slice(0, 8),
          ...names.filter((n) => n.includes('imagen') || n.includes('veo')).slice(0, 4),
        ].slice(0, 12),
      },
    });
  } catch (err) {
    next(err);
  }
});

settingsRouter.post('/gateway/test-openai', async (req, res, next) => {
  try {
    const rawKey = typeof req.body?.api_key === 'string' ? req.body.api_key.trim() : '';
    const rawBaseUrl = typeof req.body?.base_url === 'string' ? req.body.base_url.trim() : '';
    const settings = await repo.getSettings();
    const apiKey = rawKey || resolveOpenAiApiKey(settings);
    if (!apiKey) {
      res.status(400).json({
        error: {
          code: 'OPENAI_KEY_MISSING',
          message: 'Chưa có OpenAI API Key. Anh vui lòng dán API Key từ platform.openai.com rồi kiểm tra lại.',
        },
      });
      return;
    }

    const baseUrl = (rawBaseUrl || settings.openai_base_url || 'https://api.openai.com/v1').replace(/\/+$/, '');
    const r = await fetch(`${baseUrl}/models`, {
      headers: { Authorization: `Bearer ${apiKey}` },
      signal: AbortSignal.timeout(15_000),
    });
    const json = (await r.json().catch(() => ({}))) as {
      data?: { id?: string }[];
      error?: { message?: string };
    };
    if (!r.ok) {
      res.status(400).json({
        error: {
          code: 'OPENAI_AUTH_FAILED',
          message: json?.error?.message || `OpenAI API trả lỗi HTTP ${r.status}.`,
        },
      });
      return;
    }

    const ids = (json.data || []).map((m) => String(m.id || '')).filter(Boolean);
    const sample = ids
      .filter((id) => /^(gpt-4o|gpt-4\.1|gpt-5|o3|o4|codex)/i.test(id))
      .slice(0, 10);

    // Kiểm tra thật 1 lượt chat/completions tối thiểu (max_tokens=4) để phát hiện sớm lỗi hết tiền API (insufficient_quota)
    const testModel = settings.openai_model || 'gpt-4o-mini';
    const chatRes = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: testModel,
        messages: [{ role: 'user', content: 'OK' }],
        max_tokens: 4,
      }),
      signal: AbortSignal.timeout(15_000),
    });
    const chatJson = (await chatRes.json().catch(() => ({}))) as {
      error?: { message?: string; code?: string; type?: string };
    };
    if (!chatRes.ok) {
      const rawMsg = chatJson?.error?.message || `HTTP ${chatRes.status}`;
      const isQuota = chatRes.status === 429 || /insufficient_quota|quota|billing/i.test(rawMsg);
      res.status(400).json({
        error: {
          code: isQuota ? 'OPENAI_NO_API_CREDIT' : 'OPENAI_CHAT_FAILED',
          message: isQuota
            ? `API Key hợp lệ nhưng tài khoản OpenAI API chưa có số dư/đã hết hạn mức (${rawMsg}). Lưu ý: gói ChatGPT Plus ($20/tháng) KHÔNG bao gồm OpenAI API — anh cần nạp tối thiểu $5 tại platform.openai.com/settings/organization/billing.`
            : `Key kết nối được danh sách model nhưng gọi thử ${testModel} bị lỗi: ${rawMsg}`,
        },
      });
      return;
    }

    res.json({
      data: {
        ok: true,
        model_count: ids.length,
        sample_models: sample,
        tested_model: testModel,
      },
    });
  } catch (err) {
    next(err);
  }
});

settingsRouter.post('/gateway/test-happywan', async (req, res, next) => {
  try {
    const rawKey = typeof req.body?.api_key === 'string' ? req.body.api_key.trim() : '';
    const rawBaseUrl = typeof req.body?.base_url === 'string' ? req.body.base_url.trim() : '';
    const settings = await repo.getSettings();
    const apiKey = rawKey || resolveHappyWanApiKey(settings);
    if (!apiKey) {
      res.status(400).json({
        error: {
          code: 'HAPPYWAN_KEY_MISSING',
          message:
            'Chưa có HappyWan API Key. Anh vui lòng lấy API Key từ Alibaba Cloud Model Studio (DashScope) hoặc nền tảng cung cấp rồi dán vào đây.',
        },
      });
      return;
    }

    const baseUrl = (
      rawBaseUrl ||
      settings.happywan_base_url ||
      'https://dashscope-intl.aliyuncs.com/compatible-mode/v1'
    ).replace(/\/+$/, '');

    const r = await fetch(`${baseUrl}/models`, {
      headers: { Authorization: `Bearer ${apiKey}` },
      signal: AbortSignal.timeout(15_000),
    });
    const json = (await r.json().catch(() => ({}))) as {
      data?: { id?: string }[];
      error?: { message?: string };
      message?: string;
    };
    if (!r.ok) {
      res.status(400).json({
        error: {
          code: 'HAPPYWAN_AUTH_FAILED',
          message:
            json?.error?.message ||
            json?.message ||
            `HappyWan API trả lỗi HTTP ${r.status}. Kiểm tra lại API Key và Base URL.`,
        },
      });
      return;
    }

    const ids = (json.data || []).map((m) => String(m.id || '')).filter(Boolean);
    const sample = ids.filter((id) => /wan|happy|video|qwen/i.test(id)).slice(0, 8);
    res.json({
      data: {
        ok: true,
        model_count: ids.length,
        sample_models: sample,
      },
    });
  } catch (err) {
    next(err);
  }
});

settingsRouter.post('/gateway/flow-relogin-done', async (_req, res, next) => {
  try {
    const settings = await repo.updateSettings({ flow_need_login: false, flow_last_error: '' });
    broadcastRealtime('settings', 'UPDATE', settings.id);
    res.json({ data: { ok: true } });
  } catch (err) {
    next(err);
  }
});
