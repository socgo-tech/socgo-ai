import crypto from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';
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

export function isQueryTokenAllowedPath(originalUrl: string): boolean {
  const pathname = originalUrl.split('?')[0];
  return (
    pathname === '/api/events' ||
    pathname === '/api/ceo/tts' ||
    pathname === '/uploads' ||
    pathname.startsWith('/uploads/') ||
    pathname === '/api/zalo-media' ||
    pathname.startsWith('/api/zalo-media/') ||
    pathname === '/api/social-media' ||
    pathname.startsWith('/api/social-media/')
  );
}

export function signJwt(user: AuthUser): string {
  if (!config.jwtSecret) {
    throw new AppError('Hệ thống chưa cấu hình JWT_SECRET.', 503, 'AUTH_MISCONFIGURED');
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
    .createHmac('sha256', config.jwtSecret)
    .update(`${header}.${payload}`)
    .digest();
  return `${header}.${payload}.${base64UrlEncode(sig)}`;
}

export function verifyJwt(token: string): AuthUser | null {
  if (!config.jwtSecret) {
    return null;
  }
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const [header, payload, sig] = parts;
    const expected = base64UrlEncode(
      crypto.createHmac('sha256', config.jwtSecret).update(`${header}.${payload}`).digest()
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
      companyId: config.defaultCompanyId,
    };
  } catch {
    return null;
  }
}

export async function verifyToken(token: string): Promise<AuthUser | null> {
  return verifyJwt(token);
}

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

    const user = verifyJwt(token);
    if (!user) {
      throw new AppError('Phiên đăng nhập không hợp lệ hoặc đã hết hạn.', 401, 'INVALID_TOKEN');
    }

    req.user = user;
    next();
  } catch (err) {
    next(err);
  }
}
