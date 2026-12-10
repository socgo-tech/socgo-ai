import type { Request, Response, NextFunction } from 'express';
import { ZodError } from 'zod';
import { logError, redactUrlSecrets } from './logger.js';

export class AppError extends Error {
  statusCode: number;
  code: string;
  details?: unknown;

  constructor(message: string, statusCode = 400, code = 'BAD_REQUEST', details?: unknown) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

export function errorHandler(err: unknown, req: Request, res: Response, _next: NextFunction) {
  if (err instanceof ZodError) {
    const issues = err.issues.map((i) => ({
      path: i.path.join('.'),
      message: i.message,
    }));
    logError('Validation failed', { path: redactUrlSecrets(req.originalUrl), issues });
    res.status(400).json({
      error: {
        code: 'VALIDATION_ERROR',
        message: issues[0]?.message || 'Dữ liệu đầu vào không hợp lệ.',
        details: issues,
      },
    });
    return;
  }

  if (err instanceof AppError) {
    logError(err.message, { code: err.code, status: err.statusCode, path: redactUrlSecrets(req.originalUrl) });
    res.status(err.statusCode).json({
      error: {
        code: err.code,
        message: err.message,
        details: err.details,
      },
    });
    return;
  }

  const message = err instanceof Error ? err.message : 'Lỗi hệ thống không xác định.';
  logError('Unhandled error', { path: redactUrlSecrets(req.originalUrl), message });
  res.status(500).json({
    error: {
      code: 'INTERNAL_SERVER_ERROR',
      message,
    },
  });
}
