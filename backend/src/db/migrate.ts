import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';
import { clearSchemaCache, getPool } from './pgClient.js';
import { logInfo, logWarn } from '../utils/logger.js';

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt:${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, hexKey] = parts;
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(hexKey, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

/**
 * Tự động chạy các file SQL migration trong backend/db theo thứ tự tên file
 * và khởi tạo bảng app_users + tài khoản Giám đốc ban đầu nếu chưa có.
 */
export async function runMigrations(): Promise<void> {
  const pool = getPool();

  // Đảm bảo bảng theo dõi migration & bảng tài khoản đăng nhập tồn tại
  await pool.query(`
    CREATE TABLE IF NOT EXISTS public.schema_migrations (
      filename TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  await pool.query(`
    CREATE EXTENSION IF NOT EXISTS "pgcrypto";
    CREATE TABLE IF NOT EXISTS public.app_users (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      name TEXT NOT NULL DEFAULT 'Giám đốc',
      role TEXT NOT NULL DEFAULT 'director',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  if (fs.existsSync(config.migrationsDir)) {
    const appliedRes = await pool.query<{ filename: string }>('SELECT filename FROM public.schema_migrations');
    const applied = new Set(appliedRes.rows.map((r) => r.filename));

    const files = fs
      .readdirSync(config.migrationsDir)
      .filter((f) => f.endsWith('.sql'))
      .sort();

    for (const file of files) {
      if (applied.has(file)) continue;
      const fullPath = path.join(config.migrationsDir, file);
      const sql = fs.readFileSync(fullPath, 'utf8').trim();
      if (!sql) {
        await pool.query('INSERT INTO public.schema_migrations (filename) VALUES ($1) ON CONFLICT DO NOTHING', [file]);
        continue;
      }
      logInfo(`Đang chạy migration PostgreSQL: ${file}`);
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query(sql);
        await client.query('INSERT INTO public.schema_migrations (filename) VALUES ($1)', [file]);
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK');
        logWarn(`Lỗi khi chạy migration ${file}`, { error: err instanceof Error ? err.message : String(err) });
        throw err;
      } finally {
        client.release();
      }
    }
  }

  // Khởi tạo tài khoản Giám đốc mặc định nếu bảng app_users đang trống
  const userCountRes = await pool.query<{ total: number }>('SELECT COUNT(*)::int AS total FROM public.app_users');
  if ((userCountRes.rows[0]?.total ?? 0) === 0) {
    const passwordHash = hashPassword(config.directorPassword);
    await pool.query(
      `INSERT INTO public.app_users (id, email, password_hash, name, role)
       VALUES ($1, $2, $3, $4, 'director')
       ON CONFLICT (email) DO NOTHING`,
      ['00000000-0000-4000-8000-000000000001', config.directorEmail, passwordHash, 'Giám đốc']
    );
    logInfo(`Đã khởi tạo tài khoản Giám đốc mặc định trong PostgreSQL: ${config.directorEmail}`);
  }

  clearSchemaCache();
}
