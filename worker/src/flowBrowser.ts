/**
 * Bộ trình duyệt Google AI trên máy anh Hải (1 lần đăng nhập Email Google dùng chung cho cả Gemini Web & AI Flow).
 *
 * Cách chạy (Windows):
 *   dang-nhap-google.bat  -> mở Chrome riêng của SocGO (mở sẵn Gemini & Google Flow) để anh đăng nhập Email Google 1 lần
 *   start-google-ai.bat   -> chạy worker nhận phiếu Content/Ảnh (Gemini) và Video (AI Flow) qua Chrome đã đăng nhập
 */
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { workerConfig } from './config.js';
import { workerApi } from './api.js';
import { detectInstalledTools, runCli } from './cliRunner.js';
import { runFlowDirectMcpAgent } from './flowDirectAgent.js';

const PROFILE_DIR = (process.env.FLOW_PROFILE_DIR || path.join(workerConfig.workspaceDir, 'google-ai-profile')).trim();
const JOBS_DIR = path.join(workerConfig.workspaceDir, 'google-ai-jobs');
const BROWSER = (process.env.FLOW_BROWSER || (process.platform === 'linux' ? 'chromium' : 'chrome')).trim();
const BROWSER_EXECUTABLE = (process.env.FLOW_BROWSER_EXECUTABLE || '').trim();
const NO_SANDBOX = ['1', 'true', 'yes'].includes(String(process.env.FLOW_NO_SANDBOX || '').toLowerCase());
const MCP_COMMAND = (process.env.FLOW_MCP_COMMAND || '').trim();
// Dùng thẳng Chrome đang mở của anh Hải (đã đăng nhập Flow/Gemini) qua tiện ích "Playwright MCP Bridge".
// Mặc định bật trên Windows; tắt bằng FLOW_USE_EXTENSION=0.
const USE_EXTENSION = !['0', 'false', 'no'].includes(String(process.env.FLOW_USE_EXTENSION ?? (process.platform === 'win32' ? '1' : '0')).toLowerCase());
const JOB_TIMEOUT_MS = Number(process.env.FLOW_JOB_TIMEOUT_MS || 20 * 60_000);
const MODEL = (process.env.FLOW_MODEL || workerConfig.execModel || 'sonnet').trim();
const NAME = (process.env.FLOW_WORKER_NAME || `${workerConfig.workerName}-GoogleAI`).trim();

function log(msg: string) {
  const t = new Date().toLocaleTimeString('vi-VN');
  console.log(`[${t}] [GOOGLE-AI] ${msg}`);
}

interface ClaimedGoogleTask {
  task: {
    id: string;
    code: string;
    title: string;
    goal: string;
    inputs: string;
    expected_output: string;
    acceptance_criteria: string;
  };
  runId: string;
  provider: 'flow' | 'gemini';
  task_kind: 'video' | 'image' | 'content';
  flow_url: string;
  dependency_outputs: { code: string; title: string; output_text: string }[];
}

type ClaimResult = ClaimedGoogleTask | { wait_reason: string } | null;

async function claimNextTask(): Promise<ClaimResult> {
  const res = await fetch(`${workerConfig.apiUrl}/worker/flow/claim`, {
    method: 'POST',
    headers: { 'x-worker-token': workerConfig.workerToken, 'content-type': 'application/json' },
    body: JSON.stringify({ workerName: NAME }),
    signal: AbortSignal.timeout(60_000),
  });
  const json = (await res.json().catch(() => ({}))) as {
    data?: ClaimResult;
    error?: { message?: string };
  };
  if (!res.ok) throw new Error(json?.error?.message || `HTTP ${res.status}`);
  return json.data ?? null;
}

async function reportResult(
  taskId: string,
  payload: { ok: boolean; files?: string[]; need_login?: boolean; error?: string; summary?: string; runId?: string }
) {
  const res = await fetch(`${workerConfig.apiUrl}/worker/flow/jobs/${taskId}/result`, {
    method: 'POST',
    headers: { 'x-worker-token': workerConfig.workerToken, 'content-type': 'application/json' },
    body: JSON.stringify({ ...payload, workerName: NAME }),
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) {
    const t = await res.text().catch(() => '');
    throw new Error(`Báo kết quả Google AI lỗi HTTP ${res.status}: ${t.slice(0, 200)}`);
  }
}

// Trình duyệt đã đăng nhập sẵn Email Google. Trang Flow/Gemini thường vẫn hiện nút "Sign in"/"Create with Google Flow"
// riêng của trang: bấm vào sẽ ra trang chọn tài khoản Google đã đăng nhập — chỉ cần bấm chọn tài khoản, không phải nhập mật khẩu.
const LOGIN_RULE_LINES = [
  '2. ĐĂNG NHẬP: Trình duyệt ĐÃ đăng nhập sẵn Email Google của anh Hải. Trang Flow/Gemini có thể vẫn hiện trang giới thiệu hoặc nút "Sign in" / "Đăng nhập" / "Create with Google Flow" / "Get started" của riêng trang: hãy BẤM nút đó để vào công cụ.',
  '   - Nếu hiện trang chọn tài khoản Google ("Choose an account" / "Chọn tài khoản") có sẵn email: BẤM chọn email đó, bấm Continue/Tiếp tục/Allow/Đồng ý nếu được hỏi, rồi làm tiếp.',
  '   - Nếu hiện hộp thoại điều khoản/chào mừng (Terms, Welcome, Got it, Agree): bấm đồng ý/đóng rồi làm tiếp.',
  '   - CHỈ trả need_login=true khi trang bắt GÕ email hoặc mật khẩu (ô nhập "Email or phone" / "Enter your password") hoặc bắt xác minh 2 bước. KHÔNG tự nhập mật khẩu. Khi đó chụp ảnh màn hình "can-dang-nhap.png" và ghi rõ đang thấy gì vào trường "error".',
];

function buildBrowserPrompt(c: ClaimedGoogleTask, outDir: string): string {
  const depText = c.dependency_outputs
    .map((d) => `- [${d.code}] ${d.title}: ${d.output_text.slice(0, 1200)}`)
    .join('\n');

  const commonHeader = [
    'Bạn là nhân viên AI Marketing của công ty SocGO. Bạn thao tác trên trình duyệt Chrome đã đăng nhập sẵn Email Google của anh Hải bằng các công cụ trình duyệt (Playwright MCP).',
    `PHIẾU CÔNG VIỆC: ${c.task.code} — ${c.task.title}`,
    `MỤC TIÊU: ${c.task.goal || c.task.title}`,
    c.task.inputs ? `ĐẦU VÀO: ${c.task.inputs}` : '',
    depText ? `KỊCH BẢN / TÀI LIỆU TỪ PHIẾU TRƯỚC:\n${depText}` : '',
    `ĐẦU RA KỲ VỌNG: ${c.task.expected_output || 'Hoàn thành đúng yêu cầu thương hiệu SocGO'}`,
  ]
    .filter(Boolean)
    .join('\n');

  if (c.provider === 'gemini' && c.task_kind === 'content') {
    return [
      commonHeader,
      '',
      'CÁC BƯỚC THỰC HIỆN TRÊN GEMINI WEB:',
      `1. Mở ${c.flow_url}. Chụp snapshot kiểm tra trạng thái.`,
      ...LOGIN_RULE_LINES,
      '3. Tạo cuộc trò chuyện mới (New chat), dán yêu cầu viết nội dung đầy đủ bằng tiếng Việt chuẩn thương hiệu SocGO vào ô chat và gửi.',
      '4. Chờ Gemini trả lời xong hoàn toàn (nút stop hết quay / nội dung đầy đủ hiện ra), đọc toàn bộ câu trả lời của Gemini và chụp ảnh màn hình "ket-qua.png".',
      '5. Đưa TOÀN BỘ nội dung bài viết/kịch bản Gemini vừa tạo vào trường "summary" của dòng JSON cuối cùng (escape newline thành \\n).',
      '',
      'Dòng CUỐI CÙNG của câu trả lời PHẢI đúng mẫu JSON 1 dòng:',
      'KET_QUA: {"ok": true, "need_login": false, "summary": "<toàn bộ nội dung Gemini tạo>", "error": ""}',
    ].join('\n');
  }

  if (c.provider === 'gemini' && c.task_kind === 'image') {
    return [
      commonHeader,
      '',
      'CÁC BƯỚC THIẾT KẾ ẢNH TRÊN GEMINI WEB:',
      `1. Mở ${c.flow_url}. Chụp snapshot kiểm tra trạng thái.`,
      ...LOGIN_RULE_LINES,
      '3. Tạo chat mới (New chat), chọn công cụ Tạo hình ảnh / Imagen (nếu có) và nhập prompt yêu cầu thiết kế ảnh chuyên nghiệp (bám sát màu thương hiệu SocGO xanh dương #2563EB và cam #F97316, chữ rõ nét không lỗi dấu).',
      '4. Đợi ảnh render xong, bấm tải ảnh về thư mục tải xuống và chụp ảnh màn hình "ket-qua.png".',
      `5. Đảm bảo tệp ảnh/screenshot lưu trong ${outDir}.`,
      '',
      'Dòng CUỐI CÙNG của câu trả lời PHẢI đúng mẫu JSON 1 dòng:',
      'KET_QUA: {"ok": true, "need_login": false, "summary": "Đã thiết kế xong ảnh bằng Gemini Web", "error": ""}',
    ].join('\n');
  }

  // Video qua AI Flow (hoặc Gemini Video)
  return [
    commonHeader,
    '',
    `CÁC BƯỚC TẠO VIDEO TRÊN ${c.provider === 'gemini' ? 'GEMINI' : 'AI FLOW'}:`,
    `1. Mở trang ${c.flow_url}. Chụp snapshot để kiểm tra trạng thái.`,
    ...LOGIN_RULE_LINES,
    '3. Tạo dự án mới (bấm nút "+ Dự án mới" / "New project" / "Create"), nhập prompt mô tả cảnh quay sắc nét (bằng tiếng Anh chuẩn điện ảnh, kèm chi tiết thương hiệu SocGO) dựa trên MỤC TIÊU & KỊCH BẢN ở trên.',
    '4. Bấm Generate / Tạo video và KIÊN NHẪN chờ video render xong (dùng browser_wait_for 20 giây rồi browser_snapshot, lặp lại tới khi thấy video phát được — KHÔNG thoát sớm khi video đang render).',
    `5. Khi video đã xong, BẮT BUỘC bấm nút Download / Tải xuống file .mp4 lưu vào ${outDir} (hoặc thư mục Downloads), đợi tải xong rồi mới kết luận ok=true. TUYỆT ĐỐI KHÔNG trả ok=true nếu chưa tải được file .mp4 thật!`,
    '',
    'Dòng CUỐI CÙNG của câu trả lời PHẢI đúng mẫu JSON 1 dòng:',
    'KET_QUA: {"ok": true, "need_login": false, "summary": "Đã tạo video thành công", "error": ""}',
  ].join('\n');
}

function parseResult(stdout: string): { ok: boolean; need_login?: boolean; summary?: string; error?: string } | null {
  const lines = stdout.split(/\r?\n/).filter((l) => l.includes('KET_QUA:'));
  const last = lines[lines.length - 1];
  if (!last) return null;
  const jsonPart = last.slice(last.indexOf('KET_QUA:') + 8).trim().replace(/^`+|`+$/g, '');
  try {
    const r = JSON.parse(jsonPart);
    return {
      ok: Boolean(r.ok),
      need_login: Boolean(r.need_login),
      summary: typeof r.summary === 'string' ? r.summary : '',
      error: typeof r.error === 'string' ? r.error : '',
    };
  } catch {
    return null;
  }
}

function collectMediaOutputs(dir: string, sinceMs?: number): string[] {
  const found: { f: string; t: number }[] = [];
  if (fs.existsSync(dir)) {
    const walk = (d: string) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) walk(p);
        else if (/\.(mp4|mov|webm|png|jpe?g)$/i.test(e.name)) {
          try {
            const st = fs.statSync(p);
            if (st.size > 100) found.push({ f: p, t: st.mtimeMs });
          } catch {
            // ignore
          }
        }
      }
    };
    walk(dir);
  }
  // Chrome khi bấm nút Download trên Google Flow có thể lưu vào thư mục Downloads của người dùng -> tự động gom nếu mới tạo trong phiên chạy này
  if (sinceMs) {
    const dlDir = path.join(os.homedir(), 'Downloads');
    if (fs.existsSync(dlDir)) {
      try {
        for (const e of fs.readdirSync(dlDir, { withFileTypes: true })) {
          if (e.isFile() && /\.(mp4|mov|webm)$/i.test(e.name)) {
            const p = path.join(dlDir, e.name);
            const st = fs.statSync(p);
            if (st.size > 10_000 && st.mtimeMs >= sinceMs) found.push({ f: p, t: st.mtimeMs });
          }
        }
      } catch {
        // ignore
      }
    }
  }
  found.sort((a, b) => b.t - a.t);
  return found.slice(0, 5).map((x) => x.f);
}

// ---- Chống lỗi "Browser is already in use for <profile>" ----
// Nguyên nhân: Chromium cũ (mở để đăng nhập qua noVNC, hoặc còn sót sau lần chạy trước bị timeout)
// vẫn giữ profile, hoặc file khoá SingletonLock còn sót sau khi container khởi động lại (hostname đổi).
const LOCK_FILES = ['SingletonLock', 'SingletonSocket', 'SingletonCookie', 'lockfile'];

function profileProcessPids(): number[] {
  const target = path.resolve(PROFILE_DIR);
  if (process.platform === 'win32') {
    try {
      const escaped = target.replace(/'/g, "''");
      const out = execFileSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-Command',
          `Get-CimInstance Win32_Process -Filter "Name='chrome.exe' OR Name='msedge.exe'" | Where-Object { $_.CommandLine -like '*${escaped}*' } | Select-Object -ExpandProperty ProcessId`,
        ],
        { encoding: 'utf8', timeout: 8_000, windowsHide: true }
      );
      return out
        .split(/\r?\n/)
        .map((s) => Number(s.trim()))
        .filter((n) => Number.isInteger(n) && n > 0 && n !== process.pid);
    } catch {
      return [];
    }
  }
  if (process.platform !== 'linux') return [];
  const pids: number[] = [];
  for (const name of fs.readdirSync('/proc')) {
    const pid = Number(name);
    if (!Number.isInteger(pid) || pid === process.pid) continue;
    let cmd = '';
    try {
      cmd = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').replace(/\0/g, ' ');
    } catch {
      continue;
    }
    if (cmd.includes(target) && /chrom|playwright|mcp-server/i.test(cmd)) pids.push(pid);
  }
  return pids;
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function releaseBrowserProfile(reason: string): Promise<void> {
  let pids = profileProcessPids();
  if (pids.length > 0) {
    log(`${reason}: tắt ${pids.length} tiến trình trình duyệt đang giữ profile (${pids.join(', ')}).`);
    for (const pid of pids) {
      try { process.kill(pid, 'SIGTERM'); } catch { /* đã tắt */ }
    }
    for (let i = 0; i < 20 && pids.some(isAlive); i++) await new Promise((r) => setTimeout(r, 250));
    pids = pids.filter(isAlive);
    for (const pid of pids) {
      try { process.kill(pid, 'SIGKILL'); } catch { /* đã tắt */ }
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  for (const f of LOCK_FILES) {
    const p = path.join(PROFILE_DIR, f);
    try {
      fs.lstatSync(p);
    } catch {
      continue;
    }
    try {
      fs.rmSync(p, { force: true });
      log(`Đã xoá file khoá cũ ${f} trong profile Google.`);
    } catch {
      /* Windows: file đang bị trình duyệt khác giữ */
    }
  }
}

function isProfileInUseError(text: string): boolean {
  return /already in use|ProcessSingleton|profile appears to be in use|SingletonLock/i.test(text);
}

const failedTaskCooldown = new Map<string, { count: number; until: number }>();

async function runJob(c: ClaimedGoogleTask): Promise<void> {
  const prevFail = failedTaskCooldown.get(c.task.id);
  if (prevFail && prevFail.count >= 2 && Date.now() < prevFail.until) {
    const mins = Math.ceil((prevFail.until - Date.now()) / 60_000);
    log(`Phiếu ${c.task.code} đã lỗi liên tiếp ${prevFail.count} lần — tạm nghỉ ${mins} phút để tránh đóng/mở Chrome liên tục.`);
    await reportResult(c.task.id, {
      ok: false,
      error: `Phiếu ${c.task.code} đã thử chạy AI Flow ${prevFail.count} lần chưa thành công — tạm dừng để tránh đóng/mở trình duyệt lặp lại.`,
      runId: c.runId,
    });
    return;
  }
  const jobStartedAt = Date.now();
  const jobDir = path.join(JOBS_DIR, c.task.id);
  const outDir = path.join(jobDir, 'out');
  fs.mkdirSync(outDir, { recursive: true });
  log(`Nhận phiếu ${c.task.code} -> ${c.provider === 'gemini' ? 'Gemini Web' : 'AI Flow'} (${c.task_kind})`);

  const mcpArgs: string[] = [];
  if (!MCP_COMMAND) {
    mcpArgs.push('-y', '@playwright/mcp@latest');
  }
  if (USE_EXTENSION) {
    mcpArgs.push('--extension', '--output-dir', outDir);
  } else {
    mcpArgs.push('--browser', BROWSER, '--user-data-dir', PROFILE_DIR, '--output-dir', outDir);
  }
  if (!USE_EXTENSION && BROWSER_EXECUTABLE) {
    mcpArgs.push('--executable-path', BROWSER_EXECUTABLE);
  }
  if (!USE_EXTENSION && NO_SANDBOX) {
    mcpArgs.push('--no-sandbox');
  }

  const mcpConfig = {
    mcpServers: {
      playwright: {
        command: MCP_COMMAND || 'npx',
        args: mcpArgs,
      },
    },
  };
  const mcpFile = path.join(jobDir, 'mcp.json');
  fs.writeFileSync(mcpFile, JSON.stringify(mcpConfig, null, 2), 'utf8');

  const aiConn = await workerApi
    .getAiConnections()
    .then((r) => r.data)
    .catch(() => null);
  const preferClaude = (process.env.FLOW_ENGINE || '').toLowerCase() === 'claude';
  const hasOpenAiDirect = Boolean(aiConn?.openai_api_key);

  const runOnce = async () => {
    const prompt = buildBrowserPrompt(c, outDir);
    if (hasOpenAiDirect && !preferClaude) {
      return runFlowDirectMcpAgent({
        prompt,
        mcpCommand: MCP_COMMAND || 'npx',
        mcpArgs,
        cwd: jobDir,
        openaiApiKey: aiConn!.openai_api_key!,
        openaiBaseUrl: aiConn!.openai_base_url || 'https://api.openai.com/v1',
        model: process.env.FLOW_OPENAI_MODEL || 'gpt-4o',
        timeoutMs: JOB_TIMEOUT_MS,
        maxTurns: 48,
        onLog: log,
      });
    }
    const claudeRes = await runCli('claude', prompt, jobDir, JOB_TIMEOUT_MS, {
      model: MODEL,
      maxTurns: 60,
      permissionMode: 'default',
      extraArgs: ['--mcp-config', `"${mcpFile}"`, '--strict-mcp-config', '--allowedTools', 'mcp__playwright'],
    });
    const rawC = `${claudeRes.stdout || ''}\n${claudeRes.stderr || ''}`;
    if (!claudeRes.ok && hasOpenAiDirect && (claudeRes.limited || /weekly limit|hit your.*limit|rate.?limit/i.test(rawC))) {
      log(`Claude hết hạn mức trên phiếu ${c.task.code} -> tự động chuyển sang OpenAI MCP Agent (GPT-4o) điều khiển Chrome!`);
      return runFlowDirectMcpAgent({
        prompt,
        mcpCommand: MCP_COMMAND || 'npx',
        mcpArgs,
        cwd: jobDir,
        openaiApiKey: aiConn!.openai_api_key!,
        openaiBaseUrl: aiConn!.openai_base_url || 'https://api.openai.com/v1',
        model: process.env.FLOW_OPENAI_MODEL || 'gpt-4o',
        timeoutMs: JOB_TIMEOUT_MS,
        maxTurns: 48,
        onLog: log,
      });
    }
    return claudeRes;
  };

  // Mỗi lần chỉ 1 phiếu dùng profile: dọn trình duyệt/khoá cũ trước khi chạy
  if (!USE_EXTENSION) await releaseBrowserProfile(`Trước phiếu ${c.task.code}`);
  let res = await runOnce();
  if (isProfileInUseError(`${res.stdout}\n${res.stderr}`)) {
    log(`Phiếu ${c.task.code}: profile trình duyệt đang bị khoá, dọn và chạy lại 1 lần.`);
    await releaseBrowserProfile(`Thử lại phiếu ${c.task.code}`);
    res = await runOnce();
  }
  // Dọn trình duyệt còn sót (ví dụ khi Claude bị timeout) để phiếu sau không bị khoá
  if (!USE_EXTENSION) await releaseBrowserProfile(`Sau phiếu ${c.task.code}`).catch(() => undefined);
  fs.writeFileSync(path.join(jobDir, 'claude-output.txt'), `${res.stdout}\n\n--- stderr ---\n${res.stderr}`, 'utf8');

  const parsed = parseResult(res.stdout);
  const generatedFiles = collectMediaOutputs(outDir, jobStartedAt);
  let uploadedUrls: string[] = [];
  if (generatedFiles.length > 0) {
    try {
      const up = await workerApi.uploadWorkspaceFiles(generatedFiles);
      uploadedUrls = up.map((u) => u.url);
    } catch (err) {
      log(`Upload file Google AI lỗi: ${err instanceof Error ? err.message : err}`);
    }
  }

  if (parsed?.need_login) {
    await reportResult(c.task.id, {
      ok: false,
      need_login: true,
      files: uploadedUrls,
      error: `Phiên Google (Gemini / AI Flow) yêu cầu đăng nhập lại bằng Email Google.${parsed.error ? ` (${parsed.error.slice(0, 300)})` : ''}`,
      runId: c.runId,
    });
    log(`Phiếu ${c.task.code}: cần đăng nhập Email Google (dang-nhap-google.bat).`);
    return;
  }

  const rawCombined = `${res.stdout || ''}\n${res.stderr || ''}`.trim();
  const hitClaudeLimit = Boolean(res.limited) || /weekly limit|hit your.*limit|rate.?limit/i.test(rawCombined);

  const hasVideoFile = uploadedUrls.some((u) => /\.(mp4|webm|mov)(\?|$)/i.test(u));
  if (parsed?.ok && (c.task_kind !== 'video' || hasVideoFile)) {
    failedTaskCooldown.delete(c.task.id);
    await reportResult(c.task.id, {
      ok: true,
      files: uploadedUrls,
      summary:
        parsed.summary ||
        `Đã hoàn thành bằng ${c.provider === 'gemini' ? 'Gemini Web' : 'AI Flow'} (${c.flow_url}).`,
      runId: c.runId,
    });
    log(`Hoàn thành ${c.task.code} (${c.provider}/${c.task_kind}, ${uploadedUrls.length} tệp)!`);
  } else {
    const curFail = failedTaskCooldown.get(c.task.id);
    failedTaskCooldown.set(c.task.id, {
      count: (curFail?.count || 0) + 1,
      until: Date.now() + 30 * 60_000,
    });
    const detailedErr =
      parsed?.ok && c.task_kind === 'video' && !hasVideoFile
        ? 'GPT-4o đã chạy trên Google Flow nhưng chưa tải được tệp video .mp4 về máy (output_files trống).'
        : hitClaudeLimit
        ? `Claude Code trên máy PC đã hết hạn mức tuần (${rawCombined.slice(0, 140)}). Anh chờ reset 16/12, hoặc bật Set up billing cho Gemini API Key (mở Veo 3) / dán Key HappyWan AI để dựng video MP4 không cần Claude.`
        : parsed?.error || res.stderr.slice(0, 300) || res.stdout.slice(0, 300) || `Không hoàn tất chạy trên ${c.provider}.`;
    await reportResult(c.task.id, {
      ok: false,
      files: uploadedUrls,
      error: detailedErr,
      runId: c.runId,
    });
    log(`Lỗi ${c.provider} phiếu ${c.task.code}: ${detailedErr}`);
  }
}

function openChromeForGoogleLogin() {
  fs.mkdirSync(PROFILE_DIR, { recursive: true });
  const geminiUrl = process.env.GEMINI_URL || 'https://gemini.google.com/app';
  const flowUrl = process.env.FLOW_URL || 'https://labs.google/fx/tools/flow';

  let exe = BROWSER_EXECUTABLE;
  const args: string[] = [`--user-data-dir=${PROFILE_DIR}`];

  if (process.platform === 'linux') {
    exe = exe || '/usr/bin/chromium';
    if (NO_SANDBOX) args.push('--no-sandbox', '--disable-dev-shm-usage');
    args.push('--no-first-run', '--no-default-browser-check');
  } else {
    exe =
      exe ||
      (BROWSER === 'msedge'
        ? 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
        : 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe');
  }

  args.push(geminiUrl, flowUrl);
  log(`Mở trình duyệt (${exe}) với 2 tab Gemini & Google Flow (profile: ${PROFILE_DIR}). Đăng nhập Email Google xong hãy đóng trình duyệt.`);
  spawn(exe, args, {
    detached: true,
    stdio: 'ignore',
  }).unref();
}

async function main() {
  if (process.argv[2] === 'login') {
    openChromeForGoogleLogin();
    return;
  }

  const tools = detectInstalledTools();
  const claudeReady = tools.some((t) => t.name === 'claude' && t.installed && t.authenticated);
  const aiConnInit = await workerApi
    .getAiConnections()
    .then((r) => r.data)
    .catch(() => null);
  const hasOpenAiInit = Boolean(aiConnInit?.openai_api_key);
  if (!claudeReady && !hasOpenAiInit) {
    log('Chưa có OpenAI API Key trên server và chưa cài/đăng nhập Claude Code trên máy này.');
    process.exit(1);
  }
  log(
    `Khởi động Google AI Browser (${NAME}) cho Gemini & AI Flow (Engine: ${
      hasOpenAiInit && (process.env.FLOW_ENGINE || '').toLowerCase() !== 'claude'
        ? 'OpenAI GPT-4o MCP — không tốn hạn mức Claude'
        : 'Claude CLI'
    }). Kết nối tới ${workerConfig.apiUrl}`
  );
  let lastWaitMsg = '';
  for (;;) {
    try {
      const claimed = await claimNextTask();
      if (claimed && 'wait_reason' in claimed) {
        if (claimed.wait_reason !== lastWaitMsg) {
          log(claimed.wait_reason);
          lastWaitMsg = claimed.wait_reason;
        }
      } else if (claimed && 'task' in claimed) {
        lastWaitMsg = '';
        await runJob(claimed);
      } else {
        lastWaitMsg = '';
      }
    } catch (err) {
      log(`Lỗi polling Google AI: ${err instanceof Error ? err.message : err}`);
    }
    await new Promise((r) => setTimeout(r, 15_000));
  }
}

void main();
