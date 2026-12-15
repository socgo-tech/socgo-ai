import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';
import type {
  CompanySettings,
  KnowledgeItem,
  ProcessUpgrade,
  Task,
  TaskRun,
  WorkerRecord,
} from '../types.js';

export function normalizeViText(text: string): string {
  return (text || '')
    .toLocaleLowerCase('vi')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd');
}

export interface TaskRoutingDecision {
  category:
    | 'code'
    | 'zalo'
    | 'email'
    | 'facebook'
    | 'browser'
    | 'image'
    | 'video'
    | 'content'
    | 'manual'
    | 'general';
  executor: string | null;
  shouldWaitAntigravity: boolean;
  shouldWaitChatgpt: boolean;
}

/**
 * Detect Facebook Fanpage scheduling/publishing tasks (handled natively via Meta Graph API /social/facebook).
 * Excludes Facebook Groups ("nhóm facebook") and pure drafting/design tasks.
 */
export function isFacebookPagePostTask(input: {
  title?: string;
  goal?: string;
  expected_output?: string;
  executor?: string | null;
}): boolean {
  const exec = (input.executor || '').toLowerCase().trim();
  if (exec === 'facebook') return true;
  const titleNorm = normalizeViText(input.title || '');
  const fullNorm = normalizeViText(`${input.title || ''} ${input.goal || ''}`);
  // Exclude pure drafting / designing tasks (handled by AI Content / AI Designer)
  if (/^(soan|viet|thiet ke|tao banner|tao anh|ve |dung video|lam video)/i.test(titleNorm)) {
    return false;
  }
  // Exclude Facebook Groups (not supported by Graph API)
  if (fullNorm.includes('nhom facebook') || fullNorm.includes('group facebook') || fullNorm.includes('tim nhom')) {
    return false;
  }
  const hasPublishVerb = /(dang bai|len lich|xuat ban|post bai|tu dong dang)/i.test(fullNorm);
  const mentionsPage = /(fanpage|facebook|page socgo|page chinh thuc)/i.test(fullNorm);
  return hasPublishVerb && mentionsPage;
}

// Từ khóa CHẮC CHẮN là lập trình mã nguồn thật (dù thuộc phòng nào)
const CODE_STRICT_RE =
  /\b(viet code|sua code|lap trinh|react|typescript|tsx|jsx|tailwind|css|endpoint|router|migration|sql|supabase|schema|component|source code|ma nguon|fix bug|sua loi web|sua loi he thong|antigravity|viet api)\b/i;

// Từ khóa UI/tính năng chỉ coi là code khi giao cho phòng Tech / Frontend / Backend (KHÔNG áp cho Marketing / AI Designer / BA)
const CODE_UI_TECH_RE =
  /\b(frontend|backend|ui\/ux|giao dien|sua giao dien|chinh sua giao dien|nang cap giao dien|thiet ke lai trang|thiet ke man hinh|them tinh nang|xay dung tinh nang|nang cap he thong|api|bug|fix loi)\b/i;

const TECH_UI_HINT_RE =
  /\b(web|app|trang |man hinh|module|bang |database|server|portal|kanban|modal|drawer)\b/i;

const TECH_VERB_RE = /\b(sua|thiet ke lai|xay dung|dung|code|them|cap nhat|nang cap|toi uu|fix)\b/i;

const DOC_ONLY_RE =
  /\b(tai lieu|dac ta|spec|bao cao|checklist|kich ban|huong dan|noi dung|bai dang|khao sat|pdf|dich|ban dich|tim file|xuat file|kiem tra file|chinh sua file|sua file)\b/i;

const BROWSER_KEYWORDS = [
  'tim nhom',
  'lap danh sach nhom',
  'nhom facebook',
  'nhom zalo',
  'dang bai',
  'nhan tin',
  'gui tin nhan',
  'goi dien',
  'goi tu van',
  'tai khoan nguoi dung',
  'trinh duyet',
];

const CONTENT_TITLE_RE =
  /\b(bai dang|bai viet|bai facebook|noi dung|content|caption|hashtag|banner|poster|hinh anh|anh minh hoa|an pham|kich ban video|tin nhan cham soc|ban nhap tin)\b/i;
const IMAGE_RE = /\b(banner|poster|hinh anh|anh minh hoa|an pham|thiet ke anh|tao anh|ve anh)\b/i;
const VIDEO_RE =
  /\b(lam video|tao video|dung video|san xuat video|render video|video quang cao|video ngan|clip quang cao|clip ngan|video reel|video tiktok|video youtube|video ai|ai flow)\b/i;

const DRAFTING_PREFIXES = [
  'viet ',
  'soan ',
  'chot noi dung',
  'chot danh sach',
  'lap danh sach',
  'len danh sach',
  'chuan bi ',
  'thiet ke an pham',
  'thiet ke banner',
  'thiet ke anh',
  'lap kich ban',
  'xay dung kich ban',
  'tao mau ',
  'mau tra loi',
  'brief',
  'tong hop',
  'phan tich',
  'de xuat',
];

const ZALO_OUTBOUND_RE = /\b(chien dich|gui tin|nhan tin|ket ban|gui loi moi|gui hang loat|gui tin nhan)\b/i;

export function isZaloCampaignTask(input: {
  title?: string;
  goal?: string;
  expected_output?: string;
  executor?: string | null;
  task_category?: string | null;
}): boolean {
  const exec = (input.executor || '').toLowerCase().trim();
  const cat = (input.task_category || '').toLowerCase().trim();
  if (exec === 'zalo' || cat === 'zalo') return true;
  const titleNorm = normalizeViText(input.title || '');
  const fullNorm = normalizeViText(`${input.title || ''} ${input.goal || ''} ${input.expected_output || ''}`);
  const isDrafting = DRAFTING_PREFIXES.some((p) => titleNorm.startsWith(p));
  if (isDrafting) return false;
  return titleNorm.includes('zalo') && (ZALO_OUTBOUND_RE.test(titleNorm) || ZALO_OUTBOUND_RE.test(fullNorm));
}

const EMAIL_SEND_RE = /\b(gui|phat|ban|chay chien dich|chien dich)\b.{0,30}\b(e-?mail|gmail|thu dien tu)\b|\bemail marketing\b/;

/** Phiếu gửi email thật (không phải soạn nội dung) → Kênh Email tích hợp. */
export function isEmailSendTask(input: { title?: string }): boolean {
  const titleNorm = normalizeViText(input.title || '');
  if (DRAFTING_PREFIXES.some((p) => titleNorm.startsWith(p))) return false;
  if (titleNorm.includes('zalo') || titleNorm.includes('facebook')) return false;
  return EMAIL_SEND_RE.test(titleNorm);
}

export function classifyTaskRouting(input: {
  title?: string;
  goal?: string;
  expected_output?: string;
  executor?: string | null;
  departmentCode?: string | null;
}): TaskRoutingDecision {
  const exec = (input.executor || '').toLowerCase().trim();
  if (exec === 'antigravity') {
    return { category: 'code', executor: 'antigravity', shouldWaitAntigravity: true, shouldWaitChatgpt: false };
  }
  if (exec === 'zalo') {
    return { category: 'zalo', executor: 'zalo', shouldWaitAntigravity: false, shouldWaitChatgpt: false };
  }
  if (exec === 'email' || (exec === 'browser' && isEmailSendTask(input))) {
    return { category: 'email', executor: 'email', shouldWaitAntigravity: false, shouldWaitChatgpt: false };
  }
  if (exec === 'facebook' || isFacebookPagePostTask(input)) {
    return { category: 'facebook', executor: 'facebook', shouldWaitAntigravity: false, shouldWaitChatgpt: false };
  }
  if (exec === 'browser') {
    return { category: 'browser', executor: 'browser', shouldWaitAntigravity: false, shouldWaitChatgpt: false };
  }
  if (exec === 'flow' || exec === 'veo') {
    return { category: 'video', executor: 'flow', shouldWaitAntigravity: false, shouldWaitChatgpt: false };
  }
  if (exec === 'gemini') {
    const tNorm = normalizeViText(input.title || '');
    const fNorm = normalizeViText(`${input.title || ''} ${input.goal || ''} ${input.expected_output || ''}`);
    const isDraft = DRAFTING_PREFIXES.some((p) => tNorm.startsWith(p));
    const cat: TaskRoutingDecision['category'] =
      !isDraft && VIDEO_RE.test(tNorm)
        ? 'video'
        : IMAGE_RE.test(tNorm) || (isDraft && IMAGE_RE.test(fNorm))
        ? 'image'
        : 'content';
    return { category: cat, executor: 'gemini', shouldWaitAntigravity: false, shouldWaitChatgpt: false };
  }
  if (exec === 'image') {
    return { category: 'image', executor: 'chatgpt', shouldWaitAntigravity: false, shouldWaitChatgpt: true };
  }
  if (exec === 'chatgpt') {
    return { category: 'content', executor: 'chatgpt', shouldWaitAntigravity: false, shouldWaitChatgpt: true };
  }
  if (exec === 'manual') {
    return { category: 'manual', executor: 'manual', shouldWaitAntigravity: false, shouldWaitChatgpt: false };
  }

  const titleNorm = normalizeViText(input.title || '');
  const fullNorm = normalizeViText(`${input.title || ''} ${input.goal || ''} ${input.expected_output || ''}`);
  const isDrafting = DRAFTING_PREFIXES.some((p) => titleNorm.startsWith(p));

  if (isZaloCampaignTask(input)) {
    return { category: 'zalo', executor: 'zalo', shouldWaitAntigravity: false, shouldWaitChatgpt: false };
  }

  if (isEmailSendTask(input)) {
    return { category: 'email', executor: 'email', shouldWaitAntigravity: false, shouldWaitChatgpt: false };
  }

  const isTechDept =
    !input.departmentCode || /^(tech|it|dev|eng|frontend|backend|engineering)$/i.test(input.departmentCode);

  const isDocOrPdfTask = DOC_ONLY_RE.test(titleNorm) && !CODE_STRICT_RE.test(fullNorm);

  if (
    !isDrafting &&
    !isDocOrPdfTask &&
    (CODE_STRICT_RE.test(fullNorm) ||
      (isTechDept &&
        (CODE_UI_TECH_RE.test(fullNorm) ||
          (TECH_UI_HINT_RE.test(titleNorm) && TECH_VERB_RE.test(titleNorm) && !DOC_ONLY_RE.test(titleNorm)))))
  ) {
    return { category: 'code', executor: 'antigravity', shouldWaitAntigravity: true, shouldWaitChatgpt: false };
  }

  if (!isDrafting && BROWSER_KEYWORDS.some((kw) => titleNorm.includes(kw))) {
    return { category: 'browser', executor: 'browser', shouldWaitAntigravity: false, shouldWaitChatgpt: false };
  }

  if (!isDrafting && !DOC_ONLY_RE.test(titleNorm) && (VIDEO_RE.test(titleNorm) || VIDEO_RE.test(fullNorm))) {
    return { category: 'video', executor: 'flow', shouldWaitAntigravity: false, shouldWaitChatgpt: false };
  }

  // Content / hình ảnh → ChatGPT (trừ khi đã chỉ định browser/manual/antigravity ở trên)
  if (
    ['', 'claude', 'codex', 'gemini'].includes(exec) &&
    (CONTENT_TITLE_RE.test(titleNorm) || (DRAFTING_PREFIXES.some((p) => titleNorm.startsWith(p)) && CONTENT_TITLE_RE.test(fullNorm)))
  ) {
    const isImage = IMAGE_RE.test(titleNorm);
    return {
      category: isImage ? 'image' : 'content',
      executor: 'chatgpt',
      shouldWaitAntigravity: false,
      shouldWaitChatgpt: true,
    };
  }

  return {
    category: 'general',
    executor: input.executor ?? null,
    shouldWaitAntigravity: false,
    shouldWaitChatgpt: false,
  };
}

export function writeAntigravityTaskFile(
  task: Pick<
    Task,
    | 'id'
    | 'code'
    | 'title'
    | 'goal'
    | 'inputs'
    | 'expected_output'
    | 'acceptance_criteria'
    | 'autonomy'
    | 'due_date'
    | 'plan_code'
    | 'tools'
  >,
  meta?: {
    projectName?: string;
    projectCode?: string;
    departmentName?: string;
    assigneeName?: string;
    dependencies?: string[];
  }
): string {
  fs.mkdirSync(config.docsTasksDir, { recursive: true });
  const safeCode = (task.code || `TASK-${task.id.slice(0, 8)}`).replace(/[^a-zA-Z0-9._-]/g, '_');
  const fileName = `${safeCode}.md`;
  const absPath = path.join(config.docsTasksDir, fileName);
  const relPath = `docs/tasks/${fileName}`;

  const content = [
    `# [${safeCode}] ${task.title}`,
    '',
    `- **Trạng thái**: Chờ Antigravity (\`WAITING_ANTIGRAVITY\`)`,
    `- **Dự án**: ${meta?.projectName || 'SocGO'}${meta?.projectCode ? ` (\`${meta.projectCode}\`)` : ''}`,
    `- **Kế hoạch**: ${task.plan_code ? `\`${task.plan_code}\`` : 'Tạo lẻ'}`,
    `- **Phòng ban / Phụ trách**: ${meta?.departmentName || 'AI Tech'} · ${meta?.assigneeName || 'Antigravity'}`,
    `- **Mức quyền tự chủ**: \`${task.autonomy}\``,
    `- **Hạn hoàn thành**: ${task.due_date || 'Chưa đặt hạn'}`,
    meta?.dependencies && meta.dependencies.length > 0
      ? `- **Phụ thuộc**: ${meta.dependencies.join(', ')}`
      : '',
    task.tools && task.tools.length > 0 ? `- **Công cụ gợi ý**: ${task.tools.join(', ')}` : '',
    '',
    '## Mục tiêu',
    task.goal || '(Theo tiêu đề phiếu giao việc)',
    '',
    '## Đầu vào & Ngữ cảnh',
    task.inputs || '(Không có đầu vào bổ sung)',
    '',
    '## Đầu ra kỳ vọng',
    task.expected_output || 'Mã nguồn sạch, không lỗi TypeScript/build, giữ nguyên các tính năng hiện có.',
    '',
    '## Tiêu chí nghiệm thu',
    task.acceptance_criteria || 'Chạy `tsc` và `npm run build` đạt 0 lỗi, kiểm thử thực tế hoạt động ổn định.',
    '',
    '## Prompt giao việc cho Antigravity',
    `> Hãy đọc và thực hiện phiếu \`${safeCode}\` ("${task.title}") theo đúng Mục tiêu, Đầu ra kỳ vọng và Tiêu chí nghiệm thu ở trên.`,
    '> Giữ nguyên các tính năng và dữ liệu đang hoạt động, không thêm dữ liệu giả.',
    `> Sau khi kiểm thử xong, cập nhật kết quả và chuyển phiếu \`${safeCode}\` sang trạng thái \`COMPLETED\`.`,
    '',
  ]
    .filter((line) => line !== undefined)
    .join('\n');

  fs.writeFileSync(absPath, content, 'utf8');
  return relPath;
}

export function writeChatgptTaskFile(
  task: Pick<
    Task,
    'id' | 'code' | 'title' | 'goal' | 'inputs' | 'expected_output' | 'acceptance_criteria' | 'autonomy' | 'plan_code'
  >,
  meta?: { projectName?: string; departmentName?: string; assigneeName?: string; isImage?: boolean }
): string {
  fs.mkdirSync(config.docsTasksDir, { recursive: true });
  const safeCode = (task.code || `TASK-${task.id.slice(0, 8)}`).replace(/[^a-zA-Z0-9._-]/g, '_');
  const fileName = `${safeCode}.chatgpt.md`;
  const absPath = path.join(config.docsTasksDir, fileName);
  const relPath = `docs/tasks/${fileName}`;
  const role = meta?.assigneeName || (meta?.isImage ? 'AI Hình ảnh' : 'AI Content');
  const content = [
    `# [${safeCode}] ${task.title}`,
    '',
    '- **Trạng thái**: Chờ ChatGPT (`WAITING_CHATGPT`)',
    `- **Dự án**: ${meta?.projectName || 'SocGO'}`,
    `- **Kế hoạch**: ${task.plan_code ? `\`${task.plan_code}\`` : 'Tạo lẻ'}`,
    `- **Phòng ban / Phụ trách**: ${meta?.departmentName || 'AI Marketing'} · ${role}`,
    `- **Mức quyền tự chủ**: \`${task.autonomy}\``,
    '',
    '## Mục tiêu',
    task.goal || '(Theo tiêu đề phiếu giao việc)',
    '',
    '## Đầu vào & Ngữ cảnh',
    task.inputs || '(Không có đầu vào bổ sung)',
    '',
    '## Đầu ra kỳ vọng',
    task.expected_output || 'Bản hoàn chỉnh, sẵn sàng để Giám đốc duyệt.',
    '',
    '## Tiêu chí nghiệm thu',
    task.acceptance_criteria || 'Đúng mục tiêu, đủ ý, văn phong phù hợp thương hiệu SocGO.',
    '',
    '## Prompt giao việc cho ChatGPT',
    `> Bạn là ${role} của SocGO, nhận việc từ AI CEO. Phiếu ${safeCode}: "${task.title}".`,
    `> Mục tiêu: ${task.goal || task.title}`,
    `> Đầu ra: ${task.expected_output || 'bản hoàn chỉnh'}. Tiêu chí: ${task.acceptance_criteria || 'đúng mục tiêu, đủ ý'}.`,
    '> Không cần hỏi lại, làm luôn. Không tự đăng/gửi bất cứ thứ gì ra ngoài.',
    '',
  ].join('\n');
  fs.writeFileSync(absPath, content, 'utf8');
  return relPath;
}

export function removeAntigravityTaskFile(docPath?: string | null): void {
  if (!docPath) return;
  const resolved = path.resolve(config.repoRootDir, docPath);
  if (resolved.startsWith(config.docsTasksDir) && fs.existsSync(resolved)) {
    try {
      fs.unlinkSync(resolved);
    } catch {
      // ignore cleanup errors
    }
  }
}

export function rankAndFilterKnowledge(
  items: KnowledgeItem[],
  upgrades: ProcessUpgrade[],
  opts?: {
    departmentCode?: string | null;
    taskCategory?: string | null;
    projectId?: string | null;
    limit?: number;
    /** Nội dung yêu cầu/phiếu việc: tri thức có tiêu đề hoặc thẻ khớp từ khóa được ưu tiên (tiết kiệm token). */
    queryText?: string | null;
  }
): { layer: string; title: string; content: string; department_code?: string | null }[] {
  const limit = opts?.limit ?? 8;
  const now = Date.now();
  const queryWords = new Set(
    normalizeViText(opts?.queryText || '')
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length >= 3)
  );

  // Deduplicate by normalized title, keeping highest version / verified / latest
  const dedupMap = new Map<string, KnowledgeItem>();
  for (const item of items) {
    const key = normalizeViText(item.title).replace(/\s+/g, ' ').trim();
    const prev = dedupMap.get(key);
    if (!prev) {
      dedupMap.set(key, item);
      continue;
    }
    const prevScore = (prev.verified ? 10 : 0) + prev.version;
    const curScore = (item.verified ? 10 : 0) + item.version;
    if (curScore > prevScore || (curScore === prevScore && item.updated_at > prev.updated_at)) {
      dedupMap.set(key, item);
    }
  }

  const scored = Array.from(dedupMap.values())
    .map((item) => {
      let score = 0;
      if (item.verified) score += 10;
      if (item.layer === 'process') score += 16;
      else if (item.layer === 'ceo' || item.layer === 'company') score += 10;
      if (opts?.projectId && item.project_id === opts.projectId) score += 12;
      if (opts?.departmentCode) {
        const dc = opts.departmentCode.toLowerCase();
        if (
          item.department_code?.toLowerCase() === dc ||
          item.tags.some((t) => normalizeViText(t) === dc)
        ) {
          score += 14;
        }
      }
      if (opts?.taskCategory) {
        const tc = opts.taskCategory.toLowerCase();
        if (
          item.task_category?.toLowerCase() === tc ||
          item.tags.some((t) => normalizeViText(t) === tc)
        ) {
          score += 9;
        }
      }
      if (queryWords.size > 0) {
        const haystack = normalizeViText(`${item.title} ${item.tags.join(' ')}`).split(/[^a-z0-9]+/);
        let hits = 0;
        for (const w of haystack) if (w.length >= 3 && queryWords.has(w)) hits++;
        score += Math.min(18, hits * 6);
      }
      score += Math.min(20, (item.usage_score || 0) * 2);
      const ageDays = Math.max(0, (now - new Date(item.updated_at).getTime()) / 86_400_000);
      if (ageDays <= 14) score += 4;
      return { item, score };
    })
    .sort((a, b) => b.score - a.score || b.item.updated_at.localeCompare(a.item.updated_at));

  // Inject approved process upgrades matching department or general
  const relevantUpgrades = upgrades
    .filter(
      (u) =>
        u.status === 'approved' &&
        (!opts?.departmentCode || !u.department_code || u.department_code === opts.departmentCode)
    )
    .slice(0, 3)
    .map((u) => ({
      layer: 'process',
      title: `[Nâng cấp đã duyệt] ${u.title}`,
      content: `${u.proposed_change}${u.expected_impact ? ` (Tác động: ${u.expected_impact})` : ''}`,
      department_code: u.department_code,
    }));

  const remainingSlots = Math.max(1, limit - relevantUpgrades.length);
  const topKnowledge = scored.slice(0, remainingSlots).map(({ item }) => ({
    layer: item.layer,
    title: item.title,
    content: item.content.slice(0, 450),
    department_code: item.department_code ?? null,
  }));

  return [...relevantUpgrades, ...topKnowledge].slice(0, limit);
}

export interface MonitorIncident {
  type:
    | 'stuck_in_progress'
    | 'overdue'
    | 'blocked_escalation'
    | 'max_rework'
    | 'executor_failures'
    | 'worker_offline';
  severity: 'medium' | 'high';
  task_id?: string;
  task_code?: string;
  executor?: string;
  message: string;
}

export function detectSystemAnomalies(params: {
  tasks: Task[];
  workers: WorkerRecord[];
  runs: TaskRun[];
  settings: CompanySettings;
}): {
  status: 'ok' | 'incident';
  shouldInvokeLlm: boolean;
  incidents: MonitorIncident[];
  summary: string;
} {
  const { tasks, workers, runs, settings } = params;
  const now = Date.now();
  const todayStr = new Date().toISOString().slice(0, 10);
  const maxRework = settings.max_rework ?? 2;
  const incidents: MonitorIncident[] = [];

  // 1. Stuck IN_PROGRESS (> 20 min without update)
  for (const t of tasks) {
    if (t.status === 'IN_PROGRESS') {
      const elapsedMin = Math.round((now - new Date(t.updated_at).getTime()) / 60_000);
      if (elapsedMin >= 20) {
        incidents.push({
          type: 'stuck_in_progress',
          severity: 'high',
          task_id: t.id,
          task_code: t.code,
          executor: t.executor || 'auto',
          message: `Phiếu ${t.code} kẹt ở IN_PROGRESS đã ${elapsedMin} phút.`,
        });
      }
    }
  }

  // 2. Overdue tasks
  for (const t of tasks) {
    if (
      t.due_date &&
      t.due_date < todayStr &&
      !['COMPLETED', 'FAILED', 'WAITING_ANTIGRAVITY', 'CEO_REVIEW'].includes(t.status)
    ) {
      incidents.push({
        type: 'overdue',
        severity: 'medium',
        task_id: t.id,
        task_code: t.code,
        message: `Phiếu ${t.code} quá hạn (${t.due_date}), hiện đang ở ${t.status}.`,
      });
    }
  }

  // 3. Exhausted rework or FAILED
  for (const t of tasks) {
    if (t.status === 'FAILED') {
      incidents.push({
        type: 'blocked_escalation',
        severity: 'high',
        task_id: t.id,
        task_code: t.code,
        executor: t.executor || 'auto',
        message: `Phiếu ${t.code} ở trạng thái FAILED: ${(t.output_text || '').slice(0, 140)}`,
      });
    } else if (t.status === 'BLOCKED') {
      const reasonNorm = normalizeViText(t.output_text || '');
      const isExpectedBrowser =
        reasonNorm.includes('giao ai ceo lam bang trinh duyet') ||
        reasonNorm.includes('can lam thu cong qua chatgpt');
      if (!isExpectedBrowser) {
        incidents.push({
          type: 'blocked_escalation',
          severity: 'high',
          task_id: t.id,
          task_code: t.code,
          executor: t.executor || 'auto',
          message: `Phiếu ${t.code} bị BLOCKED ngoài luồng trình duyệt: ${(t.output_text || '').slice(0, 140)}`,
        });
      }
    } else if (t.status === 'REWORK' && t.rework_count >= maxRework) {
      incidents.push({
        type: 'max_rework',
        severity: 'high',
        task_id: t.id,
        task_code: t.code,
        message: `Phiếu ${t.code} đã sửa ${t.rework_count}/${maxRework} lượt vẫn ở REWORK.`,
      });
    }
  }

  // 4. Consecutive executor failures (>= 3 failed runs in a row)
  const runsByExec = new Map<string, TaskRun[]>();
  for (const r of runs) {
    const key = (r.executor || 'auto').split(' ')[0].toLowerCase();
    if (key === 'browser-guard' || key === 'manual-guard' || key === 'image-poc') continue;
    const list = runsByExec.get(key) || [];
    list.push(r);
    runsByExec.set(key, list);
  }
  for (const [exec, list] of runsByExec.entries()) {
    const sorted = [...list].sort((a, b) => b.started_at.localeCompare(a.started_at));
    if (sorted.length >= 3 && sorted.slice(0, 3).every((r) => r.status === 'failed')) {
      incidents.push({
        type: 'executor_failures',
        severity: 'high',
        executor: exec,
        message: `Executor "${exec}" lỗi 3 lần liên tiếp gần nhất.`,
      });
    }
  }

  // 5. Worker offline while queued/in-progress tasks exist
  const activeWorkPending = tasks.some((t) => ['QUEUED', 'IN_PROGRESS', 'CEO_REVIEW'].includes(t.status));
  const anyWorkerAlive = workers.some((w) => {
    const ageMs = now - new Date(w.last_seen_at).getTime();
    return Number.isFinite(ageMs) && ageMs <= 120_000 && w.status !== 'offline';
  });
  if (settings.worker_enabled !== false && activeWorkPending && workers.length > 0 && !anyWorkerAlive) {
    incidents.push({
      type: 'worker_offline',
      severity: 'high',
      message: 'Worker đang offline/mất heartbeat dù vẫn còn phiếu đang chờ hoặc đang chạy.',
    });
  }

  if (incidents.length === 0) {
    return {
      status: 'ok',
      shouldInvokeLlm: false,
      incidents: [],
      summary: 'Hệ thống vận hành bình thường, không phát hiện sự cố (0 token LLM).',
    };
  }

  // Invoke LLM only when there is at least one high-severity or actionable anomaly beyond pure expected waits
  const shouldInvokeLlm = incidents.some((i) => i.severity === 'high' || i.type === 'overdue');
  return {
    status: 'incident',
    shouldInvokeLlm,
    incidents,
    summary: `Phát hiện ${incidents.length} sự cố: ${incidents.map((i) => i.message).join(' | ')}`,
  };
}
