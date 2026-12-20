import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Router, type Request } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { config } from '../config.js';
import { repo } from '../db/index.js';
import { AppError } from '../utils/errors.js';
import { autoApproveIfFullMode } from '../utils/autoApprove.js';
import { broadcastRealtime } from '../utils/realtime.js';
import { sanitizeSocialAccount, socialRepo } from './socialRepo.js';
import {
  executeLockedFacebookPublish,
  getDecryptedPageCredentials,
  getFacebookWorkerStatus,
  pauseFacebookWorker,
  resolvePagesFromToken,
  resumeFacebookWorker,
  runFacebookHealthCheck,
  syncFacebookPagePosts,
} from './facebookPublisher.js';
import {
  computeFacebookCapabilities,
  DEFAULT_META_GRAPH_API_VERSION,
  FacebookGraphClient,
  normalizeGraphApiVersion,
  validateUploadMedia,
} from './facebookGraphClient.js';
import { browserStatus, retryBrowserJob } from './browserJobs.js';
import {
  findSavedClient,
  finishOAuth,
  redirectUriFor,
  startOAuth,
  type VideoPlatform,
} from './videoPublishers.js';
import type { SocialPlatform, SocialPostEditEntry } from './types.js';
import {
  detectInternalInstructionsInSnapshot,
  formatApprovalExecutionPreview,
  resolveStoredApprovalRecord,
  saveAndPersistApprovalSnapshot,
} from '../policy/approvalBinding.js';
import { buildSocialBatchApprovalSnapshot } from '../policy/executionSnapshotBuilders.js';
import {
  buildExpectedTargetsFromExecutionSnapshot,
  extractScheduleProofForPost,
  saveAndPersistTaskExecutionManifest,
} from '../policy/taskEvidenceLoader.js';
import { computeTaskOutputHash, resolveTaskOutputMode } from '../policy/taskVerification.js';

export const socialRouter = Router();

const socialMediaDir = path.join(config.uploadsDir, 'social');
fs.mkdirSync(socialMediaDir, { recursive: true });

const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, socialMediaDir),
    filename: (_req, file, cb) => {
      const ext = path.extname(file.originalname || '').slice(0, 12) || '.bin';
      cb(null, `${Date.now()}-${crypto.randomUUID().slice(0, 8)}${ext}`);
    },
  }),
  limits: { fileSize: 200 * 1024 * 1024 },
});

function parsePlatform(raw: unknown): SocialPlatform | undefined {
  if (raw === 'facebook' || raw === 'tiktok' || raw === 'youtube') return raw;
  return undefined;
}

/**
 * RBAC guard for sensitive Facebook API, token, policy, approval, and worker actions.
 */
export function requireDirectorRole(req: Request): {
  id: string;
  name: string;
  role: string;
} {
  const user = req.user;
  if (user && user.role !== 'director' && user.role !== 'admin') {
    throw new AppError(
      'Bạn không có quyền thực hiện thao tác quản trị Facebook này (yêu cầu quyền Giám đốc / Quản trị viên).',
      403,
      'FORBIDDEN',
    );
  }
  return {
    id: user?.id || 'director',
    name: user?.name || user?.email || 'Giám đốc',
    role: user?.role || 'director',
  };
}

socialRouter.get('/summary', async (_req, res, next) => {
  try {
    const summary = await socialRepo.getSummary();
    res.json({ data: summary });
  } catch (err) {
    next(err);
  }
});

// ---- AI Completed Deliverables (for 1-click social publishing) ----
socialRouter.get('/ai-assets', async (_req, res, next) => {
  try {
    const tasks = await repo.listTasks();
    const ready = tasks
      .filter((t) => t.status === 'COMPLETED' && (t.output_text.trim() || t.output_files.length > 0))
      .slice(0, 20)
      .map((t) => ({
        id: t.id,
        code: t.code,
        title: t.title,
        output_text: t.output_text,
        output_files: t.output_files,
        updated_at: t.updated_at,
      }));
    res.json({ data: ready });
  } catch (err) {
    next(err);
  }
});

socialRouter.post('/upload', upload.single('file'), (req, res, next) => {
  try {
    if (!req.file) throw new AppError('Chưa chọn tệp ảnh hoặc video.', 400, 'NO_FILE');
    try {
      validateUploadMedia(req.file.mimetype, req.file.size);
    } catch (validationErr) {
      fs.unlink(req.file.path, () => undefined);
      throw new AppError(
        validationErr instanceof Error ? validationErr.message : 'Tệp không hợp lệ.',
        400,
        'INVALID_MEDIA',
      );
    }
    res.status(201).json({
      data: {
        name: req.file.originalname,
        url: `/api/social-media/${req.file.filename}`,
        size: req.file.size,
        mime: req.file.mimetype,
      },
    });
  } catch (err) {
    next(err);
  }
});

// ---- Facebook Marketing Manager V1.0 Endpoints ----
const fbTestConnectionSchema = z.object({
  page_id: z.string().trim().min(3, 'Page ID không hợp lệ.'),
  access_token: z.string().trim().min(20, 'Page Access Token không hợp lệ.'),
  meta_app_id: z.string().trim().optional().default(''),
  meta_app_secret: z.string().trim().optional().default(''),
  graph_api_version: z.string().trim().optional().default(DEFAULT_META_GRAPH_API_VERSION),
  granted_scopes: z.array(z.string()).optional(),
});

socialRouter.post('/facebook/test-connection', async (req, res, next) => {
  try {
    requireDirectorRole(req);
    const body = fbTestConnectionSchema.parse(req.body || {});
    const client = new FacebookGraphClient({
      graphApiVersion: normalizeGraphApiVersion(body.graph_api_version),
      appSecret: body.meta_app_secret || undefined,
    });
    const result = await client.testConnection({
      pageId: body.page_id,
      accessToken: body.access_token,
      metaAppId: body.meta_app_id,
      metaAppSecret: body.meta_app_secret || undefined,
      graphApiVersion: body.graph_api_version,
      declaredScopes: body.granted_scopes,
    });
    res.json({ data: result });
  } catch (err) {
    next(err);
  }
});

const fbConnectSchema = z.object({
  account_id: z.string().uuid().optional(),
  name: z.string().trim().optional(),
  page_id: z.string().trim().optional(),
  page_url: z.string().trim().optional(),
  access_token: z.string().trim().min(20, 'Mã truy cập không hợp lệ.'),
  meta_app_id: z.string().trim().optional().default(''),
  meta_app_secret: z.string().trim().optional().default(''),
  graph_api_version: z.string().trim().optional().default(DEFAULT_META_GRAPH_API_VERSION),
  daily_post_limit: z.number().int().min(1).max(50).optional().default(3),
  timezone: z.string().trim().optional().default('Asia/Ho_Chi_Minh'),
  auto_publish_enabled: z.boolean().optional().default(false),
  require_approval: z.boolean().optional().default(true),
  granted_scopes: z.array(z.string()).optional(),
});

socialRouter.post('/facebook/connect', async (req, res, next) => {
  try {
    const actor = requireDirectorRole(req);
    const body = fbConnectSchema.parse(req.body || {});
    const version = normalizeGraphApiVersion(body.graph_api_version);

    // Mode A: Direct Page ID + Token (Official Facebook Marketing Manager V1.0 flow)
    if (body.page_id) {
      const client = new FacebookGraphClient({
        graphApiVersion: version,
        appSecret: body.meta_app_secret || undefined,
      });
      const check = await client.testConnection({
        pageId: body.page_id,
        accessToken: body.access_token,
        metaAppId: body.meta_app_id,
        metaAppSecret: body.meta_app_secret || undefined,
        graphApiVersion: version,
        declaredScopes: body.granted_scopes,
      });
      if (!check.ok) {
        throw new AppError(
          check.error_message || 'Không kiểm tra được kết nối Meta Graph API.',
          400,
          check.connection_status || 'FB_TOKEN_INVALID',
        );
      }

      const existing = await socialRepo.findExistingFacebookPageForUpgrade({
        accountId: body.account_id,
        pageId: check.page_id,
        pageUrl: body.page_url || check.page_url,
      });

      const nowIso = new Date().toISOString();
      const fields = {
        name: (body.name || existing?.name || check.page_name || 'Fanpage Facebook').trim(),
        handle: check.page_id,
        profile_url: (body.page_url || check.page_url || existing?.profile_url || '').trim(),
        platform_account_id: check.page_id,
        avatar: check.avatar ?? existing?.avatar ?? null,
        followers_count:
          check.followers_count !== null
            ? check.followers_count
            : existing?.followers_count ?? 0,
        status: 'active' as const,
        connection_mode: 'api_token' as const,
        connection_status: 'CONNECTED' as const,
        meta_app_id: check.meta_app_id || body.meta_app_id,
        graph_api_version: version,
        timezone: body.timezone || 'Asia/Ho_Chi_Minh',
        daily_post_limit: body.daily_post_limit ?? 3,
        auto_publish_enabled: body.auto_publish_enabled ?? false,
        require_approval: body.require_approval ?? true,
        granted_scopes: check.debug_token_checked ? check.granted_scopes : [],
        token_type: check.token_type,
        token_expires_at: check.token_expires_at,
        data_access_expires_at: check.data_access_expires_at,
        last_verified_at: nowIso,
        last_error_code: '',
        last_error_subcode: '',
        last_error_message: '',
        last_fbtrace_id: '',
        verification_flags: {
          is_valid: check.is_valid,
          debug_token_checked: check.debug_token_checked,
          token_never_expires: check.token_never_expires,
          scopes_verified: check.scopes_verified,
          profile_id: check.profile_id,
          granular_scopes: check.granular_scopes,
        },
        enabled: true,
        access_token: body.access_token,
        ...(body.meta_app_secret ? { app_secret: body.meta_app_secret } : {}),
      };

      const saved = existing
        ? await socialRepo.updateAccount(existing.id, fields)
        : await socialRepo.createAccount({
            platform: 'facebook',
            account_type: 'page',
            ...fields,
          });

      await socialRepo.writeAuditLog({
        actor_id: actor.id,
        actor_name: actor.name,
        actor_role: actor.role,
        action: existing ? 'facebook_page_upgraded_api' : 'facebook_page_connected',
        resource_type: 'social_account',
        resource_id: saved.id,
        summary: `${existing ? 'Nâng cấp kết nối API cho kênh' : 'Kết nối mới Fanpage'} ${saved.name} (Page ID ${saved.platform_account_id}, Graph ${version}).`,
        metadata: {
          page_id: saved.platform_account_id,
          graph_api_version: version,
          auto_publish_enabled: saved.auto_publish_enabled,
          require_approval: saved.require_approval,
          daily_post_limit: saved.daily_post_limit,
        },
      });

      broadcastRealtime('social_accounts', 'UPDATE', saved.id);
      res.json({ data: [sanitizeSocialAccount(saved)], verification: check });
      return;
    }

    // Mode B: Backward-compatible auto-discovery from token
    let pages;
    try {
      pages = await resolvePagesFromToken(body.access_token, version);
    } catch (err) {
      throw new AppError(
        err instanceof Error ? err.message : 'Không kiểm tra được mã với Facebook.',
        400,
        'FB_TOKEN_INVALID',
      );
    }
    if (pages.length === 0) {
      throw new AppError(
        'Mã này không quản lý Page nào. Hãy dùng Page Access Token của Fanpage.',
        400,
        'FB_NO_PAGE',
      );
    }
    const out = [];
    const nowIso = new Date().toISOString();
    for (const pg of pages) {
      const found = await socialRepo.findExistingFacebookPageForUpgrade({
        accountId: body.account_id,
        pageId: pg.id,
        pageUrl: pg.link,
      });
      const fields = {
        name: found?.name || pg.name,
        handle: pg.id,
        profile_url: found?.profile_url || pg.link,
        platform_account_id: pg.id,
        followers_count: pg.followers,
        avatar: pg.avatar,
        status: 'active' as const,
        connection_mode: 'api_token' as const,
        connection_status: 'CONNECTED' as const,
        meta_app_id: body.meta_app_id,
        graph_api_version: version,
        timezone: body.timezone || 'Asia/Ho_Chi_Minh',
        daily_post_limit: body.daily_post_limit ?? 3,
        auto_publish_enabled: body.auto_publish_enabled ?? false,
        require_approval: body.require_approval ?? true,
        last_verified_at: nowIso,
        enabled: true,
        access_token: pg.access_token,
      };
      const saved = found
        ? await socialRepo.updateAccount(found.id, fields)
        : await socialRepo.createAccount({
            platform: 'facebook',
            account_type: 'page',
            ...fields,
          });
      out.push(sanitizeSocialAccount(saved));
    }
    broadcastRealtime('social_accounts', 'UPDATE');
    res.json({ data: out });
  } catch (err) {
    next(err);
  }
});

socialRouter.patch('/facebook/accounts/:id/token', async (req, res, next) => {
  try {
    const actor = requireDirectorRole(req);
    const body = z
      .object({
        access_token: z.string().trim().optional().default(''),
        graph_api_version: z.string().trim().optional(),
        meta_app_id: z.string().trim().optional(),
        meta_app_secret: z.string().trim().optional().default(''),
      })
      .parse(req.body || {});
    const acc = await socialRepo.getAccount(req.params.id);
    let existingToken = '';
    let existingSecret = '';
    try {
      const creds = getDecryptedPageCredentials(acc);
      existingToken = creds.token;
      existingSecret = creds.appSecret;
    } catch {
      // no existing creds
    }
    if (!body.access_token && !body.meta_app_secret && !existingSecret) {
      throw new AppError(
        'Vui lòng nhập Page Access Token mới hoặc Meta App Secret để xác minh.',
        400,
        'VALIDATION_ERROR',
      );
    }
    const effectiveToken = body.access_token || existingToken;
    const effectiveSecret = body.meta_app_secret || existingSecret;
    if (!effectiveToken) {
      throw new AppError('Chưa có Page Access Token để xác minh.', 400, 'FB_TOKEN_INVALID');
    }
    const version = normalizeGraphApiVersion(body.graph_api_version || acc.graph_api_version);
    const client = new FacebookGraphClient({
      graphApiVersion: version,
      appSecret: effectiveSecret || undefined,
    });
    const check = await client.testConnection({
      pageId: acc.platform_account_id,
      accessToken: effectiveToken,
      metaAppId: body.meta_app_id || acc.meta_app_id,
      metaAppSecret: effectiveSecret || undefined,
      graphApiVersion: version,
      requireDebugToken: Boolean(body.meta_app_secret || effectiveSecret),
    });
    if (!check.ok) {
      throw new AppError(
        check.error_message || 'Token hoặc App Secret không hợp lệ.',
        400,
        check.connection_status || 'FB_TOKEN_INVALID',
      );
    }
    const updated = await socialRepo.updateAccount(acc.id, {
      ...(body.access_token ? { access_token: body.access_token } : {}),
      ...(body.meta_app_secret ? { app_secret: body.meta_app_secret } : {}),
      graph_api_version: version,
      meta_app_id: check.meta_app_id || body.meta_app_id || acc.meta_app_id,
      connection_status: 'CONNECTED',
      status: 'active',
      granted_scopes: check.debug_token_checked ? check.granted_scopes : [],
      token_type: check.token_type,
      token_expires_at: check.token_expires_at,
      data_access_expires_at: check.data_access_expires_at,
      last_verified_at: new Date().toISOString(),
      last_error_code: '',
      last_error_subcode: '',
      last_error_message: '',
      last_fbtrace_id: '',
      verification_flags: {
        is_valid: check.is_valid,
        debug_token_checked: check.debug_token_checked,
        token_never_expires: check.token_never_expires,
        scopes_verified: check.scopes_verified,
        profile_id: check.profile_id,
        granular_scopes: check.granular_scopes,
        debug_token_error: check.debug_token_error || '',
        debug_token_error_code: check.debug_token_error_code || '',
      },
    });
    await socialRepo.writeAuditLog({
      actor_id: actor.id,
      actor_name: actor.name,
      actor_role: actor.role,
      action: body.meta_app_secret && !body.access_token
        ? 'facebook_app_secret_verified'
        : 'facebook_token_updated',
      resource_type: 'social_account',
      resource_id: acc.id,
      summary:
        body.meta_app_secret && !body.access_token
          ? `Lưu Meta App Secret (mã hóa AES-256-GCM) & xác minh quyền API qua debug_token cho Fanpage ${acc.name}.`
          : `Cập nhật Page Access Token & xác minh quyền API cho Fanpage ${acc.name}.`,
      metadata: {
        meta_app_id: updated.meta_app_id,
        debug_token_checked: check.debug_token_checked,
        token_type: check.token_type,
        scopes_count: check.granted_scopes.length,
      },
    });
    broadcastRealtime('social_accounts', 'UPDATE', acc.id);
    res.json({ data: sanitizeSocialAccount(updated), verification: check });
  } catch (err) {
    next(err);
  }
});

socialRouter.post('/facebook/accounts/:id/disconnect', async (req, res, next) => {
  try {
    const actor = requireDirectorRole(req);
    const acc = await socialRepo.getAccount(req.params.id);
    const updated = await socialRepo.updateAccount(acc.id, {
      clear_credentials: true,
      auto_publish_enabled: false,
    });
    await socialRepo.writeAuditLog({
      actor_id: actor.id,
      actor_name: actor.name,
      actor_role: actor.role,
      action: 'facebook_page_disconnected',
      resource_type: 'social_account',
      resource_id: acc.id,
      summary: `Đã ngắt kết nối Meta Graph API và xóa Token đã mã hóa cho Fanpage ${acc.name}.`,
    });
    broadcastRealtime('social_accounts', 'UPDATE', acc.id);
    res.json({ data: sanitizeSocialAccount(updated) });
  } catch (err) {
    next(err);
  }
});

socialRouter.post('/facebook/accounts/:id/health-check', async (req, res, next) => {
  try {
    requireDirectorRole(req);
    const results = await runFacebookHealthCheck(req.params.id);
    const updated = await socialRepo.getAccount(req.params.id);
    res.json({ data: sanitizeSocialAccount(updated), check: results[0] || null });
  } catch (err) {
    next(err);
  }
});

socialRouter.post('/facebook/accounts/:id/sync-posts', async (req, res, next) => {
  try {
    const actor = requireDirectorRole(req);
    const result = await syncFacebookPagePosts(req.params.id, actor.name);
    res.json({ data: result });
  } catch (err) {
    next(err);
  }
});

socialRouter.get('/facebook/accounts/:id/capabilities', async (req, res, next) => {
  try {
    const acc = await socialRepo.getAccount(req.params.id);
    const safe = sanitizeSocialAccount(acc);
    const caps = computeFacebookCapabilities(
      safe.granted_scopes || [],
      safe.connection_status || 'DISCONNECTED',
    );
    res.json({ data: caps });
  } catch (err) {
    next(err);
  }
});

socialRouter.get('/facebook/accounts/:id/report', async (req, res, next) => {
  try {
    const acc = sanitizeSocialAccount(await socialRepo.getAccount(req.params.id));
    const allPosts = (await socialRepo.listPosts('facebook')).filter(
      (p) => p.account_id === acc.id,
    );
    const counts = {
      draft: allPosts.filter((p) => p.status === 'draft').length,
      pending_approval: allPosts.filter((p) => p.status === 'pending_approval').length,
      approved: allPosts.filter((p) => p.status === 'approved').length,
      scheduled: allPosts.filter((p) => p.status === 'scheduled').length,
      published: allPosts.filter((p) => p.status === 'published').length,
      failed: allPosts.filter((p) => p.status === 'failed').length,
      unknown_result: allPosts.filter((p) => p.status === 'unknown_result').length,
      rejected: allPosts.filter((p) => p.status === 'rejected').length,
      cancelled: allPosts.filter((p) => p.status === 'cancelled').length,
    };
    const hasInsights = Boolean(acc.capabilities?.insights.enabled);
    res.json({
      data: {
        account: acc,
        counts,
        engagement: {
          likes_total: allPosts.reduce((s, p) => s + (p.likes_count || 0), 0),
          comments_total: allPosts.reduce((s, p) => s + (p.comments_count || 0), 0),
          shares_total: allPosts.reduce((s, p) => s + (p.shares_count || 0), 0),
          reach_total: hasInsights ? null : null,
          reach_status: hasInsights ? 'Sẵn sàng đồng bộ' : 'Cần bổ sung quyền API (read_insights)',
        },
      },
    });
  } catch (err) {
    next(err);
  }
});

socialRouter.get('/facebook/worker-status', async (_req, res) => {
  res.json({ data: getFacebookWorkerStatus() });
});

socialRouter.post('/facebook/worker/pause', async (req, res, next) => {
  try {
    const actor = requireDirectorRole(req);
    const reason = String(req.body?.reason || 'Quản trị viên tạm dừng từ bảng điều khiển');
    pauseFacebookWorker(reason);
    await socialRepo.writeAuditLog({
      actor_id: actor.id,
      actor_name: actor.name,
      actor_role: actor.role,
      action: 'facebook_worker_paused',
      resource_type: 'worker',
      summary: `Tạm dừng Facebook Publishing Worker: ${reason}`,
    });
    res.json({ data: getFacebookWorkerStatus() });
  } catch (err) {
    next(err);
  }
});

socialRouter.post('/facebook/worker/resume', async (req, res, next) => {
  try {
    const actor = requireDirectorRole(req);
    resumeFacebookWorker();
    await socialRepo.writeAuditLog({
      actor_id: actor.id,
      actor_name: actor.name,
      actor_role: actor.role,
      action: 'facebook_worker_resumed',
      resource_type: 'worker',
      summary: 'Mở lại Facebook Publishing Worker.',
    });
    res.json({ data: getFacebookWorkerStatus() });
  } catch (err) {
    next(err);
  }
});

// ---- Brand Profile & Audit Logs ----
socialRouter.get('/brand-profile', async (_req, res, next) => {
  try {
    res.json({ data: await socialRepo.getBrandProfile() });
  } catch (err) {
    next(err);
  }
});

socialRouter.patch('/brand-profile', async (req, res, next) => {
  try {
    const actor = requireDirectorRole(req);
    const patch = z
      .object({
        brand_name: z.string().trim().min(1).optional(),
        slogan: z.string().trim().optional(),
        primary_colors: z.array(z.string()).optional(),
        industry: z.string().trim().optional(),
        customer_website: z.string().trim().optional(),
        driver_website: z.string().trim().optional(),
        fanpage_url: z.string().trim().optional(),
        primary_language: z.string().trim().optional(),
        tone_of_voice: z.string().trim().optional(),
        content_pillars: z.array(z.string()).optional(),
        hard_rules: z.string().trim().optional(),
      })
      .parse(req.body || {});
    const updated = await socialRepo.updateBrandProfile(patch);
    await socialRepo.writeAuditLog({
      actor_id: actor.id,
      actor_name: actor.name,
      actor_role: actor.role,
      action: 'brand_profile_updated',
      resource_type: 'social_brand_profile',
      resource_id: updated.id,
      summary: `Cập nhật Brand Profile ${updated.brand_name}.`,
    });
    res.json({ data: updated });
  } catch (err) {
    next(err);
  }
});

socialRouter.get('/audit-logs', async (req, res, next) => {
  try {
    const limit = Number(req.query.limit || 50);
    res.json({ data: await socialRepo.listAuditLogs(limit) });
  } catch (err) {
    next(err);
  }
});

// ---- OAuth for YouTube / TikTok (unchanged) ----
const oauthPlatform = (v: string): VideoPlatform => {
  if (v !== 'youtube' && v !== 'tiktok')
    throw new AppError('Nền tảng không hỗ trợ.', 400, 'BAD_PLATFORM');
  return v;
};
const originSchema = z.string().regex(/^https?:\/\/[^/\s]+$/, 'Địa chỉ trang không hợp lệ');

socialRouter.get('/:platform/oauth/info', async (req, res, next) => {
  try {
    const platform = oauthPlatform(req.params.platform);
    const origin = originSchema.parse(String(req.query.origin || ''));
    const saved = await findSavedClient(platform);
    res.json({
      data: { redirect_uri: redirectUriFor(origin, platform), has_saved_client: Boolean(saved) },
    });
  } catch (err) {
    next(err);
  }
});

const oauthStartSchema = z.object({
  origin: originSchema,
  client_id: z.string().trim().max(300).optional().default(''),
  client_secret: z.string().trim().max(300).optional().default(''),
  daily_post_limit: z.number().int().min(1).max(50).optional(),
});

socialRouter.post('/:platform/oauth/start', async (req, res, next) => {
  try {
    const platform = oauthPlatform(req.params.platform);
    const body = oauthStartSchema.parse(req.body || {});
    let { client_id, client_secret } = body;
    if (!client_id || !client_secret) {
      const saved = await findSavedClient(platform);
      if (!saved)
        throw new AppError('Hãy nhập Client ID và Client Secret của ứng dụng.', 400, 'MISSING_CLIENT');
      client_id = client_id || saved.client_id;
      client_secret = client_secret || saved.client_secret;
    }
    const out = startOAuth({
      platform,
      client_id,
      client_secret,
      origin: body.origin,
      daily_post_limit: body.daily_post_limit,
    });
    res.json({ data: out });
  } catch (err) {
    next(err);
  }
});

// ---- Browser Jobs (unchanged) ----
socialRouter.get('/browser/status', async (_req, res, next) => {
  try {
    res.json({ data: await browserStatus() });
  } catch (err) {
    next(err);
  }
});

socialRouter.post('/browser/jobs/:id/retry', async (req, res, next) => {
  try {
    await retryBrowserJob(req.params.id);
    res.json({ data: { ok: true } });
  } catch (err) {
    next(
      err instanceof Error && !(err instanceof AppError)
        ? new AppError(err.message, 400, 'RETRY_FAILED')
        : err,
    );
  }
});

socialRouter.post('/browser/relogin-done', async (_req, res, next) => {
  try {
    const accounts = await socialRepo.listAccounts('facebook');
    for (const a of accounts) {
      if (a.status === 'needs_auth' && !(a.account_type === 'page' && a.connection_mode === 'api_token')) {
        await socialRepo.updateAccount(a.id, { status: 'active' });
      }
    }
    broadcastRealtime('social_accounts', 'UPDATE');
    res.json({ data: { ok: true } });
  } catch (err) {
    next(err);
  }
});

// ---- Post Lifecycle Actions ----
socialRouter.post('/posts/:id/submit-approval', async (req, res, next) => {
  try {
    const post = await socialRepo.getPost(req.params.id);
    if (!['draft', 'rejected'].includes(post.status)) {
      throw new AppError('Chỉ bài nháp hoặc bị từ chối mới có thể gửi duyệt.', 400, 'INVALID_STATE');
    }
    const updated = await socialRepo.updatePost(post.id, {
      status: 'pending_approval',
      error_msg: '',
    });
    broadcastRealtime('social_posts', 'UPDATE', updated.id);
    res.json({ data: updated });
  } catch (err) {
    next(err);
  }
});

socialRouter.post('/posts/:id/approve', async (req, res, next) => {
  try {
    const actor = requireDirectorRole(req);
    const post = await socialRepo.getPost(req.params.id);
    if (post.status !== 'pending_approval') {
      throw new AppError('Chỉ có thể phê duyệt bài đang ở trạng thái Chờ duyệt.', 400, 'INVALID_STATE');
    }
    const scheduledAt =
      typeof req.body?.scheduled_at === 'string' && req.body.scheduled_at.trim()
        ? req.body.scheduled_at.trim()
        : post.scheduled_at;
    const nextStatus = scheduledAt ? 'scheduled' : 'approved';
    let schedProofPatch: Partial<import('./types.js').SocialPost> = {};
    if (nextStatus === 'scheduled' && post.approval_id) {
      const approvedRec = await resolveStoredApprovalRecord(post.approval_id).catch(() => null);
      if (approvedRec?.status === 'approved' && approvedRec.snapshot) {
        const snapTime = approvedRec.snapshot.scheduled_at;
        const timesMatch =
          !snapTime ||
          (Boolean(scheduledAt) && new Date(snapTime).getTime() === new Date(scheduledAt!).getTime());
        if (timesMatch) {
          const acc = post.account_id ? await socialRepo.getAccount(post.account_id).catch(() => undefined) : undefined;
          const proof = extractScheduleProofForPost({ post, approvedRecord: approvedRec, account: acc });
          schedProofPatch = {
            scheduled_digest: proof.scheduled_digest,
            scheduled_approval_id: proof.scheduled_approval_id,
            scheduled_account_id: proof.scheduled_account_id,
            scheduled_target_id: proof.scheduled_target_id,
          };
        }
      }
    }
    const updated = await socialRepo.updatePost(post.id, {
      status: nextStatus,
      scheduled_at: scheduledAt || null,
      approved_by: actor.name,
      approved_at: new Date().toISOString(),
      error_msg: '',
      ...schedProofPatch,
    });
    await socialRepo.writeAuditLog({
      actor_id: actor.id,
      actor_name: actor.name,
      actor_role: actor.role,
      action: 'social_post_approved',
      resource_type: 'social_post',
      resource_id: post.id,
      summary: `Phê duyệt bài ${post.code} (phiên bản v${post.content_version || 1}) -> ${nextStatus}.`,
    });
    broadcastRealtime('social_posts', 'UPDATE', updated.id);
    res.json({ data: updated });
  } catch (err) {
    next(err);
  }
});

socialRouter.post('/posts/:id/reject', async (req, res, next) => {
  try {
    const actor = requireDirectorRole(req);
    const post = await socialRepo.getPost(req.params.id);
    const reason = String(req.body?.reason || '').trim();
    const updated = await socialRepo.updatePost(post.id, {
      status: 'rejected',
      error_msg: reason || 'Bị từ chối bởi quản trị viên.',
      scheduled_digest: '',
      scheduled_approval_id: null,
      scheduled_account_id: null,
      scheduled_target_id: '',
    });
    await socialRepo.writeAuditLog({
      actor_id: actor.id,
      actor_name: actor.name,
      actor_role: actor.role,
      action: 'social_post_rejected',
      resource_type: 'social_post',
      resource_id: post.id,
      summary: `Từ chối bài ${post.code}${reason ? `: ${reason}` : ''}.`,
    });
    broadcastRealtime('social_posts', 'UPDATE', updated.id);
    res.json({ data: updated });
  } catch (err) {
    next(err);
  }
});

socialRouter.post('/posts/:id/cancel', async (req, res, next) => {
  try {
    const actor = requireDirectorRole(req);
    const post = await socialRepo.getPost(req.params.id);
    if (['published', 'publishing'].includes(post.status)) {
      throw new AppError('Không thể hủy bài đang đăng hoặc đã đăng.', 400, 'INVALID_STATE');
    }
    const updated = await socialRepo.updatePost(post.id, {
      status: 'cancelled',
      scheduled_digest: '',
      scheduled_approval_id: null,
      scheduled_account_id: null,
      scheduled_target_id: '',
    });
    await socialRepo.writeAuditLog({
      actor_id: actor.id,
      actor_name: actor.name,
      actor_role: actor.role,
      action: 'social_post_cancelled',
      resource_type: 'social_post',
      resource_id: post.id,
      summary: `Hủy bài ${post.code}.`,
    });
    broadcastRealtime('social_posts', 'UPDATE', updated.id);
    res.json({ data: updated });
  } catch (err) {
    next(err);
  }
});

socialRouter.post('/posts/:id/publish-now', async (req, res, next) => {
  try {
    const actor = requireDirectorRole(req);
    const result = await executeLockedFacebookPublish({
      postId: req.params.id,
      actorName: actor.name,
      requester: req.user,
      bypassAutoPublishToggle: true,
    });
    if (!result.ok) {
      throw new AppError(result.error || 'Không thể đăng bài ngay.', 400, result.status.toUpperCase());
    }
    res.json({ data: result.post });
  } catch (err) {
    next(err);
  }
});

socialRouter.get('/posts/:id/attempts', async (req, res, next) => {
  try {
    res.json({ data: await socialRepo.listPublishAttempts(req.params.id) });
  } catch (err) {
    next(err);
  }
});

// Đăng lại bài lỗi (bài phải đã được duyệt; không cho retry mù bài unknown_result trừ khi confirm)
socialRouter.post('/posts/:id/retry', async (req, res, next) => {
  try {
    const post = await socialRepo.getPost(req.params.id);
    const confirmUnknown = Boolean(req.body?.confirm_not_published_on_facebook);
    if (post.status === 'unknown_result' && !confirmUnknown) {
      throw new AppError(
        'Bài đang ở trạng thái unknown_result. Hãy kiểm tra Fanpage và xác nhận bài chưa lên trước khi đăng lại.',
        400,
        'UNKNOWN_RESULT_CONFIRM_REQUIRED',
      );
    }
    if (post.status !== 'failed' && post.status !== 'unknown_result') {
      throw new AppError('Chỉ đăng lại được bài đang ở trạng thái Lỗi.', 400, 'VALIDATION_ERROR');
    }
    if (post.approval_id) {
      const app = await repo.getApproval(post.approval_id);
      if (!app || app.status !== 'approved') {
        throw new AppError('Bài chưa được duyệt.', 400, 'APPROVAL_REQUIRED');
      }
    }
    const updated = await socialRepo.updatePost(post.id, {
      status: 'scheduled',
      scheduled_at: null,
      error_msg: '',
    });
    broadcastRealtime('social_posts', 'UPDATE', updated.id);
    res.json({ data: updated });
  } catch (err) {
    next(err);
  }
});

// ---- Social Accounts ----
const createAccountSchema = z.object({
  platform: z.enum(['facebook', 'tiktok', 'youtube']),
  account_type: z.enum(['page', 'profile', 'group', 'channel']).optional().default('page'),
  name: z.string().trim().min(1, 'Tên kênh/tài khoản không được để trống.'),
  handle: z.string().optional().default(''),
  profile_url: z.string().optional().default(''),
  platform_account_id: z.string().optional().default(''),
  followers_count: z.number().int().min(0).optional().default(0),
  connection_mode: z.enum(['api_token', 'browser_ready', 'manual']).optional().default('manual'),
  access_token: z.string().optional().default(''),
  daily_post_limit: z.number().int().min(1).max(100).optional().default(3),
  notes: z.string().optional().default(''),
});

socialRouter.get('/accounts', async (req, res, next) => {
  try {
    const list = await socialRepo.listAccounts(parsePlatform(req.query.platform));
    res.json({ data: list.map(sanitizeSocialAccount) });
  } catch (err) {
    next(err);
  }
});

socialRouter.post('/accounts', async (req, res, next) => {
  try {
    const body = createAccountSchema.parse(req.body);
    const created = await socialRepo.createAccount(body);
    broadcastRealtime('social_accounts', 'INSERT', created.id);
    res.status(201).json({ data: sanitizeSocialAccount(created) });
  } catch (err) {
    next(err);
  }
});

socialRouter.patch('/accounts/:id', async (req, res, next) => {
  try {
    const actor = requireDirectorRole(req);
    const updated = await socialRepo.updateAccount(req.params.id, req.body || {});
    if (updated.platform === 'facebook') {
      await socialRepo.writeAuditLog({
        actor_id: actor.id,
        actor_name: actor.name,
        actor_role: actor.role,
        action: 'facebook_account_updated',
        resource_type: 'social_account',
        resource_id: updated.id,
        summary: `Cập nhật cấu hình kênh Facebook ${updated.name}.`,
        metadata: {
          daily_post_limit: updated.daily_post_limit,
          auto_publish_enabled: updated.auto_publish_enabled,
          require_approval: updated.require_approval,
          enabled: updated.enabled,
        },
      });
    }
    broadcastRealtime('social_accounts', 'UPDATE', updated.id);
    res.json({ data: sanitizeSocialAccount(updated) });
  } catch (err) {
    next(err);
  }
});

socialRouter.delete('/accounts/:id', async (req, res, next) => {
  try {
    requireDirectorRole(req);
    await socialRepo.deleteAccount(req.params.id);
    broadcastRealtime('social_accounts', 'DELETE', req.params.id);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// ---- Social Targets ----
const createTargetSchema = z.object({
  platform: z.enum(['facebook', 'tiktok', 'youtube']),
  account_id: z.string().uuid().nullable().optional(),
  target_type: z.enum(['group', 'playlist', 'hashtag_set']).optional().default('group'),
  name: z.string().trim().min(1, 'Tên nhóm/mục tiêu không được để trống.'),
  external_id: z.string().optional().default(''),
  target_url: z.string().optional().default(''),
  members_count: z.number().int().min(0).optional().default(0),
  post_permission: z.enum(['allowed', 'confirm', 'readonly']).optional().default('confirm'),
  notes: z.string().optional().default(''),
});

socialRouter.get('/targets', async (req, res, next) => {
  try {
    const list = await socialRepo.listTargets(parsePlatform(req.query.platform));
    res.json({ data: list });
  } catch (err) {
    next(err);
  }
});

socialRouter.post('/targets', async (req, res, next) => {
  try {
    const body = createTargetSchema.parse(req.body);
    const created = await socialRepo.createTarget(body);
    broadcastRealtime('social_targets', 'INSERT', created.id);
    res.status(201).json({ data: created });
  } catch (err) {
    next(err);
  }
});

socialRouter.patch('/targets/:id', async (req, res, next) => {
  try {
    const updated = await socialRepo.updateTarget(req.params.id, req.body || {});
    broadcastRealtime('social_targets', 'UPDATE', updated.id);
    res.json({ data: updated });
  } catch (err) {
    next(err);
  }
});

socialRouter.delete('/targets/:id', async (req, res, next) => {
  try {
    await socialRepo.deleteTarget(req.params.id);
    broadcastRealtime('social_targets', 'DELETE', req.params.id);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// ---- Social Posts & Multi-Platform Scheduling ----
const createPostsSchema = z.object({
  platforms: z.array(z.enum(['facebook', 'tiktok', 'youtube'])).min(1, 'Chọn ít nhất 1 nền tảng.'),
  account_map: z.record(z.string().uuid().nullable()).optional().default({}),
  target_ids: z.array(z.string().uuid()).optional().default([]),
  content_type: z.enum(['post', 'reel', 'short', 'video', 'carousel']).optional().default('post'),
  title: z.string().trim().min(1, 'Tiêu đề bài đăng không được để trống.'),
  caption: z.string().optional().default(''),
  hashtags: z.array(z.string()).optional().default([]),
  media_urls: z.array(z.string()).optional().default([]),
  privacy: z.enum(['public', 'unlisted', 'private']).optional().default('public'),
  scheduled_at: z.string().nullable().optional(),
  submit_for_approval: z.boolean().optional().default(true),
  source_task_id: z.string().uuid().nullable().optional(),
});

socialRouter.get('/posts', async (req, res, next) => {
  try {
    const list = await socialRepo.listPosts(parsePlatform(req.query.platform));
    res.json({ data: list });
  } catch (err) {
    next(err);
  }
});

socialRouter.post('/posts', async (req, res, next) => {
  try {
    const body = createPostsSchema.parse(req.body);

    // R01: Create ALL posts across ALL requested platforms first, then build ONE Parent snapshot
    // containing exact child payloads for EVERY platform (Facebook API Page, Facebook Browser groups, YouTube, TikTok)!
    const createdPosts = [];
    for (const pl of body.platforms) {
      const p = await socialRepo.createPost({
        platform: pl,
        account_id: body.account_map[pl] || null,
        target_ids: pl === 'facebook' ? body.target_ids : [],
        content_type:
          pl === 'tiktok'
            ? 'short'
            : pl === 'youtube' && body.content_type === 'post'
              ? 'short'
              : body.content_type,
        title: body.title,
        caption: body.caption,
        hashtags: body.hashtags,
        media_urls: body.media_urls,
        privacy: body.privacy,
        scheduled_at: body.scheduled_at || null,
        status: body.submit_for_approval ? 'pending_approval' : 'draft',
        approval_id: null,
        source_task_id: body.source_task_id || null,
      });
      createdPosts.push(p);
    }

    let approvalId: string | null = null;
    if (body.submit_for_approval) {
      const [allAccounts, fbTargets] = await Promise.all([
        socialRepo.listAccounts(),
        socialRepo.listTargets('facebook').catch(() => []),
      ]);
      const accountsById = new Map(allAccounts.map((a) => [a.id, a]));
      const targetsById = new Map(fbTargets.map((t) => [t.id, t]));

      const builtSocialSnapshot = buildSocialBatchApprovalSnapshot({
        posts: createdPosts,
        accountsById,
        targetsById,
      });
      const leak = detectInternalInstructionsInSnapshot(builtSocialSnapshot);
      if (!leak.clean) {
        for (const p of createdPosts) {
          await socialRepo.updatePost(p.id, { status: 'rejected' }).catch(() => undefined);
        }
        throw new AppError(
          `Không thể trình duyệt bài MXH chứa chỉ dẫn nội bộ (${leak.matchedSignals.join(', ')}).`,
          400,
          'INTERNAL_INSTRUCTIONS_LEAKED',
        );
      }

      const projects = await repo.listProjects();
      const platformLabel = body.platforms
        .map((p) => (p === 'facebook' ? 'Facebook' : p === 'tiktok' ? 'TikTok' : 'YouTube'))
        .join(' + ');
      const app = await repo.createApproval({
        project_id: projects[0]?.id || null,
        task_id: body.source_task_id || null,
        title: `[MXH · ${platformLabel}] Duyệt đăng nội dung: "${body.title}"`,
        content: [
          `Kênh đăng: ${platformLabel} (${body.content_type}).`,
          '',
          formatApprovalExecutionPreview(builtSocialSnapshot),
        ].join('\n'),
        plan_version: 1,
        level: 'red',
      });
      approvalId = app.id;

      for (let i = 0; i < createdPosts.length; i++) {
        createdPosts[i] = await socialRepo.updatePost(createdPosts[i].id, { approval_id: approvalId });
      }

      await saveAndPersistApprovalSnapshot({
        approval_id: approvalId,
        company_id: config.defaultCompanyId,
        kind: 'execution',
        entity_type: createdPosts.length === 1 ? 'social_post' : 'social_post_batch',
        entity_id: createdPosts[0]?.id || '',
        version: 1,
        status: 'pending',
        snapshot: builtSocialSnapshot,
      });

      if (body.source_task_id) {
        const sourceTask = await repo.getTask(body.source_task_id).catch(() => null);
        const manifestTargets = buildExpectedTargetsFromExecutionSnapshot({
          approvalId,
          taskId: body.source_task_id,
          defaultPostId: createdPosts[0]?.id || null,
          snapshot: builtSocialSnapshot,
        });
        await saveAndPersistTaskExecutionManifest({
          company_id: config.defaultCompanyId,
          task_id: body.source_task_id,
          approval_id: approvalId,
          output_mode: sourceTask
            ? resolveTaskOutputMode(sourceTask)
            : body.scheduled_at
              ? 'schedule_only'
              : 'publish_real',
          task_output_hash: sourceTask ? computeTaskOutputHash(sourceTask) : '',
          expected_targets: manifestTargets,
        });
      }
    }

    if (approvalId) {
      const didAuto = await autoApproveIfFullMode(approvalId);
      if (!didAuto) {
        broadcastRealtime('approvals', 'INSERT', approvalId);
      }
    }
    broadcastRealtime('social_posts', 'INSERT');
    res.status(201).json({ data: createdPosts });
  } catch (err) {
    next(err);
  }
});

/**
 * Edit post — enforces Edit-After-Approval Gate:
 * If an approved or scheduled post has its content modified (title, caption, hashtags, media_urls, content_type),
 * it automatically resets to 'pending_approval', increments content_version, and records edit_history.
 */
socialRouter.patch('/posts/:id', async (req, res, next) => {
  try {
    const existing = await socialRepo.getPost(req.params.id);
    const patch = { ...(req.body || {}) };
    const contentFields = ['title', 'caption', 'hashtags', 'media_urls', 'content_type', 'scheduled_at'] as const;
    const isContentChanged = contentFields.some(
      (f) => patch[f] !== undefined && JSON.stringify(patch[f]) !== JSON.stringify(existing[f]),
    );

    if (isContentChanged && (existing.status === 'approved' || existing.status === 'scheduled')) {
      const prevVer = existing.content_version || 1;
      const nextVer = prevVer + 1;
      const actorName = req.user?.name || req.user?.email || 'Người dùng';
      const entry: SocialPostEditEntry = {
        at: new Date().toISOString(),
        by: actorName,
        from_version: prevVer,
        to_version: nextVer,
        previous_status: existing.status,
        new_status: 'pending_approval',
        reason: 'Sửa nội dung hoặc lịch đăng sau khi duyệt — bắt buộc phê duyệt lại',
      };
      patch.status = 'pending_approval';
      patch.content_version = nextVer;
      patch.approved_by = null;
      patch.approved_at = null;
      patch.scheduled_digest = '';
      patch.scheduled_approval_id = null;
      patch.scheduled_account_id = null;
      patch.scheduled_target_id = '';
      patch.edit_history = [...(existing.edit_history || []), entry];

      await socialRepo.writeAuditLog({
        actor_id: req.user?.id || '',
        actor_name: actorName,
        actor_role: req.user?.role || 'director',
        action: 'social_post_edited_reapproval_required',
        resource_type: 'social_post',
        resource_id: existing.id,
        summary: `Sửa nội dung bài ${existing.code} sau khi duyệt (v${prevVer} -> v${nextVer}), tự động chuyển về Chờ duyệt.`,
      });
    }

    const updated = await socialRepo.updatePost(req.params.id, patch);
    broadcastRealtime('social_posts', 'UPDATE', updated.id);
    res.json({ data: updated });
  } catch (err) {
    next(err);
  }
});

socialRouter.post('/posts/:id/mark-published', async (req, res, next) => {
  try {
    const publishedUrl =
      typeof req.body?.published_url === 'string' ? req.body.published_url.trim() : '';
    const updated = await socialRepo.updatePost(req.params.id, {
      status: 'published',
      published_at: new Date().toISOString(),
      published_url: publishedUrl,
    });
    broadcastRealtime('social_posts', 'UPDATE', updated.id);
    res.json({ data: updated });
  } catch (err) {
    next(err);
  }
});

socialRouter.delete('/posts/:id', async (req, res, next) => {
  try {
    await socialRepo.deletePost(req.params.id);
    broadcastRealtime('social_posts', 'DELETE', req.params.id);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

/** Router công khai: Google/TikTok chuyển hướng về đây sau khi đăng nhập (không có mã đăng nhập app). */
export const socialOAuthRouter = Router();
socialOAuthRouter.get('/:platform/callback', async (req, res) => {
  const platform = req.params.platform;
  if (platform !== 'youtube' && platform !== 'tiktok') {
    res.status(404).send('Not found');
    return;
  }
  const target = await finishOAuth(platform, req.query as Record<string, unknown>);
  res.redirect(302, target);
});
