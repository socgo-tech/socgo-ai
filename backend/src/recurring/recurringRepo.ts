import { getPool } from '../db/pgClient.js';
import { config } from '../config.js';
import { repo } from '../db/index.js';
import { AppError } from '../utils/errors.js';
import { broadcastRealtime } from '../utils/realtime.js';
import { getAllAgentScores } from '../utils/agentScoring.js';
import { normalizeViText } from '../utils/orchestration.js';
import { socialRepo } from '../social/socialRepo.js';
import type { SocialPlatform, SocialPost } from '../social/types.js';

export type RecurringFrequency = 'daily' | 'weekly' | 'monthly';

export interface RecurringTaskRow {
  id: string;
  company_id: string;
  title: string;
  description: string;
  department_id: string | null;
  agent_id: string | null;
  assignee_label: string;
  frequency: RecurringFrequency;
  days_of_week: number[];
  day_of_month: number | null;
  run_time: string;
  start_date: string;
  end_date: string | null;
  enabled: boolean;
  last_run_at: string | null;
  last_run_period: string;
  next_run_at: string | null;
  runs_count?: number;
  created_by: string;
  created_at: string;
  updated_at: string;
}

export interface RecurringTaskRunRow {
  id: string;
  recurring_task_id: string;
  period_key: string;
  project_id: string | null;
  task_id: string | null;
  project_code: string | null;
  task_code: string | null;
  task_status: string | null;
  status: string;
  note: string;
  ran_at: string;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function normalizeRunTime(raw?: string): string {
  const m = /^(\d{1,2}):(\d{2})$/.exec((raw || '').trim());
  if (!m) return '08:00';
  const hh = Math.min(23, Math.max(0, Number(m[1])));
  const mm = Math.min(59, Math.max(0, Number(m[2])));
  return `${pad2(hh)}:${pad2(mm)}`;
}

export function todayVnYmd(nowMs = Date.now()): string {
  const vn = new Date(nowMs + 7 * 3600_000);
  return `${vn.getUTCFullYear()}-${pad2(vn.getUTCMonth() + 1)}-${pad2(vn.getUTCDate())}`;
}

export function computeNextRunAt(
  cfg: {
    frequency: RecurringFrequency;
    days_of_week: number[];
    day_of_month: number | null;
    run_time: string;
    start_date: string;
    end_date: string | null;
    last_run_period?: string;
    enabled?: boolean;
  },
  afterMs = Date.now()
): string | null {
  if (cfg.enabled === false) return null;
  const timeStr = normalizeRunTime(cfg.run_time);
  const [hh, mm] = timeStr.split(':').map(Number);

  const todayYmd = todayVnYmd(afterMs);
  const startYmd = (cfg.start_date || todayYmd).slice(0, 10);
  const endYmd = cfg.end_date ? cfg.end_date.slice(0, 10) : null;
  const baseYmd = startYmd > todayYmd ? startYmd : todayYmd;

  const [sy, sm, sd] = baseYmd.split('-').map(Number);
  const baseUtcMidnight = Date.UTC(sy, sm - 1, sd);
  const daysOfWeek =
    Array.isArray(cfg.days_of_week) && cfg.days_of_week.length > 0
      ? cfg.days_of_week.map((d) => Math.min(7, Math.max(1, Math.floor(Number(d) || 1))))
      : [1];
  const dom = Math.min(31, Math.max(1, Math.floor(Number(cfg.day_of_month) || 1)));

  for (let i = 0; i <= 370; i++) {
    const dayUtc = new Date(baseUtcMidnight + i * 86400_000);
    const y = dayUtc.getUTCFullYear();
    const m = dayUtc.getUTCMonth() + 1;
    const d = dayUtc.getUTCDate();
    const ymd = `${y}-${pad2(m)}-${pad2(d)}`;
    if (endYmd && ymd > endYmd) return null;

    let matches = false;
    if (cfg.frequency === 'daily') {
      matches = true;
    } else if (cfg.frequency === 'weekly') {
      const jsDow = dayUtc.getUTCDay(); // 0=Sun..6=Sat
      const isoDow = jsDow === 0 ? 7 : jsDow; // 1=Mon..7=Sun
      matches = daysOfWeek.includes(isoDow);
    } else if (cfg.frequency === 'monthly') {
      const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
      matches = d === Math.min(dom, lastDay);
    }
    if (!matches) continue;

    const periodKey = `${ymd}@${timeStr}`;
    if (cfg.last_run_period && cfg.last_run_period === periodKey) continue;

    const runUtcMs = Date.UTC(y, m - 1, d, hh, mm, 0) - 7 * 3600_000;
    if (runUtcMs > afterMs) {
      return new Date(runUtcMs).toISOString();
    }
  }
  return null;
}

class RecurringTaskRepository {
  private companyId = config.defaultCompanyId;

  async list(): Promise<RecurringTaskRow[]> {
    const pool = getPool();
    const res = await pool.query<RecurringTaskRow>(
      `SELECT rt.*,
              COALESCE(rc.cnt, 0)::int AS runs_count
       FROM recurring_tasks rt
       LEFT JOIN (
         SELECT recurring_task_id, COUNT(*)::int AS cnt
         FROM recurring_task_runs
         GROUP BY recurring_task_id
       ) rc ON rc.recurring_task_id = rt.id
       WHERE rt.company_id = $1
       ORDER BY rt.enabled DESC, rt.next_run_at ASC NULLS LAST, rt.created_at DESC`,
      [this.companyId]
    );
    return res.rows;
  }

  async getById(id: string): Promise<RecurringTaskRow> {
    const pool = getPool();
    const res = await pool.query<RecurringTaskRow>(
      `SELECT * FROM recurring_tasks WHERE id = $1 AND company_id = $2`,
      [id, this.companyId]
    );
    if (!res.rows[0]) throw new AppError('Không tìm thấy việc định kỳ.', 404, 'NOT_FOUND');
    return res.rows[0];
  }

  private async resolveAssigneeLabel(departmentId?: string | null, agentId?: string | null): Promise<string> {
    const [agents, depts] = await Promise.all([repo.listAgents(), repo.listDepartments()]);
    if (agentId) {
      const a = agents.find((x) => x.id === agentId);
      if (a) return a.name;
    }
    if (departmentId) {
      const d = depts.find((x) => x.id === departmentId);
      if (d) return d.name;
    }
    return 'AI CEO tự phân công';
  }

  async create(input: {
    title: string;
    description?: string;
    department_id?: string | null;
    agent_id?: string | null;
    assignee_label?: string;
    frequency?: RecurringFrequency;
    days_of_week?: number[];
    day_of_month?: number | null;
    run_time?: string;
    start_date?: string;
    end_date?: string | null;
    enabled?: boolean;
    created_by?: string;
  }): Promise<RecurringTaskRow> {
    if (!input.title?.trim()) {
      throw new AppError('Vui lòng nhập tiêu đề việc định kỳ.', 400, 'BAD_REQUEST');
    }
    const frequency: RecurringFrequency = input.frequency || 'weekly';
    const days_of_week =
      frequency === 'weekly'
        ? Array.isArray(input.days_of_week) && input.days_of_week.length > 0
          ? input.days_of_week.map((n) => Math.min(7, Math.max(1, Number(n) || 1)))
          : [1]
        : [];
    const day_of_month = frequency === 'monthly' ? Math.min(31, Math.max(1, Number(input.day_of_month) || 1)) : null;
    const run_time = normalizeRunTime(input.run_time);
    const start_date = (input.start_date || todayVnYmd()).slice(0, 10);
    const end_date = input.end_date ? input.end_date.slice(0, 10) : null;
    const enabled = input.enabled !== false;
    const assignee_label =
      (input.assignee_label || '').trim() || (await this.resolveAssigneeLabel(input.department_id, input.agent_id));
    const next_run_at = computeNextRunAt({
      frequency,
      days_of_week,
      day_of_month,
      run_time,
      start_date,
      end_date,
      enabled,
    });

    const pool = getPool();
    const res = await pool.query<RecurringTaskRow>(
      `INSERT INTO recurring_tasks (
         company_id, title, description, department_id, agent_id, assignee_label,
         frequency, days_of_week, day_of_month, run_time, start_date, end_date,
         enabled, next_run_at, created_by
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::date,$12::date,$13,$14::timestamptz,$15)
       RETURNING *`,
      [
        this.companyId,
        input.title.trim(),
        (input.description || '').trim(),
        input.department_id || null,
        input.agent_id || null,
        assignee_label,
        frequency,
        days_of_week,
        day_of_month,
        run_time,
        start_date,
        end_date,
        enabled,
        next_run_at,
        input.created_by || 'director',
      ]
    );
    broadcastRealtime('tasks', 'UPDATE', res.rows[0].id);
    return res.rows[0];
  }

  async update(
    id: string,
    patch: Partial<{
      title: string;
      description: string;
      department_id: string | null;
      agent_id: string | null;
      assignee_label: string;
      frequency: RecurringFrequency;
      days_of_week: number[];
      day_of_month: number | null;
      run_time: string;
      start_date: string;
      end_date: string | null;
      enabled: boolean;
    }>
  ): Promise<RecurringTaskRow> {
    const cur = await this.getById(id);
    const title = patch.title !== undefined ? patch.title.trim() : cur.title;
    const description = patch.description !== undefined ? patch.description.trim() : cur.description;
    const department_id = patch.department_id !== undefined ? patch.department_id : cur.department_id;
    const agent_id = patch.agent_id !== undefined ? patch.agent_id : cur.agent_id;
    const frequency: RecurringFrequency = patch.frequency || cur.frequency;
    const days_of_week =
      patch.days_of_week !== undefined
        ? patch.days_of_week.map((n) => Math.min(7, Math.max(1, Number(n) || 1)))
        : cur.days_of_week;
    const day_of_month =
      patch.day_of_month !== undefined
        ? patch.day_of_month
          ? Math.min(31, Math.max(1, Number(patch.day_of_month)))
          : null
        : cur.day_of_month;
    const run_time = patch.run_time !== undefined ? normalizeRunTime(patch.run_time) : cur.run_time;
    const start_date = patch.start_date !== undefined ? patch.start_date.slice(0, 10) : String(cur.start_date).slice(0, 10);
    const end_date =
      patch.end_date !== undefined ? (patch.end_date ? patch.end_date.slice(0, 10) : null) : cur.end_date ? String(cur.end_date).slice(0, 10) : null;
    const enabled = patch.enabled !== undefined ? Boolean(patch.enabled) : cur.enabled;
    const assignee_label =
      patch.assignee_label !== undefined
        ? patch.assignee_label.trim()
        : patch.department_id !== undefined || patch.agent_id !== undefined
          ? await this.resolveAssigneeLabel(department_id, agent_id)
          : cur.assignee_label;

    const next_run_at = computeNextRunAt({
      frequency,
      days_of_week,
      day_of_month,
      run_time,
      start_date,
      end_date,
      last_run_period: cur.last_run_period,
      enabled,
    });

    const pool = getPool();
    const res = await pool.query<RecurringTaskRow>(
      `UPDATE recurring_tasks
       SET title = $2, description = $3, department_id = $4, agent_id = $5, assignee_label = $6,
           frequency = $7, days_of_week = $8, day_of_month = $9, run_time = $10,
           start_date = $11::date, end_date = $12::date, enabled = $13,
           next_run_at = $14::timestamptz, updated_at = NOW()
       WHERE id = $1 AND company_id = $15
       RETURNING *`,
      [
        id,
        title,
        description,
        department_id,
        agent_id,
        assignee_label,
        frequency,
        days_of_week,
        day_of_month,
        run_time,
        start_date,
        end_date,
        enabled,
        next_run_at,
        this.companyId,
      ]
    );
    broadcastRealtime('tasks', 'UPDATE', id);
    return res.rows[0];
  }

  async delete(id: string): Promise<void> {
    const pool = getPool();
    await pool.query(`DELETE FROM recurring_tasks WHERE id = $1 AND company_id = $2`, [id, this.companyId]);
    broadcastRealtime('tasks', 'UPDATE', id);
  }

  async listRuns(recurringTaskId: string): Promise<RecurringTaskRunRow[]> {
    const pool = getPool();
    const res = await pool.query<RecurringTaskRunRow>(
      `SELECT r.*,
              p.code AS project_code,
              t.code AS task_code,
              t.status AS task_status
       FROM recurring_task_runs r
       LEFT JOIN projects p ON p.id = r.project_id
       LEFT JOIN tasks t ON t.id = r.task_id
       WHERE r.recurring_task_id = $1
       ORDER BY r.ran_at DESC
       LIMIT 50`,
      [recurringTaskId]
    );
    return res.rows;
  }

  async listDueTasks(): Promise<RecurringTaskRow[]> {
    const pool = getPool();
    const res = await pool.query<RecurringTaskRow>(
      `SELECT *
       FROM recurring_tasks
       WHERE company_id = $1
         AND enabled = TRUE
         AND next_run_at IS NOT NULL
         AND next_run_at <= NOW()
       ORDER BY next_run_at ASC
       LIMIT 20`,
      [this.companyId]
    );
    return res.rows;
  }

  async executeRecurringTask(
    rt: RecurringTaskRow,
    opts?: { manual?: boolean }
  ): Promise<{ ok: boolean; project_id: string | null; task_id: string | null; note: string }> {
    const pool = getPool();
    const nowMs = Date.now();
    const todayYmd = todayVnYmd(nowMs);
    const periodKey = opts?.manual
      ? `${todayYmd}@manual-${Math.floor(nowMs / 1000)}`
      : `${todayYmd}@${normalizeRunTime(rt.run_time)}`;

    // Atomic duplicate guard per period
    const claimRes = await pool.query<{ id: string }>(
      `INSERT INTO recurring_task_runs (recurring_task_id, period_key, status, note)
       VALUES ($1, $2, 'creating', 'Đang khởi tạo phiếu định kỳ')
       ON CONFLICT (recurring_task_id, period_key) DO NOTHING
       RETURNING id`,
      [rt.id, periodKey]
    );
    if (claimRes.rows.length === 0) {
      return { ok: false, project_id: null, task_id: null, note: `Kỳ ${periodKey} đã được tạo trước đó.` };
    }
    const runId = claimRes.rows[0].id;

    try {
      const [agents, depts, scores] = await Promise.all([
        repo.listAgents(),
        repo.listDepartments(),
        getAllAgentScores().catch(() => []),
      ]);

      let targetAgent = rt.agent_id ? agents.find((a) => a.id === rt.agent_id && a.status === 'active') : undefined;
      let targetDept = rt.department_id
        ? depts.find((d) => d.id === rt.department_id)
        : targetAgent?.department_id
          ? depts.find((d) => d.id === targetAgent?.department_id)
          : undefined;

      // Pick highest-scoring active agent in department if no specific agent selected
      if (!targetAgent && targetDept) {
        const deptAgents = agents.filter((a) => a.department_id === targetDept?.id && a.status === 'active');
        const scoreMap = new Map(scores.map((s) => [s.agent_id, s.total_score ?? 70]));
        deptAgents.sort((a, b) => (scoreMap.get(b.id) ?? 70) - (scoreMap.get(a.id) ?? 70));
        targetAgent = deptAgents[0];
      }
      if (!targetAgent) {
        targetAgent = agents.find((a) => a.status === 'active' && a.department_id !== null) || agents[0];
      }
      if (!targetDept && targetAgent?.department_id) {
        targetDept = depts.find((d) => d.id === targetAgent?.department_id);
      }

      const existingProjects = await repo.listProjects();
      const maxPrj = existingProjects.reduce((m, p) => {
        const match = /^PRJ-(\d+)$/i.exec(p.code || '');
        return match ? Math.max(m, Number(match[1])) : m;
      }, existingProjects.length);
      const prjCode = `PRJ-${String(maxPrj + 1).padStart(3, '0')}`;

      const project = await repo.createProject({
        code: prjCode,
        name: `[Định kỳ ${todayYmd}] ${rt.title}`,
        goal: rt.description || rt.title,
        pm_agent_id: targetAgent?.id || null,
        start_date: todayYmd,
        due_date: todayYmd,
        status: 'active',
      });

      // Tự động bốc bài Sẵn sàng từ Kho nội dung nếu là lịch đăng Mạng xã hội / có yêu cầu dùng Kho nội dung
      const fullText = `${rt.title || ''} ${rt.description || ''}`;
      const hay = normalizeViText(fullText);
      const isSocialSchedule =
        hay.includes('[mxh]') ||
        hay.includes('kho noi dung') ||
        hay.includes('facebook') ||
        hay.includes('fanpage') ||
        hay.includes('tiktok') ||
        hay.includes('youtube');
      const explicitAiOnly =
        hay.includes('ai marketing tu soan') && !hay.includes('kho noi dung') && !hay.includes('het kho');
      const wantsLibrary = isSocialSchedule && !explicitAiOnly;

      let pickedPost: SocialPost | null = null;
      let extraInputs = '';
      let extraGoal = '';
      let inputFiles: string[] = [];
      let libraryRunNote = '';

      if (wantsLibrary) {
        const detectedPlatform: SocialPlatform | undefined =
          hay.includes('tiktok')
            ? 'tiktok'
            : hay.includes('youtube')
            ? 'youtube'
            : hay.includes('facebook') || hay.includes('fanpage')
            ? 'facebook'
            : undefined;
        const explicitCodeMatch = /\b(MXH-\d+)\b/i.exec(fullText);
        const topicMatch = /chu\s+de\s*[:\-]\s*([^)\n,;]+)/i.exec(hay);
        const requestedTopic = topicMatch ? topicMatch[1].trim() : '';

        const [allSocialPosts, allSocialAccounts] = await Promise.all([
          socialRepo.listPosts(detectedPlatform).catch(() => []),
          socialRepo.listAccounts(detectedPlatform).catch(() => []),
        ]);

        if (explicitCodeMatch) {
          pickedPost =
            allSocialPosts.find((p) => p.code.toUpperCase() === explicitCodeMatch[1].toUpperCase()) || null;
        }
        if (!pickedPost) {
          // Ưu tiên bốc bài Sẵn sàng (status = 'draft') cũ nhất xếp hàng trước (FIFO), khớp chủ đề nếu có
          const readyPosts = allSocialPosts
            .filter((p) => p.status === 'draft')
            .sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime());

          if (requestedTopic) {
            pickedPost =
              readyPosts.find((p) =>
                (p.hashtags || []).some(
                  (h) => h.startsWith('topic:') && normalizeViText(h.slice(6)).includes(requestedTopic)
                )
              ) || null;
          }
          if (!pickedPost) {
            pickedPost = readyPosts[0] || null;
          }
        }

        // Xác định link kênh Mạng xã hội đã lưu
        const matchedAccount =
          (pickedPost?.account_id ? allSocialAccounts.find((a) => a.id === pickedPost?.account_id) : null) ||
          allSocialAccounts.find((a) => a.name && hay.includes(normalizeViText(a.name))) ||
          allSocialAccounts[0] ||
          null;
        const channelText = matchedAccount
          ? `${matchedAccount.name}${matchedAccount.profile_url ? ` (${matchedAccount.profile_url})` : ''}`
          : '';

        if (pickedPost) {
          const cleanTags = (pickedPost.hashtags || []).filter((h) => !h.startsWith('topic:'));
          inputFiles = Array.isArray(pickedPost.media_urls) ? pickedPost.media_urls.filter(Boolean) : [];
          extraInputs = [
            `\n--- NỘI DUNG TỰ ĐỘNG BỐC TỪ KHO NỘI DUNG [${pickedPost.code}] ---`,
            channelText ? `Kênh đăng đã lưu: ${channelText}` : '',
            `Tiêu đề bài: ${pickedPost.title}`,
            pickedPost.caption ? `Caption:\n${pickedPost.caption}` : '',
            cleanTags.length > 0 ? `Hashtags: ${cleanTags.join(' ')}` : '',
            inputFiles.length > 0 ? `Tệp đính kèm (${inputFiles.length}): ${inputFiles.join(', ')}` : '',
          ]
            .filter(Boolean)
            .join('\n');

          // Chuyển trạng thái sang scheduled để kỳ sau không bốc trùng bài cũ
          await socialRepo
            .updatePost(pickedPost.id, {
              status: 'scheduled',
              scheduled_at: new Date(nowMs).toISOString(),
              ...(matchedAccount && !pickedPost.account_id ? { account_id: matchedAccount.id } : {}),
            })
            .catch(() => {});
          broadcastRealtime('social_posts', 'UPDATE', pickedPost.id);
          libraryRunNote = `Đã bốc bài [${pickedPost.code}] "${pickedPost.title}" từ Kho nội dung`;
        } else {
          extraGoal = `\n[Dự phòng tự động] Kho nội dung hiện đã hết bài Sẵn sàng${requestedTopic ? ` cho chủ đề "${requestedTopic}"` : ''} — AI tự soạn nội dung mới phù hợp${channelText ? ` để đăng lên kênh ${channelText}` : ''}.`;
          libraryRunNote = 'Kho nội dung đã hết bài Sẵn sàng → giao AI tự soạn bài mới';
        }
      }

      const task = await repo.createTask({
        project_id: project.id,
        assignee_agent_id: targetAgent?.id || null,
        title: pickedPost ? `${rt.title} — [${pickedPost.code}] ${pickedPost.title}`.slice(0, 200) : rt.title,
        goal: `${rt.description || `Thực hiện công việc định kỳ ngày ${todayYmd}: ${rt.title}`}${extraGoal}`,
        inputs: `Việc định kỳ (${rt.frequency} · ${rt.run_time} giờ VN) · Kỳ ${todayYmd}${extraInputs}`,
        input_files: inputFiles,
        expected_output: 'Hoàn thành đúng yêu cầu và báo cáo ngắn gọn kết quả.',
        acceptance_criteria: 'Đúng nội dung yêu cầu, hoàn thành trong ngày.',
        autonomy: 'green',
        status: 'QUEUED',
        due_date: todayYmd,
      });

      await repo.addTaskLog({
        task_id: task.id,
        actor: 'system',
        action: 'CREATE_TASK',
        note: `Tự động tạo & tự duyệt từ Việc định kỳ "${rt.title}" (kỳ ${periodKey})${libraryRunNote ? ` · ${libraryRunNote}` : ''}.`,
      });

      await pool.query(
        `UPDATE recurring_task_runs
         SET project_id = $2, task_id = $3, status = 'created',
             note = $4
         WHERE id = $1`,
        [
          runId,
          project.id,
          task.id,
          `${libraryRunNote ? `${libraryRunNote} → ` : ''}Đã tạo ${project.code} / ${task.code} (tự duyệt, hạn ${todayYmd})`,
        ]
      );

      const nextRunAt = computeNextRunAt(
        {
          frequency: rt.frequency,
          days_of_week: rt.days_of_week,
          day_of_month: rt.day_of_month,
          run_time: rt.run_time,
          start_date: String(rt.start_date).slice(0, 10),
          end_date: rt.end_date ? String(rt.end_date).slice(0, 10) : null,
          last_run_period: opts?.manual ? rt.last_run_period : periodKey,
          enabled: rt.enabled,
        },
        nowMs
      );

      await pool.query(
        `UPDATE recurring_tasks
         SET last_run_at = NOW(),
             last_run_period = CASE WHEN $2 THEN last_run_period ELSE $3 END,
             next_run_at = $4::timestamptz,
             updated_at = NOW()
         WHERE id = $1`,
        [rt.id, Boolean(opts?.manual), periodKey, nextRunAt]
      );

      broadcastRealtime('projects', 'INSERT', project.id);
      broadcastRealtime('tasks', 'INSERT', task.id);

      return {
        ok: true,
        project_id: project.id,
        task_id: task.id,
        note: `Đã tạo dự án ${project.code} và phiếu ${task.code} (tự duyệt).`,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await pool.query(
        `UPDATE recurring_task_runs SET status = 'error', note = $2 WHERE id = $1`,
        [runId, msg.slice(0, 400)]
      );
      throw err;
    }
  }
}

export const recurringRepo = new RecurringTaskRepository();
