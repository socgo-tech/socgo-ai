import { Router } from 'express';
import { createClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { config } from '../config.js';
import { isDirectorEmailAllowed, requireAuth, signLocalJwt } from '../middleware/auth.js';
import { AppError } from '../utils/errors.js';

export const authRouter = Router();

const loginSchema = z.object({
  email: z.string().email('Email không hợp lệ.'),
  password: z.string().min(6, 'Mật khẩu tối thiểu 6 ký tự.'),
});

authRouter.get('/mode', (_req, res) => {
  res.json({
    mode: config.useSupabase ? 'supabase' : 'local',
    demoHint: config.useSupabase
      ? null
      : {
          email: config.localDirectorEmail,
          password: config.localDirectorPassword,
        },
  });
});

authRouter.post('/login', async (req, res, next) => {
  try {
    const body = loginSchema.parse(req.body);

    if (config.useSupabase && config.supabaseUrl && config.supabaseAnonKey) {
      const client = createClient(config.supabaseUrl, config.supabaseAnonKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      });
      const { data, error } = await client.auth.signInWithPassword({
        email: body.email,
        password: body.password,
      });
      if (error || !data.session || !data.user) {
        throw new AppError('Email hoặc mật khẩu Supabase không chính xác.', 401, 'INVALID_CREDENTIALS');
      }
      const email = (data.user.email || body.email).trim().toLowerCase();
      if (!isDirectorEmailAllowed(email)) {
        throw new AppError(
          'Tài khoản này chưa được cấp quyền Giám đốc trong công ty.',
          403,
          'DIRECTOR_ACCESS_DENIED'
        );
      }
      res.json({
        access_token: data.session.access_token,
        user: {
          id: data.user.id,
          email,
          role: 'director',
          name: (data.user.user_metadata?.name as string) || 'Giám đốc',
        },
      });
      return;
    }

    if (config.useSupabase) {
      throw new AppError('Cấu hình Supabase Auth chưa đầy đủ.', 503, 'AUTH_MISCONFIGURED');
    }

    // Local auth fallback when Supabase keys are not yet configured
    const validEmail = body.email.toLowerCase() === config.localDirectorEmail.toLowerCase();
    const validPassword = body.password === config.localDirectorPassword;
    if (!validEmail || !validPassword) {
      throw new AppError(
        `Sai thông tin đăng nhập. Chế độ cục bộ dùng: ${config.localDirectorEmail} / ${config.localDirectorPassword}`,
        401,
        'INVALID_CREDENTIALS'
      );
    }

    const user = {
      id: '00000000-0000-4000-8000-000000000001',
      email: config.localDirectorEmail,
      role: 'director' as const,
      name: 'Giám đốc',
    };
    const access_token = signLocalJwt(user);
    res.json({ access_token, user });
  } catch (err) {
    next(err);
  }
});

authRouter.get('/me', requireAuth, (req, res) => {
  res.json({ user: req.user });
});
