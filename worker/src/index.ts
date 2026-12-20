import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { workerApi, type AiConnectionsPayload, type DependencyOutput, type WorkerSettings } from './api.js';
import { generateOpenAiImage, runGeminiDirect, runOpenAiDirect } from './apiRunner.js';
import { exportMarkdownToPdf, makePdfSlug, shouldAutoExportPdf, wantsLandscape16x9 } from './pdfExporter.js';
import {
  cliLimitedUntil,
  detectInstalledTools,
  installCodexAuthFromEnv,
  killAllActiveCliProcesses,
  runCli,
  type CliName,
  type CliRunResult,
  type DetectedTool,
} from './cliRunner.js';
import { workerConfig } from './config.js';
import { generateGeminiImage, generateGeminiText, generateGeminiVideo } from './geminiClient.js';
import {
  buildCeoBatchReviewPrompt,
  buildCeoMonitorPrompt,
  buildCeoPlanPrompt,
  buildReviewPrompt,
  buildTaskExecutionPrompt,
  extractJson,
} from './prompts.js';

function log(msg: string, meta?: Record<string, unknown>) {
  const ts = new Date().toISOString();
  const extra = meta ? ` ${JSON.stringify(meta)}` : '';
  console.log(`[${ts}] [WORKER] ${msg}${extra}`);
}

let workerId = '';
let detectedTools: DetectedTool[] = [];
let lastToolsDetectAt = 0;
let currentSettings: WorkerSettings = {
  worker_enabled: true,
  auto_ceo: true,
  max_rework: 2,
  max_concurrency: 3,
};

// Map of currently running tasks: taskId -> taskCode
const activeTasks = new Map<string, string>();
// Số việc đang chạy đồng thời theo từng AI (để giới hạn từng AI & tự chuyển AI dự phòng khi quá tải)
const activeByAi = new Map<string, number>();
// Bước A — Circuit Breaker (cầu dao 10 phút khi AI dính 429 hoặc lỗi 3 lần liên tiếp)
const aiConsecutiveFailures = new Map<string, number>();
const aiCircuitOpenUntil = new Map<string, number>();
let directApiRrCursor = 0;

function isAiCircuitOpen(ai: string): boolean {
  const until = aiCircuitOpenUntil.get(ai) || 0;
  if (until <= Date.now()) {
    if (until > 0) aiCircuitOpenUntil.delete(ai);
    return false;
  }
  return true;
}

function recordAiSuccess(ai: string): void {
  aiConsecutiveFailures.set(ai, 0);
  aiCircuitOpenUntil.delete(ai);
}

function recordAiFailure(ai: string, rateLimited = false): void {
  const prev = aiConsecutiveFailures.get(ai) || 0;
  const next = rateLimited ? 3 : prev + 1;
  aiConsecutiveFailures.set(ai, next);
  if (next >= 3) {
    // Gemini giới hạn theo phút (RPM) chỉ cần nghỉ 35s; các AI khác nghỉ 10 phút
    const cooldownMs = ai === 'gemini' && rateLimited ? 35_000 : 10 * 60_000;
    aiCircuitOpenUntil.set(ai, Date.now() + cooldownMs);
    log(
      `Circuit Breaker: tạm ngắt AI "${ai}" trong ${ai === 'gemini' && rateLimited ? '35 giây' : '10 phút'} (${rateLimited ? 'chạm hạn mức 429' : 'lỗi 3 lần liên tiếp'})`
    );
  }
}
// Chống nhận trùng phiếu ngay sau khi vừa hoàn tất/nhả phiếu (cooldown 15 giây)
const recentlyHandledTasks = new Map<string, number>();
const consecutiveErrorsByTask = new Map<string, number>();
let ceoBusy = false;
/** Tin nhắn Giám đốc mà Auto-CEO đang xử lý (trả lại hàng chờ nếu Worker bị dừng giữa chừng, vd lúc deploy) */
let currentCeoMessageId: string | null = null;
/** Đã báo Giám đốc "AI hết hạn mức" tới thời điểm này (tránh báo lặp) */
let limitNoticeUntil = 0;
let ceoReviewBusy = false;
let monitorBusy = false;
let pollInProgress = false;
let shuttingDown = false;

type ClaimedTaskPayload = NonNullable<Awaited<ReturnType<typeof workerApi.claimTask>>['data']>;

function refreshToolsIfStale(force = false) {
  const now = Date.now();
  if (force || detectedTools.length === 0 || now - lastToolsDetectAt > 60_000) {
    detectedTools = detectInstalledTools();
    lastToolsDetectAt = now;
  }
}

function isAntigravityRole(): boolean {
  return workerConfig.role === 'antigravity';
}

function aiConcurrencyLimit(ai: string): number {
  const key = ai.toLowerCase() === 'chatgpt' ? 'codex' : ai.toLowerCase();
  if (key === 'antigravity' || key === 'flow') return 1;
  const fromSettings = Number(currentSettings.ai_concurrency_limits?.[key]);
  if (Number.isFinite(fromSettings) && fromSettings >= 1) return Math.min(8, Math.floor(fromSettings));
  return 4;
}

function effectiveMaxConcurrency(): number {
  if (isAntigravityRole()) return 1;
  const configured = Math.min(10, Math.max(1, Number(currentSettings.max_concurrency) || 4));
  const blocked = new Set((currentSettings.gateway_blocked || []).map((b) => String(b).toLowerCase()));
  const hasOpenAiDirect = Boolean(
    currentSettings.direct_apis?.openai?.api_key && !blocked.has('codex') && !isAiCircuitOpen('codex')
  );
  const hasGeminiDirect = Boolean(
    currentSettings.direct_apis?.gemini?.api_key && !blocked.has('gemini') && !isAiCircuitOpen('gemini')
  );
  const directSlots =
    (hasOpenAiDirect ? aiConcurrencyLimit('codex') : 0) + (hasGeminiDirect ? aiConcurrencyLimit('gemini') : 0);
  const ready = readyClis().filter((c) => c !== 'antigravity');
  const cliSlots = Math.min(6, ready.reduce((acc, c) => acc + aiConcurrencyLimit(c), 0));
  const totalCap = Math.min(10, Math.max(configured, directSlots + cliSlots));
  return Math.max(1, totalCap);
}

function hasAnyDirectApiReady(): boolean {
  const blocked = new Set((currentSettings.gateway_blocked || []).map((b) => String(b).toLowerCase()));
  const hasGemini = Boolean(
    currentSettings.direct_apis?.gemini?.api_key && !blocked.has('gemini') && !isAiCircuitOpen('gemini')
  );
  const hasOpenAi = Boolean(
    currentSettings.direct_apis?.openai?.api_key && !blocked.has('codex') && !isAiCircuitOpen('codex')
  );
  return hasGemini || hasOpenAi;
}

function hasAnyTextAiAvailableNow(): boolean {
  const claudeReady =
    readyClis().includes('claude') && !cliLimitedUntil('claude') && !isAiCircuitOpen('claude');
  return claudeReady || hasAnyDirectApiReady();
}

/** Bước A: Thử chạy trực tiếp qua HTTP API (OpenAI / Gemini) xoay vòng Round-Robin cho việc text không đụng repo. */
async function tryRunDirectApi(
  prompt: string,
  quickTask: boolean
): Promise<{
  provider: 'codex' | 'gemini';
  label: string;
  stdout: string;
} | null> {
  const blocked = new Set((currentSettings.gateway_blocked || []).map((b) => String(b).toLowerCase()));
  const candidates: Array<'codex' | 'gemini'> = [];

  // Thứ tự ưu tiên theo yêu cầu Giám đốc: Claude -> ChatGPT (OpenAI) -> Gemini
  if (
    currentSettings.direct_apis?.openai?.api_key &&
    !blocked.has('codex') &&
    !isAiCircuitOpen('codex') &&
    (activeByAi.get('codex') || 0) < aiConcurrencyLimit('codex')
  ) {
    candidates.push('codex');
  }
  if (
    currentSettings.direct_apis?.gemini?.api_key &&
    !blocked.has('gemini') &&
    !isAiCircuitOpen('gemini') &&
    (activeByAi.get('gemini') || 0) < Math.min(aiConcurrencyLimit('gemini'), 3)
  ) {
    candidates.push('gemini');
  }
  if (candidates.length === 0) return null;

  const ordered = candidates;
  const timeoutMs = quickTask ? 55_000 : 120_000;

  for (const prov of ordered) {
    activeByAi.set(prov, (activeByAi.get(prov) || 0) + 1);
    try {
      const res =
        prov === 'gemini'
          ? await runGeminiDirect(prompt, {
              api_key: currentSettings.direct_apis!.gemini!.api_key,
              model: currentSettings.direct_apis!.gemini!.model,
              timeoutMs,
              fast: quickTask,
            })
          : await runOpenAiDirect(prompt, {
              api_key: currentSettings.direct_apis!.openai!.api_key,
              model: currentSettings.direct_apis!.openai!.model,
              base_url: currentSettings.direct_apis!.openai!.base_url,
              timeoutMs,
              fast: quickTask,
            });

      if (res.ok && res.stdout) {
        recordAiSuccess(prov);
        return {
          provider: prov,
          label: `${prov} (${res.modelUsed} direct-api)`,
          stdout: res.stdout,
        };
      }
      recordAiFailure(prov, res.rateLimited);
      log(`Direct API "${prov}" thất bại -> thử AI dự phòng`, { err: res.stderr.slice(0, 120) });
    } finally {
      activeByAi.set(prov, Math.max(0, (activeByAi.get(prov) || 1) - 1));
    }
  }
  return null;
}

/** Phân loại việc nhỏ/đơn giản để dùng model nhanh & rẻ (haiku), việc khó dùng model mạnh (sonnet). */
function isSmallQuickTask(task: { title?: string; goal?: string; task_category?: string | null; department?: { code?: string } | null }): boolean {
  const text = `${task.title || ''} ${task.goal || ''}`.toLowerCase();
  if (text.includes('[loadtest')) return true;
  if (task.task_category === 'code' || task.task_category === 'video' || task.task_category === 'image') return false;
  if (/(sửa code|fix bug|triển khai|migration|kiến trúc|phân tích sâu|chiến lược tổng thể)/i.test(text)) {
    return false;
  }
  const shortLen = (task.goal || '').trim().length <= 360;
  const quickHint = /(caption|mẫu câu|trả lời ngắn|kịch bản gọi|checklist|liệt kê|ý tưởng|tóm tắt|bài đăng ngắn|mô tả ngắn|dry_run)/i.test(text);
  return shortLen && quickHint;
}

/** Tự động dọn thư mục tạm của các phiếu cũ hơn `retentionDays` ngày (giữ nguyên _repo và phiếu đang chạy). */
function cleanupOldWorkspaceDirs(retentionDays = 7): void {
  try {
    if (!fs.existsSync(workerConfig.workspaceDir)) return;
    const cutoffMs = Date.now() - retentionDays * 24 * 3600_000;
    const activeCodes = new Set(Array.from(activeTasks.values()).map((c) => c.toLowerCase()));
    let removed = 0;

    for (const entry of fs.readdirSync(workerConfig.workspaceDir)) {
      if (entry.startsWith('_') || entry.startsWith('.')) continue;
      if (activeCodes.has(entry.toLowerCase())) continue;
      const full = path.join(workerConfig.workspaceDir, entry);
      try {
        const st = fs.statSync(full);
        if (st.mtimeMs < cutoffMs) {
          fs.rmSync(full, { recursive: true, force: true });
          removed++;
        }
      } catch {
        // bỏ qua nếu đang bận
      }
    }
    if (removed > 0) {
      log(`Đã tự động dọn ${removed} thư mục tạm Worker cũ hơn ${retentionDays} ngày`);
    }
  } catch (err) {
    log('Lỗi dọn thư mục tạm Worker', { error: err instanceof Error ? err.message : String(err) });
  }
}

function authedClis(): CliName[] {
  return detectedTools.filter((t) => t.installed && t.authenticated).map((t) => t.name);
}

// CLI đã đăng nhập và KHÔNG đang tạm nghỉ vì hết hạn mức gói
function readyClis(): CliName[] {
  return authedClis().filter((c) => c === 'antigravity' || !cliLimitedUntil(c));
}

/** Mọi AI chạy trên Worker này (trừ Antigravity) đều đang hết hạn mức -> giờ sớm nhất có lại, ngược lại null */
function allAiLimitedUntil(): number | null {
  const ais = authedClis().filter((c) => c !== 'antigravity');
  if (ais.length === 0) return null;
  const untils = ais.map((c) => cliLimitedUntil(c));
  if (untils.some((u) => u === null)) return null;
  return Math.min(...(untils as number[]));
}

function fmtVnTime(ms: number): string {
  return new Date(ms).toLocaleTimeString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', hour: '2-digit', minute: '2-digit' });
}

function installedToolLabels(): string[] {
  return detectedTools
    .filter((t) => t.installed)
    .map((t) => `${t.name}${t.authenticated ? '' : ' (chưa đăng nhập)'}`);
}

function normalizeVi(input: string): string {
  return input
    .toLocaleLowerCase('vi')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/^\[[^\]]+\]\s*/g, '')
    .trim();
}

const ZALO_OUTBOUND_RE = /\b(chien dich|gui tin|nhan tin|ket ban|gui loi moi|gui hang loat|gui tin nhan)\b/i;
const ZALO_DRAFTING_PREFIXES = [
  'viet ',
  'soan ',
  'chot noi dung',
  'chot danh sach',
  'lap danh sach',
  'len danh sach',
  'chuan bi ',
  'thiet ke ',
  'lap kich ban',
  'xay dung kich ban',
  'tao mau ',
  'mau tra loi',
  'brief',
  'tong hop',
  'kiem thu',
  'dung form',
  'phan tich',
  'de xuat',
];

function isZaloCampaignTask(task: {
  executor?: string | null;
  task_category?: string | null;
  title: string;
  goal: string;
}): boolean {
  const exec = (task.executor || '').toLowerCase().trim();
  const cat = (task.task_category || '').toLowerCase().trim();
  if (exec === 'zalo' || cat === 'zalo') return true;
  const titleNorm = normalizeVi(task.title || '');
  const fullNorm = normalizeVi(`${task.title || ''} ${task.goal || ''}`);
  if (ZALO_DRAFTING_PREFIXES.some((p) => titleNorm.startsWith(p))) return false;
  return titleNorm.includes('zalo') && (ZALO_OUTBOUND_RE.test(titleNorm) || ZALO_OUTBOUND_RE.test(fullNorm));
}

const EMAIL_ADDR_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const EMAIL_SEND_RE = /\b(gui|phat|ban|chay chien dich|chien dich)\b.{0,30}\b(e-?mail|gmail|thu dien tu)\b|\bemail marketing\b/;

/** Phiếu gửi email thật → chạy bằng Kênh Email tích hợp (SMTP), không chặn chờ trình duyệt. */
function isEmailSendTask(task: { executor?: string | null; task_category?: string | null; title: string; goal: string }): boolean {
  const exec = (task.executor || '').toLowerCase().trim();
  const cat = (task.task_category || '').toLowerCase().trim();
  if (exec === 'email' || cat === 'email') return true;
  const titleNorm = normalizeVi(task.title || '');
  if (ZALO_DRAFTING_PREFIXES.some((p) => titleNorm.startsWith(p))) return false;
  if (titleNorm.includes('zalo') || titleNorm.includes('facebook')) return false;
  return EMAIL_SEND_RE.test(titleNorm);
}

/**
 * Classifies tasks that Worker MUST NOT execute via CLI:
 * - 'browser': requires Facebook or external browser without API integration (tìm nhóm Facebook, đăng bài, gọi điện, executor='browser')
 *              -> BLOCKED with reason 'Giao AI CEO làm bằng trình duyệt'
 * - 'manual':  other red external actions (chi tiền, chạy quảng cáo, deploy)
 *              -> BLOCKED with reason 'Cần thực hiện thủ công (AI CEO cùng Giám đốc)'
 * - null:      safe to execute via CLI or integrated engines (including drafting/writing, code, QA, Zalo Campaign Engine)
 */
function isFacebookPagePostTask(task: {
  executor?: string | null;
  task_category?: string | null;
  title: string;
  goal: string;
}): boolean {
  const exec = (task.executor || '').toLowerCase().trim();
  const cat = (task.task_category || '').toLowerCase().trim();
  if (exec === 'facebook' || cat === 'facebook') return true;
  const titleNorm = normalizeVi(task.title || '');
  const fullNorm = normalizeVi(`${task.title || ''} ${task.goal || ''}`);
  if (/^(soan|viet|thiet ke|tao banner|tao anh|ve |dung video|lam video)/i.test(titleNorm)) {
    return false;
  }
  if (fullNorm.includes('nhom facebook') || fullNorm.includes('group facebook') || fullNorm.includes('tim nhom')) {
    return false;
  }
  return /(dang bai|len lich|xuat ban|post bai|tu dong dang)/i.test(fullNorm) &&
    /(fanpage|facebook|page socgo|page chinh thuc)/i.test(fullNorm);
}

/**
 * Extract scheduled time in Asia/Ho_Chi_Minh (+07:00) from task text, e.g. "lúc 12h30", "19:00", "20h".
 */
function parseScheduledTimeVn(text: string): string | null {
  const m = /\b(?:luc|vao|gio|hen|dang luc)?\s*(\d{1,2})\s*(?:h|:)\s*(\d{2})?\b/i.exec(text || '');
  if (!m) return null;
  const hh = Number(m[1]);
  const mm = m[2] ? Number(m[2]) : 0;
  if (!Number.isFinite(hh) || hh < 0 || hh > 23 || !Number.isFinite(mm) || mm < 0 || mm > 59) {
    return null;
  }
  const nowVn = new Date(Date.now() + 7 * 3600_000);
  const yyyy = nowVn.getUTCFullYear();
  const mo = String(nowVn.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(nowVn.getUTCDate()).padStart(2, '0');
  const isoVn = `${yyyy}-${mo}-${dd}T${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:00+07:00`;
  const targetMs = new Date(isoVn).getTime();
  return Number.isFinite(targetMs) ? new Date(targetMs).toISOString() : null;
}

function classifyNonWorkerTask(task: {
  executor?: string | null;
  task_category?: string | null;
  autonomy: string;
  title: string;
  goal: string;
}): 'browser' | 'manual' | null {
  if (isZaloCampaignTask(task)) return null;
  if (isEmailSendTask(task)) return null;
  if (isFacebookPagePostTask(task)) return null;
  // Phiếu lập trình (code) đã có cổng duyệt ở bước claim (nếu red) -> tuyệt đối không bị manual-guard chặn oan sau khi đã duyệt
  if (task.task_category === 'code') return null;

  const exec = (task.executor || '').toLowerCase().trim();
  if (exec === 'browser') return 'browser';

  const titleNorm = normalizeVi(task.title || '');
  const fullNorm = normalizeVi(`${task.title || ''} ${task.goal || ''}`);

  // Pure drafting / writing / building / listing / prepping tasks should NOT be blocked even if topic mentions Facebook/Zalo
  const isDraftingTitle = ZALO_DRAFTING_PREFIXES.some((p) => titleNorm.startsWith(p));

  const browserKeywords = [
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

  // Check title first (strictest signal)
  if (!isDraftingTitle) {
    if (browserKeywords.some((kw) => titleNorm.includes(kw))) {
      return 'browser';
    }
    if (
      (titleNorm.includes('facebook') || titleNorm.includes('zalo')) &&
      (titleNorm.includes('nhom') ||
        titleNorm.includes('dang') ||
        titleNorm.includes('nhan') ||
        titleNorm.includes('tim') ||
        titleNorm.includes('gui') ||
        titleNorm.includes('tham gia') ||
        titleNorm.includes('comment') ||
        titleNorm.includes('binh luan'))
    ) {
      return 'browser';
    }
  }

  // Nguyên tắc Giám đốc (13/12/2026): KHÔNG chặn cứng 'manual' bất kỳ phiếu nào trừ khi có lệnh Dừng khẩn cấp!
  // Phiếu mức Đỏ chỉ đi qua cổng Phê duyệt (Popup / Trợ lý báo / Tự duyệt theo thời gian hẹn) ở bước claimTask,
  // sau khi đã duyệt thì Worker tự động thực thi ngay.
  if (task.autonomy === 'red') {
    if (
      browserKeywords.some((kw) => fullNorm.includes(kw)) ||
      fullNorm.includes('facebook') ||
      fullNorm.includes('zalo')
    ) {
      return 'browser';
    }
    return null;
  }

  return null;

  return null;
}

function pickExecutor(explicit: string | null | undefined, deptCode?: string): CliName | 'image' | null {
  // SG-019 AI Gateway: bỏ các AI đã hết hạn mức hôm nay (antigravity không bao giờ bị chặn)
  const blocked = new Set((currentSettings.gateway_blocked || []).map((b) => String(b).toLowerCase()));
  const ready = readyClis().filter((c) => c === 'antigravity' || !blocked.has(c));
  const hasSlot = (c: CliName) => (activeByAi.get(c) || 0) < aiConcurrencyLimit(c);
  if (blocked.size > 0) {
    const want = (explicit || '').toLowerCase() === 'chatgpt' ? 'codex' : (explicit || '').toLowerCase();
    if (blocked.has(want)) log(`AI Gateway: "${want}" đã hết hạn mức hôm nay -> chọn AI khác`);
  }
  let normalized = (explicit || '').toLowerCase().trim();
  if (normalized === 'image') return 'image';
  if (normalized === 'antigravity') return null;
  if (normalized === 'chatgpt') normalized = 'codex';
  if (normalized === 'claude' || normalized === 'codex' || normalized === 'gemini') {
    if (ready.includes(normalized) && hasSlot(normalized)) return normalized;
    if (ready.includes(normalized) && !hasSlot(normalized)) {
      // Quá tải slot song song -> tự chuyển sang AI dự phòng còn slot trống
      const alt = (['codex', 'gemini', 'claude'] as CliName[]).find(
        (c) => c !== normalized && ready.includes(c) && hasSlot(c)
      );
      if (alt) {
        log(`AI "${normalized}" đang đạt giới hạn song song -> tự chuyển sang AI dự phòng "${alt}"`);
        return alt;
      }
      return normalized;
    }
    if (normalized === 'codex' && ready.includes('gemini')) {
      log('CLI "codex" (ChatGPT) chưa sẵn sàng -> ưu tiên chuyển sang gemini');
      return 'gemini';
    }
    if (ready.includes('claude')) {
      log(`CLI "${normalized}" chưa đăng nhập -> tự động chuyển sang claude`);
      return 'claude';
    }
  }
  const preference: CliName[] =
    deptCode === 'tech' ? ['claude', 'gemini', 'codex'] : ['claude', 'gemini', 'codex'];
  for (const c of preference) {
    if (ready.includes(c) && hasSlot(c)) return c;
  }
  for (const c of preference) {
    if (ready.includes(c)) return c;
  }
  return null;
}

function pickReviewer(): CliName | null {
  const ready = readyClis();
  // Prefer claude with fast haiku model for quick JSON review
  if (ready.includes('claude')) return 'claude';
  return ready[0] || null;
}

function listWorkspaceFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const files: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isFile() && !entry.name.startsWith('.')) {
      files.push(path.join(dir, entry.name));
    }
  }
  return files;
}

function buildInputFilename(depCode: string, fileUrl: string, usedNames: Set<string>): string {
  const cleanUrl = (fileUrl || '').split('?')[0].replace(/\\/g, '/');
  const rawBase = path.basename(cleanUrl) || 'file';
  const withoutTs = rawBase.replace(/^\d{10,14}-/, '') || rawBase;
  const safeBase = withoutTs.replace(/[^a-zA-Z0-9._-]/g, '_') || 'file';
  const prefix = `${depCode.replace(/[^a-zA-Z0-9_-]/g, '_')}-`;
  const baseWithPrefix = safeBase.toLowerCase().startsWith(prefix.toLowerCase())
    ? safeBase
    : `${prefix}${safeBase}`;

  if (!usedNames.has(baseWithPrefix.toLowerCase())) {
    usedNames.add(baseWithPrefix.toLowerCase());
    return baseWithPrefix;
  }

  const ext = path.extname(baseWithPrefix);
  const stem = ext ? baseWithPrefix.slice(0, -ext.length) : baseWithPrefix;
  for (let i = 2; i < 100; i += 1) {
    const candidate = `${stem}-${i}${ext}`;
    if (!usedNames.has(candidate.toLowerCase())) {
      usedNames.add(candidate.toLowerCase());
      return candidate;
    }
  }
  const fallback = `${stem}-${Date.now()}${ext}`;
  usedNames.add(fallback.toLowerCase());
  return fallback;
}

async function downloadDependencyFiles(
  dependencyOutputs: DependencyOutput[],
  taskDir: string,
  execCwd: string,
  taskCode: string
): Promise<DependencyOutput[]> {
  if (!dependencyOutputs.length) return [];

  const inputsDir = path.join(taskDir, 'inputs');
  const usedNames = new Set<string>();
  const maxTotalFiles = 20;
  let totalDownloaded = 0;
  let inputsDirCreated = false;
  const sameCwd = path.resolve(execCwd) === path.resolve(taskDir);

  const enriched: DependencyOutput[] = [];
  for (const dep of dependencyOutputs) {
    const localFiles: string[] = [];
    const urls = Array.from(new Set((dep.output_files || []).filter(Boolean)));

    for (const fileUrl of urls) {
      if (totalDownloaded >= maxTotalFiles) break;
      try {
        const buf = await workerApi.downloadUploadFile(fileUrl);
        if (!inputsDirCreated) {
          fs.mkdirSync(inputsDir, { recursive: true });
          inputsDirCreated = true;
        }
        const localName = buildInputFilename(dep.code, fileUrl, usedNames);
        const destPath = path.join(inputsDir, localName);
        fs.writeFileSync(destPath, buf);
        localFiles.push(sameCwd ? `inputs/${localName}` : destPath);
        totalDownloaded += 1;
      } catch (err) {
        log(`Không tải được tệp phụ thuộc ${fileUrl} của phiếu ${dep.code}`, {
          task: taskCode,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    enriched.push({
      ...dep,
      ...(localFiles.length > 0 ? { local_files: localFiles } : {}),
    });
  }

  if (totalDownloaded > 0) {
    log(`Đã tải ${totalDownloaded} tệp kết quả phụ thuộc vào ${inputsDir}`, { task: taskCode });
  }
  return enriched;
}

async function sendHeartbeat(extraStatus?: string) {
  if (!workerId) return;
  const ids = Array.from(activeTasks.keys());
  const res = await workerApi.heartbeat(workerId, {
    tools: installedToolLabels(),
    currentTaskId: ids[0] || null,
    currentTaskIds: ids,
    ...(extraStatus ? { status: extraStatus } : {}),
  });
  currentSettings = {
    ...res.settings,
    max_concurrency: Math.min(10, Math.max(1, Number(res.settings.max_concurrency) || 3)),
  };
}

// Khi chưa có CLI AI nào đăng nhập, vẫn trả lời Giám đốc để không "im lặng" (mỗi tin nhắn báo 1 lần).
async function notifyCeoNoCli(): Promise<void> {
  ceoBusy = true;
  try {
    const claimed = await workerApi.claimCeoMessage();
    if (!claimed.data) return;
    log('Auto-CEO: chưa có CLI AI nào đăng nhập, báo lại Giám đốc', { messageId: claimed.data.message.id });
    await workerApi.replyCeo({
      text:
        `Em (AI CEO) đã nhận chỉ đạo nhưng Worker "${workerConfig.workerName}" chưa đăng nhập Claude Code nên chưa xử lý được. ` +
        'Anh cấu hình CLAUDE_CODE_OAUTH_TOKEN cho Worker rồi gửi lại yêu cầu giúp em nhé.',
      projectId: claimed.data.message.project_id,
      plan: null,
    });
  } catch (err) {
    log('Lỗi báo thiếu CLI cho Auto-CEO', { error: err instanceof Error ? err.message : String(err) });
  } finally {
    ceoBusy = false;
  }
}

async function handleAutoCeo(): Promise<void> {
  if (ceoBusy || shuttingDown || !currentSettings.worker_enabled || !currentSettings.auto_ceo) return;
  const rawCeoCli = pickExecutor('claude') || readyClis().filter((c) => c !== 'antigravity')[0] || null;
  const ceoCli = rawCeoCli && rawCeoCli !== 'image' ? rawCeoCli : null;
  const directReady = hasAnyDirectApiReady();
  if (!ceoCli && !directReady) {
    // Hết hạn mức và không có Direct API dự phòng: để tin nhắn nằm chờ
    if (allAiLimitedUntil()) return;
    await notifyCeoNoCli();
    return;
  }

  ceoBusy = true;
  try {
    const claimed = await workerApi.claimCeoMessage();
    if (!claimed.data) return;

    const { message, context } = claimed.data;
    currentCeoMessageId = message.id;
    log('Auto-CEO nhận tin nhắn mới từ Giám đốc', {
      messageId: message.id,
      cli: ceoCli || 'direct-api-fallback',
    });

    const ceoDir = path.join(workerConfig.workspaceDir, '_ceo');
    // SG-023: tải ảnh/tệp Giám đốc đính kèm để CEO xem được nội dung thật.
    const localAttachments: string[] = [];
    if (message.attachment_files && message.attachment_files.length > 0) {
      const attDir = path.join(ceoDir, 'inputs', message.id.slice(0, 8));
      for (const f of message.attachment_files.slice(0, 10)) {
        try {
          const buf = await workerApi.downloadUploadFile(f.url);
          fs.mkdirSync(attDir, { recursive: true });
          const dest = path.join(attDir, path.basename(f.url).replace(/^\d{10,14}-/, ''));
          fs.writeFileSync(dest, buf);
          localAttachments.push(dest);
        } catch (err) {
          log('Không tải được tệp đính kèm của Giám đốc', {
            file: f.name,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }
    }
    let prompt = buildCeoPlanPrompt(message, context);
    if (localAttachments.length > 0) {
      prompt +=
        `\n\n## Ảnh/tệp Giám đốc đính kèm (đã tải về máy)\n${localAttachments.map((p) => `- ${p}`).join('\n')}\n` +
        'BẮT BUỘC mở và đọc từng tệp (ảnh: dùng công cụ Read để xem) trước khi lập kế hoạch; ghi rõ yêu cầu rút ra từ ảnh vào mục tiêu/đầu vào của từng phiếu.';
    }

    // Phát hiện lượt Giám đốc chốt xác nhận ("oke", "ok", "đồng ý", "làm đi"...) sau câu hỏi xác nhận của CEO
    const normDirectorMsg = (message.content || '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/đ/g, 'd')
      .trim();
    const lastPrevMsg =
      Array.isArray(context.recentMessages) && context.recentMessages.length > 0
        ? context.recentMessages[context.recentMessages.length - 1]
        : null;
    const isShortConfirmText =
      /^(ok|oke|okay|uk|uh|dong y|duyet|chot|lam di|chay di|trien khai|gui di|giao di|trien khai di|chay luon|lam luon|yes|chuan|duoc|lam ngay|chay ngay|trien khai ngay)[!.\s]*$/i.test(
        normDirectorMsg
      );
    const lastPrevAgeMs =
      lastPrevMsg?.created_at ? Math.abs(Date.now() - new Date(lastPrevMsg.created_at).getTime()) : Number.POSITIVE_INFINITY;
    // Chỉ coi là chốt đề xuất của CEO khi tin liền trước thực sự là của CEO và mới trong vòng 15 phút (cấm bốc nhầm đề xuất cũ cả tiếng trước!)
    const isConfirmingRecentDirector =
      isShortConfirmText && Boolean(lastPrevMsg && lastPrevMsg.sender === 'director' && lastPrevAgeMs <= 5 * 60_000);
    const isConfirmationTurn =
      (isShortConfirmText && Boolean(lastPrevMsg && lastPrevMsg.sender === 'ceo' && lastPrevAgeMs <= 15 * 60_000)) ||
      isConfirmingRecentDirector;

    // Phát hiện lệnh yêu cầu thực thi NGAY trong chính câu giao việc ("triển khai ngay", "làm ngay", "chạy ngay", "gấp", "làm luôn"...)
    const isImmediateExecuteTurn =
      !isConfirmationTurn &&
      /\b(trien khai ngay|lam ngay|chay ngay|gui ngay|thuc hien ngay|bat dau ngay|trien khai luon|lam luon|chay luon|gui luon|ngay lap tuc|khan cap)\b/i.test(
        normDirectorMsg
      );

    const vnTodayDate = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);

    if (isConfirmationTurn && lastPrevMsg) {
      prompt +=
        `\n\n## [LỆNH CHỐT BẮT BUỘC — GIÁM ĐỐC ĐÃ ĐỒNG Ý]\n` +
        (isConfirmingRecentDirector
          ? `Giám đốc vừa thúc giục "${message.content}" cho CHÍNH YÊU CẦU MỚI NHẤT Giám đốc vừa gửi ngay trước đó:\n`
          : `Giám đốc vừa trả lời "${message.content}" để CHỐT ĐỒNG Ý với đề xuất ngay trước đó của bạn:\n`) +
        `"${lastPrevMsg.content.slice(0, 600)}"\n` +
        `BẮT BUỘC: Chỉ thực thi ĐÚNG yêu cầu trên (TUYỆT ĐỐI KHÔNG lấy nhầm dự án/chiến dịch cũ từ các lượt trước đó!). Trả về JSON có ĐẦY ĐỦ object "plan" (gồm title, goal, due_date="${vnTodayDate}", allocations, tasks cụ thể) HOẶC "template_action" / "recurring_action" để hệ thống TẠO DỰ ÁN & CHẠY NGAY. TUYỆT ĐỐI CẤM trả "plan": null và CẤM hỏi lại "Anh có đồng ý không?" hay hỏi lại deadline!`;
    } else if (isImmediateExecuteTurn) {
      prompt +=
        `\n\n## [LỆNH TRIỂN KHAI NGAY — CẤM HỎI LẠI DEADLINE]\n` +
        `Giám đốc đã ghi rõ lệnh TRIỂN KHAI NGAY ("${message.content.slice(0, 260)}").\n` +
        `BẮT BUỘC: Tự động lấy due_date mặc định là "${vnTodayDate}" (hôm nay theo giờ VN) và trả về JSON có ĐẦY ĐỦ "plan" (với tasks cụ thể) HOẶC "template_action" để hệ thống tạo dự án & chạy NGAY LẬP TỨC. TUYỆT ĐỐI CẤM trả "plan": null, CẤM hỏi "Anh có thể cho em biết deadline cụ thể không?" hay hỏi xác nhận lại!`;
    }

    let usedCli: string = ceoCli || 'direct-api';
    let res: CliRunResult = { ok: false, stdout: '', stderr: 'No CLI available', exitCode: 1, timedOut: false, limited: Boolean(!ceoCli) };
    if (ceoCli) {
      let currentCli: CliName = ceoCli;
      usedCli = currentCli;
      res = await runCli(currentCli, prompt, ceoDir, workerConfig.execTimeoutMs, {
        model: workerConfig.execModel,
        maxTurns: 4,
      });
      // Claude hết hạn mức -> thử ngay CLI khác còn hạn mức (vd Codex/ChatGPT)
      while (!res.ok && res.limited && !shuttingDown) {
        const next = pickExecutor('claude');
        if (!next || next === 'image' || next === currentCli) break;
        log(`Auto-CEO: ${currentCli} hết hạn mức -> chuyển sang ${next}`);
        currentCli = next;
        usedCli = currentCli;
        res = await runCli(currentCli, prompt, ceoDir, workerConfig.execTimeoutMs, {
          model: currentCli === 'claude' ? workerConfig.execModel : undefined,
          maxTurns: 4,
        });
      }
    }

    // Dự phòng Direct HTTP API (OpenAI / Gemini) khi Claude CLI hết token hoặc lỗi
    if (!res.ok && !shuttingDown && hasAnyDirectApiReady()) {
      log(`Auto-CEO: ${usedCli} không khả dụng/hết token -> tự động chuyển sang Direct API (OpenAI/Gemini)`);
      const direct = await tryRunDirectApi(prompt, false);
      if (direct) {
        usedCli = direct.label;
        res = { ok: true, stdout: direct.stdout, stderr: '', exitCode: 0, timedOut: false };
      }
    }

    if (shuttingDown) return; // tin nhắn được trả lại hàng chờ trong gracefulShutdown

    if (!res.ok && res.limited) {
      // Mọi AI đều hết hạn mức: trả tin nhắn về hàng chờ, có hạn mức lại sẽ tự trả lời
      await workerApi.releaseCeoMessage(message.id).catch(() => {});
      currentCeoMessageId = null;
      const until = allAiLimitedUntil();
      log('Auto-CEO: mọi AI đều hết hạn mức, trả tin nhắn về hàng chờ', { until: until ? new Date(until).toISOString() : null });
      if (Date.now() > limitNoticeUntil) {
        limitNoticeUntil = until || Date.now() + 30 * 60_000;
        await workerApi.replyCeo({
          text:
            `Em đã nhận tin nhắn của anh. Tài khoản Claude trên máy chủ đang báo hết hạn mức` +
            (until ? `, dự kiến có lại lúc khoảng ${fmtVnTime(until)} (giờ VN)` : '') +
            '. Em giữ tin nhắn trong hàng chờ và sẽ tự trả lời ngay khi có hạn mức lại, anh không cần gửi lại.',
          projectId: message.project_id,
          plan: null,
        });
      }
      return;
    }

    if (!res.ok) {
      const detail = (res.stderr || res.stdout).slice(0, 200);
      log('Auto-CEO CLI lỗi', { cli: usedCli, exitCode: res.exitCode, timedOut: res.timedOut, err: detail });
      await workerApi.replyCeo({
        text: res.timedOut
          ? `Em đã nhận yêu cầu nhưng lập kế hoạch quá lâu (quá ${Math.round(workerConfig.execTimeoutMs / 60000)} phút). Anh gửi lại hoặc chia nhỏ yêu cầu giúp em nhé.`
          : `Em đã nhận yêu cầu nhưng AI ${usedCli} gặp lỗi khi lập kế hoạch: ${detail || 'Không rõ lỗi'}.`,
        projectId: message.project_id,
        plan: null,
        messageId: message.id,
      });
      currentCeoMessageId = null;
      return;
    }

    let parsed = extractJson<{
      reply_text?: string;
      plan?: Record<string, unknown>;
      recurring_action?: Record<string, unknown> | null;
      template_action?: Record<string, unknown> | null;
      emergency_action?: { action: 'stop' | 'resume'; reason?: string; resume_all?: boolean } | null;
      improvement_lesson?: { agent_name: string; title: string; content: string } | null;
    }>(res.stdout);

    // Lưới an toàn: nếu Giám đốc đã chốt ("oke"/"đồng ý") HOẶC ra lệnh "triển khai ngay / làm ngay" mà AI vẫn trả plan: null → ép tạo plan ngay 1 lần nữa
    if (
      (isConfirmationTurn || isImmediateExecuteTurn) &&
      !parsed?.plan &&
      !parsed?.template_action &&
      !parsed?.recurring_action &&
      !parsed?.emergency_action &&
      !shuttingDown
    ) {
      log(
        isImmediateExecuteTurn
          ? 'Auto-CEO: phát hiện hỏi lại deadline dù Giám đốc đã ghi "triển khai ngay" → tự động ép lập kế hoạch ngay'
          : 'Auto-CEO: phát hiện lặp câu hỏi khi Giám đốc đã chốt "oke" → tự động ép lập kế hoạch ngay'
      );
      const retryPrompt =
        prompt +
        `\n\n[CẢNH BÁO HỆ THỐNG]: Phản hồi trước của bạn bị TỪ CHỐI vì trả "plan": null dù Giám đốc đã ra lệnh thực thi ngay! Hãy dùng due_date="${vnTodayDate}" và trả về JSON hợp lệ có đầy đủ object "plan" (hoặc "template_action") với danh sách tasks cụ thể để thực thi ngay. TUYỆT ĐỐI KHÔNG hỏi lại deadline hay xác nhận!`;
      const retryDirect = hasAnyDirectApiReady() ? await tryRunDirectApi(retryPrompt, false) : null;
      if (retryDirect) {
        const retryParsed = extractJson<NonNullable<typeof parsed>>(retryDirect.stdout);
        if (retryParsed?.plan || retryParsed?.template_action || retryParsed?.recurring_action) {
          parsed = retryParsed;
        }
      } else if (ceoCli) {
        const retryCli = await runCli(ceoCli, retryPrompt, ceoDir, workerConfig.execTimeoutMs, {
          model: workerConfig.execModel,
          maxTurns: 3,
        });
        if (retryCli.ok) {
          const retryParsed = extractJson<NonNullable<typeof parsed>>(retryCli.stdout);
          if (retryParsed?.plan || retryParsed?.template_action || retryParsed?.recurring_action) {
            parsed = retryParsed;
          }
        }
      }
    }

    if (parsed?.plan) {
      await workerApi.replyCeo({
        text:
          parsed.reply_text ||
          'Em đã lập xong kế hoạch triển khai chi tiết. Mời anh duyệt để đội ngũ AI tự động thực thi.',
        projectId: message.project_id,
        plan: parsed.plan,
        recurring_action: parsed.recurring_action ?? null,
        template_action: parsed.template_action ?? null,
        emergency_action: parsed.emergency_action ?? null,
        improvement_lesson: parsed.improvement_lesson ?? null,
        messageId: message.id,
      });
      log('Auto-CEO đã gửi thẻ kế hoạch & tạo phê duyệt mức đỏ thành công');
    } else if (parsed?.reply_text?.trim() || parsed?.recurring_action || parsed?.template_action || parsed?.emergency_action) {
      // Trò chuyện / trao đổi thông tin / hành động việc định kỳ / chạy mẫu việc / chế độ khẩn cấp
      await workerApi.replyCeo({
        text: (
          parsed?.reply_text ||
          (parsed?.emergency_action
            ? 'Em đã thực thi lệnh chế độ khẩn cấp theo yêu cầu của anh.'
            : parsed?.template_action
              ? 'Em đang chạy mẫu việc theo yêu cầu của anh.'
              : 'Em đã cập nhật lịch việc định kỳ theo yêu cầu của anh.')
        )
          .trim()
          .slice(0, 4000),
        projectId: message.project_id,
        plan: null,
        recurring_action: parsed?.recurring_action ?? null,
        template_action: parsed?.template_action ?? null,
        emergency_action: parsed?.emergency_action ?? null,
        improvement_lesson: parsed?.improvement_lesson ?? null,
        messageId: message.id,
      });
      log(parsed?.emergency_action ? 'Auto-CEO thực thi chế độ khẩn cấp' : parsed?.template_action ? 'Auto-CEO chạy/lưu mẫu việc thành công' : 'Auto-CEO trò chuyện (không lập kế hoạch)');
    } else {
      await workerApi.replyCeo({
        text: res.stdout.slice(0, 4000) || 'Em đã tiếp nhận yêu cầu của anh.',
        projectId: message.project_id,
        plan: null,
        messageId: message.id,
      });
      log('Auto-CEO trả lời dạng văn bản (không có JSON plan)');
    }
    currentCeoMessageId = null;
  } catch (err) {
    log('Lỗi Auto-CEO', { error: err instanceof Error ? err.message : String(err) });
    // Lỗi giữa chừng (mất kết nối backend…): trả tin nhắn về hàng chờ để lần sau xử lý lại
    if (currentCeoMessageId && !shuttingDown) {
      await workerApi.releaseCeoMessage(currentCeoMessageId).catch(() => {});
      currentCeoMessageId = null;
    }
  } finally {
    if (!shuttingDown) ceoBusy = false;
  }
}

async function handleCeoBatchReview(): Promise<void> {
  if (ceoReviewBusy || shuttingDown || !currentSettings.worker_enabled) return;
  const rawCeoCli = pickExecutor('claude') || readyClis().filter((c) => c !== 'antigravity')[0] || null;
  const ceoCli = rawCeoCli && rawCeoCli !== 'image' ? rawCeoCli : null;
  if (!ceoCli && !hasAnyDirectApiReady()) return;

  ceoReviewBusy = true;
  try {
    const claimed = await workerApi.claimCeoBatchReview();
    if (!claimed.data) return;

    const batch = claimed.data;
    log(`AI CEO kiểm tra tổng thể đợt ${batch.planCode || batch.groupKey}`, {
      reviewTasks: batch.tasks.map((t) => t.code),
    });

    const ceoDir = path.join(workerConfig.workspaceDir, '_ceo_review');
    const prompt = buildCeoBatchReviewPrompt(batch);
    let res: CliRunResult = ceoCli
      ? await runCli(ceoCli, prompt, ceoDir, workerConfig.execTimeoutMs, {
          model: workerConfig.execModel,
          maxTurns: 2,
        })
      : { ok: false, stdout: '', stderr: 'No CLI available', exitCode: 1, timedOut: false };

    if (!res.ok && !shuttingDown && hasAnyDirectApiReady()) {
      log('CEO Batch Review: Claude không khả dụng -> tự chuyển sang Direct API (OpenAI/Gemini)');
      const direct = await tryRunDirectApi(prompt, false);
      if (direct) {
        res = { ok: true, stdout: direct.stdout, stderr: '', exitCode: 0, timedOut: false };
      }
    }

    const runSucceeded = Boolean(res.ok && !res.timedOut);
    const parsed = runSucceeded
      ? extractJson<{
          decisions?: { task_id: string; decision: 'approve' | 'rework'; reason?: string }[];
          director_report?: string;
          retrospective?: {
            title: string;
            summary: string;
            department_code?: string | null;
            tags?: string[];
            upgrades?: {
              title: string;
              category?: 'prompt' | 'criteria' | 'routing' | 'process' | 'executor';
              department_code?: string | null;
              current_behavior?: string;
              proposed_change: string;
              expected_impact?: string;
            }[];
          } | null;
        }>(res.stdout)
      : null;

    const decisionMap = new Map((parsed?.decisions || []).map((d) => [d.task_id, d]));
    // Step 07/48: NEVER default missing/malformed AI CEO verdict or exhausted rework to 'approve'!
    const normalizedDecisions = batch.tasks.map((t) => {
      const d = decisionMap.get(t.id);
      const validDecision = d?.decision === 'approve' || d?.decision === 'rework';
      if (!parsed || !validDecision) {
        return {
          task_id: t.id,
          decision: 'rework' as const,
          output_hash: t.output_hash,
          run_id: t.latest_run_id,
          attempt: t.latest_attempt,
          reason:
            d?.reason ||
            'AI CEO không trả về kết luận nghiệm thu hợp lệ (thiếu quyết định hoặc sai cấu trúc JSON) — giữ phiếu chưa đạt.',
        };
      }
      return {
        task_id: t.id,
        decision: d.decision,
        output_hash: t.output_hash,
        run_id: t.latest_run_id,
        attempt: t.latest_attempt,
        reason:
          d.reason ||
          (d.decision === 'approve'
            ? 'AI CEO đã kiểm tra và nghiệm thu đạt.'
            : 'AI CEO yêu cầu chỉnh sửa lại theo tiêu chí.'),
      };
    });

    const fallbackReport = [
      `📊 **Báo cáo hoàn thành ${batch.planCode ? `kế hoạch ${batch.planCode}` : 'đợt công việc'}**`,
      `• Tổng số phiếu AI đã kiểm tra: ${batch.tasks.length} phiếu (${batch.tasks.map((t) => t.code).join(', ')}).`,
      batch.siblingTasks.some((s) => s.status === 'WAITING_ANTIGRAVITY')
        ? `• Phiếu chờ Antigravity xử lý code: ${batch.siblingTasks
            .filter((s) => s.status === 'WAITING_ANTIGRAVITY')
            .map((s) => `${s.code} (${s.antigravity_doc_path || 'docs/tasks/' + s.code + '.md'})`)
            .join(', ')}.`
        : '',
      batch.siblingTasks.some((s) => s.status === 'BLOCKED')
        ? `• Phiếu cần thao tác trình duyệt / duyệt thủ công: ${batch.siblingTasks
            .filter((s) => s.status === 'BLOCKED')
            .map((s) => s.code)
            .join(', ')}.`
        : '',
    ]
      .filter(Boolean)
      .join('\n');

    await workerApi.submitCeoBatchReview({
      groupKey: batch.groupKey,
      planCode: batch.planCode,
      projectId: batch.project?.id || null,
      runOk: runSucceeded,
      timedOut: Boolean(res.timedOut),
      decisions: normalizedDecisions,
      director_report: parsed?.director_report || fallbackReport,
      retrospective: parsed?.retrospective || null,
    });
    log(`AI CEO hoàn tất kiểm tra & báo cáo Giám đốc cho ${batch.groupKey}`);
  } catch (err) {
    log('Lỗi AI CEO Batch Review', { error: err instanceof Error ? err.message : String(err) });
  } finally {
    ceoReviewBusy = false;
  }
}

async function handlePeriodicMonitor(): Promise<void> {
  if (isAntigravityRole()) return;
  if (monitorBusy || shuttingDown) return;
  monitorBusy = true;
  try {
    const res = await workerApi.checkMonitor(false);
    const { due, check } = res.data;
    if (!due || !check) return;

    if (!check.shouldInvokeLlm) {
      await workerApi.submitMonitorLog({
        status: check.status,
        incidents_count: check.incidents.length,
        used_llm: false,
        summary: check.summary,
        action_taken: 'Kiểm tra định kỳ bằng mã nguồn (0 token LLM) — không phát hiện sự cố cần can thiệp.',
        raw_findings: check.incidents,
      });
      return;
    }

    const ceoCli = pickExecutor('claude') || readyClis().filter((c) => c !== 'antigravity')[0] || null;
    if (!ceoCli || ceoCli === 'image') {
      await workerApi.submitMonitorLog({
        status: 'incident',
        incidents_count: check.incidents.length,
        used_llm: false,
        summary: check.summary,
        action_taken: 'Phát hiện sự cố nhưng chưa có CLI sẵn sàng để gọi CEO.',
        raw_findings: check.incidents,
      });
      return;
    }

    const monDir = path.join(workerConfig.workspaceDir, '_ceo_monitor');
    const prompt = buildCeoMonitorPrompt(check.incidents);
    const cliRes = await runCli(ceoCli, prompt, monDir, workerConfig.reviewTimeoutMs, {
      model: workerConfig.reviewModel,
      maxTurns: 1,
    });
    const parsed = cliRes.ok
      ? extractJson<{
          summary?: string;
          action_taken?: string;
          actions?: {
            type: 'requeue_task' | 'switch_executor' | 'escalate_director';
            task_id?: string;
            executor?: string;
            note?: string;
          }[];
        }>(cliRes.stdout)
      : null;

    const actions = parsed?.actions || [];
    const hasEscalation = actions.some((a) => a.type === 'escalate_director');
    await workerApi.submitMonitorLog({
      status: hasEscalation ? 'escalated' : 'resolved',
      incidents_count: check.incidents.length,
      used_llm: true,
      summary: parsed?.summary || check.summary,
      action_taken: parsed?.action_taken || 'AI CEO đã xem xét sự cố và ghi nhận hướng xử lý.',
      raw_findings: check.incidents,
      actions,
    });
    log('Hoàn tất vòng giám sát CEO có sự cố', { incidents: check.incidents.length, usedLlm: true });
  } catch (err) {
    log('Lỗi vòng giám sát định kỳ CEO', { error: err instanceof Error ? err.message : String(err) });
  } finally {
    monitorBusy = false;
  }
}

function git(args: string[], cwd: string): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 180_000,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  }).trim();
}

function repoBranch(code: string): string {
  return `ai/${code.toLowerCase().replace(/[^a-z0-9-]+/g, '-')}`;
}

/** Chuẩn bị mã nguồn cho phiếu code: clone/làm mới repo và chuyển sang nhánh ai/<mã phiếu>. */
function repoUrl(): string {
  return workerConfig.githubToken
    ? `https://x-access-token:${workerConfig.githubToken}@github.com/${workerConfig.gitRepo}.git`
    : `https://github.com/${workerConfig.gitRepo}.git`; // máy Giám đốc: dùng đăng nhập Git sẵn có của Windows
}

function prepareRepo(code: string, taskDir: string): string | null {
  if (!workerConfig.githubToken && !isAntigravityRole()) return null;
  // Máy Giám đốc: dùng chung 1 bản repo sạch, làm thẳng trên main
  const repoDir = isAntigravityRole() ? path.join(workerConfig.workspaceDir, '_repo') : path.join(taskDir, 'repo');
  const url = repoUrl();
  const branch = isAntigravityRole() ? workerConfig.gitBaseBranch : repoBranch(code);
  try {
    if (!fs.existsSync(path.join(repoDir, '.git'))) {
      fs.rmSync(repoDir, { recursive: true, force: true });
      git(['clone', '--depth', '50', '--branch', workerConfig.gitBaseBranch, url, repoDir], taskDir);
    } else {
      git(['remote', 'set-url', 'origin', url], repoDir);
    }
    git(['fetch', '--depth', '50', 'origin', workerConfig.gitBaseBranch], repoDir);
    let hasRemoteBranch = false;
    try {
      git(['fetch', '--depth', '50', 'origin', `${branch}:refs/remotes/origin/${branch}`], repoDir);
      hasRemoteBranch = true;
    } catch {
      // nhánh chưa tồn tại
    }
    git(['reset', '--hard'], repoDir);
    git(['clean', '-fd'], repoDir);
    git(['checkout', '-B', branch, hasRemoteBranch ? `origin/${branch}` : `origin/${workerConfig.gitBaseBranch}`], repoDir);
    try {
      const excludeFile = path.join(repoDir, '.git', 'info', 'exclude');
      const cur = fs.existsSync(excludeFile) ? fs.readFileSync(excludeFile, 'utf8') : '';
      if (!cur.includes('.socgo/')) fs.appendFileSync(excludeFile, '\n.socgo/\n');
    } catch {
      // bỏ qua
    }
    return repoDir;
  } catch (err) {
    log('Không chuẩn bị được repo cho phiếu code, chạy trong thư mục phiếu', {
      code,
      error: String(err).replace(workerConfig.githubToken, '***').slice(0, 300),
    });
    return null;
  }
}

function sh(cmd: string, args: string[], cwd: string, timeout = 900_000): { ok: boolean; out: string } {
  try {
    const out = execFileSync(cmd, args, { cwd, encoding: 'utf8', shell: true, timeout, stdio: ['ignore', 'pipe', 'pipe'] });
    return { ok: true, out };
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; message?: string };
    return { ok: false, out: `${e.stdout || ''}\n${e.stderr || e.message || ''}`.trim() };
  }
}

/** Build các phần có thay đổi (backend/frontend/worker); trả về lỗi đầu tiên nếu có. */
function verifyBuild(repoDir: string): { ok: boolean; note: string } {
  const changed = git(['diff', '--name-only', `origin/${workerConfig.gitBaseBranch}`, 'HEAD'], repoDir).split(/\r?\n/);
  const parts = ['backend', 'frontend', 'worker'].filter((p) => changed.some((f) => f.startsWith(`${p}/`)));
  const notes: string[] = [];
  for (const part of parts) {
    const dir = path.join(repoDir, part);
    // NODE_ENV=production trên VPS làm npm bỏ devDependencies (tsc, vite) -> luôn cài cả dev
    const install = sh('npm', ['ci', '--include=dev', '--no-audit', '--no-fund'], dir);
    if (!install.ok) return { ok: false, note: `npm ci ${part} lỗi:\n${install.out.slice(-1500)}` };
    const build = sh('npm', ['run', 'build'], dir);
    if (!build.ok) return { ok: false, note: `npm run build ${part} lỗi:\n${build.out.slice(-1500)}` };
    notes.push(`${part}: build đạt`);
  }
  return { ok: true, note: notes.length ? notes.join(', ') : 'Không có thay đổi cần build.' };
}

function saveWipBranch(repoDir: string, code: string, title: string): string | null {
  const branch = `${repoBranch(code)}-dang-do`;
  try {
    git(['add', '-A'], repoDir);
    if (!git(['status', '--porcelain'], repoDir)) return null;
    git(
      ['-c', 'user.name=SocGO AI Antigravity', '-c', 'user.email=worker@socgo.vn', 'commit', '-q', '-m', `${code} (đang dở): ${title}`],
      repoDir
    );
    git(['push', '-q', '-f', 'origin', `HEAD:refs/heads/${branch}`], repoDir);
    return `Phần code đang dở đã lưu ở nhánh ${branch}: https://github.com/${workerConfig.gitRepo}/compare/${workerConfig.gitBaseBranch}...${branch}`;
  } catch (err) {
    return `Không lưu được code đang dở: ${String(err).slice(0, 200)}`;
  }
}

/** Máy Giám đốc: commit, build thử; đạt thì đẩy thẳng main (VPS tự deploy), lỗi thì đẩy nhánh ai/<mã>. */
function commitAndPushMain(repoDir: string, code: string, title: string, actor = 'Antigravity'): string {
  const branch = repoBranch(code);
  try {
    git(['add', '-A'], repoDir);
    if (git(['status', '--porcelain'], repoDir)) {
      git(
        ['-c', `user.name=SocGO AI ${actor}`, '-c', 'user.email=worker@socgo.vn', 'commit', '-q', '-m', `${code}: ${title}`],
        repoDir
      );
    } else if (git(['rev-list', '--count', `origin/${workerConfig.gitBaseBranch}..HEAD`], repoDir) === '0') {
      return `${actor} không thay đổi tệp mã nguồn nào.`;
    }
    // (Lần làm lại: code đã nằm sẵn ở nhánh ai/<mã> từ lần trước thì vẫn build lại và đẩy main)
    const stat = git(['diff', '--stat', `origin/${workerConfig.gitBaseBranch}`, 'HEAD'], repoDir);
    const build = verifyBuild(repoDir);
    if (build.ok && workerConfig.pushToMain) {
      try {
        git(['pull', '--rebase', '-q', 'origin', workerConfig.gitBaseBranch], repoDir);
        git(['push', '-q', 'origin', `HEAD:refs/heads/${workerConfig.gitBaseBranch}`], repoDir);
        const sha = git(['rev-parse', '--short', 'HEAD'], repoDir);
        return (
          `${actor} đã code xong, build đạt (${build.note}) và đẩy lên main (commit ${sha}). ` +
          `VPS ceo.socgo.vn tự deploy trong vài phút: https://github.com/${workerConfig.gitRepo}/commit/${sha}\n${stat}`
        );
      } catch (pushErr) {
        try {
          git(['rebase', '--abort'], repoDir);
        } catch {
          // không có rebase dở
        }
        git(['push', '-q', '-f', 'origin', `HEAD:refs/heads/${branch}`], repoDir);
        return `Không đẩy được lên main (${String(pushErr).slice(0, 200)}). Đã đẩy nhánh ${branch}: https://github.com/${workerConfig.gitRepo}/compare/${workerConfig.gitBaseBranch}...${branch}\n${stat}`;
      }
    }
    git(['push', '-q', '-f', 'origin', `HEAD:refs/heads/${branch}`], repoDir);
    return (
      `Build CHƯA đạt nên KHÔNG đẩy main. Code để ở nhánh ${branch}: https://github.com/${workerConfig.gitRepo}/compare/${workerConfig.gitBaseBranch}...${branch}\n` +
      `${build.note}\n${stat}`
    );
  } catch (err) {
    return `Lỗi khi commit/đẩy code: ${String(err).replace(workerConfig.githubToken || '\u0000', '***').slice(0, 300)}`;
  } finally {
    try {
      git(['reset', '--hard', `origin/${workerConfig.gitBaseBranch}`], repoDir);
    } catch {
      // bỏ qua
    }
  }
}

/** Commit thay đổi của AI và push lên nhánh ai/<mã phiếu>; trả về ghi chú cho báo cáo. */
function commitAndPushRepo(repoDir: string, code: string, title: string): string {
  if (isAntigravityRole()) return commitAndPushMain(repoDir, code, title);
  // VPS làm thay Antigravity: build đạt thì đẩy thẳng main y như Antigravity (VPS tự deploy)
  if (workerConfig.pushToMain) return commitAndPushMain(repoDir, code, title, 'Claude (thay Antigravity)');
  const branch = repoBranch(code);
  try {
    git(['add', '-A'], repoDir);
    const changed = git(['status', '--porcelain'], repoDir);
    if (!changed) return `Không có thay đổi mã nguồn nào để đẩy lên nhánh ${branch}.`;
    git(
      ['-c', 'user.name=SocGO AI Worker', '-c', 'user.email=worker@socgo.vn', 'commit', '-q', '-m', `${code}: ${title}`],
      repoDir
    );
    git(['push', '-q', 'origin', `HEAD:refs/heads/${branch}`], repoDir);
    const files = git(['diff', '--stat', `origin/${workerConfig.gitBaseBranch}...HEAD`], repoDir);
    return (
      `Đã đẩy code lên nhánh \`${branch}\`: https://github.com/${workerConfig.gitRepo}/compare/${workerConfig.gitBaseBranch}...${branch}\n` +
      'Chưa vào main: Giám đốc duyệt rồi merge để deploy.\n' +
      files
    );
  } catch (err) {
    return `Lỗi khi commit/push nhánh ${branch}: ${String(err).replace(workerConfig.githubToken, '***').slice(0, 300)}`;
  }
}

function extractDelaySeconds(text: string): number {
  const m = /(?:cach\s*nhau|gian\s*cach|nhip)\s*(\d+)\s*(giay|s|sec|phut|p|m)\b/i.exec(normalizeVi(text));
  if (!m) return 120;
  const val = Number(m[1]) || 120;
  return m[2].startsWith('p') || m[2] === 'm' ? val * 60 : val;
}

function extractExplicitMessageContent(text: string, blockedLabels: string[] = []): string {
  const raw = text || '';
  const blockedSet = new Set(blockedLabels.map((b) => normalizeVi(b || '').trim()).filter((b) => b.length >= 2));
  const isBlocked = (s: string) => {
    const n = normalizeVi(s || '').trim();
    return !n || n.length < 3 || blockedSet.has(n);
  };
  // Ưu tiên 1: "Nội dung tin nhắn zalo : ..." hoặc "với nội dung, ..." hoặc "nội dung : ..." hoặc "Nội dung gửi: ..."
  const labelMatch = /(?:nội dung tin nhắn(?:\s*zalo)?|với\s+nội dung|nội dung gửi|nội dung|lời nhắn)\s*[:,\-–]\s*["'“‘«]?([^"'\n”’»]{3,500})["'”’»]?/i.exec(raw);
  if (labelMatch && labelMatch[1]?.trim()) {
    const cleaned = labelMatch[1]
      .trim()
      .replace(/(?:[.,;!\s]+)?\b(triển\s*khai\s*ngay|làm\s*ngay|chạy\s*ngay|gửi\s*ngay|làm\s*luôn|chạy\s*luôn|gấp)\b[.!\s]*$/i, '')
      .replace(/["'”’»]+$/, '')
      .trim();
    if (!isBlocked(cleaned)) return cleaned;
  }
  // Ưu tiên 2: chuỗi trong dấu ngoặc kép "..." HOẶC ngoặc đơn '...' — LOẠI TRỪ chuỗi đứng ngay sau nhãn metadata hoặc trùng tên tài khoản Zalo
  const metaPrefixRe = /(?:tài\s*khoản|nick|ngành(?:\s*nghề)?|khu\s*vực|tỉnh(?:\s*thành)?|nhóm(?:\s*zalo)?|mẫu(?:\s*việc)?|phiếu|dự\s*án)\s*[:\-–]?\s*$/i;
  for (const m of raw.matchAll(/(?:["“«]([^"\n”»]{3,500})["”»]|['‘]([^'\n’]{3,500})['’])/g)) {
    const candidate = (m[1] || m[2] || '').trim();
    const startIdx = m.index ?? 0;
    const prefix = raw.slice(Math.max(0, startIdx - 32), startIdx);
    if (metaPrefixRe.test(prefix)) continue;
    if (candidate.toLowerCase().includes('zalo')) continue;
    if (isBlocked(candidate)) continue;
    return candidate;
  }
  return '';
}

function looksLikeTaskInstruction(text: string): boolean {
  const raw = (text || '').trim();
  if (!raw) return true;
  const stripped = raw.replace(/[*_`~#>]/g, '').replace(/\s+/g, ' ').trim();
  if (stripped.length < 4) return true;
  const n = normalizeVi(stripped);
  if (/^(soan noi dung|lap danh sach|xac dinh danh sach|tao chien dich|chay chien dich|kiem tra|chuan bi|thuc hien chien dich)\b/.test(n)) {
    return true;
  }
  if (/^(tin\s*nhan(\s*mau|\s*gui|\s*zalo)?|noi\s*dung(\s*tin\s*nhan|\s*gui|\s*zalo|\s*mau)?|mau\s*tin(\s*nhan)?|kich\s*ban(\s*tin\s*nhan|\s*zalo)?|loi\s*nhan|ban\s*mau|phien\s*ban(\s*\d+)?|tin\s*\d+|doan\s*\d+)\s*[:\-–]?$/i.test(n)) {
    return true;
  }
  const nonEmptyLines = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (nonEmptyLines.length === 1 && /[:：]\s*$/.test(stripped) && stripped.length <= 60) {
    return true;
  }
  // Chặn nội dung bị AI Content viết thành danh sách nhiều người kèm SĐT / UID nội bộ
  if (/\bUID\s*:\s*\d{6,}/i.test(raw)) {
    return true;
  }
  const phoneMatches = raw.match(/(?:\+84|84|0)(?:3|5|7|8|9)\d{8}\b/g) || [];
  const hasMultiTemplateList =
    /(?:^|\n)\s*1\.\s*(?:doanh\s*nghi[ệe]p|m[ẫa]u|k[ịi]ch\s*b[ảa]n|kh[áa]ch\s*h[àa]ng|c[ôo]ng\s*ty)\b/i.test(raw) &&
    /(?:^|\n)\s*2\.\s*(?:doanh\s*nghi[ệe]p|m[ẫa]u|k[ịi]ch\s*b[ảa]n|kh[áa]ch\s*h[àa]ng|c[ôo]ng\s*ty)\b/i.test(raw);
  if (phoneMatches.length >= 2 || hasMultiTemplateList) {
    return true;
  }
  return false;
}

/**
 * Trích xuất nội dung tin nhắn Zalo sạch từ kết quả phiếu AI Content (bỏ tiêu đề Markdown "**Tin nhắn mẫu:**",
 * bỏ ghi chú cuối "Lưu ý:...", giữ nguyên xuống dòng trống \n\n để tách thành 2-3 tin nhắn ngắn).
 */
function extractCleanZaloMessageFromDraft(rawOutput?: string | null): string {
  let text = (rawOutput || '').replace(/\r\n/g, '\n').trim();
  if (!text) return '';
  const fenced = /```(?:text|txt|markdown|md)?\s*\n([\s\S]*?)```/i.exec(text);
  if (fenced && fenced[1]?.trim()) {
    text = fenced[1].trim();
  }
  const introRe = /^(duoi\s*day\s*la|sau\s*day\s*la|day\s*la|em\s*gui|minh\s*gui|goi\s*y|tin\s*nhan\s*mau|noi\s*dung\s*tin\s*nhan|noi\s*dung\s*gui|mau\s*tin\s*nhan|kich\s*ban\s*tin\s*nhan|kich\s*ban\s*zalo|phien\s*ban\s*\d+|mau\s*\d+)\b.*[:：]?$/i;
  const outroRe = /^(luu\s*y|ghi\s*chu|giai\s*thich|huong\s*dan|meo|ly\s*do|muc\s*tieu|tong\s*ket|cach\s*gui|de\s*xuat)\s*[:：\-–]/i;

  const lines = text.split('\n');
  const kept: string[] = [];
  let started = false;
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    const plain = trimmed
      .replace(/^#+\s*/, '')
      .replace(/^\*{1,3}([^*]+?)\*{1,3}/, '$1')
      .replace(/^_{1,2}([^_]+?)_{1,2}/, '$1')
      .replace(/^>\s*/, '')
      .trim();
    const normPlain = normalizeVi(plain);
    if (!trimmed) {
      if (started) kept.push('');
      continue;
    }
    if (started && outroRe.test(normPlain)) break;
    if (!started) {
      if (
        trimmed.startsWith('#') ||
        /^[-=*_]{3,}$/.test(trimmed) ||
        looksLikeTaskInstruction(plain) ||
        introRe.test(normPlain) ||
        (/[:：]\s*$/.test(plain) && plain.length <= 60)
      ) {
        continue;
      }
      started = true;
    } else if (looksLikeTaskInstruction(plain)) {
      continue;
    }
    const cleanedLine = plain.replace(/^(?:tin(?:\s*nhắn)?|đoạn)\s*\d+\s*[:\-–]\s*/i, '').trim();
    if (cleanedLine) kept.push(cleanedLine);
  }
  // Bóc dấu ngoặc kép thừa & dòng nhãn ngắn ("Chúc ngủ ngon") đứng ngay trước dòng bọc ngoặc kép
  const cleanedBlocks = kept
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .split(/\n[ \t]*-{3,}[ \t]*\n|\n[ \t]*\n+/)
    .map((block) => {
      const bLines = block
        .split('\n')
        .map((l) => l.trim())
        .filter((l, i, arr) => {
          if (!l) return true;
          if (i === 0 && arr.length >= 2 && l.length <= 35 && !/[.!?…]$/.test(l) && /^["“«]/.test(arr[1] || '')) {
            return false;
          }
          return true;
        });
      const bJoined = bLines.join('\n').trim();
      if ((bJoined.startsWith('"') && bJoined.endsWith('"')) || (bJoined.startsWith('“') && bJoined.endsWith('”'))) {
        return bJoined.slice(1, -1).trim();
      }
      return bJoined;
    })
    .filter(Boolean);
  const joined = cleanedBlocks.length > 1 ? cleanedBlocks.join('\n---\n') : cleanedBlocks[0] || '';
  return joined && !looksLikeTaskInstruction(joined) ? joined : '';
}

async function runZaloCampaignTask(claimedData: ClaimedTaskPayload, taskDir: string): Promise<void> {
  const { task, run, dependency_outputs = [] } = claimedData;
  await workerApi.updateRun(run.id, {
    executor: 'zalo-campaign',
    prompt: `Khởi tạo và kích hoạt chiến dịch Zalo tích hợp cho phiếu ${task.code}`,
  });

  const zaloRes = await workerApi.getZaloContext();
  const zaloCtx = zaloRes.data;
  const searchNorm = normalizeVi(
    `${task.title} ${task.goal} ${task.inputs} ${task.project?.name || ''} ${task.project?.goal || ''}`
  );
  const matchedAcc = zaloCtx.accounts.find((a) => {
    const n = normalizeVi(a.name || '');
    const p = (a.phone || '').replace(/\s+/g, '');
    return (n && searchNorm.includes(n)) || (p && searchNorm.includes(p));
  });

  const titleNorm = normalizeVi(task.title || '');
  const explicitGroupIntent =
    /\b(tuong tac nhom|thanh vien nhom|nhom zalo)\b/.test(searchNorm) || /\bnhom\s*[:\-–]/.test(searchNorm);
  const hasDirectoryHint =
    !explicitGroupIntent &&
    /\b(danh ba doi tac|doi tac|doanh nghiep|nguoi la|y te|lam dep|xay dung|noi that|van tai|logistics|bat dong san|thuong mai|san xuat|du lich|giao duc|nha hang|cong nghe)\b/.test(
      searchNorm
    );
  const isGroupCampaign = explicitGroupIntent;
  const taskType: 'message' | 'friend' | 'group' | 'post' = isGroupCampaign
    ? 'group'
    : titleNorm.includes('ket ban') || searchNorm.includes('ket ban')
    ? 'friend'
    : titleNorm.includes('dang bai')
    ? 'post'
    : 'message';
  const delaySec = Math.max(10, Math.min(3600, extractDelaySeconds(`${task.title} ${task.goal} ${task.inputs}`)));

  const accountNamesBlocked = zaloCtx.accounts.map((a) => a.name || '').filter(Boolean);
  const contentDep = dependency_outputs.find((d) => typeof d.id === 'string' && !d.id.endsWith('-input'));
  const depCleanMsg = contentDep ? extractCleanZaloMessageFromDraft(contentDep.output_text) : '';
  const wantsAiCrafted = Boolean(contentDep) || /\b(tach tin|ca nhan hoa)\b/.test(searchNorm);

  const explicitVerbatimMsg = extractExplicitMessageContent(
    `${task.inputs}\n${task.goal}\n${task.title}\n${task.project?.goal || ''}`,
    accountNamesBlocked
  );
  let messageContent =
    wantsAiCrafted && depCleanMsg
      ? depCleanMsg
      : looksLikeTaskInstruction(explicitVerbatimMsg)
        ? ''
        : explicitVerbatimMsg;
  const hasLockedVerbatimMsg = Boolean(messageContent);
  let explicitTargets: { uid?: string; phone?: string; name?: string; basis?: string }[] = [];

  const extractorCli = pickReviewer();
  if (extractorCli && !(hasLockedVerbatimMsg && (isGroupCampaign || hasDirectoryHint))) {
    const depText = dependency_outputs
      .map((d) => `### [${d.code}] ${d.title}\n${(d.output_text || '').slice(0, 2500)}`)
      .join('\n\n');
    const extractPrompt = [
      `Trích xuất cấu hình chiến dịch Zalo cho phiếu ${task.code}.`,
      `Tiêu đề: ${task.title}`,
      `Mục tiêu: ${task.goal}`,
      `Đầu vào: ${task.inputs}`,
      depText ? `Kết quả phiếu trước:\n${depText}` : '',
      '',
      'CHỈ trả về MỘT khối JSON hợp lệ:',
      '```json',
      '{',
      '  "message_content": "Nội dung tin nhắn thuần túy gửi khách/bạn bè (KHÔNG kèm tiêu đề như Tin nhắn mẫu:, giữ nguyên \\n\\n nếu nội dung tách thành 2–3 tin nhắn ngắn)",',
      '  "targets": []',
      '}',
      '```',
      'Lưu ý: Chỉ điền mảng targets [{uid, phone, name}] nếu phiếu trước ĐÃ LỌC một nhóm con cụ thể; nếu gửi cho toàn bộ bạn bè / danh bạ đối tác thì giữ "targets": [].',
    ]
      .filter(Boolean)
      .join('\n');

    const extractRes = await runQuickExtractWithFallback(extractPrompt, taskDir, 60_000);
    const parsed = extractRes?.ok
      ? extractJson<{
          message_content?: string;
          targets?: { uid?: string; phone?: string; name?: string; basis?: string }[];
        }>(extractRes.stdout)
      : null;
    const parsedClean = extractCleanZaloMessageFromDraft(parsed?.message_content || '') || (parsed?.message_content || '').trim();
    if (!hasLockedVerbatimMsg && parsedClean && !looksLikeTaskInstruction(parsedClean)) {
      messageContent = parsedClean;
    }
    if (!isGroupCampaign && !hasDirectoryHint && Array.isArray(parsed?.targets) && parsed.targets.length > 0 && parsed.targets.length < 50) {
      explicitTargets = parsed.targets.filter((t) => Boolean(t.uid || t.phone || t.name));
    }
  }

  if (!messageContent || looksLikeTaskInstruction(messageContent)) {
    messageContent = depCleanMsg || extractCleanZaloMessageFromDraft(dependency_outputs[0]?.output_text || '');
  }

  if (!messageContent || looksLikeTaskInstruction(messageContent)) {
    const errMsg = `Chặn gửi Zalo vì chưa trích xuất được nội dung tin nhắn sạch cho phiếu ${task.code} (tránh gửi nhầm câu lệnh mô tả việc ra ngoài).`;
    await workerApi.finishRun(run.id, { status: 'failed', output: errMsg, error: errMsg });
    await workerApi.blockTask(task.id, {
      reason: errMsg,
      actor: workerConfig.workerName,
      createApproval: false,
      workerId,
    });
    return;
  }

  const targetMode: 'friends' | 'crm' | 'explicit' | 'group_members' | 'business_directory' = hasDirectoryHint
    ? 'business_directory'
    : isGroupCampaign
    ? 'group_members'
    : explicitTargets.length > 0
    ? 'explicit'
    : 'friends';
  const minDelay = Math.max(10, Math.min(delaySec, 90));
  const maxDelay = Math.max(minDelay + 15, delaySec);
  let launchRes;
  try {
    launchRes = await workerApi.launchZaloCampaign({
      source_task_id: task.id,
      content_task_id: contentDep ? contentDep.id : null,
      title: task.title,
      task_type: taskType,
      account_query: matchedAcc?.name || '',
      target_mode: targetMode,
      targets: targetMode === 'explicit' ? explicitTargets : [],
      message_content: messageContent,
      min_delay_sec: minDelay,
      max_delay_sec: maxDelay,
      daily_limit: 30,
      start_time: '07:00',
      end_time: '21:00',
    });
  } catch (launchErr) {
    const errMsg = launchErr instanceof Error ? launchErr.message : String(launchErr);
    await workerApi.finishRun(run.id, { status: 'failed', output: errMsg, error: errMsg }).catch(() => {});
    await workerApi.blockTask(task.id, {
      reason: errMsg,
      actor: workerConfig.workerName,
      createApproval: false,
      workerId,
    }).catch(() => {});
    log(`Phiếu Zalo ${task.code} -> BLOCKED (lỗi khởi tạo chiến dịch: ${errMsg})`);
    return;
  }

  const { campaign, selected_accounts, needs_approval, approval_id } = launchRes.data;
  const accSummary = selected_accounts.map((a) => `${a.name} (${a.status})`).join(', ');

  if (needs_approval) {
    const waitNote = `Đã khởi tạo chiến dịch ${campaign.code} (${campaign.target_count} đối tượng, tài khoản: ${accSummary}) và tạo phê duyệt mức đỏ ${approval_id || ''}. Chờ Giám đốc duyệt trong mục Phê duyệt.`;
    await workerApi.finishRun(run.id, { status: 'succeeded', output: waitNote });
    await workerApi.blockTask(task.id, {
      reason: waitNote,
      actor: workerConfig.workerName,
      createApproval: false,
      workerId,
    });
    log(`Phiếu Zalo ${task.code} -> tạo chiến dịch ${campaign.code} chờ duyệt Giám đốc`);
    return;
  }

  const summary = [
    `Đã khởi tạo và bắt đầu chạy chiến dịch Zalo **${campaign.code}** trong hệ thống (/zalo).`,
    `- Tài khoản gửi: ${accSummary}`,
    `- Tổng người nhận: **${campaign.target_count}** (nhịp giãn cách ${campaign.min_delay_sec}–${campaign.max_delay_sec}s/lượt, khung giờ ${campaign.start_time}–${campaign.end_time} UTC+7)`,
    `- Nội dung tin nhắn: "${messageContent}"`,
    `- Trạng thái: **Đang chạy** — phiếu và dự án giữ trạng thái Đang triển khai cho tới khi gửi đủ ${campaign.target_count}/${campaign.target_count} người nhận rồi mới nghiệm thu & báo cáo kết quả chi tiết.`,
  ].join('\n');

  await workerApi.finishRun(run.id, { status: 'succeeded', output: summary });

  // CHỈ đánh dấu hoàn thành khi chiến dịch đã thực sự gửi xong toàn bộ (status === 'completed').
  // Khi đang chạy (running), giữ phiếu ở IN_PROGRESS; zaloScheduler sẽ tự động chốt COMPLETED + báo cáo số liệu thực tế khi gửi đủ 100%!
  if (campaign.status === 'completed') {
    const submitted = await workerApi.submitTaskOutput(task.id, {
      text: summary,
      actor: task.assignee?.name || 'Zalo Engine',
      workerId,
    });
    await workerApi.reviewTask(task.id, {
      pass: true,
      note: `Hoàn tất chiến dịch Zalo ${campaign.code} (${campaign.target_count}/${campaign.target_count} người nhận).`,
      actor: 'zalo-engine',
      output_hash: submitted.output_hash,
      run_id: submitted.run_id || run.id,
      attempt: submitted.attempt ?? run.attempt,
      runOk: true,
    });
    log(`Phiếu Zalo ${task.code} -> ${campaign.code} đã completed -> COMPLETED`);
  } else {
    log(`Phiếu Zalo ${task.code} -> đã kích hoạt ${campaign.code} (${campaign.target_count} đối tượng), giữ IN_PROGRESS chờ gửi đủ 100%`);
  }
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** Chuyển văn bản thuần (có thể có **đậm**) thành HTML đoạn văn đơn giản cho email. */
function plainToEmailHtml(text: string): string {
  return text
    .trim()
    .split(/\n{2,}/)
    .map((para) =>
      `<p>${escapeHtml(para.trim())
        .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
        .replace(/\n/g, '<br>')}</p>`
    )
    .join('\n');
}

/** Chạy trích xuất JSON ngắn có tự động dự phòng (Claude → ChatGPT/Codex → Gemini) khi 1 AI chạm hạn mức. */
async function runQuickExtractWithFallback(
  prompt: string,
  cwd: string,
  timeoutMs: number
): Promise<Awaited<ReturnType<typeof runCli>> | null> {
  const candidates = readyClis();
  if (candidates.length === 0) return null;
  // Ưu tiên claude nếu sẵn sàng, sau đó codex (ChatGPT), rồi gemini
  const ordered: CliName[] = [];
  for (const name of ['claude', 'codex', 'gemini'] as CliName[]) {
    if (candidates.includes(name)) ordered.push(name);
  }
  for (const name of candidates) {
    if (!ordered.includes(name)) ordered.push(name);
  }
  let lastRes: Awaited<ReturnType<typeof runCli>> | null = null;
  for (const cli of ordered) {
    const res = await runCli(cli, prompt, cwd, timeoutMs, {
      model: cli === 'claude' ? workerConfig.reviewModel : undefined,
      maxTurns: 1,
    });
    lastRes = res;
    if (res.ok && res.stdout.trim()) return res;
    recordAiFailure(cli, /limit|429|quota|hit your limit/i.test(res.stderr || res.stdout || ''));
  }
  return lastRes;
}

/** Dự phòng tách Tiêu đề & Nội dung email trực tiếp từ bản nháp Markdown/văn bản thuần (0ms, không phụ thuộc AI). */
function parseEmailDraftFallback(rawText: string, fallbackTitle: string): { subject: string; body: string } {
  const cleaned = (rawText || '').replace(/\r\n/g, '\n').trim();
  if (!cleaned) return { subject: '', body: '' };

  const subjMatch = cleaned.match(
    /(?:^|\n)\s*(?:\*\*|##\s*)?(?:Chủ đề|Tiêu đề|Subject)(?:\*\*)?\s*:\s*\**([^\n]+?)\**\s*(?:\n|$)/i
  );
  const subject = (subjMatch?.[1] || fallbackTitle || 'Thông báo từ SocGO').replace(/^\*+|\*+$/g, '').trim();

  let body = cleaned;
  if (subjMatch && typeof subjMatch.index === 'number') {
    body = cleaned.slice(subjMatch.index + subjMatch[0].length).trim();
  } else {
    body = cleaned
      .replace(/^#{1,4}\s+[^\n]+\n+/g, '')
      .replace(/^\*\*[^*\n]{4,100}\*\*\s*\n+[-—*_]{3,}\s*\n*/g, '')
      .trim();
  }
  body = body.replace(/^[-—*_]{3,}\s*\n+/g, '').replace(/\n+[-—*_]{3,}\s*$/g, '').trim();
  return { subject, body };
}

async function runEmailCampaignTask(claimedData: ClaimedTaskPayload, taskDir: string): Promise<void> {
  const { task, run, dependency_outputs = [] } = claimedData;
  await workerApi.updateRun(run.id, {
    executor: 'email-campaign',
    prompt: `Gửi email qua Kênh Email tích hợp cho phiếu ${task.code}`,
  });

  // Người nhận: chỉ lấy địa chỉ ghi trong chính phiếu (tiêu đề, mục tiêu, đầu vào) để không gửi nhầm
  const ownText = `${task.title}\n${task.goal}\n${task.inputs || ''}`;
  const recipients = Array.from(new Set((ownText.match(EMAIL_ADDR_RE) || []).map((e) => e.toLowerCase()))).map(
    (email) => ({ email })
  );

  const depText = dependency_outputs
    .map((d) => `### [${d.code}] ${d.title}\n${(d.output_text || '').slice(0, 6000)}`)
    .join('\n\n');

  let subject = '';
  let bodyText = '';
  if (depText) {
    const prompt = [
      `Lấy email cuối cùng cần gửi cho phiếu ${task.code} từ bản nháp đã duyệt dưới đây.`,
      `Tiêu đề phiếu: ${task.title}`,
      `Mục tiêu: ${task.goal}`,
      '',
      depText,
      '',
      'Quy tắc: nếu bản nháp có nhiều phương án tiêu đề thì chọn phương án đầu tiên (A). Giữ nguyên lời văn email, bỏ mọi ghi chú nội bộ, trạng thái, phương án, giải thích, checklist. Không bịa thêm.',
      'CHỈ trả về MỘT khối JSON hợp lệ:',
      '```json',
      '{ "subject": "Tiêu đề email", "body": "Nội dung email gửi khách, văn bản thuần, xuống dòng bằng \\n, đoạn cách nhau 1 dòng trống" }',
      '```',
    ].join('\n');
    const res = await runQuickExtractWithFallback(prompt, taskDir, 90_000);
    const parsed = res?.ok ? extractJson<{ subject?: string; body?: string }>(res.stdout) : null;
    subject = (parsed?.subject || '').trim();
    bodyText = (parsed?.body || '').trim();

    // Dự phòng tách trực tiếp từ văn bản phiếu trước nếu AI không trả JSON hợp lệ
    if (!subject || !bodyText) {
      const rawDraft = dependency_outputs.map((d) => d.output_text || '').filter(Boolean).join('\n\n');
      const fb = parseEmailDraftFallback(rawDraft, task.title);
      if (!subject) subject = fb.subject;
      if (!bodyText) bodyText = fb.body;
    }
  }

  const fail = async (reason: string) => {
    await workerApi.finishRun(run.id, { status: 'failed', output: '', error: reason });
    await workerApi.blockTask(task.id, {
      reason,
      actor: workerConfig.workerName,
      createApproval: false,
      workerId,
    });
    log(`Phiếu email ${task.code} -> BLOCKED (${reason})`);
  };

  if (!subject || !bodyText) {
    await fail('Không lấy được tiêu đề/nội dung email từ phiếu soạn nội dung đứng trước. Kiểm tra phiếu soạn email rồi chạy lại.');
    return;
  }

  let launch;
  try {
    launch = await workerApi.launchEmailCampaign({
      source_task_id: task.id,
      title: task.title.slice(0, 180),
      recipients,
      subject,
      body_html: plainToEmailHtml(bodyText),
    });
  } catch (err) {
    await fail(`Không tạo được chiến dịch email: ${err instanceof Error ? err.message : String(err)}`);
    return;
  }
  const { campaign, account_email, needs_approval } = launch.data;

  if (needs_approval) {
    const note = `Đã tạo chiến dịch email ${campaign.code} (gửi từ ${account_email}), chờ Giám đốc duyệt trong mục Phê duyệt.`;
    await workerApi.finishRun(run.id, { status: 'succeeded', output: note });
    await workerApi.blockTask(task.id, { reason: note, actor: workerConfig.workerName, createApproval: false, workerId });
    return;
  }

  const summary = [
    `Đã khởi tạo và bắt đầu chạy chiến dịch Email **${campaign.code}** (mục Email → Chiến dịch).`,
    `- Gửi từ: ${account_email}`,
    `- Gửi tới (${recipients.length} người): ${recipients.map((r) => r.email).join(', ')}`,
    `- Tiêu đề: ${subject}`,
    `- Trạng thái: **Đang chạy** — phiếu và dự án giữ trạng thái Đang triển khai cho tới khi gửi xong toàn bộ danh sách rồi mới nghiệm thu & báo cáo kết quả chi tiết.`,
  ].join('\n');
  await workerApi.finishRun(run.id, { status: 'succeeded', output: summary });
  if (campaign.status === 'completed') {
    const submitted = await workerApi.submitTaskOutput(task.id, { text: summary, actor: task.assignee?.name || 'Email Engine', workerId });
    await workerApi.reviewTask(task.id, {
      pass: true,
      note: `Hoàn tất chiến dịch Email ${campaign.code} (${recipients.length}/${recipients.length} người nhận).`,
      actor: 'email-engine',
      output_hash: submitted.output_hash,
      run_id: submitted.run_id || run.id,
      attempt: submitted.attempt ?? run.attempt,
      runOk: true,
    });
    log(`Phiếu Email ${task.code} -> ${campaign.code} đã completed -> COMPLETED`);
  } else {
    log(`Phiếu Email ${task.code} -> đã kích hoạt ${campaign.code} (${recipients.length} người nhận), giữ IN_PROGRESS chờ gửi xong 100%`);
  }
}

const VIDEO_INTENT_RE =
  /\b(lam video|tao video|dung video|san xuat video|render video|video quang cao|video ngan|clip quang cao|clip ngan|video reel|video tiktok|video youtube|video ai|ai flow)\b/i;

async function handoffToGoogleBrowser(params: {
  task: ClaimedTaskPayload['task'];
  run: ClaimedTaskPayload['run'];
  promptSeed: string;
  fileSuffix: string;
  waitReason: string;
}): Promise<void> {
  const { task, run, promptSeed, fileSuffix, waitReason } = params;
  const taskDir = path.join(workerConfig.workspaceDir, task.code);
  fs.mkdirSync(taskDir, { recursive: true });
  const guidePath = path.join(taskDir, `${task.code}-${fileSuffix}.md`);
  fs.writeFileSync(guidePath, `# Hướng dẫn thực thi ${task.code}\n\n${promptSeed}\n`, 'utf8');
  await workerApi.uploadWorkspaceFiles([guidePath]).catch(() => []);
  await workerApi.finishRun(run.id, { status: 'succeeded', output: waitReason });
  await workerApi.blockTask(task.id, {
    reason: waitReason,
    actor: workerConfig.workerName,
    createApproval: false,
    workerId,
  });
}

async function executeGeminiTextAndFinish(params: {
  task: ClaimedTaskPayload['task'];
  run: ClaimedTaskPayload['run'];
  prompt: string;
  aiConn: AiConnectionsPayload;
  taskDir: string;
  startedAt: number;
  fallbackFromChatgpt?: boolean;
}): Promise<boolean> {
  const { task, run, prompt, aiConn, taskDir, startedAt, fallbackFromChatgpt } = params;
  await workerApi.updateRun(run.id, {
    executor: `gemini (${aiConn.gemini_text_model}${fallbackFromChatgpt ? ' fallback' : ''})`,
    prompt,
  });
  const gRes = await generateGeminiText({
    apiKey: aiConn.gemini_api_key,
    model: aiConn.gemini_text_model,
    prompt,
  });
  if (!gRes.ok) {
    log(`Gemini Text API lỗi cho ${task.code}`, { error: gRes.error });
    return false;
  }
  const execSec = Math.round((Date.now() - startedAt) / 1000);
  const outText = fallbackFromChatgpt
    ? `> *[Tự động chuyển sang AI Gemini vì ChatGPT gặp lỗi]*\n\n${gRes.text}`
    : gRes.text;
  await workerApi.finishRun(run.id, { status: 'succeeded', output: outText });
  const submitted = await workerApi.submitTaskOutput(task.id, {
    text: outText,
    files: [],
    actor: task.assignee?.name || `gemini (${aiConn.gemini_text_model})`,
    workerId,
  });
  const reviewerCli = pickReviewer();
  if (reviewerCli) {
    const revRes = await runCli(
      reviewerCli,
      buildReviewPrompt(task, outText, [], { isCodeTask: false }),
      taskDir,
      workerConfig.reviewTimeoutMs,
      { model: reviewerCli === 'claude' ? workerConfig.reviewModel : undefined, maxTurns: 1 }
    );
    const parsedRev = extractJson<{ pass?: boolean; note?: string }>(revRes.stdout);
    const hasValidVerdict = typeof parsedRev?.pass === 'boolean';
    const pass = Boolean(revRes.ok && !revRes.timedOut && hasValidVerdict && parsedRev?.pass === true);
    await workerApi.reviewTask(task.id, {
      pass,
      note:
        parsedRev?.note ||
        (pass
          ? `Gemini (${aiConn.gemini_text_model}) đã hoàn thành đúng tiêu chí.`
          : 'AI Reviewer không xác nhận đạt (lỗi thực thi hoặc thiếu kết luận boolean pass).'),
      actor: `AI Reviewer (${reviewerCli})`,
      requeueOnRework: true,
      output_hash: submitted.output_hash,
      run_id: submitted.run_id || run.id,
      attempt: submitted.attempt ?? run.attempt,
      runOk: revRes.ok,
      timedOut: revRes.timedOut,
    });
  } else {
    await workerApi.reviewTask(task.id, {
      pass: true,
      note: `Gemini (${aiConn.gemini_text_model}) hoàn thành nội dung.`,
      actor: 'gemini-api',
      output_hash: submitted.output_hash,
      run_id: submitted.run_id || run.id,
      attempt: submitted.attempt ?? run.attempt,
      runOk: true,
    });
  }
  log(`Phiếu ${task.code} -> Hoàn thành qua Gemini API (${execSec}s)`);
  return true;
}

async function executeGeminiImageAndFinish(params: {
  task: ClaimedTaskPayload['task'];
  run: ClaimedTaskPayload['run'];
  depBrief: string;
  aiConn: AiConnectionsPayload;
  taskDir: string;
}): Promise<boolean> {
  const { task, run, depBrief, aiConn, taskDir } = params;
  const imgSeed = [
    `Thiết kế hình ảnh marketing cho SocGO: ${task.title}`,
    task.goal ? `Mục tiêu: ${task.goal}` : '',
    task.expected_output ? `Yêu cầu đầu ra: ${task.expected_output}` : '',
    depBrief ? `Nội dung tham chiếu:\n${depBrief}` : '',
  ]
    .filter(Boolean)
    .join('\n');
  await workerApi.updateRun(run.id, {
    executor: `gemini-image (${aiConn.gemini_image_model})`,
    prompt: imgSeed,
  });
  const distilledImg = await generateGeminiText({
    apiKey: aiConn.gemini_api_key,
    model: aiConn.gemini_text_model,
    prompt: `Write ONE detailed image generation prompt (English, clean corporate modern SocGO brand palette blue #2563EB and orange #F97316, clear typography if needed) for this task. Return ONLY the prompt:\n\n${imgSeed}`,
  });
  const finalImgPrompt = distilledImg.ok ? distilledImg.text : imgSeed;
  const imgRes = await generateGeminiImage({
    apiKey: aiConn.gemini_api_key,
    model: aiConn.gemini_image_model,
    prompt: finalImgPrompt,
    outDir: taskDir,
    filePrefix: task.code,
  });
  if (!imgRes.ok || imgRes.files.length === 0) {
    log(`Gemini Image lỗi cho ${task.code}`, { error: imgRes.error });
    return false;
  }
  const uploaded = await workerApi.uploadWorkspaceFiles(imgRes.files);
  const outText = [
    `Đã thiết kế **${uploaded.length} hình ảnh** bằng Gemini (${aiConn.gemini_image_model}).`,
    imgRes.text ? `\n${imgRes.text}` : '',
    `\n- Prompt thiết kế: ${finalImgPrompt}`,
    `- Tệp ảnh: ${uploaded.map((u) => u.name).join(', ')}`,
  ]
    .filter(Boolean)
    .join('\n');
  await workerApi.finishRun(run.id, { status: 'succeeded', output: outText });
  const submitted = await workerApi.submitTaskOutput(task.id, {
    text: outText,
    files: uploaded.map((u) => u.url),
    actor: task.assignee?.name || 'Gemini Design',
    workerId,
  });
  await workerApi.reviewTask(task.id, {
    pass: true,
    note: `Đã tạo ${uploaded.length} ảnh thiết kế bằng Gemini ${aiConn.gemini_image_model}.`,
    actor: 'gemini-image',
    output_hash: submitted.output_hash,
    run_id: submitted.run_id || run.id,
    attempt: submitted.attempt ?? run.attempt,
    runOk: true,
  });
  log(`Phiếu ảnh ${task.code} -> Đã tạo ${uploaded.length} ảnh bằng Gemini!`);
  return true;
}

async function executeOpenAiImageAndFinish(params: {
  task: ClaimedTaskPayload['task'];
  run: ClaimedTaskPayload['run'];
  depBrief: string;
  openaiApiKey: string;
  taskDir: string;
}): Promise<boolean> {
  const { task, run, depBrief, openaiApiKey, taskDir } = params;
  const imgSeed = [
    `Create a clean, modern, high-resolution commercial marketing visual for SOCGO (ride-hailing & driver network in Vietnam, brand palette royal blue #0056E0, warm orange #F9A10B, crisp white).`,
    `Title: ${task.title}`,
    task.goal ? `Goal: ${task.goal}` : '',
    task.expected_output ? `Output requirements: ${task.expected_output}` : '',
    depBrief ? `Reference content:\n${depBrief.slice(0, 1200)}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  await workerApi.updateRun(run.id, {
    executor: 'openai-image (gpt-image-1)',
    prompt: imgSeed,
  });
  const imgRes = await generateOpenAiImage({
    apiKey: openaiApiKey,
    prompt: imgSeed,
    outDir: taskDir,
    filePrefix: task.code,
  });
  if (!imgRes.ok || imgRes.files.length === 0) {
    log(`OpenAI Image lỗi cho ${task.code}`, { error: imgRes.error });
    return false;
  }
  const uploaded = await workerApi.uploadWorkspaceFiles(imgRes.files);
  const outText = [
    `Đã thiết kế **${uploaded.length} hình ảnh** bằng OpenAI Image (${imgRes.model || 'gpt-image-1'}).`,
    `- Tệp ảnh: ${uploaded.map((u) => u.name).join(', ')}`,
  ].join('\n');
  await workerApi.finishRun(run.id, { status: 'succeeded', output: outText });
  const submitted = await workerApi.submitTaskOutput(task.id, {
    text: outText,
    files: uploaded.map((u) => u.url),
    actor: task.assignee?.name || 'AI Designer',
    workerId,
  });
  await workerApi.reviewTask(task.id, {
    pass: true,
    note: `Đã tạo ${uploaded.length} ảnh thiết kế thật bằng OpenAI Image (${imgRes.model || 'gpt-image-1'}).`,
    actor: 'openai-image',
    output_hash: submitted.output_hash,
    run_id: submitted.run_id || run.id,
    attempt: submitted.attempt ?? run.attempt,
    runOk: true,
  });
  log(`Phiếu ảnh ${task.code} -> Đã tạo ${uploaded.length} ảnh thật bằng OpenAI Image!`);
  return true;
}

async function executeVideoWithFlowOrVeo(params: {
  task: ClaimedTaskPayload['task'];
  run: ClaimedTaskPayload['run'];
  depBrief: string;
  aiConn: AiConnectionsPayload | null;
  taskDir: string;
  fallbackFromChatgpt?: boolean;
  skipBrowser?: boolean;
}): Promise<boolean> {
  const { task, run, depBrief, aiConn, taskDir, fallbackFromChatgpt, skipBrowser } = params;
  const geminiApiReady = Boolean(aiConn?.gemini_enabled && aiConn.gemini_api_key);
  const promptSeed = [
    `Tạo video marketing cho SocGO: ${task.title}`,
    task.goal ? `Mục tiêu: ${task.goal}` : '',
    task.expected_output ? `Đầu ra kỳ vọng: ${task.expected_output}` : '',
    depBrief ? `Kịch bản / tham chiếu:\n${depBrief}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  // 1) Ưu tiên AI Flow trên Chrome đăng nhập Email Google (khi máy anh đang bật hoặc chế độ Flow Browser / chưa có API Key)
  // Luật anh Hải 12/12: chỉ giao AI Flow khi trình duyệt Google đang chạy thật; AI nào lỗi/ngắt -> AI khác; tất cả lỗi -> Claude.
  const wantFlowBrowser = Boolean(aiConn?.flow_online) && !skipBrowser;
  if (wantFlowBrowser && aiConn?.flow_mode !== 'veo_fallback') {
    const prefix = fallbackFromChatgpt ? 'ChatGPT gặp lỗi → chuyển sang AI Flow' : 'Chuyển sang AI Flow';
    const waitReason = aiConn?.flow_online
      ? `${prefix} trên trình duyệt Google (${aiConn.flow_worker_name || 'máy anh Hải'}) xử lý.`
      : `${prefix} (chạy dang-nhap-google.bat + start-google-ai.bat trên máy anh để tạo video bằng Email Google).`;
    await handoffToGoogleBrowser({
      task,
      run,
      promptSeed,
      fileSuffix: 'flow-prompt',
      waitReason,
    });
    log(`Phiếu video ${task.code} -> ${waitReason}`);
    return true;
  }

  // 2) Dự phòng 24/7 bằng Gemini Veo API nếu đã nhập Gemini API Key
  if (geminiApiReady && aiConn) {
    await workerApi.updateRun(run.id, {
      executor: `gemini-veo (${aiConn.gemini_video_model})`,
      prompt: promptSeed,
    });
    const distilled = await generateGeminiText({
      apiKey: aiConn.gemini_api_key,
      model: aiConn.gemini_text_model,
      prompt: `Convert this Vietnamese marketing video brief into ONE crisp, cinematic English prompt (max 90 words) for Google Veo video generation. Return ONLY the English prompt text:\n\n${promptSeed}`,
    });
    const veoPrompt = distilled.ok ? distilled.text : `${task.title}. ${task.goal || ''}`;
    const videoRes = await generateGeminiVideo({
      apiKey: aiConn.gemini_api_key,
      model: aiConn.gemini_video_model,
      prompt: veoPrompt,
      outDir: taskDir,
      filePrefix: task.code,
    });
    if (videoRes.ok && videoRes.files.length > 0) {
      const uploaded = await workerApi.uploadWorkspaceFiles(videoRes.files);
      const summary = [
        videoRes.text,
        `- Prompt Veo: ${veoPrompt}`,
        `- Tệp đính kèm: ${uploaded.map((u) => u.name).join(', ')}`,
      ].join('\n');
      await workerApi.finishRun(run.id, { status: 'succeeded', output: summary });
      const submitted = await workerApi.submitTaskOutput(task.id, {
        text: summary,
        files: uploaded.map((u) => u.url),
        actor: task.assignee?.name || 'Gemini Veo',
        workerId,
      });
      await workerApi.reviewTask(task.id, {
        pass: true,
        note: `Đã dựng video MP4 bằng Gemini ${aiConn.gemini_video_model} và đính kèm kết quả.`,
        actor: 'gemini-veo',
        output_hash: submitted.output_hash,
        run_id: submitted.run_id || run.id,
        attempt: submitted.attempt ?? run.attempt,
        runOk: true,
      });
      log(`Phiếu video ${task.code} -> Hoàn thành qua Gemini Veo!`);
      return true;
    }
    log(`Gemini Veo lỗi cho ${task.code}`, { error: videoRes.error });
  }

  // 3) AI Flow không chạy & Gemini Veo không dùng được/lỗi -> trả về false để Claude xử lý (gói sản xuất video)
  log(`Phiếu video ${task.code}: AI Flow và Gemini Veo đều không khả dụng -> chuyển Claude xử lý`);
  return false;
}

/** Luật anh Hải 12/12: mọi AI làm ảnh/video lỗi -> Claude xử lý, kèm hướng dẫn đầu ra dự phòng. */
function mediaFallbackNote(mediaFallback: 'video' | 'image'): string {
  return (`\n\n## Chế độ dự phòng (luật anh Hải 12/12)\nCác AI ${mediaFallback === 'video' ? 'làm video (AI Flow, Gemini Veo, ChatGPT)' : 'thiết kế ảnh (Gemini, ChatGPT)'} đang lỗi/ngắt kết nối nên Claude xử lý phiếu này. ` +
        (mediaFallback === 'video'
          ? 'Hãy làm GÓI SẢN XUẤT VIDEO hoàn chỉnh: kịch bản phân cảnh (thời lượng từng cảnh, hình ảnh, lời thoại/chữ trên màn hình, nhạc), prompt tiếng Anh cho Veo/Flow từng cảnh, caption + hashtag đăng kèm. Ghi rõ ở đầu báo cáo: "Chưa render MP4 — AI Flow/Gemini Veo đang lỗi, gói này dùng render ngay khi AI hoạt động lại".'
          : 'Hãy làm BẢN THIẾT KẾ ẢNH hoàn chỉnh: bố cục, màu, chữ trên ảnh, đúng logo (Khách hàng/Driver), prompt tiếng Anh chi tiết cho AI tạo ảnh; nếu làm được thì xuất thêm tệp SVG vào thư mục hiện tại. Ghi rõ ở đầu báo cáo: "Ảnh do Claude dựng dự phòng vì Gemini/ChatGPT đang lỗi".'));
}

async function runClaimedTask(claimedData: ClaimedTaskPayload): Promise<void> {
  const { task, run, logs, knowledge, dependency_outputs = [], project_tasks = [] } = claimedData;
  const startedAt = Date.now();
  const taskDir = path.join(workerConfig.workspaceDir, task.code);
  fs.mkdirSync(taskDir, { recursive: true });

  log(`Bắt đầu thực thi phiếu ${task.code}: ${task.title}`, {
    attempt: run.attempt,
    executor: task.executor || 'auto',
    autonomy: task.autonomy,
    activeCount: activeTasks.size,
    maxConcurrency: effectiveMaxConcurrency(),
  });

  try {
    // Guardrail: Browser / Facebook / Zalo / User-account tasks or other red manual actions
    const guardType = classifyNonWorkerTask(task);
    if (guardType) {
      const reason =
        guardType === 'browser'
          ? 'Giao AI CEO làm bằng trình duyệt'
          : 'Cần thực hiện thủ công (AI CEO cùng Giám đốc)';
      await workerApi.updateRun(run.id, {
        executor: guardType === 'browser' ? 'browser-guard' : 'manual-guard',
        prompt: `Dừng tự động thực thi (${guardType}): ${reason}`,
      });
      await workerApi.finishRun(run.id, {
        status: 'succeeded',
        output: reason,
      });
      await workerApi.blockTask(task.id, {
        reason,
        actor: workerConfig.workerName,
        createApproval: guardType === 'manual',
        approvalTitle:
          guardType === 'manual' ? `Cần thực hiện thủ công: ${task.code} – ${task.title}` : undefined,
        workerId,
      });
      log(`Phiếu ${task.code} -> BLOCKED (${reason})`);
      return;
    }

    // Direct integrated Zalo Campaign execution (replaces old browser-blocking flow)
    if (isZaloCampaignTask(task)) {
      await runZaloCampaignTask(claimedData, taskDir);
      return;
    }

    // Gửi email thật qua Kênh Email tích hợp (tài khoản Gmail đã kết nối)
    if (isEmailSendTask(task)) {
      await runEmailCampaignTask(claimedData, taskDir);
      return;
    }

    const aiConn = await workerApi
      .getAiConnections()
      .then((r) => r.data)
      .catch(() => null);
    const execLower = (task.executor || '').toLowerCase().trim();
    const geminiApiReady = Boolean(aiConn?.gemini_enabled && aiConn.gemini_api_key);
    const depBrief = dependency_outputs
      .map((d) => `### [${d.code}] ${d.title}\n${(d.output_text || '').slice(0, 1800)}`)
      .join('\n\n');

    // Video production task: AI Flow (Chrome Email Google) hoặc Gemini Veo API
    // mediaFallback: mọi AI làm ảnh/video (ChatGPT, Gemini, Flow) đều lỗi/ngắt -> Claude xử lý (luật anh Hải 12/12)
    let mediaFallback: '' | 'video' | 'image' = '';
    // Chỉ coi trình duyệt Google mới lỗi nếu GOOGLE_AI_FAILED xảy ra trong 15 phút gần nhất (để khi anh bật lại Flow và chạy lại phiếu thì không bị kẹt vĩnh viễn)
    const googleFailedBefore = logs.some(
      (l) => l.action === 'GOOGLE_AI_FAILED' && Date.now() - new Date(l.created_at).getTime() < 15 * 60_000
    );
    const googleBrowserOnline = Boolean(aiConn?.gemini_enabled && aiConn.flow_online) && !googleFailedBefore;
    if (task.task_category === 'video' || execLower === 'flow') {
      if (await executeVideoWithFlowOrVeo({ task, run, depBrief, aiConn, taskDir, skipBrowser: googleFailedBefore })) return;
      // Không bao giờ báo "100% · Xong" ảo bằng văn bản khi phiếu yêu cầu dựng file video .MP4 thật
      const noVideoReason =
        'Chưa tạo được file video .MP4 thật vì cả 3 công cụ dựng video đều chưa sẵn sàng: ' +
        '(1) AI Flow trên máy tính đang Offline (chạy Khoi-dong-SocGO.bat), ' +
        '(2) Gemini Veo API chưa mở (cần bật Set up billing trên Google AI Studio), ' +
        '(3) HappyWan AI chưa có API Key. ' +
        'Hệ thống tạm dừng phiếu (không báo 100% ảo) — anh bật 1 trong 3 công cụ rồi chạy lại phiếu nhé!';
      await workerApi.finishRun(run.id, {
        status: 'failed',
        output: noVideoReason,
        error: noVideoReason,
      });
      await workerApi.blockTask(task.id, {
        reason: noVideoReason,
        actor: workerConfig.workerName,
        createApproval: false,
        workerId,
      });
      log(`Phiếu video ${task.code} -> BLOCKED (chưa có công cụ xuất MP4 thật, không báo xong ảo)`);
      return;
    }

    // Phiếu đăng bài Fanpage Facebook chính thức qua Meta Graph API (/social/facebook):
    // Gom caption từ phiếu AI Content + file ảnh/video thật từ AI Designer / AI Video -> đẩy sang chờ duyệt mức đỏ!
    // Phiếu chỉ COMPLETED khi Facebook Publishing Engine đăng thật & xác minh permalink!
    if (execLower === 'facebook' || isFacebookPagePostTask(task)) {
      const mediaExts = /\.(png|jpe?g|webp|gif|mp4|mov|webm)(\?.*)?$/i;
      const upstreamMedia = Array.from(
        new Set(
          dependency_outputs
            .flatMap((d) => d.output_files || [])
            .filter((f: string) => mediaExts.test(f)),
        ),
      );
      const captionParts = dependency_outputs
        .filter((d) => (d.output_text || '').trim() && !(d.output_files || []).every((f: string) => mediaExts.test(f)))
        .map((d) => d.output_text.trim());
      const combinedCaption =
        captionParts.join('\n\n').trim() ||
        dependency_outputs.map((d) => d.output_text.trim()).filter(Boolean).join('\n\n') ||
        task.goal ||
        task.title;

      const hashtags = Array.from(
        new Set((combinedCaption.match(/#[\p{L}\p{N}_]+/gu) || []).slice(0, 12)),
      );
      const scheduledAt = parseScheduledTimeVn(`${task.title || ''} ${task.goal || ''}`);

      await workerApi.updateRun(run.id, {
        executor: 'facebook-api-handoff',
        prompt: `Đẩy bài Facebook lên /social/facebook cho ${task.code}`,
      });
      try {
        const fbRes = await workerApi.createFacebookPost({
          source_task_id: task.id,
          title: task.title,
          caption: combinedCaption.slice(0, 18_000),
          hashtags,
          media_urls: upstreamMedia,
          scheduled_at: scheduledAt,
        });
        const summary = `Đã đẩy bài ${fbRes.data.post.code} sang Facebook Marketing Manager (${fbRes.data.account_name}, ${upstreamMedia.length} media${scheduledAt ? `, hẹn giờ ${scheduledAt}` : ''}). Phiếu giữ trạng thái Chờ duyệt cho tới khi đăng thật lên Fanpage!`;
        await workerApi.finishRun(run.id, { status: 'succeeded', output: summary });
        log(`Phiếu Facebook ${task.code} -> Đã đẩy sang /social/facebook (${fbRes.data.post.code}), chờ duyệt & đăng thật.`);
        return;
      } catch (fbErr) {
        const errMsg = fbErr instanceof Error ? fbErr.message : String(fbErr);
        await workerApi.finishRun(run.id, { status: 'failed', output: errMsg, error: errMsg });
        await workerApi.blockTask(task.id, {
          reason: `Không đẩy được bài lên Facebook Marketing Manager: ${errMsg}`,
          actor: workerConfig.workerName,
          createApproval: false,
          workerId,
        });
        log(`Phiếu Facebook ${task.code} -> BLOCKED`, { error: errMsg });
        return;
      }
    }

    // BẮT BUỘC xuất FILE ẢNH THẬT cho mọi phiếu thiết kế hình ảnh / AI Designer (không báo xong ảo bằng text)
    const assigneeLower = (task.assignee?.name || '').toLowerCase();
    const titleGoalLower = `${task.title || ''} ${task.goal || ''}`.toLowerCase();
    const isRealImageTask =
      execLower === 'image' ||
      task.task_category === 'image' ||
      assigneeLower.includes('designer') ||
      /(thiết kế (ảnh|hình|banner|poster|visual|thumbnail)|tạo (ảnh|hình|banner|poster)|hình ảnh minh họa)/i.test(
        titleGoalLower,
      );

    if (isRealImageTask) {
      // Ưu tiên 1: Gemini Image API
      if (geminiApiReady && aiConn && aiConn.gemini_mode !== 'browser') {
        const okImg = await executeGeminiImageAndFinish({ task, run, depBrief, aiConn, taskDir });
        if (okImg) return;
      }
      // Ưu tiên 2: OpenAI Image API (gpt-image-1 / dall-e-3)
      const openaiKey = (currentSettings.direct_apis?.openai?.api_key || '').trim();
      if (openaiKey) {
        const okOpenAiImg = await executeOpenAiImageAndFinish({
          task,
          run,
          depBrief,
          openaiApiKey: openaiKey,
          taskDir,
        });
        if (okOpenAiImg) return;
      }
      // Ưu tiên 3: Chrome Gemini / Flow (Email Google)
      if (googleBrowserOnline) {
        await handoffToGoogleBrowser({
          task,
          run,
          promptSeed: `Thiết kế ảnh cho chiến dịch SocGO: ${task.title}\nMục tiêu: ${task.goal}\n${depBrief}`,
          fileSuffix: 'gemini-image-prompt',
          waitReason: aiConn?.flow_online
            ? `Chuyển sang AI Gemini (${aiConn?.flow_worker_name || 'Chrome Email Google'}) thiết kế ảnh thật.`
            : 'Chờ AI Gemini thiết kế ảnh bằng Email Google (chạy start-google-ai.bat).',
        });
        return;
      }
      // Cổng nghiệm thu cứng: KHÔNG bao giờ rơi về text-only và báo COMPLETED giả!
      const noImgReason =
        'Phiếu thiết kế hình ảnh yêu cầu xuất tệp ảnh thật (.png/.jpg), nhưng hiện chưa có Gemini Image API Key, OpenAI Image API Key hay trình duyệt Gemini/Flow đang bật. Hãy cấu hình API Key trong Cài đặt → Kết nối AI để tạo ảnh thật.';
      await workerApi.finishRun(run.id, {
        status: 'failed',
        output: noImgReason,
        error: noImgReason,
      });
      await workerApi.blockTask(task.id, {
        reason: noImgReason,
        actor: workerConfig.workerName,
        createApproval: false,
        workerId,
      });
      log(`Phiếu ảnh ${task.code} -> BLOCKED (chưa xuất được file ảnh thật, không báo xong ảo)`);
      return;
    }

    let executor = isAntigravityRole()
      ? readyClis().includes('antigravity')
        ? ('antigravity' as const)
        : null
      : mediaFallback && readyClis().includes('claude')
      ? ('claude' as const)
      : pickExecutor(task.executor, task.department?.code);
    const canFallbackViaGoogle =
      (execLower === 'gemini' || execLower === 'chatgpt' || execLower === 'codex') &&
      (geminiApiReady || googleBrowserOnline);
    if ((!executor || executor === 'image') && !canFallbackViaGoogle) {
      const reason =
        'Chưa có CLI AI nào đã đăng nhập trên máy Worker (Claude Code / Codex / Gemini). Anh vui lòng hoàn tất đăng nhập CLI để Worker thực thi.';
      await workerApi.finishRun(run.id, { status: 'failed', output: '', error: reason });
      await workerApi.releaseTask(task.id, { reason, workerId });
      return;
    }

    const isCodeTask = task.task_category === 'code' || (task.executor || '').toLowerCase() === 'antigravity';
    const repoDir = isCodeTask ? prepareRepo(task.code, taskDir) : null;
    const execCwd = repoDir || taskDir;
    const enrichedDeps = await downloadDependencyFiles(dependency_outputs, taskDir, execCwd, task.code);

    let zaloSummary = '';
    if (normalizeVi(`${task.title} ${task.goal}`).includes('zalo')) {
      try {
        const zRes = await workerApi.getZaloContext();
        const zCtx = zRes.data;
        const inputsDir = path.join(execCwd, 'inputs');
        fs.mkdirSync(inputsDir, { recursive: true });
        fs.writeFileSync(path.join(inputsDir, 'zalo-context.json'), JSON.stringify(zCtx, null, 2), 'utf8');

        const accLines = zCtx.accounts.map(
          (a) =>
            `- ${a.name} (${a.phone || a.id}): trạng thái=${a.status}, bật=${a.enabled ? 'có' : 'tắt'}, bạn bè=${a.friend_count}, đã gửi hôm nay=${a.sent_today}/${a.daily_limit}`
        );
        const friendPreview = zCtx.friends
          .slice(0, 40)
          .map((f) => `- ${f.display_name} (UID: ${f.uid}${f.phone ? `, SĐT: ${f.phone}` : ''}, TK: ${f.account_name})`)
          .join('\n');
        const campLines = zCtx.campaigns
          .slice(0, 8)
          .map(
            (c) =>
              `- ${c.code}: ${c.title} | trạng thái=${c.status} | đã gửi=${c.sent_count}/${c.target_count} (lỗi=${c.error_count})`
          )
          .join('\n');

        zaloSummary = [
          `Tài khoản Zalo đã đồng bộ (${zCtx.accounts.length}):`,
          accLines.join('\n') || '(Chưa có tài khoản)',
          `Tổng bạn bè đã đồng bộ: ${zCtx.total_friends} (file đầy đủ lưu tại inputs/zalo-context.json).`,
          friendPreview ? `Danh sách mẫu (tối đa 40/${zCtx.total_friends}):\n${friendPreview}` : '',
          campLines ? `Chiến dịch Zalo gần đây:\n${campLines}` : '',
        ]
          .filter(Boolean)
          .join('\n\n');
      } catch (zErr) {
        log('Không tải được Zalo context (bỏ qua)', { error: String(zErr) });
      }
    }

    let prompt = buildTaskExecutionPrompt(task, logs, knowledge, {
      dependencyOutputs: enrichedDeps,
      projectTasks: project_tasks,
      zaloSummary,
      relevantAssets: claimedData.relevant_assets,
    });

    if (mediaFallback) prompt += mediaFallbackNote(mediaFallback);

    // Content / phân tích giao cho Gemini (hỗ trợ cả trình duyệt Email Google lẫn Gemini API Key)
    if (execLower === 'gemini' && !mediaFallback) {
      const preferBrowser = googleBrowserOnline && aiConn?.gemini_mode !== 'api';
      if (preferBrowser) {
        await handoffToGoogleBrowser({
          task,
          run,
          promptSeed: prompt,
          fileSuffix: 'gemini-prompt',
          waitReason: aiConn?.flow_online
            ? `Chuyển sang AI Gemini (${aiConn.flow_worker_name || 'Chrome Email Google'}) xử lý.`
            : 'Chờ AI Gemini trên trình duyệt Email Google (chạy dang-nhap-google.bat + start-google-ai.bat).',
        });
        return;
      }
      if (geminiApiReady && aiConn) {
        const okText = await executeGeminiTextAndFinish({
          task,
          run,
          prompt,
          aiConn,
          taskDir,
          startedAt,
        });
        if (okText) return;
      }
    }
    if (repoDir) {
      const pushTarget = isAntigravityRole() || workerConfig.pushToMain
        ? 'build kiểm tra và tự commit/push lên main'
        : 'tự commit/push lên nhánh riêng';
      prompt +=
        `\n\n## Môi trường code\nThư mục hiện tại là mã nguồn repo ${workerConfig.gitRepo} (backend/ Express+TS, frontend/ React+Vite, worker/). ` +
        `Sửa trực tiếp các tệp cần thiết, giữ phong cách code sẵn có, KHÔNG tự git commit/push (Worker sẽ ${pushTarget} ngay sau khi bạn kết thúc — không cần ghi "chưa commit/push" trong báo cáo). ` +
        'Chạy kiểm tra build TypeScript/Vite cho phần bạn sửa, rồi tóm tắt ngắn các tệp đã sửa và kết quả build.';
    }
    // Nếu không có CLI cục bộ nhưng có thể chạy fallback ChatGPT -> Gemini / Flow:
    if (!executor && (execLower === 'chatgpt' || execLower === 'codex')) {
      const titleNormFb = normalizeVi(task.title || '');
      if (task.task_category === 'video' || (!titleNormFb.includes('kich ban') && VIDEO_INTENT_RE.test(titleNormFb))) {
        if (
          await executeVideoWithFlowOrVeo({
            task,
            run,
            depBrief,
            aiConn,
            taskDir,
            fallbackFromChatgpt: true,
            skipBrowser: googleFailedBefore,
          })
        )
          return;
      }
      if (googleBrowserOnline && aiConn?.gemini_mode !== 'api') {
        await handoffToGoogleBrowser({
          task,
          run,
          promptSeed: prompt,
          fileSuffix: 'gemini-fallback-prompt',
          waitReason: `ChatGPT gặp lỗi → tự động chuyển sang AI Gemini (${aiConn?.flow_worker_name || 'Chrome Email Google'}).`,
        });
        return;
      }
      if (geminiApiReady && aiConn) {
        const okGem = await executeGeminiTextAndFinish({
          task,
          run,
          prompt,
          aiConn,
          taskDir,
          startedAt,
          fallbackFromChatgpt: true,
        });
        if (okGem) return;
      }
    }

    if (!executor || executor === 'image') {
      const reason = 'Không có công cụ AI khả dụng để chạy phiếu công việc này.';
      await workerApi.finishRun(run.id, { status: 'failed', output: '', error: reason });
      await workerApi.releaseTask(task.id, { reason, workerId });
      return;
    }

    const quickTask = isSmallQuickTask(task);
    const chosenModel =
      executor === 'claude' ? (quickTask ? workerConfig.reviewModel : workerConfig.execModel) : workerConfig.execModel;
    const beforeFiles = new Set(listWorkspaceFiles(taskDir));
    const maxTurnsForTask = quickTask
      ? 2
      : task.department?.code === 'tech'
      ? Math.max(workerConfig.execMaxTurns, 15)
      : Math.min(workerConfig.execMaxTurns, 8);

    // Thứ tự ưu tiên: Claude trước (nếu còn hạn mức) -> Gemini -> ChatGPT (OpenAI)
    let execResult: CliRunResult;
    const claudeReadyNow =
      executor === 'claude' &&
      !cliLimitedUntil('claude') &&
      !isAiCircuitOpen('claude');

    const tryDirectFallback = async (): Promise<CliRunResult | null> => {
      if (repoDir || task.task_category === 'code') return null;
      const directRes = await tryRunDirectApi(prompt, quickTask);
      if (!directRes) return null;
      await workerApi.updateRun(run.id, { executor: directRes.label, prompt });
      return {
        ok: true,
        stdout: directRes.stdout,
        stderr: '',
        exitCode: 0,
        timedOut: false,
      };
    };

    if (!claudeReadyNow) {
      // Claude đang hết hạn mức -> nhảy thẳng sang Gemini -> ChatGPT (OpenAI) không mất công gọi Claude
      const directFirst = await tryDirectFallback();
      if (directFirst) {
        execResult = directFirst;
      } else if (executor === 'claude') {
        // Cả Claude (hết hạn tuần) lẫn Gemini/ChatGPT đều đang tạm nghỉ hồi nhịp -> KHÔNG đánh BLOCKED!
        // Trả phiếu về hàng đợi QUEUED để Worker tự chạy tiếp ngay khi Gemini hồi RPM (35s)
        execResult = {
          ok: false,
          stdout: '',
          stderr: 'Các AI đang tạm nghỉ hồi hạn mức (Claude hết hạn tuần, Gemini đang giãn nhịp RPM) — tự giữ phiếu ở hàng đợi QUEUED.',
          exitCode: 1,
          timedOut: false,
          limited: true,
        };
      } else {
        const execLabel = executor;
        await workerApi.updateRun(run.id, { executor: execLabel, prompt });
        const taskTimeoutMs = quickTask ? 65_000 : workerConfig.execTimeoutMs;
        activeByAi.set(executor, (activeByAi.get(executor) || 0) + 1);
        try {
          execResult = await runCli(executor, prompt, execCwd, taskTimeoutMs, {
            model: chosenModel,
            maxTurns: maxTurnsForTask,
          });
          if (execResult.ok) recordAiSuccess(executor);
          else recordAiFailure(executor, Boolean(execResult.limited) || /429|rate.?limit|quota|weekly limit/i.test(execResult.stderr));
        } finally {
          activeByAi.set(executor, Math.max(0, (activeByAi.get(executor) || 1) - 1));
        }
      }
    } else {
      // Claude đang sẵn sàng -> chạy Claude trước; nếu Claude báo hết hạn mức/lỗi thì lập tức chuyển Gemini -> ChatGPT
      const execLabel = executor === 'claude' ? `claude (${chosenModel})` : executor;
      await workerApi.updateRun(run.id, { executor: execLabel, prompt });
      const taskTimeoutMs = quickTask ? 65_000 : workerConfig.execTimeoutMs;
      activeByAi.set(executor, (activeByAi.get(executor) || 0) + 1);
      let claudeWasLimited = false;
      try {
        execResult = await runCli(executor, prompt, execCwd, taskTimeoutMs, {
          model: chosenModel,
          maxTurns: maxTurnsForTask,
        });
        if (execResult.ok) {
          recordAiSuccess(executor);
        } else {
          claudeWasLimited =
            Boolean(execResult.limited) || /429|rate.?limit|quota|weekly limit/i.test(execResult.stderr || execResult.stdout);
          recordAiFailure(executor, claudeWasLimited);
        }
      } finally {
        activeByAi.set(executor, Math.max(0, (activeByAi.get(executor) || 1) - 1));
      }

      if (!execResult.ok) {
        log(`Claude lỗi/hết hạn mức trên ${task.code} -> tự động chuyển ChatGPT -> Gemini`);
        const directFallback = await tryDirectFallback();
        if (directFallback) {
          execResult = directFallback;
        } else if (claudeWasLimited) {
          // Đảm bảo gắn limited=true để trả về QUEUED thay vì đánh BLOCKED oan
          execResult = { ...execResult, limited: true };
        }
      }
    }

    // Tự động chuyển AI khi CEO gọi ChatGPT / Codex gặp lỗi:
    // - Làm video -> chuyển sang AI Flow
    // - Thiết kế ảnh / Content -> chuyển sang AI Gemini (API hoặc Email Google trên Chrome)
    const isChatgptOrigin = execLower === 'chatgpt' || execLower === 'codex' || executor === 'codex';
    if (!execResult.ok && isChatgptOrigin) {
      const titleNormFb = normalizeVi(task.title || '');
      const isVideoFb =
        task.task_category === 'video' ||
        (!titleNormFb.includes('kich ban') && VIDEO_INTENT_RE.test(titleNormFb));
      if (isVideoFb) {
        log(`ChatGPT lỗi trên phiếu video ${task.code} -> tự động đổi sang AI Flow`, {
          stderr: execResult.stderr.slice(0, 120),
        });
        if (
          await executeVideoWithFlowOrVeo({
            task,
            run,
            depBrief,
            aiConn,
            taskDir,
            fallbackFromChatgpt: true,
            skipBrowser: googleFailedBefore,
          })
        )
          return;
        // Flow/Veo cũng không được -> dừng phiếu và báo rõ, không báo 100% ảo khi chưa có file MP4
        const noVideoReason =
          'Chưa tạo được file video .MP4 thật vì AI Flow (máy PC) đang Offline và Gemini Veo / HappyWan chưa kích hoạt. Anh bật 1 trong 3 công cụ dựng video rồi chạy lại phiếu nhé!';
        await workerApi.finishRun(run.id, {
          status: 'failed',
          output: noVideoReason,
          error: noVideoReason,
        });
        await workerApi.blockTask(task.id, {
          reason: noVideoReason,
          actor: workerConfig.workerName,
          createApproval: false,
          workerId,
        });
        log(`Phiếu video ${task.code} -> BLOCKED (chưa có công cụ xuất MP4 thật)`);
        return;
      }

      if (!isVideoFb && task.task_category === 'image' && geminiApiReady && aiConn) {
        log(`ChatGPT lỗi trên phiếu ảnh ${task.code} -> tự động đổi sang Gemini Image`);
        const okImg = await executeGeminiImageAndFinish({ task, run, depBrief, aiConn, taskDir });
        if (okImg) return;
      }

      // Content / Design: ưu tiên chuyển sang Gemini (Email Google Chrome nếu bật & online, hoặc Gemini API, hoặc Gemini CLI)
      if (!isVideoFb && googleBrowserOnline && aiConn?.gemini_mode !== 'api') {
        log(`ChatGPT lỗi trên phiếu ${task.code} -> tự động chuyển sang AI Gemini (trình duyệt Google)`);
        await handoffToGoogleBrowser({
          task,
          run,
          promptSeed: prompt,
          fileSuffix: 'gemini-fallback-prompt',
          waitReason: `ChatGPT gặp lỗi → tự động chuyển sang AI Gemini (${aiConn?.flow_worker_name || 'Chrome Email Google'}).`,
        });
        return;
      }

      if (!isVideoFb && geminiApiReady && aiConn) {
        log(`ChatGPT lỗi trên phiếu ${task.code} -> tự động đổi sang Gemini API`);
        const okGemini = await executeGeminiTextAndFinish({
          task,
          run,
          prompt,
          aiConn,
          taskDir,
          startedAt,
          fallbackFromChatgpt: true,
        });
        if (okGemini) return;
      }

      if (!isVideoFb && readyClis().includes('gemini')) {
        log(`ChatGPT lỗi trên phiếu ${task.code} -> tự động đổi sang Gemini CLI`);
        executor = 'gemini';
        await workerApi.updateRun(run.id, { executor: 'gemini (chatgpt fallback)' });
        execResult = await runCli('gemini', prompt, execCwd, workerConfig.execTimeoutMs, {
          model: workerConfig.execModel,
          maxTurns: maxTurnsForTask,
        });
      }
    }

    // If non-claude CLI still failed and claude is authenticated, fall back cleanly to claude sonnet
    // Phiếu code chỉ Antigravity làm: tuyệt đối không fallback sang AI khác
    if (!execResult.ok && executor !== 'claude' && executor !== 'antigravity' && readyClis().includes('claude')) {
      log(`CLI "${executor}" lỗi (${execResult.stderr.slice(0, 120)}), tự động fallback sang claude (${workerConfig.execModel})`, {
        task: task.code,
      });
      executor = 'claude';
      await workerApi.updateRun(run.id, { executor: `claude (${workerConfig.execModel} fallback)` });
      execResult = await runCli('claude', prompt, execCwd, workerConfig.execTimeoutMs, {
        model: workerConfig.execModel,
        maxTurns: maxTurnsForTask,
      });
    }

    // Claude hết hạn mức trên phiếu thường -> chuyển AI khác còn hạn mức (không áp dụng phiếu code)
    if (!execResult.ok && execResult.limited && executor !== 'antigravity' && !isCodeTask) {
      const next = pickExecutor(null, task.department?.code);
      if (next && next !== 'image' && next !== executor) {
        log(`CLI "${executor}" hết hạn mức trên phiếu ${task.code} -> chuyển sang ${next}`);
        executor = next;
        await workerApi.updateRun(run.id, { executor: `${next} (fallback hết hạn mức)` });
        execResult = await runCli(next, prompt, execCwd, workerConfig.execTimeoutMs, {
          model: next === 'claude' ? workerConfig.execModel : undefined,
          maxTurns: maxTurnsForTask,
        });
      }
    }

    // Vẫn hết hạn mức: KHÔNG chặn phiếu, trả về hàng chờ để chạy lại khi có hạn mức
    if (!execResult.ok && execResult.limited && !shuttingDown) {
      const reason = `AI ${executor} đang hết hạn mức gói — trả phiếu về hàng chờ, sẽ tự chạy lại khi có hạn mức.`;
      await workerApi.finishRun(run.id, { status: 'failed', output: execResult.stdout, error: execResult.stderr.slice(0, 500) });
      await workerApi.releaseTask(task.id, { reason, workerId });
      log(`Phiếu ${task.code}: ${reason}`);
      return;
    }

    if (!execResult.ok && repoDir) {
      // Không để mất phần code đang làm dở: lưu vào nhánh ai/<mã>-dang-do để lần sau làm tiếp
      const wip = saveWipBranch(repoDir, task.code, task.title);
      if (wip) execResult = { ...execResult, stderr: `${execResult.stderr}\n${wip}`.trim() };
    }

    if (!execResult.ok) {
      const errDetail = execResult.stderr || execResult.stdout.slice(0, 300);
      const errMsg = execResult.timedOut
        ? `Quá thời gian thực thi tối đa (${Math.round(workerConfig.execTimeoutMs / 60000)} phút).`
        : errDetail || `CLI ${executor} thoát với mã ${execResult.exitCode}`;
      await workerApi.finishRun(run.id, {
        status: 'failed',
        output: execResult.stdout,
        error: errMsg,
      });
      await workerApi.blockTask(task.id, {
        reason: `Thực thi bằng ${executor} thất bại: ${errMsg}`,
        actor: workerConfig.workerName,
        createApproval: true,
        workerId,
      });
      log(`Phiếu ${task.code} thất bại -> BLOCKED`, { errMsg });
      return;
    }

    if (repoDir) {
      const pushNote = commitAndPushRepo(repoDir, task.code, task.title);
      execResult = {
        ...execResult,
        stdout: `${execResult.stdout}\n\n---\n[Ghi chú tự động từ SocGO Worker sau khi AI kết thúc]\n${pushNote}`,
      };
    }

    const execSec = Math.round((Date.now() - startedAt) / 1000);
    const outputFile = path.join(taskDir, `${task.code}-output-v${run.attempt}.md`);
    fs.writeFileSync(outputFile, execResult.stdout || '(Không có nội dung text)', 'utf8');

    // Nếu phiếu yêu cầu xuất PDF mà AI chạy Direct API (chỉ trả text) chưa tạo tệp .pdf -> tự động render file PDF thật ngay!
    const existingAfter = listWorkspaceFiles(taskDir).filter((f) => !beforeFiles.has(f));
    const hasPdfAlready = existingAfter.some((f) => /\.pdf$/i.test(f));
    if (!hasPdfAlready && shouldAutoExportPdf(task) && (execResult.stdout || '').trim().length > 20) {
      try {
        const slug = makePdfSlug(task.title || task.code);
        const pdfPath = path.join(taskDir, `${task.code}-${slug}.pdf`);
        await exportMarkdownToPdf({
          title: task.title || task.code,
          subtitle: `${task.code}${task.project?.name ? ` · ${task.project.name}` : ''}`,
          markdown: execResult.stdout,
          outPath: pdfPath,
          landscape16x9: wantsLandscape16x9(task),
        });
        log(`Đã tự động xuất file PDF thật cho ${task.code}`, { pdf: path.basename(pdfPath) });
      } catch (pdfErr) {
        log(`Tự động xuất PDF lỗi cho ${task.code}`, { err: String(pdfErr) });
      }
    }

    let afterFiles = listWorkspaceFiles(taskDir).filter((f) => !beforeFiles.has(f));
    const hasPdfOutput = afterFiles.some((f) => /\.pdf$/i.test(f));
    const wantsMdExplicitly = /\b(markdown|\.md\b|file\s+md)\b/i.test(
      `${task.title || ''} ${task.goal || ''} ${task.expected_output || ''}`
    );
    // Khi đã xuất được file PDF thì mặc định ẩn tệp .md thô khỏi danh sách đính kèm gửi Giám đốc
    if (hasPdfOutput && !wantsMdExplicitly) {
      afterFiles = afterFiles.filter((f) => path.resolve(f) !== path.resolve(outputFile));
    }

    let uploadedNames: string[] = [];
    try {
      const uploaded = await workerApi.uploadWorkspaceFiles(afterFiles);
      // Ưu tiên lưu đầy đủ URL (/uploads/...) để khung chat CEO hiện thẻ Xem & Tải PDF ngay lập tức
      uploadedNames = uploaded.map((u) => u.url || u.name);
    } catch (upErr) {
      log('Upload file kết quả lỗi', { task: task.code, err: String(upErr) });
      uploadedNames = afterFiles.map((f) => path.basename(f));
    }

    await workerApi.finishRun(run.id, {
      status: 'succeeded',
      output: execResult.stdout,
    });

    const submitted = await workerApi.submitTaskOutput(task.id, {
      text: execResult.stdout || 'Đã hoàn thành và đính kèm tệp kết quả.',
      files: uploadedNames,
      actor: task.assignee?.name || executor,
      workerId,
    });

    // Bước A: Tự nghiệm thu nhanh (Auto-Pass) cho việc nhỏ autonomy=green có đầu ra rõ ràng -> tiết kiệm 50% thời gian & quota
    const canAutoPassQuick =
      quickTask &&
      task.autonomy === 'green' &&
      !repoDir &&
      (execResult.stdout || '').trim().length >= 30;

    if (canAutoPassQuick) {
      await workerApi.reviewTask(task.id, {
        pass: true,
        note: `Tự nghiệm thu nhanh việc nhỏ đạt chuẩn (hoàn thành trong ${execSec}s).`,
        actor: 'Auto-Pass Fast Check',
        requeueOnRework: false,
        output_hash: submitted.output_hash,
        run_id: submitted.run_id || run.id,
        attempt: submitted.attempt ?? run.attempt,
        runOk: true,
      });
      log(`Nghiệm thu nhanh (Auto-Pass) ${task.code}: ĐẠT -> CEO_REVIEW`, { execSec });
    } else {
      // Fast review step using Claude Haiku (có dự phòng tự động sang OpenAI / Gemini Direct API nếu Claude hết token)
      const reviewerCli = pickReviewer();
      if (reviewerCli || hasAnyDirectApiReady()) {
        const revStart = Date.now();
        const reviewModel = reviewerCli === 'claude' ? workerConfig.reviewModel : undefined;
        let revActorLabel = reviewerCli
          ? `AI Reviewer (${reviewerCli}${reviewModel ? `/${reviewModel}` : ''})`
          : 'AI Reviewer (Direct API)';
        log(`Chạy kiểm tra nhanh phiếu ${task.code}`, {
          reviewerCli: reviewerCli || 'direct-api',
          model: reviewModel || 'default',
          execSec,
        });
        const reviewPrompt = buildReviewPrompt(task, execResult.stdout, uploadedNames, {
          isCodeTask: Boolean(repoDir),
          execSec,
        });
        let revRes: CliRunResult = reviewerCli
          ? await runCli(reviewerCli, reviewPrompt, taskDir, workerConfig.reviewTimeoutMs, {
              model: reviewModel,
              maxTurns: workerConfig.reviewMaxTurns,
            })
          : { ok: false, stdout: '', stderr: 'No CLI reviewer', exitCode: 1, timedOut: false };

        if (!revRes.ok && hasAnyDirectApiReady()) {
          const directRev = await tryRunDirectApi(reviewPrompt, true);
          if (directRev) {
            revActorLabel = `AI Reviewer (${directRev.label})`;
            revRes = { ok: true, stdout: directRev.stdout, stderr: '', exitCode: 0, timedOut: false };
          }
        }
        const revSec = Math.round((Date.now() - revStart) / 1000);
        const parsedRev = extractJson<{
          pass?: boolean;
          note?: string;
          lesson?: { title?: string; content?: string; tags?: string[]; kind?: string };
        }>(revRes.stdout);

        // Step 07.1 (F04): NEVER pass if Reviewer run failed, timed out, or boolean pass is missing!
        const hasValidVerdict = typeof parsedRev?.pass === 'boolean';
        const pass = Boolean(revRes.ok && !revRes.timedOut && hasValidVerdict && parsedRev?.pass === true);
        const note =
          parsedRev?.note ||
          (pass
            ? `${revActorLabel} xác nhận đạt tiêu chí.`
            : revRes.timedOut
            ? 'AI Reviewer quá thời gian kiểm tra (3 phút) — không thể nghiệm thu ĐẠT.'
            : !revRes.ok
            ? `${revActorLabel} gặp lỗi thực thi (exit=${revRes.exitCode}) — giữ phiếu chưa đạt.`
            : !hasValidVerdict
            ? `${revActorLabel} không trả về kết luận hợp lệ (thiếu boolean pass hoặc sai cấu trúc JSON) — giữ phiếu chưa đạt.`
            : revRes.stdout.slice(0, 400));

        await workerApi.reviewTask(task.id, {
          pass,
          note,
          actor: revActorLabel,
          requeueOnRework: true,
          output_hash: submitted.output_hash,
          run_id: submitted.run_id || run.id,
          attempt: submitted.attempt ?? run.attempt,
          runOk: revRes.ok,
          timedOut: revRes.timedOut,
          // Tự học: gửi bài học cả khi đạt lẫn khi trượt (lỗi / chậm / kinh nghiệm)
          lesson:
            parsedRev?.lesson?.title && parsedRev?.lesson?.content
              ? {
                  title: parsedRev.lesson.title,
                  content: parsedRev.lesson.content,
                  tags: parsedRev.lesson.tags || ['worker'],
                  kind: !pass
                    ? 'error'
                    : parsedRev.lesson.kind === 'speed'
                    ? 'speed'
                    : 'success',
                }
              : undefined,
        });
        log(`Nghiệm thu ${task.code}: ${pass ? 'ĐẠT -> CEO_REVIEW' : 'KHÔNG ĐẠT -> REWORK'}`, {
          execSec,
          revSec,
          totalSec: Math.round((Date.now() - startedAt) / 1000),
          note: note.slice(0, 140),
        });
      }
    }
    consecutiveErrorsByTask.delete(task.id);
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    const errCount = (consecutiveErrorsByTask.get(task.id) || 0) + 1;
    consecutiveErrorsByTask.set(task.id, errCount);
    const isClient4xx = /\bHTTP\s+4\d\d\b|\b400\b|\b404\b|\b422\b|Không tìm thấy nhóm Zalo|INVALID_ZALO_MESSAGE_CONTENT|NO_DIRECTORY_ZALO_TARGETS|NO_ZALO_GROUP_MEMBERS/i.test(
      errMsg
    );
    log(`Lỗi không mong muốn khi xử lý phiếu ${task.code} (lần ${errCount})`, {
      error: errMsg,
      isClient4xx,
    });
    if (isClient4xx || errCount >= 3) {
      consecutiveErrorsByTask.delete(task.id);
      await workerApi.finishRun(run.id, { status: 'failed', output: errMsg, error: errMsg }).catch(() => {});
      await workerApi
        .blockTask(task.id, {
          reason: isClient4xx
            ? errMsg
            : `Phiếu gặp lỗi liên tiếp ${errCount} lần nên tạm dừng để tránh lặp vô hạn: ${errMsg}`,
          actor: workerConfig.workerName,
          createApproval: false,
          workerId,
        })
        .catch(() => {});
    } else {
      await workerApi
        .releaseTask(task.id, {
          reason: `Lỗi tạm thời (lần ${errCount}/3): ${errMsg}`,
          workerId,
        })
        .catch(() => {});
    }
  } finally {
    activeTasks.delete(task.id);
    recentlyHandledTasks.set(task.id, Date.now());
    for (const [tid, ts] of recentlyHandledTasks) {
      if (Date.now() - ts > 60_000) recentlyHandledTasks.delete(tid);
    }
    await sendHeartbeat().catch(() => {});
    // Immediately try to claim next eligible task when a slot frees up!
    if (!shuttingDown) {
      setTimeout(() => void pollTick(), 250);
    }
  }
}

async function pollTick() {
  if (pollInProgress || shuttingDown) return;
  pollInProgress = true;
  try {
    refreshToolsIfStale(false);
    await sendHeartbeat();

    if (!currentSettings.worker_enabled) {
      return;
    }

    // Launch Auto-CEO and CEO Batch Review concurrently if idle
    if (!isAntigravityRole()) {
      void handleAutoCeo();
      void handleCeoBatchReview();
    }

    // Claim up to max_concurrency eligible tasks atomically and run each in its own child process
    // Máy Antigravity dùng CHUNG 1 bản repo (_repo): chỉ chạy 1 phiếu code một lúc, tránh trộn code 2 phiếu vào nhau.
    const maxConcurrency = effectiveMaxConcurrency();
    // Mọi AI (kể cả Direct API OpenAI/Gemini) đều đang nghỉ hồi hạn mức: không nhận phiếu mới, chờ tới khi hồi
    if (!isAntigravityRole() && !hasAnyTextAiAvailableNow()) return;
    while (activeTasks.size < maxConcurrency && !shuttingDown) {
      const claudeCanDoCode =
        !cliLimitedUntil('claude') && !isAiCircuitOpen('claude') && readyClis().includes('claude');
      const claimed = await workerApi.claimTask(
        workerId,
        workerConfig.autoExternal,
        workerConfig.autoExternalCode && Boolean(workerConfig.githubToken),
        isAntigravityRole(),
        // Chỉ nhận fallback phiếu code trên VPS khi Claude còn hạn mức; nếu Claude đang hết hạn thì bỏ qua phiếu code để không nghẽn hàng đợi ChatGPT/Gemini
        !isAntigravityRole() && workerConfig.codeFallback && Boolean(workerConfig.githubToken) && claudeCanDoCode
      );
      if (!claimed.data) break;
      const { task } = claimed.data;
      const lastHandled = recentlyHandledTasks.get(task.id) || 0;
      if (activeTasks.has(task.id)) break;
      if (Date.now() - lastHandled < 15_000) {
        // claimTask đã chuyển trạng thái DB sang IN_PROGRESS -> BẮT BUỘC trả về QUEUED trước khi thoát vòng lặp để tránh treo mồ côi
        await workerApi
          .releaseTask(task.id, {
            reason: 'Phiếu vừa được trả về hàng đợi để giãn nhịp, tự động chờ lượt chạy kế tiếp.',
            workerId,
          })
          .catch(() => {});
        break;
      }
      activeTasks.set(task.id, task.code);
      void runClaimedTask(claimed.data);
    }
  } catch (err) {
    log('Lỗi trong vòng poll', { error: err instanceof Error ? err.message : String(err) });
  } finally {
    pollInProgress = false;
  }
}

async function gracefulShutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  log(`Nhận tín hiệu ${signal}, dừng Worker và toàn bộ tiến trình CLI con...`, {
    releasingTasks: Array.from(activeTasks.values()),
  });
  killAllActiveCliProcesses();
  try {
    if (currentCeoMessageId) {
      await workerApi.releaseCeoMessage(currentCeoMessageId).catch(() => {});
      currentCeoMessageId = null;
    }
    const taskIds = Array.from(activeTasks.keys());
    for (const tid of taskIds) {
      await workerApi
        .releaseTask(tid, {
          reason: `Worker dừng (${signal}) — trả phiếu về QUEUED an toàn.`,
          workerId,
        })
        .catch(() => {});
    }
    activeTasks.clear();
    if (workerId) {
      await workerApi
        .heartbeat(workerId, { status: 'offline', currentTaskId: null, currentTaskIds: [] })
        .catch(() => {});
    }
  } catch {
    // best-effort
  }
  process.exit(0);
}

async function main() {
  fs.mkdirSync(workerConfig.workspaceDir, { recursive: true });
  if (installCodexAuthFromEnv()) log('Đã nạp phiên đăng nhập Codex (ChatGPT) từ CODEX_AUTH_B64');
  refreshToolsIfStale(true);
  log('Phát hiện công cụ CLI', {
    tools: detectedTools.map((t) => ({
      name: t.name,
      installed: t.installed,
      version: t.version,
      authenticated: t.authenticated,
    })),
    execModel: workerConfig.execModel,
    reviewModel: workerConfig.reviewModel,
    execTimeoutMin: Math.round(workerConfig.execTimeoutMs / 60000),
    reviewTimeoutMin: Math.round(workerConfig.reviewTimeoutMs / 60000),
    execMaxTurns: workerConfig.execMaxTurns,
  });

  const reg = await workerApi.register(workerConfig.workerName, installedToolLabels());
  workerId = reg.data.id;
  currentSettings = {
    ...reg.settings,
    max_concurrency: Math.min(10, Math.max(1, Number(reg.settings.max_concurrency) || 3)),
  };
  log(`Đã đăng ký Worker "${workerConfig.workerName}" thành công`, {
    workerId,
    worker_enabled: currentSettings.worker_enabled,
    auto_ceo: currentSettings.auto_ceo,
    max_concurrency: effectiveMaxConcurrency(),
    workspace: workerConfig.workspaceDir,
  });

  process.on('SIGINT', () => void gracefulShutdown('SIGINT'));
  process.on('SIGTERM', () => void gracefulShutdown('SIGTERM'));

  // Heartbeat loop (30s)
  setInterval(() => {
    if (shuttingDown) return;
    refreshToolsIfStale(false);
    sendHeartbeat().catch((err) => log('Heartbeat lỗi', { error: String(err) }));
  }, workerConfig.heartbeatIntervalMs);

  // Poll loop (5s)
  setInterval(() => {
    void pollTick();
  }, workerConfig.pollIntervalMs);

  // Periodic CEO health monitor check (polls due flag every 60s without spending LLM tokens unless incident found)
  setInterval(() => {
    void handlePeriodicMonitor();
  }, 60_000);
  setTimeout(() => void handlePeriodicMonitor(), 10_000);

  // Tự động dọn file tạm cũ hơn 7 ngày trong worker-workspace (chạy sau 15s và mỗi 6 giờ)
  setTimeout(() => cleanupOldWorkspaceDirs(7), 15_000);
  setInterval(() => {
    if (!shuttingDown) cleanupOldWorkspaceDirs(7);
  }, 6 * 3600_000);

  // Immediate first tick
  await pollTick();
}

main().catch((err) => {
  console.error('[WORKER FATAL]', err);
  process.exit(1);
});
