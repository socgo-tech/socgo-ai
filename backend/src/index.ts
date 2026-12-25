import express from 'express';
import compression from 'compression';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import fs from 'node:fs';
import path from 'node:path';
import { config, warnInsecureConfig } from './config.js';
import { repo } from './db/index.js';
import { runMigrations } from './db/migrate.js';
import { requireAuth } from './middleware/auth.js';
import { requireWorkerAuth } from './middleware/workerAuth.js';
import { authRouter } from './routes/auth.js';
import { ceoRouter } from './routes/ceo.js';
import { projectsRouter } from './routes/projects.js';
import { agentsRouter } from './routes/agents.js';
import { tasksRouter } from './routes/tasks.js';
import { approvalsRouter } from './routes/approvals.js';
import { knowledgeRouter } from './routes/knowledge.js';
import { reportsRouter } from './routes/reports.js';
import { settingsRouter } from './routes/settings.js';
import { uploadsRouter } from './routes/uploads.js';
import { workerRouter } from './routes/worker.js';
import { zaloRouter } from './zalo/zaloRouter.js';
import { startZaloScheduler } from './zalo/zaloScheduler.js';
import { emailRouter, emailTrackingRouter } from './email/emailRouter.js';
import { startEmailScheduler } from './email/emailScheduler.js';
import { startFacebookPublisher } from './social/facebookPublisher.js';
import { startAutoApprover } from './utils/autoApprove.js';
import { socialOAuthRouter, socialRouter } from './social/socialRouter.js';
import { startVideoPublishers } from './social/videoPublishers.js';
import { startBrowserJobQueue } from './social/browserJobs.js';
import { crmRouter } from './crm/crmRouter.js';
import { businessRouter } from './business/businessRouter.js';
import { recurringRouter } from './recurring/recurringRouter.js';
import { startRecurringTaskScheduler } from './recurring/recurringScheduler.js';
import { templateRouter } from './templates/templateRouter.js';
import { assetRouter } from './assets/assetRouter.js';
import { emergencyRouter } from './emergency/emergencyRouter.js';
import { incidentRouter } from './execution/incidentRouter.js';
import {
  recoverStaleExecutingSlots,
  startExecutionRecoverySweeper,
  verifyExecutionSchemaReadiness,
} from './execution/idempotencyEngine.js';
import { handleGetFullHealth, systemTestsRouter } from './health/healthRouter.js';
import { startDailySelfTestScheduler } from './health/healthService.js';
import { startCeoMemoryScheduler } from './memory/ceoMemoryService.js';
import { errorHandler } from './utils/errors.js';
import { logInfo, logWarn, requestLogger } from './utils/logger.js';
import { closeAllSseClients, registerSseClient } from './utils/realtime.js';
import {
  assertStartupEnvironmentSafe,
  getPublicEnvironmentIndicator,
} from './sandbox/envPolicy.js';
import { sandboxAuditStore } from './sandbox/executionGuard.js';
import { POLICY_VERSION, policyAuditStore } from './policy/policyEngine.js';

export const app = express();

app.use(
  helmet({
    crossOriginResourcePolicy: { policy: 'cross-origin' },
    contentSecurityPolicy: false,
  })
);
app.use(
  compression({
    filter: (req, res) => {
      if (req.path === '/api/events') return false;
      return compression.filter(req, res);
    },
  })
);
app.use(
  cors({
    origin: [config.corsOrigin, 'http://127.0.0.1:5175', 'http://localhost:5175'],
    credentials: true,
  })
);
app.use(express.json({ limit: '5mb' }));
app.use(requestLogger);
// Đường dẫn cũ /api/v1/... vẫn chạy như /api/...
app.use((req, _res, next) => {
  if (req.url === '/api/v1' || req.url.startsWith('/api/v1/')) req.url = '/api' + req.url.slice(7);
  next();
});

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    error: { code: 'RATE_LIMITED', message: 'Thử đăng nhập quá nhiều lần. Vui lòng đợi ít phút.' },
  },
});

const apiLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 1200,
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req) => req.path === '/events' || req.path === '/health' || req.path.startsWith('/worker'),
  message: {
    error: { code: 'RATE_LIMITED', message: 'Vượt quá giới hạn 1200 yêu cầu/phút. Vui lòng thử lại sau.' },
  },
});

app.use('/api', apiLimiter);

// Serve local uploaded files & Zalo/Social chat attachments ONLY to authenticated users (?token= allowed)
const zaloMediaDir = path.join(config.uploadsDir, 'zalo');
const socialMediaDir = path.join(config.uploadsDir, 'social');
fs.mkdirSync(zaloMediaDir, { recursive: true });
fs.mkdirSync(socialMediaDir, { recursive: true });
app.use('/uploads', requireAuth, express.static(config.uploadsDir));
app.use('/api/zalo-media', requireAuth, express.static(zaloMediaDir));
app.use('/api/social-media', requireAuth, express.static(socialMediaDir));

// Health check (includes read-only environment indicator, zero secrets)
app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    service: 'socgo-ai-backend',
    mode: repo.mode,
    environment: getPublicEnvironmentIndicator(),
    timestamp: new Date().toISOString(),
    uptime_sec: Math.round(process.uptime()),
  });
});

// Read-only Sandbox observability endpoints (zero secrets, no UI env-switch endpoint)
app.get('/api/sandbox/status', requireAuth, (_req, res) => {
  res.json({
    data: {
      ...getPublicEnvironmentIndicator(),
      channel_stats: sandboxAuditStore.getStatsByChannel(),
    },
  });
});

app.get('/api/sandbox/audit-logs', requireAuth, (req, res) => {
  const limit = Number(req.query.limit || 100);
  res.json({ data: sandboxAuditStore.list(limit) });
});

// Public auth endpoints (strict rate-limited on login)
app.use('/api/auth/login', authLimiter);
app.use('/api/auth', authRouter);

// Public Email Tracking (open pixel / click redirect / unsubscribe)
app.use('/api/email/t', emailTrackingRouter);
// Google/TikTok gọi về sau khi đăng nhập kết nối kênh (công khai, xác thực bằng state)
app.use('/api/social-oauth', socialOAuthRouter);

// Realtime SSE stream
app.get('/api/events', requireAuth, (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  req.socket?.setTimeout(0);
  req.socket?.setNoDelay(true);
  res.flushHeaders?.();
  res.write(`event: connected\ndata: ${JSON.stringify({ mode: repo.mode })}\n\n`);
  registerSseClient(res);

  const heartbeat = setInterval(() => {
    try {
      res.write(`: ping\n\n`);
    } catch {
      clearInterval(heartbeat);
    }
  }, 25000);

  req.on('close', () => clearInterval(heartbeat));
});

// Worker API routes (authenticated via x-worker-token — must be mounted before '/api' middleware)
app.use('/api/worker', requireWorkerAuth, workerRouter);

// Authenticated API routes
app.use('/api/ceo', requireAuth, ceoRouter);
app.use('/api/projects', requireAuth, projectsRouter);
app.use('/api/agents', requireAuth, agentsRouter);
app.use('/api/tasks', requireAuth, tasksRouter);
app.use('/api/approvals', requireAuth, approvalsRouter);
app.use('/api', requireAuth, knowledgeRouter);
app.use('/api/reports', requireAuth, reportsRouter);
app.use('/api/settings', requireAuth, settingsRouter);
app.use('/api/uploads', requireAuth, uploadsRouter);
app.use('/api/zalo', requireAuth, zaloRouter);
app.use('/api/email', requireAuth, emailRouter);
app.use('/api/social', requireAuth, socialRouter);
app.use('/api/crm', requireAuth, crmRouter);
app.use('/api/businesses', requireAuth, businessRouter);
app.use('/api/recurring-tasks', requireAuth, recurringRouter);
app.use('/api/templates', requireAuth, templateRouter);
app.use('/api/assets', requireAuth, assetRouter);
app.use('/api/emergency', requireAuth, emergencyRouter);
app.use('/api/incidents', requireAuth, incidentRouter);
// Step 06/48: Read-only Backend Policy Engine status & audit logs
// Single-company instance: binds req.user.companyId at verifyJwt() and verifies director role + companyId match.
app.get('/api/policy/status', requireAuth, (req, res) => {
  if (!req.user || req.user.role !== 'director') {
    res.status(403).json({
      error: { code: 'FORBIDDEN', message: 'Chỉ Giám đốc mới có quyền xem trạng thái chính sách thực thi.' },
    });
    return;
  }
  const scopedCompanyId = req.user.companyId || '';
  if (!scopedCompanyId || scopedCompanyId !== config.defaultCompanyId) {
    res.status(403).json({
      error: { code: 'TENANT_OUT_OF_SCOPE', message: 'Phiên đăng nhập không khớp doanh nghiệp hiện tại.' },
    });
    return;
  }
  res.json({
    data: {
      policy_version: POLICY_VERSION,
      company_id: scopedCompanyId,
      environment: getPublicEnvironmentIndicator(),
      recent_decisions: policyAuditStore.list(20, scopedCompanyId).length,
    },
  });
});
app.get('/api/policy/audit-logs', requireAuth, (req, res) => {
  if (!req.user || req.user.role !== 'director') {
    res.status(403).json({
      error: { code: 'FORBIDDEN', message: 'Chỉ Giám đốc mới có quyền xem nhật ký chính sách thực thi.' },
    });
    return;
  }
  const scopedCompanyId = req.user.companyId || '';
  if (!scopedCompanyId || scopedCompanyId !== config.defaultCompanyId) {
    res.status(403).json({
      error: { code: 'TENANT_OUT_OF_SCOPE', message: 'Phiên đăng nhập không khớp doanh nghiệp hiện tại.' },
    });
    return;
  }
  const limit = Math.min(Math.max(Number(req.query.limit) || 100, 1), 500);
  res.json({ data: policyAuditStore.list(limit, scopedCompanyId) });
});
app.get('/api/health/full', requireAuth, handleGetFullHealth);
app.use('/api/system-tests', requireAuth, systemTestsRouter);

// 404 handler for unknown /api routes
app.use('/api', (_req, res) => {
  res.status(404).json({
    error: { code: 'NOT_FOUND', message: 'Không tìm thấy endpoint API yêu cầu.' },
  });
});

app.use(errorHandler);

// Một lỗi lẻ (Zalo/Email/Facebook chạy nền) không được làm sập cả máy chủ → Nginx báo 502.
process.on('unhandledRejection', (reason) => {
  console.error('[unhandledRejection] (bỏ qua, máy chủ vẫn chạy):', reason);
});
process.on('uncaughtException', (err) => {
  console.error('[uncaughtException] (bỏ qua, máy chủ vẫn chạy):', err);
});

let shuttingDown = false;

async function bootstrap() {
  // Step 05/48: Validate environment & storage invariants BEFORE migrations and all 9 schedulers
  const envPolicy = assertStartupEnvironmentSafe(process.env, {
    requireDatabaseUrl: true,
    requireUploadsDir: true,
    uploadsDir: config.uploadsDir,
  });
  logInfo(`Khởi động với chính sách môi trường SOCGO_ENV=${envPolicy.env}`, {
    allow_real_side_effects: envPolicy.allowRealSideEffects,
    is_sandbox: envPolicy.isSandbox,
    is_dry_run: envPolicy.isDryRun,
  });

  warnInsecureConfig(logWarn);
  await runMigrations();
  // Step 08.5 (I01): Fail-closed startup preflight — refuse to accept traffic or start schedulers
  // if execution_schema_guard, rollback kill switch, engine version, or mandatory ledger/evidence tables are unready!
  await verifyExecutionSchemaReadiness();
  await recoverStaleExecutingSlots(undefined).catch((err) => {
    logWarn('Khôi phục phiên thực thi đang dở khi khởi động gặp lỗi', {
      error: err instanceof Error ? err.message : String(err),
    });
  });

  const server = app.listen(config.port, () => {
    logInfo(`SocGO AI Backend đang chạy tại http://localhost:${config.port}/api`, {
      mode: repo.mode,
      corsOrigin: config.corsOrigin,
    });
    startExecutionRecoverySweeper(30_000);
    startZaloScheduler();
    startEmailScheduler();
    startFacebookPublisher();
    startVideoPublishers();
    startBrowserJobQueue();
    startAutoApprover();
    startRecurringTaskScheduler();
    startDailySelfTestScheduler();
    startCeoMemoryScheduler();
  });
  // Giữ kết nối với Nginx lâu hơn keepalive của Nginx để tránh "upstream prematurely closed" → 502
  server.keepAliveTimeout = 75_000;
  server.headersTimeout = 76_000;
  server.requestTimeout = 0;

  // Tắt êm khi deploy (docker gửi SIGTERM): trả lời xong các yêu cầu đang chạy rồi mới thoát,
  // không cắt ngang tin nhắn CEO đang gửi.
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logInfo(`Nhận ${signal}, đang tắt êm máy chủ...`);
    closeAllSseClients();
    server.close(() => process.exit(0));
    server.closeIdleConnections?.();
    setTimeout(() => process.exit(0), 20_000).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

if (process.env.NODE_ENV !== 'test') {
  bootstrap().catch((err) => {
    console.error('Không thể khởi động SocGO AI Backend:', err);
    process.exit(1);
  });
}
