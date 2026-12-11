import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export type CliName = 'claude' | 'codex' | 'gemini' | 'antigravity';

export interface DetectedTool {
  name: CliName;
  installed: boolean;
  version: string;
  authenticated: boolean;
}

const activeChildren = new Set<ChildProcess>();

export function killProcessTree(pid: number | undefined) {
  if (!pid) return;
  try {
    if (process.platform === 'win32') {
      execFileSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore' });
    } else {
      process.kill(-pid, 'SIGKILL');
    }
  } catch {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // already exited
    }
  }
}

export function killAllActiveCliProcesses() {
  for (const child of activeChildren) {
    killProcessTree(child.pid);
  }
  activeChildren.clear();
}

function tryExec(cmd: string, args: string[], timeout = 8000): { ok: boolean; stdout: string; stderr: string } {
  try {
    const stdout = execFileSync(cmd, args, {
      encoding: 'utf8',
      timeout,
      shell: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, CI: '1', NO_COLOR: '1', TERM: 'dumb' },
    });
    return { ok: true, stdout: stdout.trim(), stderr: '' };
  } catch (err: unknown) {
    const e = err as { stdout?: Buffer | string; stderr?: Buffer | string; message?: string };
    return {
      ok: false,
      stdout: String(e.stdout || '').trim(),
      stderr: String(e.stderr || e.message || '').trim(),
    };
  }
}

function hasValidGeminiOAuth(): boolean {
  const home = os.homedir();
  const credsPath = path.join(home, '.gemini', 'oauth_creds.json');
  if (!fs.existsSync(credsPath)) return false;
  try {
    const raw = JSON.parse(fs.readFileSync(credsPath, 'utf8')) as Record<string, unknown>;
    return Boolean(raw && (raw.access_token || raw.refresh_token));
  } catch {
    return false;
  }
}

/** VPS: nạp phiên đăng nhập Codex (ChatGPT) từ biến CODEX_AUTH_B64 = base64 của ~/.codex/auth.json trên máy đã đăng nhập. */
export function installCodexAuthFromEnv(): boolean {
  const b64 = (process.env.CODEX_AUTH_B64 || '').trim();
  if (!b64) return false;
  try {
    const json = Buffer.from(b64, 'base64').toString('utf8').replace(/^\uFEFF/, '');
    JSON.parse(json);
    const dir = path.join(os.homedir(), '.codex');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'auth.json');
    // Không ghi đè nếu Codex đã tự làm mới token sau lần nạp trước
    const marker = path.join(dir, '.socgo-auth-src');
    const fingerprint = String(b64.length) + b64.slice(-24);
    if (fs.existsSync(file) && fs.existsSync(marker) && fs.readFileSync(marker, 'utf8') === fingerprint) return true;
    fs.writeFileSync(file, json, { mode: 0o600 });
    fs.writeFileSync(marker, fingerprint, { mode: 0o600 });
    return true;
  } catch {
    return false;
  }
}

export function detectInstalledTools(): DetectedTool[] {
  const results: DetectedTool[] = [];

  // 1. Claude Code
  const claudeVer = tryExec('claude', ['--version']);
  let claudeAuthed = false;
  if (claudeVer.ok) {
    const authRes = tryExec('claude', ['auth', 'status']);
    try {
      const parsed = JSON.parse(authRes.stdout);
      claudeAuthed = Boolean(parsed?.loggedIn);
    } catch {
      claudeAuthed = authRes.ok && authRes.stdout.includes('"loggedIn": true');
    }
  }
  // Trên VPS (Docker) có thể đăng nhập bằng token thay cho trình duyệt:
  // CLAUDE_CODE_OAUTH_TOKEN (tạo bằng `claude setup-token`, dùng gói Claude) hoặc ANTHROPIC_API_KEY.
  if (claudeVer.ok && !claudeAuthed) {
    claudeAuthed = Boolean(process.env.CLAUDE_CODE_OAUTH_TOKEN?.trim() || process.env.ANTHROPIC_API_KEY?.trim());
  }
  results.push({
    name: 'claude',
    installed: claudeVer.ok,
    version: claudeVer.ok ? claudeVer.stdout.split(/\r?\n/)[0] : '',
    authenticated: claudeAuthed,
  });

  // 2. Codex CLI
  const codexVer = tryExec('codex', ['--version']);
  let codexAuthed = false;
  if (codexVer.ok) {
    const statusRes = tryExec('codex', ['login', 'status']);
    const combined = `${statusRes.stdout} ${statusRes.stderr}`.toLowerCase();
    codexAuthed = statusRes.ok && combined.includes('logged in') && !combined.includes('not logged in');
  }
  if (codexVer.ok && !codexAuthed) {
    codexAuthed = Boolean(process.env.OPENAI_API_KEY?.trim() || process.env.CODEX_API_KEY?.trim());
  }
  results.push({
    name: 'codex',
    installed: codexVer.ok,
    version: codexVer.ok ? codexVer.stdout.split(/\r?\n/)[0] : '',
    authenticated: codexAuthed,
  });

  // 3. Gemini CLI (strictly require valid oauth_creds.json token so it never hangs on interactive login)
  const geminiVer = tryExec('gemini', ['--version']);
  const geminiAuthed = geminiVer.ok && hasValidGeminiOAuth();
  results.push({
    name: 'gemini',
    installed: geminiVer.ok,
    version: geminiVer.ok ? geminiVer.stdout.split(/\r?\n/)[0] : '',
    authenticated: geminiAuthed,
  });

  // 4. Antigravity CLI (agy) — chỉ dùng trên máy Giám đốc; đăng nhập Google lưu trong keyring nên coi cài đặt = sẵn sàng
  const agyVer = tryExec('agy', ['--version']);
  results.push({
    name: 'antigravity',
    installed: agyVer.ok,
    version: agyVer.ok ? agyVer.stdout.split(/\r?\n/)[0] : '',
    authenticated: agyVer.ok,
  });

  return results;
}

export interface CliRunResult {
  ok: boolean;
  stdout: string;
  stderr: string;
  exitCode: number | null;
  timedOut: boolean;
}

export interface CliRunOptions {
  model?: string;
  maxTurns?: number;
  /** Mặc định bypassPermissions; đăng Facebook dùng 'default' + allowedTools để Claude chỉ được dùng trình duyệt */
  permissionMode?: string;
  extraArgs?: string[];
}

export function runCli(
  cli: CliName,
  prompt: string,
  cwd: string,
  timeoutMs: number,
  options?: CliRunOptions
): Promise<CliRunResult> {
  fs.mkdirSync(cwd, { recursive: true });

  return new Promise((resolve) => {
    let command: string;
    let args: string[];

    if (cli === 'claude') {
      command = 'claude';
      const maxTurns = options?.maxTurns && options.maxTurns > 0 ? options.maxTurns : 12;
      args = [
        '-p',
        '--output-format',
        'text',
        '--permission-mode',
        options?.permissionMode || 'bypassPermissions',
        '--max-turns',
        String(maxTurns),
      ];
      if (options?.model) {
        args.push('--model', options.model);
      }
      if (options?.extraArgs?.length) args.push(...options.extraArgs);
    } else if (cli === 'codex') {
      command = 'codex';
      // Trong Docker (VPS) sandbox của Codex không dùng được -> container đã là lớp cách ly
      const sandboxArg = process.env.CODEX_BYPASS_SANDBOX === '1' ? '--dangerously-bypass-approvals-and-sandbox' : '--full-auto';
      args = ['exec', '--skip-git-repo-check', sandboxArg, '--color', 'never', '-'];
    } else if (cli === 'antigravity') {
      // agy chỉ nhận prompt qua -p; prompt dài ghi ra tệp để tránh giới hạn dòng lệnh Windows
      const promptDir = path.join(cwd, '.socgo');
      fs.mkdirSync(promptDir, { recursive: true });
      const promptFile = path.join(promptDir, 'task.md');
      fs.writeFileSync(promptFile, prompt, 'utf8');
      command = 'agy';
      args = [
        '-p',
        '"Doc va thuc hien day du yeu cau trong tep .socgo/task.md (tieng Viet). Khong hoi lai. Khong tu git commit/push."',
        '--dangerously-skip-permissions',
        '--output-format',
        'text',
      ];
    } else {
      command = 'gemini';
      args = [
        '--approval-mode',
        'yolo',
        '-p',
        'Thực hiện chính xác yêu cầu gửi qua stdin, không hỏi lại người dùng.',
      ];
    }

    const child = spawn(command, args, {
      cwd,
      shell: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: {
        ...process.env,
        CI: '1',
        NO_COLOR: '1',
        FORCE_COLOR: '0',
        TERM: 'dumb',
      },
    });

    activeChildren.add(child);
    let stdout = '';
    let stderr = '';
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      killProcessTree(child.pid);
    }, timeoutMs);

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });

    child.on('error', (err) => {
      clearTimeout(timer);
      activeChildren.delete(child);
      resolve({
        ok: false,
        stdout: stdout.trim(),
        stderr: `${stderr}\n${err.message}`.trim(),
        exitCode: 1,
        timedOut,
      });
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      activeChildren.delete(child);
      resolve({
        ok: code === 0 && !timedOut,
        stdout: stdout.trim(),
        stderr: stderr.trim(),
        exitCode: code,
        timedOut,
      });
    });

    // Write prompt and IMMEDIATELY close stdin so CLI never blocks waiting for interactive input/login
    try {
      child.stdin.write(prompt, 'utf8');
      child.stdin.end();
    } catch {
      try {
        child.stdin.end();
      } catch {
        // ignore
      }
    }
  });
}

export async function runImageExecutorPoC(
  task: { code: string; title: string; goal: string; expected_output: string },
  cwd: string
): Promise<{ supported: boolean; generatedFiles: string[]; summary: string; manualReason: string }> {
  fs.mkdirSync(cwd, { recursive: true });

  const promptText = [
    `# Prompt tạo ảnh thủ công qua ChatGPT cho phiếu ${task.code}`,
    '',
    `**Tiêu đề:** ${task.title}`,
    `**Mục tiêu:** ${task.goal || task.title}`,
    `**Đầu ra kỳ vọng:** ${task.expected_output || 'Ảnh thiết kế chuẩn thương hiệu SocGO'}`,
    '',
    '## Gợi ý prompt dán trực tiếp vào ChatGPT (DALL-E / GPT Image):',
    `Hãy thiết kế hình ảnh chuyên nghiệp, hiện đại cho thương hiệu SocGO (màu chủ đạo xanh dương #2563EB và điểm nhấn cam #F97316, phong cách sạch sẽ, chữ tiếng Việt rõ nét không lỗi dấu): ${task.title}. ${task.goal || ''}`,
  ].join('\n');

  const promptFile = path.join(cwd, `${task.code}-image-prompt.md`);
  fs.writeFileSync(promptFile, promptText, 'utf8');

  return {
    supported: false,
    generatedFiles: [promptFile],
    summary: '',
    manualReason:
      `Cần làm thủ công qua ChatGPT — PoC xác nhận các công cụ CLI cài trên máy (Claude Code, Codex CLI, Gemini CLI 0.73.0) không hỗ trợ sinh ảnh raster trực tiếp nếu không dùng API trả phí. Đã tạo sẵn file prompt mẫu "${task.code}-image-prompt.md" trong thư mục workspace để anh dán trực tiếp vào ChatGPT.`,
  };
}
