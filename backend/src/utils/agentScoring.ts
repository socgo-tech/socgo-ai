import { getPool } from '../db/pgClient.js';
import { config } from '../config.js';

export type AgentScoreTier = 'green' | 'yellow' | 'red' | 'unrated';

export interface AgentScoreDayPoint {
  date: string; // YYYY-MM-DD (VN)
  label: string; // DD/MM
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
  first_pass_rate: number | null; // 0-100
  avg_duration_sec: number | null;
  dept_avg_duration_sec: number | null;
  speed_score: number | null; // 0-100
  avg_rework: number;
  rework_score: number | null; // 0-100
  total_score: number | null; // 0-100
  tier: AgentScoreTier;
  updated_at: string;
}

export interface AgentScoreDetail extends AgentScoreSummary {
  daily_series: AgentScoreDayPoint[];
}

interface RawTaskRow {
  id: string;
  assignee_agent_id: string | null;
  department_id: string | null;
  rework_count: number | null;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
  started_at: string | null;
}

interface RawRunRow {
  task_id: string;
  started_at: string | null;
  finished_at: string | null;
  duration_ms: number | null;
}

interface RawAgentRow {
  id: string;
  name: string;
  role: string;
  status: string;
  department_id: string | null;
  dept_name: string | null;
  dept_code: string | null;
}

const CACHE_TTL_MS = 5 * 60_000;
let scoreCache: { at: number; list: AgentScoreSummary[]; details: Map<string, AgentScoreDetail> } | null = null;

export function invalidateAgentScoreCache() {
  scoreCache = null;
}

function toVnDateStr(ms: number): string {
  const vn = new Date(ms + 7 * 3600_000);
  const y = vn.getUTCFullYear();
  const m = String(vn.getUTCMonth() + 1).padStart(2, '0');
  const d = String(vn.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function computeSpeedScore(avgSec: number | null, deptAvgSec: number | null): number {
  if (avgSec === null || avgSec <= 0) return 75;
  if (deptAvgSec === null || deptAvgSec <= 0) return 75;
  if (avgSec <= deptAvgSec) {
    return Math.min(100, Math.max(75, Math.round(75 + 25 * (1 - avgSec / deptAvgSec))));
  }
  return Math.max(15, Math.min(75, Math.round(75 * (deptAvgSec / avgSec))));
}

function computeReworkScore(avgRework: number): number {
  return Math.max(0, Math.min(100, Math.round(100 - avgRework * 35)));
}

function computeTier(score: number | null): AgentScoreTier {
  if (score === null) return 'unrated';
  if (score >= 80) return 'green';
  if (score >= 60) return 'yellow';
  return 'red';
}

function calcScoreFromBucket(
  bucket: { rework: number; durationSec: number | null }[],
  deptAvgSec: number | null
): {
  completed_count: number;
  first_pass_count: number;
  first_pass_rate: number | null;
  avg_duration_sec: number | null;
  speed_score: number | null;
  avg_rework: number;
  rework_score: number | null;
  total_score: number | null;
} {
  if (bucket.length === 0) {
    return {
      completed_count: 0,
      first_pass_count: 0,
      first_pass_rate: null,
      avg_duration_sec: null,
      speed_score: null,
      avg_rework: 0,
      rework_score: null,
      total_score: null,
    };
  }
  const completed_count = bucket.length;
  const first_pass_count = bucket.filter((x) => x.rework === 0).length;
  const first_pass_rate = Math.round((first_pass_count / completed_count) * 100);
  const totalRework = bucket.reduce((s, x) => s + x.rework, 0);
  const avg_rework = Math.round((totalRework / completed_count) * 100) / 100;
  const durations = bucket.map((x) => x.durationSec).filter((v): v is number => v !== null && v > 0);
  const avg_duration_sec =
    durations.length > 0 ? Math.round(durations.reduce((s, v) => s + v, 0) / durations.length) : null;
  const speed_score = computeSpeedScore(avg_duration_sec, deptAvgSec);
  const rework_score = computeReworkScore(avg_rework);
  const total_score = Math.round(0.5 * first_pass_rate + 0.3 * speed_score + 0.2 * rework_score);
  return {
    completed_count,
    first_pass_count,
    first_pass_rate,
    avg_duration_sec,
    speed_score,
    avg_rework,
    rework_score,
    total_score,
  };
}

async function computeAllAgentScores(): Promise<{
  list: AgentScoreSummary[];
  details: Map<string, AgentScoreDetail>;
}> {
  const pool = getPool();
  const companyId = config.defaultCompanyId;
  const nowMs = Date.now();
  const sinceIso = new Date(nowMs - 30 * 86400_000).toISOString();

  const [agentsRes, tasksRes, runsRes] = await Promise.all([
    pool.query<RawAgentRow>(
      `SELECT a.id, a.name, a.role, a.status, a.department_id,
              d.name AS dept_name, d.code AS dept_code
       FROM agents a
       LEFT JOIN departments d ON d.id = a.department_id
       WHERE a.company_id = $1
       ORDER BY a.name ASC`,
      [companyId]
    ),
    pool.query<RawTaskRow>(
      `SELECT t.id, t.assignee_agent_id, a.department_id, t.rework_count, t.created_at, t.updated_at,
              t.updated_at AS completed_at,
              t.created_at AS started_at
       FROM tasks t
       LEFT JOIN agents a ON a.id = t.assignee_agent_id
       WHERE t.company_id = $1
         AND t.status = 'COMPLETED'
         AND t.updated_at >= $2::timestamptz`,
      [companyId, sinceIso]
    ),
    pool
      .query<RawRunRow>(
        `SELECT task_id, started_at, finished_at, NULL::int AS duration_ms
         FROM task_runs
         WHERE started_at >= $1::timestamptz`,
        [sinceIso]
      )
      .catch(() => ({ rows: [] as RawRunRow[] })),
  ]);

  // Aggregate run duration per task_id (first started_at -> last finished_at or sum duration_ms)
  const runDurByTask = new Map<string, number>();
  for (const r of runsRes.rows) {
    let sec = 0;
    if (r.duration_ms && r.duration_ms > 0) {
      sec = Math.round(r.duration_ms / 1000);
    } else if (r.started_at && r.finished_at) {
      const diff = (new Date(r.finished_at).getTime() - new Date(r.started_at).getTime()) / 1000;
      if (Number.isFinite(diff) && diff > 0) sec = Math.round(diff);
    }
    if (sec > 0) {
      runDurByTask.set(r.task_id, (runDurByTask.get(r.task_id) || 0) + sec);
    }
  }

  // Enrich completed tasks with durationSec and VN completion date
  const enrichedTasks = tasksRes.rows.map((t) => {
    let durSec: number | null = runDurByTask.get(t.id) ?? null;
    if (durSec === null) {
      const endMs = new Date(t.completed_at || t.updated_at).getTime();
      const startMs = new Date(t.started_at || t.created_at).getTime();
      const diff = Math.round((endMs - startMs) / 1000);
      if (Number.isFinite(diff) && diff > 0 && diff < 7 * 86400) {
        durSec = diff;
      }
    }
    const endMs = new Date(t.completed_at || t.updated_at).getTime();
    return {
      agentId: t.assignee_agent_id,
      deptId: t.department_id,
      rework: Math.max(0, Number(t.rework_count || 0)),
      durationSec: durSec,
      dateVn: toVnDateStr(Number.isFinite(endMs) ? endMs : nowMs),
    };
  });

  // Department average duration
  const deptDurs = new Map<string, number[]>();
  for (const t of enrichedTasks) {
    if (!t.deptId || t.durationSec === null || t.durationSec <= 0) continue;
    const arr = deptDurs.get(t.deptId) || [];
    arr.push(t.durationSec);
    deptDurs.set(t.deptId, arr);
  }
  const deptAvgMap = new Map<string, number>();
  for (const [deptId, arr] of deptDurs.entries()) {
    deptAvgMap.set(deptId, Math.round(arr.reduce((s, v) => s + v, 0) / arr.length));
  }

  // Build 30-day VN date axis
  const dayKeys: { date: string; label: string }[] = [];
  for (let offset = 29; offset >= 0; offset--) {
    const dStr = toVnDateStr(nowMs - offset * 86400_000);
    dayKeys.push({ date: dStr, label: `${dStr.slice(8, 10)}/${dStr.slice(5, 7)}` });
  }

  const tasksByAgent = new Map<string, typeof enrichedTasks>();
  for (const t of enrichedTasks) {
    if (!t.agentId) continue;
    const arr = tasksByAgent.get(t.agentId) || [];
    arr.push(t);
    tasksByAgent.set(t.agentId, arr);
  }

  const updatedAt = new Date().toISOString();
  const list: AgentScoreSummary[] = [];
  const details = new Map<string, AgentScoreDetail>();

  for (const a of agentsRes.rows) {
    const agentTasks = tasksByAgent.get(a.id) || [];
    const deptAvg = a.department_id ? (deptAvgMap.get(a.department_id) ?? null) : null;
    const metrics = calcScoreFromBucket(agentTasks, deptAvg);

    const summary: AgentScoreSummary = {
      agent_id: a.id,
      agent_name: a.name,
      agent_role: a.role,
      department_id: a.department_id,
      department_name: a.dept_name || 'Điều hành',
      department_code: a.dept_code || 'exec',
      status: a.status,
      window_days: 30,
      completed_count: metrics.completed_count,
      first_pass_count: metrics.first_pass_count,
      first_pass_rate: metrics.first_pass_rate,
      avg_duration_sec: metrics.avg_duration_sec,
      dept_avg_duration_sec: deptAvg,
      speed_score: metrics.speed_score,
      avg_rework: metrics.avg_rework,
      rework_score: metrics.rework_score,
      total_score: metrics.total_score,
      tier: computeTier(metrics.total_score),
      updated_at: updatedAt,
    };

    // Build 30-day cumulative/daily score series
    const byDay = new Map<string, typeof agentTasks>();
    for (const t of agentTasks) {
      const arr = byDay.get(t.dateVn) || [];
      arr.push(t);
      byDay.set(t.dateVn, arr);
    }

    const cumulative: typeof agentTasks = [];
    const daily_series: AgentScoreDayPoint[] = dayKeys.map((dk) => {
      const todays = byDay.get(dk.date) || [];
      if (todays.length > 0) cumulative.push(...todays);
      const snap = cumulative.length > 0 ? calcScoreFromBucket(cumulative, deptAvg) : null;
      return {
        date: dk.date,
        label: dk.label,
        score: snap ? snap.total_score : null,
        completed: todays.length,
      };
    });

    list.push(summary);
    details.set(a.id, { ...summary, daily_series });
  }

  // Sort list: highest score first, then most completed, then name
  list.sort((a, b) => {
    const sa = a.total_score ?? -1;
    const sb = b.total_score ?? -1;
    if (sb !== sa) return sb - sa;
    if (b.completed_count !== a.completed_count) return b.completed_count - a.completed_count;
    return a.agent_name.localeCompare(b.agent_name, 'vi');
  });

  return { list, details };
}

export async function getAllAgentScores(forceRefresh = false): Promise<AgentScoreSummary[]> {
  if (!forceRefresh && scoreCache && Date.now() - scoreCache.at < CACHE_TTL_MS) {
    return scoreCache.list;
  }
  const computed = await computeAllAgentScores();
  scoreCache = { at: Date.now(), ...computed };
  return computed.list;
}

export async function getAgentScoreById(agentId: string, forceRefresh = false): Promise<AgentScoreDetail | null> {
  if (!forceRefresh && scoreCache && Date.now() - scoreCache.at < CACHE_TTL_MS) {
    return scoreCache.details.get(agentId) ?? null;
  }
  const computed = await computeAllAgentScores();
  scoreCache = { at: Date.now(), ...computed };
  return computed.details.get(agentId) ?? null;
}
