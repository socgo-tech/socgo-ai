import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../.env') });

const databaseUrl = (process.env.DATABASE_URL || '').trim();
const jwtSecret = (process.env.JWT_SECRET || process.env.LOCAL_JWT_SECRET || '').trim();

export const config = {
  port: Number(process.env.PORT || 4000),
  corsOrigin: process.env.CORS_ORIGIN || 'http://localhost:5175',
  databaseUrl,
  jwtSecret,
  directorEmail: (process.env.DIRECTOR_EMAIL || process.env.LOCAL_DIRECTOR_EMAIL || 'giamdoc@socgo.vn')
    .trim()
    .toLowerCase(),
  directorPassword: (process.env.DIRECTOR_PASSWORD || process.env.LOCAL_DIRECTOR_PASSWORD || 'socgo2026').trim(),
  workerToken: (process.env.WORKER_TOKEN || '').trim(),
  // Mã riêng cho Worker Antigravity trên máy Giám đốc (đặt qua GitHub secret PC_WORKER_TOKEN)
  workerTokenPc: (process.env.WORKER_TOKEN_PC || '').trim(),
  // Hoặc chỉ lưu mã băm SHA-256 của mã Worker máy Giám đốc (không cần secret)
  workerTokenPcSha256: (process.env.WORKER_TOKEN_PC_SHA256 || '').trim().toLowerCase(),
  zaloSessionSecret: (process.env.ZALO_SESSION_SECRET || '').trim(),
  // Meta / Facebook Graph API (tuyệt đối không lưu secret vào Git/frontend)
  metaAppId: (process.env.META_APP_ID || '').trim(),
  metaAppSecret: (process.env.META_APP_SECRET || '').trim(),
  metaAppAccessToken: (process.env.META_APP_ACCESS_TOKEN || '').trim(),
  metaGraphApiVersion: (process.env.META_GRAPH_API_VERSION || 'v27.0').trim(),
  defaultCompanyId: '11111111-1111-4111-8111-111111111111',
  uploadsDir: path.resolve(__dirname, '../uploads'),
  migrationsDir: path.resolve(__dirname, '../db'),
  repoRootDir: path.resolve(__dirname, '../..'),
  docsTasksDir: path.resolve(__dirname, '../../docs/tasks'),
};

export function warnInsecureConfig(warnFn: (msg: string, meta?: Record<string, unknown>) => void) {
  if (!config.databaseUrl) {
    warnFn('LỖI CẤU HÌNH: DATABASE_URL đang trống. Hệ thống yêu cầu kết nối PostgreSQL.');
  }
  if (!config.jwtSecret) {
    warnFn('CẢNH BÁO BẢO MẬT: JWT_SECRET đang trống. Vui lòng thiết lập khóa bí mật JWT.');
  }
  if (!config.zaloSessionSecret) {
    warnFn('CẢNH BÁO BẢO MẬT: ZALO_SESSION_SECRET đang trống. Phiên Zalo sẽ không được bảo vệ đúng khóa riêng.');
  }
  if (!config.workerToken) {
    warnFn('CẢNH BÁO BẢO MẬT: WORKER_TOKEN đang trống. Endpoint /api/worker sẽ từ chối mọi yêu cầu (503).');
  }
}
