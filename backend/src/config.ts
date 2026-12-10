import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../.env') });

const supabaseUrl = (process.env.SUPABASE_URL || '').trim();
const supabaseAnonKey = (process.env.SUPABASE_ANON_KEY || '').trim();
const supabaseServiceRoleKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
const useSupabase = Boolean(supabaseUrl && supabaseServiceRoleKey);

const directorEmails = (process.env.DIRECTOR_EMAILS || '')
  .split(',')
  .map((s) => s.trim().toLowerCase())
  .filter(Boolean);

export const config = {
  port: Number(process.env.PORT || 4000),
  corsOrigin: process.env.CORS_ORIGIN || 'http://localhost:5175',
  supabaseUrl,
  supabaseAnonKey,
  supabaseServiceRoleKey,
  useSupabase,
  directorEmails,
  workerToken: (process.env.WORKER_TOKEN || '').trim(),
  zaloSessionSecret: (process.env.ZALO_SESSION_SECRET || '').trim(),
  localJwtSecret: useSupabase
    ? ''
    : (process.env.LOCAL_JWT_SECRET || 'socgo-local-dev-secret-change-in-production').trim(),
  localDirectorEmail: useSupabase ? '' : process.env.LOCAL_DIRECTOR_EMAIL || 'giamdoc@socgo.vn',
  localDirectorPassword: useSupabase ? '' : process.env.LOCAL_DIRECTOR_PASSWORD || 'socgo2026',
  defaultCompanyId: '11111111-1111-4111-8111-111111111111',
  uploadsDir: path.resolve(__dirname, '../uploads'),
  localDbPath: path.resolve(__dirname, '../data/local-db.json'),
  repoRootDir: path.resolve(__dirname, '../..'),
  docsTasksDir: path.resolve(__dirname, '../../docs/tasks'),
};

export function warnInsecureConfig(warnFn: (msg: string, meta?: Record<string, unknown>) => void) {
  if (!config.zaloSessionSecret) {
    warnFn('CẢNH BÁO BẢO MẬT: ZALO_SESSION_SECRET đang trống. Phiên Zalo sẽ không được bảo vệ đúng khóa riêng.');
  }
  if (!config.workerToken) {
    warnFn('CẢNH BÁO BẢO MẬT: WORKER_TOKEN đang trống. Endpoint /api/worker sẽ từ chối mọi yêu cầu (503).');
  }
  if (config.useSupabase && config.directorEmails.length === 0) {
    warnFn('CẢNH BÁO BẢO MẬT: DIRECTOR_EMAILS đang trống trong chế độ Supabase — mọi tài khoản sẽ bị chặn (403) cho tới khi cấu hình email Giám đốc.');
  }
}
