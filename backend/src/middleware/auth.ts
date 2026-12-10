import crypto from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';
import { createClient } from '@supabase/supabase-js';
import { config } from '../config.js';
import type { AuthUser } from '../types.js';
import { AppError } from '../utils/errors.js';

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

const supabaseAuthClient =
  config.supabaseUrl && (config.supabaseAnonKey || config.supabaseServiceRoleKey)
    ? createClient(config.supabaseUrl, config.supabaseAnonKey || config.supabaseServiceRoleKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      })
    : null;

function base64UrlEncode(input: string | Buffer): string {
  return Buffer.from(input)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

function base64UrlDecode(input: string): string {
  const pad = 4 - (input.length % 4 || 4);
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat(pad === 4 ? 0 : pad);
  return Buffer.from(normalized, 'base64').toString('utf8');
}

export function isDirectorEmailAllowed(email?: string | null): boolean {
  if (!config.useSupabase) return true;
  const clean = (email || '').trim().toLowerCase();
  if (!clean || config.directorEmails.length === 0) return false;
  return config.directorEmails.includes(clean);
}

export function isQueryTokenAllowedPath(originalUrl: string): boolean {
  const pathname = originalUrl.split('?')[0];
  return (
    pathname === '/api/events' ||
    pathname === '/uploads' ||
    pathname.startsWith('/uploads/') ||
    pathname === '/api/zalo-media' ||
    pathname.startsWith('/api/zalo-media/') ||
    pathname === '/api/social-media' ||
    pathname.startsWith('/api/social-media/')
  );
}

export function signLocalJwt(user: AuthUser): string {
  if (config.useSupabase || !config.localJwtSecret) {
    throw new AppError('Local JWT không khả dụng khi hệ thống đang dùng Supabase Auth.', 403, 'LOCAL_AUTH_DISABLED');
  }
  const header = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payload = base64UrlEncode(
    JSON.stringify({
      sub: user.id,
      email: user.email,
      role: user.role,
      name: user.name,
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 60 * 60 * 24 * 7,
    })
  );
  const sig = crypto
    .createHmac('sha256', config.localJwtSecret)
    .update(`${header}.${payload}`)
    .digest();
  return `${header}.${payload}.${base64UrlEncode(sig)}`;
}

export function verifyLocalJwt(token: string): AuthUser | null {
  if (config.useSupabase || !config.localJwtSecret) {
    return null;
  }
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const [header, payload, sig] = parts;
    const expected = base64UrlEncode(
      crypto.createHmac('sha256', config.localJwtSecret).update(`${header}.${payload}`).digest()
    );
    const sigBuf = Buffer.from(sig);
    const expBuf = Buffer.from(expected);
    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
      return null;
    }
    const decoded = JSON.parse(base64UrlDecode(payload)) as {
      sub: string;
      email: string;
      role?: 'director';
      name?: string;
      exp?: number;
    };
    if (decoded.exp && decoded.exp < Math.floor(Date.now() / 1000)) {
      return null;
    }
    return {
      id: decoded.sub,
      email: decoded.email,
      role: 'director',
      name: decoded.name || 'Giám đốc',
    };
  } catch {
    return null;
  }
}

export async function verifyToken(token: string): Promise<AuthUser | null> {
  if (config.useSupabase && supabaseAuthClient) {
    const { data, error } = await supabaseAuthClient.auth.getUser(token);
    if (!error && data.user) {
      const email = (data.user.email || '').trim().toLowerCase();
      if (!isDirectorEmailAllowed(email)) {
        return null;
      }
      return {
        id: data.user.id,
        email,
        role: 'director',
        name: (data.user.user_metadata?.name as string) || 'Giám đốc',
      };
    }
    return null;
  }
  return verifyLocalJwt(token);
}

const authCache = new Map<string, { user: AuthUser; exp: number }>();

export async function requireAuth(req: Request, _res: Response, next: NextFunction) {
  try {
    const authHeader = req.headers.authorization || '';
    const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const queryToken =
      isQueryTokenAllowedPath(req.originalUrl) && typeof req.query.token === 'string'
        ? req.query.token.trim()
        : '';
    const token = bearerToken || queryToken;

    if (!token) {
      throw new AppError('Vui lòng đăng nhập để tiếp tục.', 401, 'UNAUTHORIZED');
    }

    if (config.useSupabase && supabaseAuthClient) {
      // Cache kết quả xác thực 60 giây để không phải gọi Supabase ở mỗi request
      const cached = authCache.get(token);
      if (cached && cached.exp > Date.now()) {
        req.user = cached.user;
        next();
        return;
      }
      const { data, error } = await supabaseAuthClient.auth.getUser(token);
      if (error || !data.user) {
        authCache.delete(token);
        throw new AppError('Phiên đăng nhập không hợp lệ hoặc đã hết hạn.', 401, 'INVALID_TOKEN');
      }
      const email = (data.user.email || '').trim().toLowerCase();
      if (!isDirectorEmailAllowed(email)) {
        throw new AppError(
          'Tài khoản này chưa được cấp quyền Giám đốc trong công ty.',
          403,
          'DIRECTOR_ACCESS_DENIED'
        );
      }
      const authUser: AuthUser = {
        id: data.user.id,
        email,
        role: 'director',
        name: (data.user.user_metadata?.name as string) || 'Giám đốc',
      };
      if (authCache.size > 200) authCache.clear();
      authCache.set(token, { user: authUser, exp: Date.now() + 60_000 });
      req.user = authUser;
      next();
      return;
    }

    const user = verifyLocalJwt(token);
    if (!user) {
      throw new AppError('Phiên đăng nhập không hợp lệ hoặc đã hết hạn.', 401, 'INVALID_TOKEN');
    }

    req.user = user;
    next();
  } catch (err) {
    next(err);
  }
}
