/**
 * Bộ đăng Facebook qua trình duyệt trên máy anh Hải (nhóm, trang cá nhân).
 *
 * Cách chạy (Windows):
 *   dang-nhap-facebook.bat      -> mở Chrome riêng của SocGO để anh đăng nhập Facebook 1 lần
 *   start-facebook-browser.bat  -> chạy bộ đăng: lấy việc từ ceo.socgo.vn, giao Claude mở Chrome đó
 *                                  (Playwright MCP) và thao tác như người dùng: vào nhóm, viết bài,
 *                                  đính kèm ảnh, bấm Đăng, chụp màn hình, báo kết quả.
 *
 * Claude chỉ được dùng công cụ trình duyệt (không chạy lệnh, không sửa tệp).
 * Giãn cách giữa các bài, giờ chạy và số bài/ngày do máy chủ quyết định.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { workerConfig } from './config.js';
import { workerApi } from './api.js';
import { detectInstalledTools, runCli } from './cliRunner.js';
import { resolveEnvironmentPolicy } from './sandbox/envPolicy.js';

const PROFILE_DIR = path.join(workerConfig.workspaceDir, 'fb-browser-profile');
const JOBS_DIR = path.join(workerConfig.workspaceDir, 'fb-jobs');
const BROWSER = (process.env.FB_BROWSER || 'chrome').trim(); // chrome | msedge
const JOB_TIMEOUT_MS = Number(process.env.FB_JOB_TIMEOUT_MS || 15 * 60_000);
const MODEL = (process.env.FB_MODEL || workerConfig.execModel || 'sonnet').trim();
const NAME = `${workerConfig.workerName}-Facebook`;

function log(msg: string) {
  const t = new Date().toLocaleTimeString('vi-VN');
  console.log(`[${t}] ${msg}`);
}

async function api<T>(endpoint: string, body: unknown): Promise<T> {
  const res = await fetch(`${workerConfig.apiUrl}${endpoint}`, {
    method: 'POST',
    headers: {
      'x-worker-token': workerConfig.workerToken,
      'x-socgo-env': resolveEnvironmentPolicy().env,
      'content-type': 'application/json',
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(60_000),
  });
  const json = (await res.json().catch(() => ({}))) as { data?: T; error?: { message?: string } };
  if (!res.ok) throw new Error(json?.error?.message || `HTTP ${res.status}`);
  return json.data as T;
}

async function download(ref: string, destDir: string): Promise<string> {
  if (!ref.startsWith('/uploads/') || ref.includes('..')) throw new Error(`Tệp không hợp lệ: ${ref}`);
  const res = await fetch(`${workerConfig.apiUrl}/worker${ref}`, {
    headers: {
      'x-worker-token': workerConfig.workerToken,
      'x-socgo-env': resolveEnvironmentPolicy().env,
    },
    signal: AbortSignal.timeout(5 * 60_000),
  });
  if (!res.ok) throw new Error(`Tải tệp ${ref} lỗi HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.byteLength > 200 * 1024 * 1024) throw new Error(`Tệp ${ref} quá lớn`);
  const file = path.join(destDir, path.basename(ref).replace(/[^\w.\-]+/g, '_'));
  fs.writeFileSync(file, buf);
  return file;
}

interface Claimed {
  job: { id: string; target_name: string; target_url: string; target_id: string | null };
  post: { code: string; title: string };
  account: { name: string; account_type: string; profile_url: string };
  text: string;
  media: string[];
}
type ClaimResult = Claimed | { wait_reason: string; next_at?: string };

function buildPrompt(c: Claimed, files: string[]): string {
  const isOwn = !c.job.target_id;
  const where = isOwn
    ? `trang của chính tài khoản "${c.job.target_name}" (${c.job.target_url})`
    : `nhóm Facebook "${c.job.target_name}" (${c.job.target_url})`;
  return [
    'Bạn là nhân viên đăng bài Facebook của công ty SocGO. Bạn thao tác trên trình duyệt Chrome đã đăng nhập sẵn tài khoản Facebook của công ty, bằng các công cụ trình duyệt (playwright). Làm đúng 1 việc dưới đây, như một người dùng bình thường.',
    '',
    `VIỆC: Đăng 1 bài vào ${where}.`,
    '',
    'NỘI DUNG BÀI (giữ nguyên từng chữ, xuống dòng, emoji, hashtag):',
    '<<<',
    c.text,
    '>>>',
    '',
    files.length
      ? `TỆP ĐÍNH KÈM (đường dẫn trên máy, tải lên đúng các tệp này):\n${files.map((f) => `- ${f}`).join('\n')}`
      : 'Không có tệp đính kèm.',
    '',
    'CÁC BƯỚC:',
    `1. Mở link ${c.job.target_url}. Chụp snapshot để xem trang.`,
    '2. Nếu thấy trang đăng nhập, "checkpoint", xác minh danh tính hay mã captcha: KHÔNG tự xử lý, dừng ngay và trả need_login=true.',
    isOwn
      ? '3. (Trang của chính mình) không cần tham gia gì.'
      : '3. Nếu tài khoản chưa là thành viên nhóm (thấy nút "Tham gia nhóm"/"Join group") hoặc nhóm không cho đăng: KHÔNG tự tham gia, dừng và báo lỗi rõ ràng.',
    '4. Bấm ô soạn bài ("Bạn viết gì đi...", "Bạn đang nghĩ gì?", "Write something...") để mở khung soạn bài, rồi gõ nội dung ở trên.',
    files.length
      ? '5. Trong khung soạn bài bấm "Ảnh/video" (Photo/video), tải lên các tệp đính kèm, đợi tải xong (ảnh xem trước hiện ra).'
      : '5. (Không có tệp) bỏ qua.',
    '6. Kiểm tra lại nội dung trong khung soạn bài đúng như trên, rồi bấm nút "Đăng" (Post) MỘT lần. Đợi khoảng 5–10 giây.',
    '7. Nếu Facebook báo bài đang chờ quản trị viên phê duyệt thì pending_review=true (vẫn tính là ok).',
    '8. Chụp màn hình kết quả bằng công cụ chụp màn hình, tên tệp "ket-qua.png".',
    '9. Nếu tìm được link của bài vừa đăng (bấm vào thời gian đăng của bài), ghi lại link đó; không tìm được thì để trống.',
    '',
    'QUY TẮC BẮT BUỘC:',
    '- Chỉ đăng đúng nội dung trên, vào đúng nơi trên, đúng 1 lần. Không bấm Đăng lần 2 nếu không chắc lần 1 lỗi.',
    '- Không thích, bình luận, nhắn tin, kết bạn, tham gia nhóm, đổi cài đặt hay mở trang khác không liên quan.',
    '- Không đóng trình duyệt.',
    '',
    'Dòng CUỐI CÙNG của câu trả lời phải đúng mẫu (JSON 1 dòng):',
    'KET_QUA: {"ok": true, "url": "", "pending_review": false, "need_login": false, "error": ""}',
  ].join('\n');
}

function parseResult(stdout: string): { ok: boolean; url?: string; pending_review?: boolean; need_login?: boolean; error?: string } | null {
  const lines = stdout.split(/\r?\n/).filter((l) => l.includes('KET_QUA:'));
  const last = lines[lines.length - 1];
  if (!last) return null;
  const jsonPart = last.slice(last.indexOf('KET_QUA:') + 8).trim().replace(/^`+|`+$/g, '');
  try {
    const r = JSON.parse(jsonPart);
    return {
      ok: Boolean(r.ok),
      url: typeof r.url === 'string' ? r.url : '',
      pending_review: Boolean(r.pending_review),
      need_login: Boolean(r.need_login),
      error: typeof r.error === 'string' ? r.error : '',
    };
  } catch {
    return null;
  }
}

function newestPng(dir: string): string | null {
  if (!fs.existsSync(dir)) return null;
  const pngs: { f: string; t: number }[] = [];
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(png|jpe?g)$/i.test(e.name)) pngs.push({ f: p, t: fs.statSync(p).mtimeMs });
    }
  };
  walk(dir);
  pngs.sort((a, b) => b.t - a.t);
  return pngs[0]?.f || null;
}

export interface BrowserJobExecutionDeps {
  authorizeJob: (jobId: string) => Promise<{
    allowed: boolean;
    decision: string;
    reason_code: string;
    message: string;
  }>;
  reportResult: (jobId: string, payload: Record<string, unknown>) => Promise<void>;
  runBrowserCli: () => Promise<{ stdout: string; stderr: string; timedOut?: boolean }>;
  onLog?: (msg: string) => void;
}

/**
 * Step 06/48: Exported pre-post authorization gate for Browser Worker.
 * Calls Backend /authorize right before launching Playwright/runCli.
 * If denied or error (fail-closed) -> reports blocked result and NEVER invokes runBrowserCli.
 */
export async function executeBrowserJobWithGate(
  jobId: string,
  deps: BrowserJobExecutionDeps,
): Promise<{ executed: boolean; blockedReason?: string; cliResult?: { stdout: string; stderr: string; timedOut?: boolean } }> {
  try {
    const auth = await deps.authorizeJob(jobId);
    if (!auth?.allowed) {
      const reason = `Chặn trước khi đăng (${auth?.reason_code || 'DENY'}): ${auth?.message || 'Không đủ điều kiện thực thi.'}`;
      deps.onLog?.(reason);
      await deps.reportResult(jobId, { ok: false, error: reason });
      return { executed: false, blockedReason: reason };
    }
  } catch (err) {
    const reason = `Không xác minh được quyền thực thi trước khi đăng (fail-closed): ${err instanceof Error ? err.message : err}`;
    deps.onLog?.(reason);
    await deps.reportResult(jobId, { ok: false, error: reason });
    return { executed: false, blockedReason: reason };
  }

  const cliResult = await deps.runBrowserCli();
  return { executed: true, cliResult };
}

async function runJob(c: Claimed): Promise<void> {
  const jobDir = path.join(JOBS_DIR, c.job.id);
  const mediaDir = path.join(jobDir, 'media');
  const outDir = path.join(jobDir, 'out');
  fs.mkdirSync(mediaDir, { recursive: true });
  fs.mkdirSync(outDir, { recursive: true });
  log(`Đăng bài ${c.post.code} vào "${c.job.target_name}"...`);

  let files: string[] = [];
  try {
    files = [];
    for (const m of c.media) files.push(await download(m, mediaDir));
  } catch (err) {
    await api(`/worker/social/browser/jobs/${c.job.id}/result`, {
      ok: false,
      error: `Không tải được tệp đính kèm: ${err instanceof Error ? err.message : err}`,
    });
    return;
  }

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

  // Step 06/48: Re-verify Backend Policy Engine right BEFORE launching Playwright/Post via shared gate
  const gate = await executeBrowserJobWithGate(c.job.id, {
    authorizeJob: (id) =>
      api<{ allowed: boolean; decision: string; reason_code: string; message: string }>(
        `/worker/social/browser/jobs/${id}/authorize`,
        { workerName: NAME },
      ),
    reportResult: (id, payload) => api(`/worker/social/browser/jobs/${id}/result`, payload),
    runBrowserCli: () =>
      runCli('claude', buildPrompt(c, files), jobDir, JOB_TIMEOUT_MS, {
        model: MODEL,
        maxTurns: 60,
        permissionMode: 'default',
        extraArgs: ['--mcp-config', `"${mcpFile}"`, '--strict-mcp-config', '--allowedTools', 'mcp__playwright'],
      }),
    onLog: log,
  });
  if (!gate.executed || !gate.cliResult) return;
  const result = gate.cliResult;
  fs.writeFileSync(path.join(jobDir, 'claude-output.txt'), `${result.stdout}\n\n--- stderr ---\n${result.stderr}`, 'utf8');

  let screenshot_url = '';
  const shot = newestPng(outDir);
  if (shot) {
    try {
      const up = await workerApi.uploadWorkspaceFiles([shot]);
      screenshot_url = up[0]?.url || '';
    } catch (err) {
      log(`Không gửi được ảnh chụp: ${err instanceof Error ? err.message : err}`);
    }
  }

  const parsed = parseResult(result.stdout);
  const payload = parsed
    ? { ...parsed, screenshot_url }
    : {
        ok: false,
        screenshot_url,
        error: result.timedOut
          ? 'Quá thời gian thao tác. Kiểm tra nhóm, nếu chưa có bài thì bấm Đăng lại.'
          : `Claude không báo kết quả rõ ràng. Kiểm tra nhóm, nếu chưa có bài thì bấm Đăng lại. ${(result.stderr || '').slice(0, 300)}`,
      };
  await api(`/worker/social/browser/jobs/${c.job.id}/result`, payload);
  if (payload.need_login) {
    log('!!! Facebook yêu cầu đăng nhập lại. Đóng cửa sổ này, chạy dang-nhap-facebook.bat, đăng nhập, rồi chạy lại start-facebook-browser.bat và bấm "Đã đăng nhập lại" trên ceo.socgo.vn.');
  } else {
    log(`Xong ${c.post.code} → ${payload.ok ? (payload.pending_review ? 'chờ admin nhóm duyệt' : 'ĐÃ ĐĂNG') : `LỖI: ${payload.error}`}`);
  }
}

function openLoginBrowser(): void {
  fs.mkdirSync(PROFILE_DIR, { recursive: true });
  log(`Mở Chrome riêng của SocGO (hồ sơ: ${PROFILE_DIR}). Đăng nhập Facebook, xong thì ĐÓNG cửa sổ Chrome đó.`);
  const exe = BROWSER === 'msedge' ? 'msedge' : 'chrome';
  spawn('cmd', ['/c', 'start', '""', exe, `--user-data-dir="${PROFILE_DIR}"`, 'https://www.facebook.com/'], {
    shell: true,
    detached: true,
    stdio: 'ignore',
  }).unref();
}

async function main(): Promise<void> {
  if (process.argv.includes('login')) {
    openLoginBrowser();
    return;
  }
  const clis = detectInstalledTools();
  const claude = clis.find((c) => c.name === 'claude');
  if (!claude?.installed) {
    console.error('[LỖI] Máy chưa cài Claude Code (lệnh claude). Cài xong chạy lại.');
    process.exit(1);
  }
  fs.mkdirSync(PROFILE_DIR, { recursive: true });
  fs.mkdirSync(JOBS_DIR, { recursive: true });
  log(`Bộ đăng Facebook qua trình duyệt đã chạy. Máy chủ: ${workerConfig.apiUrl}. Hồ sơ Chrome: ${PROFILE_DIR}`);
  let lastReason = '';
  for (;;) {
    try {
      const r = await api<ClaimResult>('/worker/social/browser/claim', { workerName: NAME });
      if ('job' in r && r.job) {
        lastReason = '';
        await runJob(r);
        continue;
      }
      const reason = (r as { wait_reason: string }).wait_reason;
      if (reason !== lastReason) {
        log(`Chờ: ${reason}`);
        lastReason = reason;
      }
    } catch (err) {
      log(`Lỗi kết nối máy chủ: ${err instanceof Error ? err.message : err}`);
    }
    await new Promise((res) => setTimeout(res, 30_000));
  }
}

void main();
