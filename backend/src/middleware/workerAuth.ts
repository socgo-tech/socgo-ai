import crypto from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';
import { config } from '../config.js';
import { AppError } from '../utils/errors.js';

export function requireWorkerAuth(req: Request, _res: Response, next: NextFunction) {
  try {
    const provided = String(req.headers['x-worker-token'] || '').trim();
    if (!config.workerToken) {
      throw new AppError('WORKER_TOKEN chưa được cấu hình trên backend.', 503, 'WORKER_NOT_CONFIGURED');
    }
    if (!provided) {
      throw new AppError('Thiếu header x-worker-token.', 401, 'WORKER_UNAUTHORIZED');
    }
    const a = Buffer.from(provided);
    const matches = (token: string) => {
      if (!token) return false;
      const b = Buffer.from(token);
      return a.length === b.length && crypto.timingSafeEqual(a, b);
    };
    const hashMatches = () => {
      if (!/^[a-f0-9]{64}$/.test(config.workerTokenPcSha256)) return false;
      const h = crypto.createHash('sha256').update(provided, 'utf8').digest();
      return crypto.timingSafeEqual(h, Buffer.from(config.workerTokenPcSha256, 'hex'));
    };
    if (!matches(config.workerToken) && !matches(config.workerTokenPc) && !hashMatches()) {
      throw new AppError(
        `x-worker-token không hợp lệ (máy chủ: mã PC ${config.workerTokenPc ? `có, ${config.workerTokenPc.length} ký tự` : 'chưa cấu hình'}; mã gửi lên ${provided.length} ký tự).`,
        401,
        'WORKER_UNAUTHORIZED'
      );
    }
    next();
  } catch (err) {
    next(err);
  }
}
