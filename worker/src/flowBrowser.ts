/**
 * Bộ tạo video AI Flow qua TRÌNH DUYỆT Chrome trên máy anh Hải (Google Labs Flow).
 *
 * Cách chạy (Windows):
 *   dang-nhap-flow.bat      -> mở Chrome riêng của SocGO để anh đăng nhập Google Flow (labs.google/fx/tools/flow) 1 lần
 *   start-flow-browser.bat  -> chạy worker: nhận phiếu làm video từ ceo.socgo.vn, giao Claude mở Chrome đó
 *                              (Playwright MCP), nhập prompt tạo video, đợi render xong, tải file .mp4 + chụp màn hình
 *                              rồi nộp kết quả về phiếu công việc.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { workerConfig } from './config.js';
import { workerApi } from './api.js';
import { detectInstalledTools, runCli } from './cliRunner.js';

const PROFILE_DIR = path.join(workerConfig.workspaceDir, 'flow-browser-profile');
const JOBS_DIR = path.join(workerConfig.workspaceDir, 'flow-jobs');
const BROWSER = (process.env.FLOW_BROWSER || 'chrome').trim();
const JOB_TIMEOUT_MS = Number(process.env.FLOW_JOB_TIMEOUT_MS || 20 * 60_000);
const MODEL = (process.env.FLOW_MODEL || workerConfig.execModel || 'sonnet').trim();
const NAME = `${workerConfig.workerName}-Flow`;

function log(msg: string) {
  const t = new Date().toLocaleTimeString('vi-VN');
  console.log(`[${t}] [AI-FLOW] ${msg}`);
}

interface ClaimedFlowTask {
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
  flow_url: string;
  dependency_outputs: { code: string; title: string; output_text: string }[];
}

type FlowClaimResult = ClaimedFlowTask | { wait_reason: string } | null;

async function claimNextFlowTask(): Promise<FlowClaimResult> {
  const res = await fetch(`${workerConfig.apiUrl}/worker/flow/claim`, {
    method: 'POST',
    headers: { 'x-worker-token': workerConfig.workerToken, 'content-type': 'application/json' },
    body: JSON.stringify({ workerName: NAME }),
    signal: AbortSignal.timeout(60_000),
  });
  const json = (await res.json().catch(() => ({}))) as {
    data?: FlowClaimResult;
    error?: { message?: string };
  };
  if (!res.ok) throw new Error(json?.error?.message || `HTTP ${res.status}`);
  return json.data ?? null;
}

async function reportFlowResult(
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
    throw new Error(`Báo kết quả AI Flow lỗi HTTP ${res.status}: ${t.slice(0, 200)}`);
  }
}

function buildFlowPrompt(c: ClaimedFlowTask, outDir: string): string {
  const depText = c.dependency_outputs
    .map((d) => `- [${d.code}] ${d.title}: ${d.output_text.slice(0, 1200)}`)
    .join('\n');

  return [
    'Bạn là nhân viên AI Marketing của công ty SocGO. Hãy thao tác trên trình duyệt Chrome đã đăng nhập sẵn tài khoản Google để tạo video trên AI Flow bằng các công cụ trình duyệt (Playwright MCP).',
    '',
    `PHIẾU CÔNG VIỆC: ${c.task.code} — ${c.task.title}`,
    `MỤC TIÊU VIDEO: ${c.task.goal || c.task.title}`,
    c.task.inputs ? `ĐẦU VÀO: ${c.task.inputs}` : '',
    depText ? `KỊCH BẢN / TÀI LIỆU TỪ PHIẾU TRƯỚC:\n${depText}` : '',
    `ĐẦU RA KỲ VỌNG: ${c.task.expected_output || 'Video MP4 hoàn chỉnh + ảnh chụp màn hình'}`,
    '',
    'CÁC BƯỚC THỰC HIỆN:',
    `1. Mở trang ${c.flow_url}. Chụp snapshot để kiểm tra trạng thái.`,
    '2. Nếu thấy màn hình yêu cầu đăng nhập Google ("Sign in", "Đăng nhập"): KHÔNG tự nhập mật khẩu, dừng ngay và trả need_login=true.',
    '3. Tạo project mới (New project / Create) trên Google Flow, chọn chế độ Text to Video (hoặc Frames to Video nếu cần), nhập prompt mô tả cảnh quay sắc nét bằng tiếng Anh (kèm lời thoại/chữ tiếng Việt đúng nếu có) dựa trên MỤC TIÊU & KỊCH BẢN ở trên.',
    '4. Bấm Generate / Tạo video và đợi trình duyệt render xong (có thể chờ tối đa vài phút bằng các lượt wait/snapshot định kỳ).',
    `5. Khi video hiện ra: bấm Download / Tải xuống (chọn MP4/720p hoặc 1080p) để lưu về thư mục tải xuống (${outDir}), đồng thời chụp ảnh màn hình kết quả đặt tên "ket-qua.png".`,
    '',
    'Dòng CUỐI CÙNG của câu trả lời PHẢI đúng mẫu JSON 1 dòng:',
    'KET_QUA: {"ok": true, "need_login": false, "summary": "Tóm tắt ngắn gọn quá trình tạo video", "error": ""}',
  ]
    .filter(Boolean)
    .join('\n');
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

function collectMediaOutputs(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const found: { f: string; t: number }[] = [];
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(mp4|mov|webm|png|jpe?g)$/i.test(e.name)) found.push({ f: p, t: fs.statSync(p).mtimeMs });
    }
  };
  walk(dir);
  found.sort((a, b) => b.t - a.t);
  return found.slice(0, 5).map((x) => x.f);
}

async function runJob(c: ClaimedFlowTask): Promise<void> {
  const jobDir = path.join(JOBS_DIR, c.task.id);
  const outDir = path.join(jobDir, 'out');
  fs.mkdirSync(outDir, { recursive: true });
  log(`Bắt đầu tạo video AI Flow cho phiếu ${c.task.code}: ${c.task.title}`);

  const mcpConfig = {
    mcpServers: {
      playwright: {
        command: 'npx',
        args: ['-y', '@playwright/mcp@latest', '--browser', BROWSER, '--user-data-dir', PROFILE_DIR, '--output-dir', outDir],
      },
    },
  };
  const mcpFile = path.join(jobDir, 'mcp.json');
  fs.writeFileSync(mcpFile, JSON.stringify(mcpConfig, null, 2), 'utf8');

  const res = await runCli('claude', buildFlowPrompt(c, outDir), jobDir, JOB_TIMEOUT_MS, {
    model: MODEL,
    maxTurns: 60,
    permissionMode: 'default',
    extraArgs: ['--mcp-config', `"${mcpFile}"`, '--strict-mcp-config', '--allowedTools', 'mcp__playwright'],
  });
  fs.writeFileSync(path.join(jobDir, 'claude-output.txt'), `${res.stdout}\n\n--- stderr ---\n${res.stderr}`, 'utf8');

  const parsed = parseResult(res.stdout);
  const generatedFiles = collectMediaOutputs(outDir);
  let uploadedUrls: string[] = [];
  if (generatedFiles.length > 0) {
    try {
      const up = await workerApi.uploadWorkspaceFiles(generatedFiles);
      uploadedUrls = up.map((u) => u.url);
    } catch (err) {
      log(`Upload file AI Flow lỗi: ${err instanceof Error ? err.message : err}`);
    }
  }

  if (parsed?.need_login) {
    await reportFlowResult(c.task.id, {
      ok: false,
      need_login: true,
      error: 'AI Flow yêu cầu đăng nhập tài khoản Google.',
      runId: c.runId,
    });
    log(`Phiếu ${c.task.code}: cần đăng nhập Google Flow.`);
    return;
  }

  if (parsed?.ok) {
    await reportFlowResult(c.task.id, {
      ok: true,
      files: uploadedUrls,
      summary:
        parsed.summary ||
        `Đã tạo video bằng AI Flow (${c.flow_url}) và đính kèm ${uploadedUrls.length} tệp kết quả.`,
      runId: c.runId,
    });
    log(`Hoàn thành video AI Flow cho phiếu ${c.task.code}!`);
  } else {
    await reportFlowResult(c.task.id, {
      ok: false,
      files: uploadedUrls,
      error: parsed?.error || res.stderr.slice(0, 300) || 'Không hoàn tất tạo video trên AI Flow.',
      runId: c.runId,
    });
    log(`Lỗi AI Flow phiếu ${c.task.code}: ${parsed?.error || 'Thất bại'}`);
  }
}

function openChromeForFlowLogin() {
  fs.mkdirSync(PROFILE_DIR, { recursive: true });
  const exe =
    BROWSER === 'msedge'
      ? 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
      : 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
  const targetUrl = process.env.FLOW_URL || 'https://labs.google/fx/tools/flow';
  log(`Mở trình duyệt để anh đăng nhập Google Flow (${targetUrl}). Xong hãy đóng cửa sổ Chrome đó.`);
  spawn(exe, [`--user-data-dir=${PROFILE_DIR}`, targetUrl], { detached: true, stdio: 'ignore' }).unref();
}

async function main() {
  if (process.argv[2] === 'login') {
    openChromeForFlowLogin();
    return;
  }

  const tools = detectInstalledTools();
  const claudeReady = tools.some((t) => t.name === 'claude' && t.installed && t.authenticated);
  if (!claudeReady) {
    log('Chưa cài/đăng nhập Claude Code trên máy này.');
    process.exit(1);
  }

  log(`Khởi động bộ AI Flow Browser (${NAME}). Kết nối tới ${workerConfig.apiUrl}`);
  let lastWaitMsg = '';
  for (;;) {
    try {
      const claimed = await claimNextFlowTask();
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
      log(`Lỗi polling AI Flow: ${err instanceof Error ? err.message : err}`);
    }
    await new Promise((r) => setTimeout(r, 15_000));
  }
}

void main();
