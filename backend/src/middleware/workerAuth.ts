import crypto from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';
import { config } from '../config.js';
import { AppError } from '../utils/errors.js';
import {
  resolveEnvironmentPolicy,
  verifyWorkerEnvironmentMatch,
  type SocgoEnv,
} from '../sandbox/envPolicy.js';

export interface VerifiedWorkerScope {
  serviceScope: 'vps_worker' | 'pc_worker';
  companyId: string;
  env: SocgoEnv;
  allowedTools: string[];
}

declare global {
  namespace Express {
    interface Request {
      workerScope?: VerifiedWorkerScope;
    }
  }
}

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
    const isVpsToken = matches(config.workerToken);
    const isPcToken = !isVpsToken && (matches(config.workerTokenPc) || hashMatches());
    if (!isVpsToken && !isPcToken) {
      throw new AppError(
        `x-worker-token không hợp lệ (máy chủ: mã PC ${config.workerTokenPc ? `có, ${config.workerTokenPc.length} ký tự` : 'chưa cấu hình'}; mã gửi lên ${provided.length} ký tự).`,
        401,
        'WORKER_UNAUTHORIZED'
      );
    }

    // Step 05/48: Enforce cross-environment isolation between Backend and Worker (S03)
    const policy = resolveEnvironmentPolicy();
    if (policy.rawSocgoEnv || policy.isSandbox || policy.isStaging) {
      const workerEnv = String(req.headers['x-socgo-env'] || '').trim();
      const check = verifyWorkerEnvironmentMatch(policy.env, workerEnv);
      if (!check.ok) {
        throw new AppError(
          check.reason || 'Worker không khớp môi trường với Backend.',
          403,
          check.code || 'WORKER_ENV_MISMATCH',
        );
      }
    }

    // Step 06/48: Attach server-proven worker scope (never derived from client-supplied workerName)
    req.workerScope = {
      serviceScope: isPcToken ? 'pc_worker' : 'vps_worker',
      companyId: config.defaultCompanyId,
      env: policy.env,
      allowedTools: isPcToken
        ? ['browser', 'ai_video', 'ai_image', 'ai_text', 'content_draft', 'design_asset', 'analysis']
        : ['ai_text', 'ai_image', 'content_draft', 'design_asset', 'analysis', 'zalo', 'email', 'facebook', 'tiktok', 'youtube'],
    };

    next();
  } catch (err) {
    next(err);
  }
}
