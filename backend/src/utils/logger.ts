import type { Request, Response, NextFunction } from 'express';

export function logInfo(message: string, meta?: Record<string, unknown>) {
  const ts = new Date().toISOString();
  const extra = meta ? ` ${JSON.stringify(meta)}` : '';
  console.log(`[${ts}] [INFO] ${message}${extra}`);
}

export function logWarn(message: string, meta?: Record<string, unknown>) {
  const ts = new Date().toISOString();
  const extra = meta ? ` ${JSON.stringify(meta)}` : '';
  console.warn(`[${ts}] [WARN] ${message}${extra}`);
}

export function logError(message: string, meta?: Record<string, unknown>) {
  const ts = new Date().toISOString();
  const extra = meta ? ` ${JSON.stringify(meta)}` : '';
  console.error(`[${ts}] [ERROR] ${message}${extra}`);
}

export function redactUrlSecrets(rawUrl: string): string {
  return rawUrl.replace(/([?&](?:token|access_token)=)[^&]*/gi, '$1[REDACTED]');
}

export function requestLogger(req: Request, res: Response, next: NextFunction) {
  const start = Date.now();
  res.on('finish', () => {
    const durationMs = Date.now() - start;
    logInfo(`${req.method} ${redactUrlSecrets(req.originalUrl)}`, {
      status: res.statusCode,
      durationMs,
    });
  });
  next();
}
