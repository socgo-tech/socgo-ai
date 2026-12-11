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
  gitBaseBranch: (process.env.GIT_BASE_BRANCH || 'main').trim(),
};

if (!workerConfig.workerToken) {
  console.error('[ERROR] Thiếu WORKER_TOKEN trong worker/.env');
  process.exit(1);
}
