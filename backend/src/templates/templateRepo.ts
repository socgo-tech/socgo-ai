import { getPool } from '../db/pgClient.js';
import { config } from '../config.js';
import { repo } from '../db/index.js';
import { AppError } from '../utils/errors.js';
import { broadcastRealtime } from '../utils/realtime.js';
import { autoApproveIfFullMode } from '../utils/autoApprove.js';
import { getAllAgentScores } from '../utils/agentScoring.js';
import { todayVnYmd } from '../recurring/recurringRepo.js';
import type { AutonomyLevel } from '../types.js';

export type TemplateCategory = 'video' | 'bai_fanpage' | 'zalo_campaign' | 'email' | 'khac';

export interface TaskTemplateStep {
  title: string;
  department?: string;
  assignee_name?: string;
  executor?: string;
  prompt_template: string;
  expected_output?: string;
  autonomy?: AutonomyLevel;
  depends_on_index?: number[];
}

export interface TaskTemplateRow {
  id: string;
  company_id: string;
  code: string;
  name: string;
  description: string;
  category: TemplateCategory;
  steps: TaskTemplateStep[];
  estimated_minutes: number;
  required_vars: string[];
  enabled: boolean;
  usage_count: number;
  last_used_at: string | null;
  created_at: string;
  updated_at: string;
}

function normCode(raw: string): string {
  return (raw || '')
    .trim()
    .toUpperCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/Đ/g, 'D')
    .replace(/[^A-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40);
}

function normVi(raw: string): string {
  return (raw || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .trim();
}

function interpolate(text: string, vars: Record<string, string>): string {
  return String(text || '').replace(/\{([a-zA-Z0-9_]+)\}/g, (match, key) => {
    const v = vars[key];
    return v !== undefined && v !== '' ? v : match;
  });
}

function extractVarsFromSteps(steps: TaskTemplateStep[]): string[] {
  const found = new Set<string>();
  const re = /\{([a-zA-Z0-9_]+)\}/g;
  for (const s of steps) {
    for (const field of [s.title, s.prompt_template, s.expected_output || '']) {
      for (const m of String(field || '').matchAll(re)) {
        if (m[1] && m[1] !== 'so_canh') found.add(m[1]);
      }
    }
  }
  return Array.from(found);
}

class TaskTemplateRepository {
  private companyId = config.defaultCompanyId;

  async list(onlyEnabled = false): Promise<TaskTemplateRow[]> {
    const pool = getPool();
    const res = await pool.query<TaskTemplateRow>(
      `SELECT *
       FROM task_templates
       WHERE company_id = $1 ${onlyEnabled ? 'AND enabled = TRUE' : ''}
       ORDER BY enabled DESC, usage_count DESC, created_at ASC`,
      [this.companyId]
    );
    return res.rows;
  }

  async getById(id: string): Promise<TaskTemplateRow> {
    const pool = getPool();
    const res = await pool.query<TaskTemplateRow>(
      `SELECT * FROM task_templates WHERE id = $1 AND company_id = $2`,
      [id, this.companyId]
    );
    if (!res.rows[0]) throw new AppError('Không tìm thấy mẫu việc.', 404, 'NOT_FOUND');
    return res.rows[0];
  }

  async getByCode(code: string): Promise<TaskTemplateRow | null> {
    const pool = getPool();
    const res = await pool.query<TaskTemplateRow>(
      `SELECT * FROM task_templates WHERE company_id = $1 AND UPPER(code) = UPPER($2) LIMIT 1`,
      [this.companyId, code.trim()]
    );
    return res.rows[0] || null;
  }

  async create(input: {
    code: string;
    name: string;
    description?: string;
    category?: TemplateCategory;
    steps?: TaskTemplateStep[];
    estimated_minutes?: number;
    required_vars?: string[];
    enabled?: boolean;
  }): Promise<TaskTemplateRow> {
    const code = normCode(input.code || input.name);
    if (!code) throw new AppError('Vui lòng nhập mã mẫu việc.', 400, 'BAD_REQUEST');
    if (!input.name?.trim()) throw new AppError('Vui lòng nhập tên mẫu việc.', 400, 'BAD_REQUEST');
    const steps = Array.isArray(input.steps) ? input.steps : [];
    const required_vars =
      Array.isArray(input.required_vars) && input.required_vars.length > 0
        ? input.required_vars.map((v) => v.trim().replace(/^\{|\}$/g, '')).filter(Boolean)
        : extractVarsFromSteps(steps);

    const pool = getPool();
    const res = await pool.query<TaskTemplateRow>(
      `INSERT INTO task_templates (
         company_id, code, name, description, category, steps,
         estimated_minutes, required_vars, enabled
       )
       VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9)
       RETURNING *`,
      [
        this.companyId,
        code,
        input.name.trim(),
        (input.description || '').trim(),
        input.category || 'khac',
        JSON.stringify(steps),
        Math.max(1, Math.min(1440, Number(input.estimated_minutes) || 15)),
        required_vars,
        input.enabled !== false,
      ]
    );
    broadcastRealtime('tasks', 'UPDATE', res.rows[0].id);
    return res.rows[0];
  }

  async update(
    id: string,
    patch: Partial<{
      code: string;
      name: string;
      description: string;
      category: TemplateCategory;
      steps: TaskTemplateStep[];
      estimated_minutes: number;
      required_vars: string[];
      enabled: boolean;
    }>
  ): Promise<TaskTemplateRow> {
    const cur = await this.getById(id);
    const code = patch.code !== undefined ? normCode(patch.code) || cur.code : cur.code;
    const name = patch.name !== undefined ? patch.name.trim() || cur.name : cur.name;
    const description = patch.description !== undefined ? patch.description.trim() : cur.description;
    const category: TemplateCategory = patch.category || cur.category;
    const steps = patch.steps !== undefined ? patch.steps : cur.steps;
    const estimated_minutes =
      patch.estimated_minutes !== undefined
        ? Math.max(1, Math.min(1440, Number(patch.estimated_minutes) || 15))
        : cur.estimated_minutes;
    const required_vars =
      patch.required_vars !== undefined
        ? patch.required_vars.map((v) => v.trim().replace(/^\{|\}$/g, '')).filter(Boolean)
        : cur.required_vars;
    const enabled = patch.enabled !== undefined ? Boolean(patch.enabled) : cur.enabled;

    const pool = getPool();
    const res = await pool.query<TaskTemplateRow>(
      `UPDATE task_templates
       SET code = $2, name = $3, description = $4, category = $5,
           steps = $6::jsonb, estimated_minutes = $7, required_vars = $8,
           enabled = $9, updated_at = NOW()
       WHERE id = $1 AND company_id = $10
       RETURNING *`,
      [id, code, name, description, category, JSON.stringify(steps), estimated_minutes, required_vars, enabled, this.companyId]
    );
    broadcastRealtime('tasks', 'UPDATE', id);
    return res.rows[0];
  }

  async duplicate(id: string): Promise<TaskTemplateRow> {
    const orig = await this.getById(id);
    const suffix = Date.now().toString(36).slice(-3).toUpperCase();
    return this.create({
      code: `${orig.code}_${suffix}`,
      name: `${orig.name} (Bản sao)`,
      description: orig.description,
      category: orig.category,
      steps: orig.steps,
      estimated_minutes: orig.estimated_minutes,
      required_vars: orig.required_vars,
      enabled: orig.enabled,
    });
  }

  async delete(id: string): Promise<void> {
    const pool = getPool();
    await pool.query(`DELETE FROM task_templates WHERE id = $1 AND company_id = $2`, [id, this.companyId]);
    broadcastRealtime('tasks', 'UPDATE', id);
  }

  async runTemplate(
    idOrCode: string,
    payload: {
      bien?: Record<string, unknown>;
      han_chot?: string | null;
      deadline_label?: string | null;
      yeu_cau_goc?: string | null;
    }
  ): Promise<{
    template: TaskTemplateRow;
    project: { id: string; code: string; name: string };
    tasks: { id: string; code: string; title: string; status: string }[];
  }> {
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(idOrCode);
    const tpl = isUuid ? await this.getById(idOrCode) : await this.getByCode(idOrCode);
    if (!tpl) throw new AppError(`Không tìm thấy mẫu việc "${idOrCode}".`, 404, 'NOT_FOUND');

    const rawVars = payload.bien && typeof payload.bien === 'object' ? payload.bien : {};
    const vars: Record<string, string> = {};
    for (const [k, v] of Object.entries(rawVars)) {
      if (v !== undefined && v !== null) vars[k.trim()] = String(v).trim();
    }

    // Check required variables
    const missing = (tpl.required_vars || []).filter((k) => !vars[k]);
    if (missing.length > 0) {
      throw new AppError(
        `Thiếu biến bắt buộc cho mẫu ${tpl.code}: ${missing.map((m) => `{${m}}`).join(', ')}.`,
        400,
        'MISSING_TEMPLATE_VARS'
      );
    }

    // Enforce Flow Veo 3.1 duration rules (max 8s/scene, max 120s total)
    if (tpl.category === 'video' && vars.thoi_luong) {
      const sec = Number(String(vars.thoi_luong).replace(/[^\d.]/g, ''));
      if (!Number.isFinite(sec) || sec < 4) {
        throw new AppError('Thời lượng video ({thoi_luong}) phải là số giây hợp lệ (8 – 120 giây).', 400, 'INVALID_DURATION');
      }
      if (sec > 120) {
        const parts = Math.ceil(sec / 60);
        throw new AppError(
          `AI Flow (Veo 3.1) giới hạn tối đa 120 giây (15 cảnh × 8 giây). Với video ${sec} giây, anh nên chia thành ${parts} video ngắn (~60 giây/video) để đạt chất lượng tốt nhất.`,
          400,
          'FLOW_DURATION_LIMIT'
        );
      }
      vars.thoi_luong = String(Math.round(sec));
      vars.so_canh = String(Math.max(1, Math.ceil(sec / 8)));
    } else if (tpl.code === 'VIDEO30') {
      vars.thoi_luong = vars.thoi_luong || '30';
      vars.so_canh = '4';
    } else if (tpl.code === 'VIDEO8') {
      vars.thoi_luong = vars.thoi_luong || '8';
      vars.so_canh = '1';
    }

    const dueDate =
      payload.han_chot && /^\d{4}-\d{2}-\d{2}/.test(payload.han_chot.trim())
        ? payload.han_chot.trim().slice(0, 10)
        : todayVnYmd();

    const [agents, depts, scores, existingProjects] = await Promise.all([
      repo.listAgents(),
      repo.listDepartments(),
      getAllAgentScores().catch(() => []),
      repo.listProjects(),
    ]);

    const scoreMap = new Map(scores.map((s) => [s.agent_id, s.total_score ?? 75]));

    const resolveStepAgent = (step: TaskTemplateStep) => {
      if (step.assignee_name) {
        const q = normVi(step.assignee_name);
        const exact = agents.find((a) => a.status === 'active' && normVi(a.name) === q);
        if (exact) return exact;
        const partial = agents.find((a) => a.status === 'active' && normVi(a.name).includes(q));
        if (partial) return partial;
      }
      if (step.department) {
        const dq = normVi(step.department);
        const dept = depts.find((d) => normVi(d.name).includes(dq) || normVi(d.code) === dq);
        if (dept) {
          const deptAgents = agents.filter((a) => a.department_id === dept.id && a.status === 'active');
          deptAgents.sort((a, b) => (scoreMap.get(b.id) ?? 75) - (scoreMap.get(a.id) ?? 75));
          if (deptAgents[0]) return deptAgents[0];
        }
      }
      return agents.find((a) => a.status === 'active' && a.department_id !== null) || agents[0] || null;
    };

    const maxPrj = existingProjects.reduce((m, p) => {
      const match = /^PRJ-(\d+)$/i.exec(p.code || '');
      return match ? Math.max(m, Number(match[1])) : m;
    }, existingProjects.length);
    const prjCode = `PRJ-${String(maxPrj + 1).padStart(3, '0')}`;

    const deadlineText = (payload.deadline_label || '').trim() || `Hạn ngày ${dueDate}`;
    const subjectTag = vars.chu_de ? `: ${vars.chu_de}` : '';
    const firstAgent = tpl.steps[0] ? resolveStepAgent(tpl.steps[0]) : null;
    const baseGoal = interpolate(tpl.description || tpl.name, vars);
    const project = await repo.createProject({
      code: prjCode,
      name: `[Mẫu ${tpl.code}] ${tpl.name}${subjectTag}`.slice(0, 180),
      goal: `${baseGoal} · Deadline: ${deadlineText}`,
      pm_agent_id: firstAgent?.id || null,
      start_date: todayVnYmd(),
      due_date: dueDate,
      status: 'active',
    });

    const createdTasks: { id: string; code: string; title: string; status: string }[] = [];
    const createdIds: string[] = [];

    for (let i = 0; i < (tpl.steps || []).length; i++) {
      const step = tpl.steps[i];
      const assignee = resolveStepAgent(step);
      const deps = (step.depends_on_index || [])
        .map((idx) => createdIds[idx])
        .filter((x): x is string => Boolean(x));
      const title = interpolate(step.title || `Bước ${i + 1}`, vars);
      const goal = interpolate(step.prompt_template || step.title, vars);
      const expected = interpolate(step.expected_output || 'Hoàn thành đúng yêu cầu mẫu.', vars);

      const autonomy = step.autonomy || 'green';
      const rawRequestNote = payload.yeu_cau_goc ? ` · Yêu cầu gốc: ${String(payload.yeu_cau_goc).slice(0, 300)}` : '';
      const task = await repo.createTask({
        project_id: project.id,
        assignee_agent_id: assignee?.id || null,
        title,
        goal,
        inputs: `Chạy từ mẫu ${tpl.code} (${tpl.name}) · Deadline cam kết: ${deadlineText} · Biến: ${JSON.stringify(vars)}${rawRequestNote}`,
        expected_output: expected,
        acceptance_criteria: `Đúng yêu cầu mẫu, đúng giới hạn kỹ thuật, hoàn thành trước hạn (${deadlineText}).`,
        autonomy,
        status: autonomy === 'red' ? 'PENDING_APPROVAL' : 'QUEUED',
        depends_on: deps,
        executor: step.executor || 'claude',
        due_date: dueDate,
      });

      // Phiếu mức đỏ từ Mẫu việc luôn đi qua luồng Phê duyệt chuẩn (hiện Popup + trợ lý báo + tự duyệt theo cài đặt Giám đốc)
      if (autonomy === 'red') {
        const appr = await repo.createApproval({
          project_id: project.id,
          task_id: task.id,
          title: `Duyệt thực thi mức đỏ (${tpl.code}): ${task.code} – ${task.title}`.slice(0, 180),
          content: `${goal}\nĐầu ra kỳ vọng: ${expected}`.slice(0, 1000),
          level: 'red',
        });
        broadcastRealtime('approvals', 'INSERT', appr.id);
        await autoApproveIfFullMode(
          appr.id,
          `Tự duyệt toàn bộ đang bật — duyệt ngay phiếu mức đỏ từ Mẫu ${tpl.code}.`
        );
      }

      await repo.addTaskLog({
        task_id: task.id,
        actor: 'system',
        action: 'CREATE_TASK',
        note: `Tạo & tự duyệt từ Mẫu việc ${tpl.code} (${tpl.name}).`,
      });

      createdIds.push(task.id);
      createdTasks.push({ id: task.id, code: task.code, title: task.title, status: task.status });
    }

    const pool = getPool();
    const updRes = await pool.query<TaskTemplateRow>(
      `UPDATE task_templates
       SET usage_count = usage_count + 1, last_used_at = NOW(), updated_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [tpl.id]
    );

    // Ghi nhận thông báo giao việc vào luồng chat dự án để AI CEO & Giám đốc theo dõi liền mạch
    await repo
      .createCeoMessage({
        project_id: project.id,
        sender: 'ceo',
        content: `Đã kích hoạt **Mẫu việc ${tpl.code}** (${tpl.name}) → Dự án **${project.code}**.\n• **Deadline cam kết:** ${deadlineText}\n• **Số phiếu triển khai:** ${createdTasks.length} bước (${createdTasks.map((t) => `${t.code}: ${t.title}`).join(' → ')})`,
        attachments: [],
        status: 'done',
      })
      .then((m) => broadcastRealtime('ceo_messages', 'INSERT', m.id))
      .catch(() => {});

    broadcastRealtime('projects', 'INSERT', project.id);
    broadcastRealtime('tasks', 'INSERT', createdIds[0] || project.id);

    return {
      template: updRes.rows[0] || tpl,
      project: { id: project.id, code: project.code, name: project.name },
      tasks: createdTasks,
    };
  }
}

export const templateRepo = new TaskTemplateRepository();
