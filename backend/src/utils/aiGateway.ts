import { repo } from '../db/index.js';
import type { TaskRun } from '../types.js';

/** SG-019 · AI Gateway: gom lượt chạy theo từng AI, tính hạn mức/ngày. */
export const GATEWAY_AIS = ['claude', 'codex', 'gemini', 'flow', 'happywan', 'antigravity'] as const;
export type GatewayAi = (typeof GATEWAY_AIS)[number];

export const GATEWAY_LABELS: Record<GatewayAi, string> = {
  claude: 'Claude (Anthropic)',
  codex: 'Codex / ChatGPT (OpenAI)',
  gemini: 'Gemini (Content · Ảnh · Video Veo)',
  flow: 'AI Flow (Video Google Labs)',
  happywan: 'HappyWan AI (Video Alibaba 45s)',
  antigravity: 'Antigravity (máy anh Hải)',
};

export function executorFamily(executor: string | null | undefined): GatewayAi | null {
  const e = (executor || '').toLowerCase();
  if (e.includes('antigravity') || e.startsWith('agy')) return 'antigravity';
  if (e.includes('happywan') || e.includes('wan2') || e.includes('dashscope')) return 'happywan';
  if (e.includes('flow') || e.includes('veo')) return 'flow';
  if (e.includes('gemini')) return 'gemini';
  if (e.includes('claude')) return 'claude';
  if (e.includes('codex') || e.includes('chatgpt') || e.includes('gpt')) return 'codex';
  return null;
}

/** Mốc 0h hôm nay theo giờ Việt Nam (UTC+7). */
export function startOfTodayVn(now = new Date()): Date {
  const vn = new Date(now.getTime() + 7 * 3600_000);
  vn.setUTCHours(0, 0, 0, 0);
  return new Date(vn.getTime() - 7 * 3600_000);
}

export function normalizeLimits(raw: unknown): Partial<Record<GatewayAi, number>> {
  const out: Partial<Record<GatewayAi, number>> = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const ai of GATEWAY_AIS) {
    const v = Number((raw as Record<string, unknown>)[ai]);
    if (Number.isFinite(v) && v > 0) out[ai] = Math.floor(v);
  }
  return out;
}

export interface GatewayUsage {
  ai: GatewayAi;
  label: string;
  runs_today: number;
  runs_7d: number;
  succeeded_7d: number;
  failed_7d: number;
  avg_duration_sec_7d: number | null;
  last_run_at: string | null;
  limit_per_day: number | null;
  blocked: boolean;
}

export function computeUsage(runs: TaskRun[], limitsRaw: unknown, now = new Date()): GatewayUsage[] {
  const limits = normalizeLimits(limitsRaw);
  const today = startOfTodayVn(now).getTime();
  const weekAgo = now.getTime() - 7 * 86400_000;
  return GATEWAY_AIS.map((ai) => {
    const mine = runs.filter((r) => executorFamily(r.executor) === ai);
    const week = mine.filter((r) => new Date(r.started_at).getTime() >= weekAgo);
    const todayRuns = mine.filter((r) => new Date(r.started_at).getTime() >= today).length;
    const durations = week
      .filter((r) => r.finished_at && r.status === 'succeeded')
      .map((r) => (new Date(r.finished_at!).getTime() - new Date(r.started_at).getTime()) / 1000)
      .filter((s) => Number.isFinite(s) && s >= 0);
    let lastRunAt: string | null = null;
    let lastRunMs = -Infinity;
    for (const r of mine) {
      const ms = new Date(r.started_at).getTime();
      if (Number.isFinite(ms) && ms > lastRunMs) {
        lastRunMs = ms;
        lastRunAt = r.started_at;
      }
    }
    const limit = limits[ai] ?? null;
    return {
      ai,
      label: GATEWAY_LABELS[ai],
      runs_today: todayRuns,
      runs_7d: week.length,
      succeeded_7d: week.filter((r) => r.status === 'succeeded').length,
      failed_7d: week.filter((r) => r.status === 'failed').length,
      avg_duration_sec_7d: durations.length
        ? Math.round(durations.reduce((a, b) => a + b, 0) / durations.length)
        : null,
      last_run_at: lastRunAt,
      limit_per_day: limit,
      // Antigravity (code) không bao giờ bị chặn/chuyển AI khác — luật cố định của Giám đốc.
      blocked: ai !== 'antigravity' && limit !== null && todayRuns >= limit,
    };
  });
}

let cache: { at: number; blocked: string[] } | null = null;

/** Danh sách AI đã hết hạn mức hôm nay (cache 30 giây) — gửi cho Worker qua register/heartbeat. */
export async function getBlockedExecutors(limitsRaw: unknown): Promise<string[]> {
  if (Object.keys(normalizeLimits(limitsRaw)).length === 0) return [];
  if (cache && Date.now() - cache.at < 30_000) return cache.blocked;
  const runs = await repo.listTaskRunsSince(startOfTodayVn().toISOString());
  const blocked = computeUsage(runs, limitsRaw)
    .filter((u) => u.blocked)
    .map((u) => u.ai);
  cache = { at: Date.now(), blocked };
  return blocked;
}
