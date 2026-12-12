import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../.env') });

export const workerConfig = {
  apiUrl: (process.env.API_URL || 'http://localhost:4000/api').replace(/\/$/, ''),
  workerToken: (process.env.WORKER_TOKEN || '').trim(),
  workerName: (process.env.WORKER_NAME || 'May-Anh-Hai').trim(),
  workspaceDir: (process.env.WORKSPACE_DIR || 'C:\\Users\\dell\\SocGO-Workspace').trim(),
  pollIntervalMs: Number(process.env.POLL_INTERVAL_MS || 5_000),
  heartbeatIntervalMs: Number(process.env.HEARTBEAT_INTERVAL_MS || 30_000),
  execTimeoutMs: Number(process.env.EXEC_TIMEOUT_MS || 600_000), // 10 minutes
  reviewTimeoutMs: Number(process.env.REVIEW_TIMEOUT_MS || 180_000), // 3 minutes
  execModel: (process.env.CLAUDE_EXEC_MODEL || 'sonnet').trim(),
  reviewModel: (process.env.CLAUDE_REVIEW_MODEL || 'haiku').trim(),
  execMaxTurns: Number(process.env.EXEC_MAX_TURNS || 12),
  reviewMaxTurns: Number(process.env.REVIEW_MAX_TURNS || 1),
  // VPS: tự thực thi phiếu Antigravity/ChatGPT thay vì chờ làm tay
  autoExternal: ['1', 'true', 'yes'].includes(String(process.env.AUTO_EXTERNAL || '').toLowerCase()),
  // Phiếu code: clone repo, sửa trên nhánh ai/<mã phiếu> rồi push (cần GITHUB_TOKEN có quyền ghi repo)
  gitRepo: (process.env.GIT_REPO || 'socgo-tech/socgo-ai').trim(),
  githubToken: (process.env.GITHUB_TOKEN || '').trim(),
  // VPS có tự code không (mặc định KHÔNG: phiếu code để Antigravity trên máy Giám đốc làm)
  autoExternalCode: ['1', 'true', 'yes'].includes(String(process.env.AUTO_EXTERNAL_CODE || '').toLowerCase()),
  // Antigravity tắt/chờ quá lâu -> VPS giao Claude làm phiếu code (mặc định BẬT, tắt bằng CODE_FALLBACK=0)
  codeFallback: !['0', 'false', 'no'].includes(String(process.env.CODE_FALLBACK || '1').toLowerCase()),
  // "antigravity": Worker trên máy Giám đốc chỉ nhận phiếu code, giao Antigravity CLI (agy) làm rồi đẩy lên GitHub
  role: (process.env.WORKER_ROLE || 'all').trim().toLowerCase(),
  // Phiếu code build đạt thì đẩy thẳng main (VPS tự deploy); lỗi build thì đẩy nhánh ai/<mã>
  pushToMain: !['0', 'false', 'no'].includes(String(process.env.PUSH_TO_MAIN || '1').toLowerCase()),
  gitBaseBranch: (process.env.GIT_BASE_BRANCH || 'main').trim(),
};

if (!workerConfig.workerToken) {
  console.error('[ERROR] Thiếu WORKER_TOKEN trong worker/.env');
  process.exit(1);
}
