import { Router } from 'express';
import { z } from 'zod';
import { pgDb } from '../db/pgClient.js';
import { verifyPassword } from '../db/migrate.js';
import { requireAuth, signJwt } from '../middleware/auth.js';
import { AppError } from '../utils/errors.js';

export const authRouter = Router();

const loginSchema = z.object({
  email: z.string().email('Email không hợp lệ.'),
  password: z.string().min(6, 'Mật khẩu tối thiểu 6 ký tự.'),
});

authRouter.get('/mode', (_req, res) => {
  res.json({
    mode: 'postgres',
    demoHint: null,
  });
});

authRouter.post('/login', async (req, res, next) => {
  try {
    const body = loginSchema.parse(req.body);
    const email = body.email.trim().toLowerCase();

    const result = await pgDb.query<{
      id: string;
      email: string;
      password_hash: string;
      name: string;
      role: 'director';
    }>('SELECT id, email, password_hash, name, role FROM public.app_users WHERE LOWER(email) = $1 LIMIT 1', [email]);

    const row = result.rows[0];
    if (!row || !verifyPassword(body.password, row.password_hash)) {
      throw new AppError('Email hoặc mật khẩu không chính xác.', 401, 'INVALID_CREDENTIALS');
    }

    const user = {
      id: row.id,
      email: row.email,
      role: 'director' as const,
      name: row.name || 'Giám đốc',
    };
    const access_token = signJwt(user);
    res.json({ access_token, user });
  } catch (err) {
    next(err);
  }
});

authRouter.get('/me', requireAuth, (req, res) => {
  res.json({ user: req.user });
});
